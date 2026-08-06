import { describe, it, expect } from 'vitest'
import {
  janelaAberta,
  comentarioRespondivel,
  podeEnviar,
  proximaTentativa,
  type LinhaFila,
} from '@/lib/queue'

const AGORA = new Date('2026-08-04T12:00:00Z')

function linha(over: Partial<LinhaFila> = {}): LinhaFila {
  return {
    id: 'q-1',
    contact_id: 'ct-1',
    contact_ig_id: '99',
    automation_id: 'auto-1',
    kind: 'dm',
    comment_id: null,
    media_id: null,
    comment_created_at: null,
    payload: { type: 'text', text: 'oi' },
    attempts: 1,
    requires_open_window: true,
    ...over,
  }
}

describe('janelaAberta — 24h desde a ultima mensagem DELA', () => {
  it('aberta com 23h59', () => {
    expect(janelaAberta('2026-08-03T12:01:00Z', AGORA)).toBe(true)
  })

  it('fechada com 24h01', () => {
    expect(janelaAberta('2026-08-03T11:59:00Z', AGORA)).toBe(false)
  })

  it('fechada quando a pessoa nunca respondeu', () => {
    expect(janelaAberta(null, AGORA)).toBe(false)
  })

  it('exatamente 24h ainda conta como aberta', () => {
    expect(janelaAberta('2026-08-03T12:00:00Z', AGORA)).toBe(true)
  })
})

describe('comentarioRespondivel — 7 dias desde o comentario', () => {
  it('respondivel com 6 dias', () => {
    expect(comentarioRespondivel('2026-07-29T12:00:00Z', AGORA)).toBe(true)
  })

  it('nao respondivel com 8 dias', () => {
    expect(comentarioRespondivel('2026-07-27T12:00:00Z', AGORA)).toBe(false)
  })

  it('sem data do comentario, nao arrisca', () => {
    expect(comentarioRespondivel(null, AGORA)).toBe(false)
  })
})

describe('podeEnviar — resposta publica nunca passa pela janela', () => {
  it('resposta publica sai mesmo sem o contato ter respondido nunca', () => {
    const r = podeEnviar(
      linha({ kind: 'public_reply', requires_open_window: false, comment_id: 'c-1' }),
      null,
      AGORA
    )
    expect(r.ok).toBe(true)
  })
})

describe('podeEnviar — resposta privada usa o prazo de 7 dias, nao o de 24h', () => {
  it('sai com comentario de 3 dias mesmo sem a pessoa ter respondido nada', () => {
    const r = podeEnviar(
      linha({
        kind: 'private_reply',
        requires_open_window: false,
        comment_id: 'c-1',
        comment_created_at: '2026-08-01T12:00:00Z',
      }),
      { lastReplyAt: null },
      AGORA
    )
    expect(r.ok).toBe(true)
  })

  it('e pulada quando o comentario passou de 7 dias', () => {
    const r = podeEnviar(
      linha({
        kind: 'private_reply',
        requires_open_window: false,
        comment_id: 'c-1',
        comment_created_at: '2026-07-20T12:00:00Z',
      }),
      { lastReplyAt: null },
      AGORA
    )
    expect(r).toMatchObject({ ok: false, motivo: expect.stringMatching(/7 dias/) })
  })
})

describe('podeEnviar — mensagens comuns respeitam a janela de 24h', () => {
  it('sai dentro da janela', () => {
    const r = podeEnviar(linha({ kind: 'reminder' }), { lastReplyAt: '2026-08-04T06:00:00Z' }, AGORA)
    expect(r.ok).toBe(true)
  })

  it('e pulada fora da janela, com motivo em portugues', () => {
    const r = podeEnviar(linha({ kind: 'reminder' }), { lastReplyAt: '2026-08-01T06:00:00Z' }, AGORA)
    expect(r).toMatchObject({ ok: false, motivo: expect.stringMatching(/24h|24 h/) })
  })

  it('e pulada quando nao existe contato para conferir a janela', () => {
    const r = podeEnviar(linha({ kind: 'link' }), null, AGORA)
    expect(r.ok).toBe(false)
  })
})

describe('proximaTentativa — espera crescente', () => {
  it('cresce a cada tentativa', () => {
    expect(proximaTentativa(1)).toBeLessThan(proximaTentativa(2))
    expect(proximaTentativa(2)).toBeLessThan(proximaTentativa(3))
  })

  it('a primeira espera e curta o suficiente para o proximo cron pegar', () => {
    expect(proximaTentativa(1)).toBeLessThanOrEqual(5)
  })
})
