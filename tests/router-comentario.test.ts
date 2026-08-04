import { describe, it, expect } from 'vitest'
import { routeComment } from '@/lib/router'
import type { AutomationForRouting, ContactState } from '@/lib/types'

const DONO = 'owner-1'

function automacao(over: Partial<AutomationForRouting> = {}): AutomationForRouting {
  return {
    id: 'auto-1',
    keywords: ['quero'],
    matchType: 'contains',
    mediaId: null,
    triggerComment: true,
    triggerStory: false,
    triggerDm: false,
    publicReplyEnabled: false,
    publicReplyVariations: [],
    welcomeDm: 'Oi! Te mandei o link.',
    quickReplyLabel: 'Quero o link',
    linkText: 'Aqui está 👇',
    linkButtonLabel: 'Acessar',
    linkUrl: 'https://exemplo.com',
    reminderEnabled: false,
    reminderText: null,
    reminderDelayMinutes: 60,
    ...over,
  }
}

function entrada(over: Partial<Parameters<typeof routeComment>[0]> = {}) {
  return {
    commentId: 'c-1',
    commentText: 'quero',
    commentCreatedAt: '2026-08-04T12:00:00Z',
    mediaId: 'm-1',
    fromIgId: 'visitante-1',
    ownerIgId: DONO,
    automations: [automacao()],
    contact: null as ContactState | null,
    ...over,
  }
}

describe('routeComment — proteções', () => {
  it('ignora comentário da própria conta, senão o robô reage ao próprio emoji em loop', () => {
    const r = routeComment(entrada({ fromIgId: DONO }))
    expect(r.action).toBe('ignore')
    expect(r).toMatchObject({ reason: expect.stringMatching(/propria conta|própria conta/i) })
  })

  it('ignora quando nenhuma automação casa a palavra-chave', () => {
    expect(routeComment(entrada({ commentText: 'bom dia' })).action).toBe('ignore')
  })

  it('ignora automação cujo gatilho de comentário está desligado', () => {
    const r = routeComment(entrada({ automations: [automacao({ triggerComment: false })] }))
    expect(r.action).toBe('ignore')
  })

  it('respeita post específico: automação de outro post não dispara', () => {
    const r = routeComment(entrada({ automations: [automacao({ mediaId: 'outro-post' })] }))
    expect(r.action).toBe('ignore')
  })

  it('automação de post específico dispara no post certo', () => {
    const r = routeComment(entrada({ automations: [automacao({ mediaId: 'm-1' })] }))
    expect(r.action).toBe('enqueue')
  })
})

describe('routeComment — modo só engajamento', () => {
  it('sem DM de boas-vindas, só a resposta pública é enfileirada', () => {
    const r = routeComment(
      entrada({
        automations: [
          automacao({
            welcomeDm: null,
            publicReplyEnabled: true,
            publicReplyVariations: ['🔥'],
          }),
        ],
      })
    )
    expect(r.action).toBe('enqueue')
    if (r.action !== 'enqueue') return
    expect(r.drafts).toHaveLength(1)
    expect(r.drafts[0].kind).toBe('public_reply')
  })

  it('sem DM e sem resposta pública, nada é enfileirado', () => {
    const r = routeComment(
      entrada({ automations: [automacao({ welcomeDm: null, publicReplyEnabled: false })] })
    )
    expect(r.action).toBe('ignore')
  })
})

