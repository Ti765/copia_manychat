import { describe, it, expect } from 'vitest'
import { extrairEventos } from '@/lib/webhook-parse'

const DONO = 'owner-1'

/** Monta um payload de webhook de comentário, sobrescrevendo o timestamp. */
function comentario(overrides: { timestamp: string | number }) {
  return {
    entry: [
      {
        id: DONO,
        changes: [
          {
            field: 'comments',
            value: {
              id: 'c-1',
              text: 'quero',
              timestamp: overrides.timestamp,
              media: { id: 'm-1' },
              from: { id: 'visitante-1', username: 'joao' },
            },
          },
        ],
      },
    ],
  }
}

describe('extrairEventos — comentario', () => {
  it('extrai os campos do evento de comentario', () => {
    const corpo = {
      object: 'instagram',
      entry: [
        {
          id: DONO,
          time: 1754308920,
          changes: [
            {
              field: 'comments',
              value: {
                id: 'c-1',
                text: 'quero',
                timestamp: '2026-08-04T12:00:00+0000',
                media: { id: 'm-1' },
                from: { id: 'visitante-1', username: 'joao' },
              },
            },
          ],
        },
      ],
    }

    expect(extrairEventos(corpo, DONO)).toEqual([
      {
        tipo: 'comment',
        externalId: 'c-1',
        commentId: 'c-1',
        commentText: 'quero',
        commentCreatedAt: '2026-08-04T12:00:00.000Z',
        mediaId: 'm-1',
        fromIgId: 'visitante-1',
        fromUsername: 'joao',
      },
    ])
  })

  it('ignora mudanca de campo que nao seja comments', () => {
    const corpo = {
      entry: [{ id: DONO, changes: [{ field: 'mentions', value: { id: 'x' } }] }],
    }
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('descarta comentario sem id', () => {
    const corpo = {
      entry: [
        { id: DONO, changes: [{ field: 'comments', value: { text: 'oi', media: { id: 'm-1' }, from: { id: 'v-1' } } }] },
      ],
    }
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('descarta comentario sem from.id', () => {
    const corpo = {
      entry: [
        { id: DONO, changes: [{ field: 'comments', value: { id: 'c-1', text: 'oi', media: { id: 'm-1' } } }] },
      ],
    }
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('descarta comentario sem media.id', () => {
    const corpo = {
      entry: [
        { id: DONO, changes: [{ field: 'comments', value: { id: 'c-1', text: 'oi', from: { id: 'v-1' } } }] },
      ],
    }
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })
})

describe('extrairEventos — mensagem', () => {
  it('extrai DM comum', () => {
    const corpo = {
      entry: [
        {
          id: DONO,
          messaging: [
            {
              sender: { id: 'visitante-1' },
              recipient: { id: DONO },
              message: { mid: 'mid-1', text: 'quero' },
            },
          ],
        },
      ],
    }

    expect(extrairEventos(corpo, DONO)).toEqual([
      {
        tipo: 'message',
        externalId: 'mid-1',
        fromIgId: 'visitante-1',
        text: 'quero',
        quickReplyPayload: null,
        isStoryReply: false,
      },
    ])
  })

  it('reconhece resposta de story pelo reply_to.story', () => {
    const corpo = {
      entry: [
        {
          id: DONO,
          messaging: [
            {
              sender: { id: 'visitante-1' },
              message: {
                mid: 'mid-2',
                text: 'legal',
                reply_to: { story: { id: 's-1', url: 'https://x' } },
              },
            },
          ],
        },
      ],
    }

    expect(extrairEventos(corpo, DONO)[0]).toMatchObject({ isStoryReply: true })
  })

  it('extrai o payload do botao de resposta rapida', () => {
    const corpo = {
      entry: [
        {
          id: DONO,
          messaging: [
            {
              sender: { id: 'visitante-1' },
              message: {
                mid: 'mid-3',
                text: 'Quero o link',
                quick_reply: { payload: 'AUT:auto-1' },
              },
            },
          ],
        },
      ],
    }

    expect(extrairEventos(corpo, DONO)[0]).toMatchObject({
      quickReplyPayload: 'AUT:auto-1',
    })
  })

  it('descarta mensagem enviada pela propria conta, caso um echo chegue', () => {
    const corpo = {
      entry: [
        {
          id: DONO,
          messaging: [
            {
              sender: { id: DONO },
              recipient: { id: 'visitante-1' },
              message: { mid: 'mid-4', text: 'oi', is_echo: true },
            },
          ],
        },
      ],
    }

    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('descarta por is_echo mesmo vindo de outro remetente que nao o dono', () => {
    const corpo = {
      entry: [{ id: DONO, messaging: [{ sender: { id: 'terceiro' }, message: { mid: 'mid-echo', text: 'oi', is_echo: true } }] }],
    }
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('descarta por remetente ser o dono mesmo sem is_echo', () => {
    const corpo = {
      entry: [{ id: DONO, messaging: [{ sender: { id: DONO }, message: { mid: 'mid-dono', text: 'oi' } }] }],
    }
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('descarta mensagem sem mid, que nao daria como deduplicar', () => {
    const corpo = {
      entry: [
        { id: DONO, messaging: [{ sender: { id: 'v-1' }, message: { text: 'oi' } }] },
      ],
    }
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('mensagem so com anexo vira texto nulo, nao string vazia enganosa', () => {
    const corpo = {
      entry: [
        {
          id: DONO,
          messaging: [
            {
              sender: { id: 'v-1' },
              message: { mid: 'mid-5', attachments: [{ type: 'image' }] },
            },
          ],
        },
      ],
    }
    expect(extrairEventos(corpo, DONO)[0]).toMatchObject({ text: null })
  })
})

describe('extrairEventos — robustez', () => {
  it('corpo vazio nao estoura', () => {
    expect(extrairEventos({}, DONO)).toEqual([])
  })

  it('corpo nulo nao estoura', () => {
    expect(extrairEventos(null, DONO)).toEqual([])
  })

  it('entry sem changes nem messaging nao estoura', () => {
    expect(extrairEventos({ entry: [{ id: DONO }] }, DONO)).toEqual([])
  })

  it('item nulo dentro de entry nao estoura e nao afeta os outros itens', () => {
    const corpo = {
      entry: [null, { id: DONO, messaging: [{ sender: { id: 'v-1' }, message: { mid: 'm-1', text: 'oi' } }] }],
    }
    expect(extrairEventos(corpo, DONO)).toHaveLength(1)
  })

  it('changes que nao e array nao estoura', () => {
    expect(() => extrairEventos({ entry: [{ id: DONO, changes: {} }] }, DONO)).not.toThrow()
    expect(extrairEventos({ entry: [{ id: DONO, changes: {} }] }, DONO)).toEqual([])
  })

  it('messaging que nao e array nao estoura', () => {
    expect(() => extrairEventos({ entry: [{ id: DONO, messaging: 5 }] }, DONO)).not.toThrow()
    expect(extrairEventos({ entry: [{ id: DONO, messaging: 5 }] }, DONO)).toEqual([])
  })

  it('item nulo dentro de messaging nao estoura', () => {
    const corpo = { entry: [{ id: DONO, messaging: [null] }] }
    expect(() => extrairEventos(corpo, DONO)).not.toThrow()
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('item nulo dentro de changes nao estoura', () => {
    const corpo = { entry: [{ id: DONO, changes: [null] }] }
    expect(() => extrairEventos(corpo, DONO)).not.toThrow()
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('varios eventos no mesmo corpo sao todos extraidos', () => {
    const corpo = {
      entry: [
        {
          id: DONO,
          messaging: [
            { sender: { id: 'a' }, message: { mid: 'm-a', text: 'oi' } },
            { sender: { id: 'b' }, message: { mid: 'm-b', text: 'ola' } },
          ],
        },
      ],
    }
    expect(extrairEventos(corpo, DONO)).toHaveLength(2)
  })
})

describe('commentCreatedAt — tolerante a epoch numerico, sempre uma data valida', () => {
  it('converte epoch em segundos para ISO', () => {
    const eventos = extrairEventos(
      comentario({ timestamp: 1712131200 }),
      'dono-1'
    )
    expect(eventos[0]).toMatchObject({ tipo: 'comment' })
    expect(new Date((eventos[0] as { commentCreatedAt: string }).commentCreatedAt).getTime()).toBe(
      1712131200 * 1000
    )
  })

  it('mantem string ISO valida como esta', () => {
    const eventos = extrairEventos(
      comentario({ timestamp: '2026-08-04T12:00:00Z' }),
      'dono-1'
    )
    expect((eventos[0] as { commentCreatedAt: string }).commentCreatedAt).toBe(
      '2026-08-04T12:00:00.000Z'
    )
  })

  it('timestamp invalido cai no fallback (agora) em vez de virar Invalid Date', () => {
    const antes = Date.now()
    const eventos = extrairEventos(comentario({ timestamp: 'nao-e-uma-data' }), 'dono-1')
    const commentCreatedAt = (eventos[0] as { commentCreatedAt: string }).commentCreatedAt
    expect(new Date(commentCreatedAt).getTime()).toBeGreaterThanOrEqual(antes)
    expect(Number.isNaN(new Date(commentCreatedAt).getTime())).toBe(false)
  })
})
