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

  // Sempre 200 daqui para frente: a Meta reduz a entrega de endpoints que
  // devolvem erro, e um payload estranho não pode ter esse custo.
  try {
    await processar(corpoCru)
  } catch (erro) {
    console.error('[webhook] falha ao processar:', (erro as Error).message)
  }

  return NextResponse.json({ recebido: true })
}

async function processar(corpoCru: string): Promise<void> {
  const config = await lerConfig()
  if (!config.ig_user_id || !config.access_token) return

  const eventos = extrairEventos(JSON.parse(corpoCru), config.ig_user_id)
  if (eventos.length === 0) return

  const { data } = await supabaseAdmin()
    .from('automations')
    .select('*')
    .eq('is_active', true)

  const automacoes = (data ?? []).map(paraAutomacaoRoteador)
  let algoEnfileirado = false

  for (const evento of eventos) {
    // Trava contra reentrega: se o external_id já existe, este evento já
    // foi processado e não pode gerar envio de novo.
    const { error: erroEvento } = await supabaseAdmin().from('events').insert({
      external_id: evento.externalId,
      type: evento.tipo,
      contact_ig_id: evento.fromIgId,
      raw: evento as unknown as Record<string, unknown>,
    })

    if (erroEvento) {
      // 23505 = violação de unicidade: o evento já foi processado, não é
      // erro real. Qualquer outro código (ex: conexão caiu) não pode ser
      // confundido com duplicidade, senão o evento é perdido em silêncio.
      if (erroEvento.code === '23505') continue
      console.error('[webhook] falha ao registrar evento:', erroEvento.message)
      continue
    }

    const enfileirou = await tratarEvento(evento, automacoes, config)
    algoEnfileirado = algoEnfileirado || enfileirou
  }

  // Dispara a drenagem já, para o envio parecer instantâneo. A trava
  // atômica da fila garante que rodar junto com o cron não envia em dobro.
  if (algoEnfileirado) {
    after(async () => {
      await fetch(`${getEnv().APP_URL}/api/queue/drain`, {
        method: 'POST',
        headers: { authorization: `Bearer ${getEnv().CRON_SECRET}` },
      }).catch(() => {})
    })
  }
}

async function tratarEvento(
  evento: EventoRecebido,
  automacoes: AutomationForRouting[],
  config: { ig_user_id: string | null; access_token: string | null }
): Promise<boolean> {
  const contatoExistente = await buscarContato(evento.fromIgId)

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

  await supabaseAdmin()
    .from('events')
    .update({
      handled_by: resultado.action === 'enqueue' ? resultado.automationId : null,
      decision: resultado.action === 'enqueue' ? 'enfileirado' : resultado.reason,
    })
    .eq('external_id', evento.externalId)

  if (resultado.action === 'ignore') return false

  const contato = await garantirContato(
    evento.fromIgId,
    evento.tipo === 'comment' ? evento.fromUsername : null
  )

  // Mensagem da pessoa abre a janela de 24h. Comentário não abre — a Meta
  // trata comentário e conversa como coisas separadas.
  if (evento.tipo === 'message') {
    await registrarRespostaDaPessoa(evento.fromIgId)
  }

  if (!contato.username && config.access_token) {
    await completarUsernameFaltante(contato.id, evento.fromIgId, config.access_token)
  }

  await registrarAutomacaoUsada(contato.id, resultado.automationId)

  const criadas = await enfileirar(resultado.drafts, contato.id)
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
