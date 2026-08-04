import { describe, it, expect } from 'vitest'
import { extrairEventos } from '@/lib/webhook-parse'

const DONO = 'owner-1'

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
        commentCreatedAt: '2026-08-04T12:00:00+0000',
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
