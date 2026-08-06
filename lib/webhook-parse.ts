export type EventoRecebido =
  | {
      tipo: 'comment'
      externalId: string
      commentId: string
      commentText: string
      commentCreatedAt: string
      mediaId: string
      fromIgId: string
      fromUsername: string | null
    }
  | {
      tipo: 'message'
      externalId: string
      fromIgId: string
      text: string | null
      quickReplyPayload: string | null
      isStoryReply: boolean
    }

/**
 * Traduz o corpo do webhook da Meta para eventos internos.
 *
 * Tolerante de propósito: campo faltando é descartado em silêncio em vez
 * de estourar. Um evento malformado não pode derrubar o webhook, senão a
 * Meta passa a considerar o endpoint instável e reduz a entrega.
 */
/**
 * O formato exato do timestamp no webhook de comentário não tem exemplo
 * público fechado — a API REST usa ISO 8601, mas a Meta às vezes manda
 * epoch em segundos em outros webhooks. Aceita os dois formatos e SEMPRE
 * valida que produz uma data de verdade antes de usar; qualquer coisa que
 * não vire uma data válida cai no mesmo fallback de hoje (agora).
 */
function paraDataIsoValida(bruto: unknown): string {
  if (typeof bruto === 'number') {
    const data = new Date(bruto * 1000)
    if (!Number.isNaN(data.getTime())) return data.toISOString()
  }

  if (typeof bruto === 'string' && bruto) {
    const data = new Date(bruto)
    if (!Number.isNaN(data.getTime())) return data.toISOString()
  }

  return new Date().toISOString()
}

export function extrairEventos(corpo: unknown, ownerIgId: string): EventoRecebido[] {
  const raiz = corpo as { entry?: unknown[] } | null
  if (!raiz?.entry || !Array.isArray(raiz.entry)) return []

  const eventos: EventoRecebido[] = []

  for (const bruto of raiz.entry) {
    if (!bruto || typeof bruto !== 'object') continue

    const entrada = bruto as {
      changes?: unknown
      messaging?: unknown
    }

    // Array.isArray aqui, e não só `?? []`, porque um campo malformado
    // (objeto, número, null dentro de um item que existe) não pode
    // derrubar o `for` com "is not iterable" — um único evento ruim no
    // lote não pode custar os outros.
    const changes = Array.isArray(entrada.changes) ? entrada.changes : []
    const messaging = Array.isArray(entrada.messaging) ? entrada.messaging : []

    for (const mudancaBruta of changes) {
      if (!mudancaBruta || typeof mudancaBruta !== 'object') continue

      const mudanca = mudancaBruta as {
        field?: string
        value?: {
          id?: string
          text?: string
          timestamp?: string | number
          media?: { id?: string }
          from?: { id?: string; username?: string }
        }
      }

      if (mudanca.field !== 'comments') continue

      const v = mudanca.value
      if (!v?.id || !v.from?.id || !v.media?.id) continue

      eventos.push({
        tipo: 'comment',
        externalId: v.id,
        commentId: v.id,
        commentText: v.text ?? '',
        commentCreatedAt: paraDataIsoValida(v.timestamp),
        mediaId: v.media.id,
        fromIgId: v.from.id,
        fromUsername: v.from.username ?? null,
      })
    }

    for (const mensagemBruta of messaging) {
      if (!mensagemBruta || typeof mensagemBruta !== 'object') continue

      const m = mensagemBruta as {
        sender?: { id?: string }
        message?: {
          mid?: string
          text?: string
          is_echo?: boolean
          quick_reply?: { payload?: string }
          reply_to?: { story?: unknown }
          attachments?: unknown[]
        }
      }

      const remetente = m.sender?.id
      const msg = m.message

      if (!remetente || !msg?.mid) continue

      // Não assinamos message_echoes, então isso não deveria chegar — mas
      // se chegar, tratar como entrada faria a IA responder às próprias
      // falas do dono.
      if (msg.is_echo || remetente === ownerIgId) continue

      eventos.push({
        tipo: 'message',
        externalId: msg.mid,
        fromIgId: remetente,
        text: msg.text ?? null,
        quickReplyPayload: msg.quick_reply?.payload ?? null,
        isStoryReply: Boolean(msg.reply_to?.story),
      })
    }
  }

  return eventos
}
