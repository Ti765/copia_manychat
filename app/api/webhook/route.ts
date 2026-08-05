import { after } from 'next/server'
import { NextResponse } from 'next/server'
import { getEnv } from '@/lib/env'
import { verificarAssinatura } from '@/lib/signature'
import { extrairEventos, type EventoRecebido } from '@/lib/webhook-parse'
import { lerConfig } from '@/lib/config'
import { supabaseAdmin } from '@/lib/supabase'
import {
  buscarContato,
  completarUsernameFaltante,
  garantirContato,
  paraEstadoRoteador,
  registrarAutomacaoUsada,
  registrarRespostaDaPessoa,
} from '@/lib/contacts'
import { routeComment, routeMessage } from '@/lib/router'
import { enfileirar } from '@/lib/queue'
import type { AutomationForRouting } from '@/lib/types'

export const dynamic = 'force-dynamic'

/** Handshake de verificação da Meta. */
export async function GET(request: Request) {
  const env = getEnv()
  const params = new URL(request.url).searchParams

  const modo = params.get('hub.mode')
  const token = params.get('hub.verify_token')
  const challenge = params.get('hub.challenge')

  if (modo === 'subscribe' && token === env.WEBHOOK_VERIFY_TOKEN && challenge) {
    return new Response(challenge, {
      status: 200,
      headers: { 'content-type': 'text/plain' },
    })
  }

  return new Response('token de verificação inválido', { status: 403 })
}

export async function POST(request: Request) {
  const env = getEnv()

  // O corpo CRU: reserializar mudaria os bytes e a assinatura nunca bateria.
  const corpoCru = await request.text()
  const assinatura = request.headers.get('x-hub-signature-256')

  if (!verificarAssinatura(corpoCru, assinatura, env.IG_APP_SECRET)) {
    return NextResponse.json({ erro: 'assinatura inválida' }, { status: 401 })
  }

  // JSON quebrado não é infraestrutura NOSSA — é a Meta (ou um terceiro)
  // mandando algo malformado. Precisa ficar FORA do try que vira 500: se
  // entrasse ali, a Meta reentregaria o mesmo payload quebrado pra sempre
  // sem nenhuma chance de um dia dar certo.
  let corpo: unknown
  try {
    corpo = JSON.parse(corpoCru)
  } catch {
    return NextResponse.json({ recebido: true })
  }

  // Falha de INFRAESTRUTURA NOSSA é diferente de payload estranho: se o
  // evento não foi processado de verdade (status continua 'recebido' em
  // vez de 'processado' — ver processar()), devolver 500 aqui é o que faz
  // a Meta reentregar sozinha, com backoff.
  try {
    await processar(corpo)
  } catch (erro) {
    console.error('[webhook] falha ao processar:', (erro as Error).message)
    return NextResponse.json({ erro: 'falha ao processar, tente novamente' }, { status: 500 })
  }

  return NextResponse.json({ recebido: true })
}

