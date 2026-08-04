import { supabaseAdmin } from './supabase'
import type { QueueDraft, QueueKind, SendPayload } from './types'

const HORAS_24_MS = 24 * 60 * 60 * 1000
const DIAS_7_MS = 7 * 24 * 60 * 60 * 1000

export const MAX_TENTATIVAS = 3
export const TETO_DMS_POR_HORA = 200

/**
 * Tipos que passam pela API de mensagens e portanto respeitam a janela
 * de 24h. `public_reply` não está aqui porque é comentário, e
 * `private_reply` não está porque tem prazo próprio de 7 dias.
 */
export const TIPOS_DE_MENSAGEM: QueueKind[] = [
  'dm',
  'link',
  'reminder',
  'ai_reply',
  'qualifier_question',
  'qualifier_final',
  'manual',
]

export interface LinhaFila {
  id: string
  contact_id: string | null
  contact_ig_id: string | null
  automation_id: string | null
  kind: QueueKind
  comment_id: string | null
  media_id: string | null
  comment_created_at: string | null
  payload: SendPayload
  attempts: number
  requires_open_window: boolean
}

export function janelaAberta(lastReplyAt: string | null, agora: Date): boolean {
  if (!lastReplyAt) return false
  return agora.getTime() - new Date(lastReplyAt).getTime() <= HORAS_24_MS
}

export function comentarioRespondivel(
  commentCreatedAt: string | null,
  agora: Date
): boolean {
  if (!commentCreatedAt) return false
  return agora.getTime() - new Date(commentCreatedAt).getTime() <= DIAS_7_MS
}

/**
 * Decide se esta linha pode ser enviada AGORA.
 *
 * Três regras diferentes, não uma com exceções:
 * - resposta pública: sem prazo nenhum (é comentário)
 * - resposta privada: 7 dias desde o comentário
 * - qualquer mensagem: 24h desde a última mensagem DA PESSOA
 */
export function podeEnviar(
  linha: LinhaFila,
  contato: { lastReplyAt: string | null } | null,
  agora: Date
): { ok: true } | { ok: false; motivo: string } {
  if (linha.kind === 'public_reply') {
    return { ok: true }
  }

  if (linha.kind === 'private_reply') {
    return comentarioRespondivel(linha.comment_created_at, agora)
      ? { ok: true }
      : {
          ok: false,
          motivo:
            'O comentário tem mais de 7 dias e a Meta não aceita mais resposta privada.',
        }
  }

  if (!contato) {
    return { ok: false, motivo: 'Contato não encontrado para conferir a janela de 24h.' }
  }

  return janelaAberta(contato.lastReplyAt, agora)
    ? { ok: true }
    : {
        ok: false,
        motivo:
          'Passaram-se mais de 24h desde a última mensagem da pessoa. A Meta bloqueia o envio até ela interagir de novo.',
      }
}

/** Espera crescente: 2, 8, 18 minutos. */
export function proximaTentativa(attempts: number): number {
  return 2 * attempts * attempts
}

export async function enfileirar(
  drafts: QueueDraft[],
  contactId: string | null
): Promise<number> {
  if (drafts.length === 0) return 0

  const agora = Date.now()

  const linhas = drafts.map((d) => ({
    contact_id: contactId,
    contact_ig_id: d.contactIgId,
    automation_id: d.automationId,
    kind: d.kind,
    comment_id: d.commentId,
    media_id: d.mediaId,
    comment_created_at: d.commentCreatedAt,
    payload: d.payload,
    requires_open_window: d.requiresOpenWindow,
    scheduled_for:
      d.delayMinutes > 0
        ? new Date(agora + d.delayMinutes * 60_000).toISOString()
        : null,
  }))

  let criadas = 0

  // Inserção linha por linha de propósito. As travas de unicidade precisam
  // agir como FILTRO, não como erro — processar comentários antigos duas
  // vezes tem que simplesmente não inserir nada de novo. Um insert em lote
  // aborta o lote inteiro na primeira duplicata, o que descartaria envios
  // legítimos junto. São no máximo 2 ou 3 linhas por evento, então o custo
  // de fazer uma por uma é irrelevante.
  for (const linha of linhas) {
    const { error } = await supabaseAdmin().from('queue').insert(linha)

    if (!error) {
      criadas++
      continue
    }

    // 23505 = violação de unicidade. É a trava funcionando: esta reação já
    // existe na fila. Qualquer outro código é falha real.
    if (error.code !== '23505') {
      throw new Error(`Falha ao enfileirar: ${error.message}`)
    }
  }

  return criadas
}

export async function travarLote(limite: number): Promise<LinhaFila[]> {
  const { data, error } = await supabaseAdmin().rpc('claim_queue_batch', {
    p_limit: limite,
  })

  if (error) throw new Error(`Falha ao travar lote da fila: ${error.message}`)

  return (data ?? []) as LinhaFila[]
}

export async function marcarEnviada(id: string): Promise<void> {
  const { error } = await supabaseAdmin()
    .from('queue')
    .update({ status: 'sent', sent_at: new Date().toISOString(), error: null })
    .eq('id', id)

  if (error) throw new Error(`Falha ao marcar como enviada: ${error.message}`)
}

export async function marcarPulada(id: string, motivo: string): Promise<void> {
  await supabaseAdmin().from('queue').update({ status: 'skipped', error: motivo }).eq('id', id)
}

export async function marcarFalha(id: string, erro: string): Promise<void> {
  await supabaseAdmin().from('queue').update({ status: 'failed', error: erro }).eq('id', id)
}

export async function reagendarTentativa(
  id: string,
  erro: string,
  attempts: number
): Promise<void> {
  const quando = new Date(Date.now() + proximaTentativa(attempts) * 60_000)

  await supabaseAdmin()
    .from('queue')
    .update({
      status: 'pending',
      claimed_at: null,
      error: erro,
      scheduled_for: quando.toISOString(),
    })
    .eq('id', id)
}

export async function resgatarTravadas(): Promise<number> {
  const { data, error } = await supabaseAdmin().rpc('reclaim_stale_queue')
  if (error) return 0
  return (data as number) ?? 0
}

export async function dmsNaUltimaHora(): Promise<number> {
  const desde = new Date(Date.now() - 60 * 60 * 1000).toISOString()

  const { count } = await supabaseAdmin()
    .from('queue')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'sent')
    .gte('sent_at', desde)
    .in('kind', TIPOS_DE_MENSAGEM)

  return count ?? 0
}
