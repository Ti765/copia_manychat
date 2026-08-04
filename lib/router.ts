import { escolherMatch, type CandidatoMatch } from './matching'
import type {
  AutomationForRouting,
  ContactState,
  QueueDraft,
  RouteResult,
} from './types'

export interface CommentInput {
  commentId: string
  commentText: string
  commentCreatedAt: string
  mediaId: string
  fromIgId: string
  ownerIgId: string
  automations: AutomationForRouting[]
  contact: ContactState | null
  /** Injetável para o teste ser determinístico. Devolve índice em [0, n). */
  sorteio?: (n: number) => number
}

const sorteioPadrao = (n: number) => Math.floor(Math.random() * n)

export function routeComment(input: CommentInput): RouteResult {
  // Sem isso, a resposta pública do robô vira um comentário novo e o app
  // reage a si mesmo indefinidamente.
  if (input.fromIgId === input.ownerIgId) {
    return { action: 'ignore', reason: 'comentario da propria conta' }
  }

  const elegiveis = input.automations.filter(
    (a) => a.triggerComment && (a.mediaId === null || a.mediaId === input.mediaId)
  )

  if (elegiveis.length === 0) {
    return { action: 'ignore', reason: 'nenhuma automacao de comentario elegivel' }
  }

  const candidatos: CandidatoMatch[] = elegiveis.map((a) => ({
    id: a.id,
    keywords: a.keywords,
    matchType: a.matchType,
  }))

  const vencedor = escolherMatch(input.commentText, candidatos)
  if (!vencedor) {
    return { action: 'ignore', reason: 'palavra-chave nao casou' }
  }

  const automacao = elegiveis.find((a) => a.id === vencedor.id)!
  const drafts: QueueDraft[] = []

  if (automacao.publicReplyEnabled && automacao.publicReplyVariations.length > 0) {
    const escolher = input.sorteio ?? sorteioPadrao
    const indice = escolher(automacao.publicReplyVariations.length)
    const texto = automacao.publicReplyVariations[indice]

    drafts.push({
      kind: 'public_reply',
      automationId: automacao.id,
      contactIgId: input.fromIgId,
      commentId: input.commentId,
      mediaId: input.mediaId,
      commentCreatedAt: input.commentCreatedAt,
      payload: { type: 'public_reply', text: texto },
      delayMinutes: 0,
      // Comentário não passa pela API de mensagens: não existe janela de 24h.
      requiresOpenWindow: false,
    })
  }

  const bloqueado = input.contact?.optedOut || input.contact?.automationPaused

  if (automacao.welcomeDm && !bloqueado) {
    drafts.push(
      ...primeiroContato(automacao, {
        contactIgId: input.fromIgId,
        commentId: input.commentId,
        mediaId: input.mediaId,
        commentCreatedAt: input.commentCreatedAt,
      })
    )
  }

  if (drafts.length === 0) {
    return { action: 'ignore', reason: 'nada a enviar para esta automacao' }
  }

  return { action: 'enqueue', automationId: automacao.id, drafts }
}

export interface AlvoPrimeiroContato {
  contactIgId: string | null
  commentId: string | null
  mediaId: string | null
  commentCreatedAt: string | null
}

/**
 * A primeira mensagem da automação.
 *
 * Sem lembrete: o link vai junto, num botão. Um toque e acabou.
 * Com lembrete: vai um botão de resposta rápida, porque só a resposta da
 * pessoa abre a janela de 24h — e sem essa janela aberta a Meta não
 * entrega o lembrete depois.
 */
export function primeiroContato(
  a: AutomationForRouting,
  alvo: AlvoPrimeiroContato
): QueueDraft[] {
  const kind = alvo.commentId ? 'private_reply' : 'dm'
  const texto = a.welcomeDm ?? ''

  const base = {
    kind,
    automationId: a.id,
    contactIgId: alvo.contactIgId,
    commentId: alvo.commentId,
    mediaId: alvo.mediaId,
    commentCreatedAt: alvo.commentCreatedAt,
    delayMinutes: 0,
    // Resposta privada não tem conceito de janela de 24h — tem prazo
    // próprio (7 dias do comentário, checado na fila). DM de primeiro
    // contato não precisa checar porque responde a uma mensagem que a
    // pessoa acabou de mandar, então a janela está necessariamente aberta.
    requiresOpenWindow: false,
  } as const

  if (a.reminderEnabled) {
    return [
      {
        ...base,
        payload: {
          type: 'quick_replies',
          text: texto,
          replies: [
            { title: a.quickReplyLabel ?? 'Quero o link', payload: `AUT:${a.id}` },
          ],
        },
      },
    ]
  }

  // Sem lembrete, o link vai já nesta mensagem — mas só se ele existir.
  // Automação mal configurada (sem lembrete e sem link) não pode virar
  // uma chamada real à Meta com botão de URL vazia: isso manda uma
  // mensagem quebrada para uma pessoa de verdade. Trata como automação
  // incompleta e não enfileira nada.
  if (!a.linkUrl) {
    return []
  }

  return [
    {
      ...base,
      payload: {
        type: 'button',
        text: texto,
        buttonLabel: a.linkButtonLabel ?? 'Acessar',
        buttonUrl: a.linkUrl,
      },
    },
  ]
}