async function processar(corpo: unknown): Promise<void> {
  const config = await lerConfig()
  if (!config.ig_user_id || !config.access_token) return

  const eventos = extrairEventos(corpo, config.ig_user_id)
  if (eventos.length === 0) return

  // order('created_at') torna o desempate de escolherMatch (lib/matching.ts)
  // determinístico: sem ORDER BY o Postgres não garante a ordem das linhas
  // devolvidas, e duas automações com peso/tamanho de keyword EMPATADOS
  // poderiam trocar de vencedora entre uma execução e outra sem nenhuma
  // mudança de código — a mais antiga sempre vence o empate agora.
  const { data, error: erroAutomacoes } = await supabaseAdmin()
    .from('automations')
    .select('*')
    .eq('is_active', true)
    .order('created_at')

  // Sem isso, um soluço de conexão faz automacoes virar [], todo evento do
  // lote é roteado para "ignore", a linha em events já foi inserida com
  // sucesso mais abaixo, e o endpoint devolvia 200 — a Meta nunca
  // reentregava um evento que na prática nunca foi analisado de verdade.
  if (erroAutomacoes) {
    throw new Error(`Falha ao buscar automações ativas: ${erroAutomacoes.message}`)
  }

  const automacoes = (data ?? []).map(paraAutomacaoRoteador)
  let algoEnfileirado = false
  let falhaDeInfra = false

  for (const evento of eventos) {
    // Trava contra reentrega: se o external_id já existe, confere o
    // status. 'processado' é duplicata de verdade — ignora. 'recebido' é
    // uma tentativa anterior que não terminou (ex: o processo morreu no
    // meio) — processa de novo, é exatamente o que a reentrega da Meta
    // deveria conseguir fazer.
    const { error: erroEvento } = await supabaseAdmin().from('events').insert({
      external_id: evento.externalId,
      type: evento.tipo,
      contact_ig_id: evento.fromIgId,
      raw: evento as unknown as Record<string, unknown>,
    })

    if (erroEvento) {
      if (erroEvento.code === '23505') {
        const { data: existente, error: erroConsulta } = await supabaseAdmin()
          .from('events')
          .select('id')
          .eq('external_id', evento.externalId)
          .eq('status', 'processado')
          .maybeSingle()

        // Sem saber se já foi processado de verdade, não dá pra decidir
        // com segurança entre "ignora" e "processa de novo" — a direção
        // errada aqui reenviaria uma DM pra uma pessoa real. Trata como
        // falha de infra: a Meta reentrega e a checagem roda de novo.
        if (erroConsulta) {
          console.error(
            '[webhook] falha ao checar status do evento duplicado:',
            erroConsulta.message
          )
          falhaDeInfra = true
          continue
        }

        if (existente) continue
        // status ainda 'recebido': cai para tratarEvento abaixo, sem inserir
        // linha nova — reaproveita a que já existe.
      } else {
        console.error('[webhook] falha ao gravar evento:', erroEvento.message)
        falhaDeInfra = true
        continue
      }
    }

    // Um evento com defeito não pode derrubar os outros do mesmo lote: a
    // Meta manda vários por payload, e cada um já foi gravado em events
    // acima — se um throw escapasse daqui, os eventos seguintes nunca
    // seriam processados nem os já enfileirados disparariam a drenagem.
    try {
      const enfileirou = await tratarEvento(evento, automacoes, config)
      algoEnfileirado = algoEnfileirado || enfileirou
    } catch (erro) {
      console.error('[webhook] falha ao tratar evento:', (erro as Error).message)
      falhaDeInfra = true
      // NÃO marca como processado — status continua 'recebido', então uma
      // reentrega da Meta (ou uma futura tentativa) vai tentar de novo.
    }
  }

  // Dispara a drenagem já, para o envio parecer instantâneo. A trava
  // atômica da fila garante que rodar junto com o cron não envia em
  // dobro, e a trava de execução única (drain lock) garante que múltiplas
  // drenagens disparadas por uma rajada de eventos não rodem em paralelo.
  if (algoEnfileirado) {
    after(async () => {
      await fetch(`${getEnv().APP_URL}/api/queue/drain`, {
        method: 'POST',
        headers: { authorization: `Bearer ${getEnv().CRON_SECRET}` },
      }).catch(() => {})
    })
  }

  if (falhaDeInfra) {
    throw new Error('Falha ao processar um ou mais eventos do lote — ver logs.')
  }
}

