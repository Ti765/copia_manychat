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

/**
 * Prefixo do payload dos botões de automação.
 *
 * O qualificador da Fase 3 usa 'QF:'. Prefixos distintos são o que impede
 * um fluxo de roubar o clique do outro quando a pessoa tem botões dos dois
 * na mesma conversa. O id vai embutido para que, com dois botões de
 * automações diferentes na tela, o link enviado seja o da automação certa.
 */
export const PREFIXO_AUTOMACAO = 'AUT:'

export interface MessageInput {
  text: string | null
  quickReplyPayload: string | null
  isStoryReply: boolean
  fromIgId: string
  automations: AutomationForRouting[]
  contact: ContactState | null
}

export function routeMessage(input: MessageInput): RouteResult {
  // Passo 1: o dono assumiu esta conversa. Nada automático responde.
  if (input.contact?.automationPaused) {
    return { action: 'ignore', reason: 'conversa pausada pelo dono' }
  }

  // Passo 3: a pessoa pediu para parar.
  if (input.contact?.optedOut) {
    return { action: 'ignore', reason: 'contato com opt-out ativo' }
  }

  // Passo 7: toque no botão de uma automação.
  if (input.quickReplyPayload?.startsWith(PREFIXO_AUTOMACAO)) {
    const id = input.quickReplyPayload.slice(PREFIXO_AUTOMACAO.length)
    const automacao = input.automations.find((a) => a.id === id)

    if (!automacao) {
      return { action: 'ignore', reason: 'automacao do botao nao existe mais' }
    }

    return paraResultado(automacao.id, followupDrafts(automacao, input.fromIgId))
  }

  // Qualquer outro payload de botão não é nosso (ex: 'QF:' do qualificador).
  if (input.quickReplyPayload) {
    return { action: 'ignore', reason: 'payload de outro fluxo' }
  }

  if (!input.text?.trim()) {
    return { action: 'ignore', reason: 'mensagem sem texto' }
  }

  // Passo 8: palavra-chave de automação com o gatilho correspondente ligado.
  const elegiveis = input.automations.filter((a) =>
    input.isStoryReply ? a.triggerStory : a.triggerDm
  )

  if (elegiveis.length === 0) {
    return { action: 'ignore', reason: 'nenhuma automacao de mensagem elegivel' }
  }

  const vencedor = escolherMatch(
    input.text,
    elegiveis.map((a) => ({ id: a.id, keywords: a.keywords, matchType: a.matchType }))
  )

  if (!vencedor) {
    return { action: 'ignore', reason: 'palavra-chave nao casou' }
  }

  const automacao = elegiveis.find((a) => a.id === vencedor.id)!

  if (!automacao.welcomeDm) {
    return { action: 'ignore', reason: 'automacao sem DM de boas-vindas' }
  }

  return paraResultado(
    automacao.id,
    primeiroContato(automacao, {
      contactIgId: input.fromIgId,
      commentId: null,
      mediaId: null,
      commentCreatedAt: null,
    })
  )
}

/**
 * Um "enqueue" sem nenhum draft não pode chegar ao chamador: ele marcaria
 * a automação como usada (last_automation_id) sem nada ter sido enviado —
 * a pessoa fica presa numa automação "ativa" que nunca mandou mensagem.
 * Acontece quando a automação está incompleta (sem link, seção anterior).
 */
function paraResultado(automationId: string, drafts: QueueDraft[]): RouteResult {
  if (drafts.length === 0) {
    return { action: 'ignore', reason: 'automacao incompleta, nada a enviar' }
  }
  return { action: 'enqueue', automationId, drafts }
}

/**
 * A sequência que sai depois da pessoa tocar no botão: o link e, com o
 * atraso configurado, o lembrete. Só chega aqui quando o lembrete está
 * ligado — sem lembrete o link já foi na primeira mensagem.
 */
export function followupDrafts(
  a: AutomationForRouting,
  contactIgId: string
): QueueDraft[] {
  // Automação incompleta (sem link cadastrado) não pode virar uma chamada
  // real à Meta com botão de URL vazia — mesma proteção de primeiroContato.
  if (!a.linkUrl) {
    return []
  }

  const base = {
    automationId: a.id,
    contactIgId,
    commentId: null,
    mediaId: null,
    commentCreatedAt: null,
    // Daqui para frente é DM comum: a janela de 24h vale e é conferida
    // no momento do envio, não agora.
    requiresOpenWindow: true,
  } as const

  const drafts: QueueDraft[] = [
    {
      ...base,
      kind: 'link',
      delayMinutes: 0,
      payload: {
        type: 'button',
        text: a.linkText ?? '',
        buttonLabel: a.linkButtonLabel ?? 'Acessar',
        buttonUrl: a.linkUrl,
      },
    },
  ]

  if (a.reminderEnabled && a.reminderText) {
    drafts.push({
      ...base,
      kind: 'reminder',
      delayMinutes: a.reminderDelayMinutes,
      payload: { type: 'text', text: a.reminderText },
    })
  }

  return drafts
}