describe('routeComment — resposta pública', () => {
  it('sorteia entre as variações usando o sorteio injetado', () => {
    const r = routeComment(
      entrada({
        automations: [
          automacao({ publicReplyEnabled: true, publicReplyVariations: ['🔥', '👏', '💙'] }),
        ],
        sorteio: () => 2,
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    const publica = r.drafts.find((d) => d.kind === 'public_reply')
    expect(publica?.payload).toEqual({ type: 'public_reply', text: '💙' })
  })

  it('resposta pública nunca exige janela aberta', () => {
    const r = routeComment(
      entrada({
        automations: [automacao({ publicReplyEnabled: true, publicReplyVariations: ['🔥'] })],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    const publica = r.drafts.find((d) => d.kind === 'public_reply')
    expect(publica?.requiresOpenWindow).toBe(false)
  })
})

describe('routeComment — link direto x lembrete', () => {
  it('sem lembrete, a primeira DM já leva o botão do link', () => {
    const r = routeComment(entrada({ automations: [automacao({ reminderEnabled: false })] }))
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    const dm = r.drafts.find((d) => d.kind === 'private_reply')
    expect(dm?.payload).toEqual({
      type: 'button',
      text: 'Oi! Te mandei o link.',
      buttonLabel: 'Acessar',
      buttonUrl: 'https://exemplo.com',
    })
  })

  it('com lembrete, a primeira DM leva o botão de resposta rápida com prefixo AUT:', () => {
    const r = routeComment(
      entrada({
        automations: [
          automacao({ reminderEnabled: true, reminderText: 'Ainda dá tempo!' }),
        ],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    const dm = r.drafts.find((d) => d.kind === 'private_reply')
    expect(dm?.payload).toEqual({
      type: 'quick_replies',
      text: 'Oi! Te mandei o link.',
      replies: [{ title: 'Quero o link', payload: 'AUT:auto-1' }],
    })
  })

  it('com lembrete, o link NÃO vai na primeira mensagem', () => {
    const r = routeComment(
      entrada({
        automations: [automacao({ reminderEnabled: true, reminderText: 'Ainda dá tempo!' })],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    expect(r.drafts.filter((d) => d.kind === 'link')).toHaveLength(0)
  })

  it('resposta privada carrega comment_id, media_id e a data do comentário', () => {
    const r = routeComment(entrada())
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    const dm = r.drafts.find((d) => d.kind === 'private_reply')
    expect(dm).toMatchObject({
      commentId: 'c-1',
      mediaId: 'm-1',
      commentCreatedAt: '2026-08-04T12:00:00Z',
      contactIgId: 'visitante-1',
      requiresOpenWindow: false,
    })
  })
})

describe('routeComment — desempate entre automações', () => {
  it('a mais específica ganha (exact acima de contains)', () => {
    const r = routeComment(
      entrada({
        commentText: 'quero',
        automations: [
          automacao({ id: 'contem', matchType: 'contains' }),
          automacao({ id: 'exato', matchType: 'exact' }),
        ],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    expect(r.automationId).toBe('exato')
  })
})

describe('routeComment — automação incompleta', () => {
  it('sem lembrete e sem link, nada é enfileirado', () => {
    const r = routeComment(
      entrada({ automations: [automacao({ reminderEnabled: false, linkUrl: null })] })
    )
    expect(r.action).toBe('ignore')
  })
})

describe('routeComment — opt-out e pausa', () => {
  const pessoa = (over: Partial<ContactState>): ContactState => ({
    igUserId: 'visitante-1',
    lastAutomationId: null,
    optedOut: false,
    automationPaused: false,
    ...over,
  })

  it('contato com opt-out não recebe DM, mas a resposta pública continua', () => {
    const r = routeComment(
      entrada({
        contact: pessoa({ optedOut: true }),
        automations: [
          automacao({ publicReplyEnabled: true, publicReplyVariations: ['🔥'] }),
        ],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar a pública')
    expect(r.drafts.map((d) => d.kind)).toEqual(['public_reply'])
  })

  it('contato com automação pausada não recebe DM automática', () => {
    const r = routeComment(
      entrada({
        contact: pessoa({ automationPaused: true }),
        automations: [
          automacao({ publicReplyEnabled: true, publicReplyVariations: ['🔥'] }),
        ],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar a pública')
    expect(r.drafts.map((d) => d.kind)).toEqual(['public_reply'])
  })

  it('opt-out sem resposta pública resulta em ignore', () => {
    const r = routeComment(entrada({ contact: pessoa({ optedOut: true }) }))
    expect(r.action).toBe('ignore')
  })
})