async function tratarEvento(
  evento: EventoRecebido,
  automacoes: AutomationForRouting[],
  config: { ig_user_id: string | null; access_token: string | null }
): Promise<boolean> {
  let contatoExistente = await buscarContato(evento.fromIgId)

  // Mensagem da pessoa abre a janela de 24h, mesmo quando o texto não casa
  // nenhuma automação — a Meta considera a janela aberta por QUALQUER
  // mensagem recebida, não só pelas que disparam alguma automação.
  // Comentário não abre: a Meta trata comentário e conversa como coisas
  // separadas.
  //
  // Precisa existir uma linha de contato para a atualização ter efeito —
  // por isso garantimos o contato aqui (mesmo que nada acabe casando) em
  // vez de só criá-lo lá embaixo no caminho de enfileiramento. Sem isso, a
  // primeira mensagem de alguém que já bate uma automação registraria
  // last_reply_at ANTES de o contato existir (UPDATE em zero linhas, sem
  // efeito), e o próprio envio que essa mensagem dispara veria a janela
  // fechada.
  if (evento.tipo === 'message') {
    contatoExistente ??= await garantirContato(evento.fromIgId, null)
    await registrarRespostaDaPessoa(evento.fromIgId)
  }

  const resultado =
    evento.tipo === 'comment'
      ? routeComment({
          commentId: evento.commentId,
          commentText: evento.commentText,
          commentCreatedAt: evento.commentCreatedAt,
          mediaId: evento.mediaId,
          fromIgId: evento.fromIgId,
          ownerIgId: config.ig_user_id ?? '',
          automations: automacoes,
          contact: paraEstadoRoteador(contatoExistente),
        })
      : routeMessage({
          text: evento.text,
          quickReplyPayload: evento.quickReplyPayload,
          isStoryReply: evento.isStoryReply,
          fromIgId: evento.fromIgId,
          automations: automacoes,
          contact: paraEstadoRoteador(contatoExistente),
        })

  if (resultado.action === 'ignore') {
    // Marca como processado AQUI: não há mais nenhum efeito colateral
    // pendente para este evento, então é seguro dizer "terminado" — uma
    // reentrega da Meta a partir daqui seria uma duplicata de verdade.
    // O erro precisa propagar: se o UPDATE falhar, a linha fica 'recebido'
    // com o trabalho já terminado, e SEM o throw ninguém saberia — o
    // mecanismo inteiro de dedupe por status depende deste UPDATE ter
    // sucesso ou o chamador saber que não teve.
    const { error } = await supabaseAdmin()
      .from('events')
      .update({ handled_by: null, decision: resultado.reason, status: 'processado' })
      .eq('external_id', evento.externalId)
    if (error) throw new Error(`Falha ao marcar evento como processado: ${error.message}`)
    return false
  }

  const contato =
    contatoExistente ??
    (await garantirContato(
      evento.fromIgId,
      evento.tipo === 'comment' ? evento.fromUsername : null
    ))

  if (!contato.username && config.access_token) {
    await completarUsernameFaltante(contato.id, evento.fromIgId, config.access_token)
  }

  await registrarAutomacaoUsada(contato.id, resultado.automationId)

  const criadas = await enfileirar(resultado.drafts, contato.id)

  // Só marca 'processado' DEPOIS que enfileirar termina: se qualquer coisa
  // acima (registrarAutomacaoUsada, enfileirar) lançar, o catch em
  // processar() pega, o status fica 'recebido', e uma reentrega tenta de
  // novo em vez de achar isto marcado como terminado sem ter enfileirado
  // nada. Pela mesma razão, o erro deste UPDATE precisa propagar — senão
  // o enfileiramento já aconteceu, mas nada registra que terminou, e o
  // mecanismo de dedupe por status perde exatamente a garantia que existe
  // pra dar.
  const { error: erroFinal } = await supabaseAdmin()
    .from('events')
    .update({
      handled_by: resultado.automationId,
      decision: 'enfileirado',
      status: 'processado',
    })
    .eq('external_id', evento.externalId)
  if (erroFinal) throw new Error(`Falha ao marcar evento como processado: ${erroFinal.message}`)

  return criadas > 0
}

function paraAutomacaoRoteador(linha: Record<string, unknown>): AutomationForRouting {
  return {
    id: String(linha.id),
    keywords: (linha.keywords as string[]) ?? [],
    matchType: linha.match_type as AutomationForRouting['matchType'],
    mediaId: (linha.media_id as string | null) ?? null,
    triggerComment: Boolean(linha.trigger_comment),
    triggerStory: Boolean(linha.trigger_story),
    triggerDm: Boolean(linha.trigger_dm),
    publicReplyEnabled: Boolean(linha.public_reply_enabled),
    publicReplyVariations: (linha.public_reply_variations as string[]) ?? [],
    welcomeDm: (linha.welcome_dm as string | null) ?? null,
    quickReplyLabel: (linha.quick_reply_label as string | null) ?? null,
    linkText: (linha.link_text as string | null) ?? null,
    linkButtonLabel: (linha.link_button_label as string | null) ?? null,
    linkUrl: (linha.link_url as string | null) ?? null,
    reminderEnabled: Boolean(linha.reminder_enabled),
    reminderText: (linha.reminder_text as string | null) ?? null,
    reminderDelayMinutes: Number(linha.reminder_delay_minutes ?? 60),
  }
}
