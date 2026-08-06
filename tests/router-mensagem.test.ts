import { describe, it, expect } from 'vitest'
import { routeMessage } from '@/lib/router'
import type { AutomationForRouting, ContactState } from '@/lib/types'

function automacao(over: Partial<AutomationForRouting> = {}): AutomationForRouting {
  return {
    id: 'auto-1',
    keywords: ['quero'],
    matchType: 'contains',
    mediaId: null,
    triggerComment: false,
    triggerStory: false,
    triggerDm: true,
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

function pessoa(over: Partial<ContactState> = {}): ContactState {
  return {
    igUserId: 'visitante-1',
    lastAutomationId: null,
    optedOut: false,
    automationPaused: false,
    ...over,
  }
}

function entrada(over: Partial<Parameters<typeof routeMessage>[0]> = {}) {
  return {
    text: 'quero',
    quickReplyPayload: null,
    isStoryReply: false,
    fromIgId: 'visitante-1',
    automations: [automacao()],
    contact: null as ContactState | null,
    ...over,
  }
}

describe('routeMessage — passo 1 e 3: pausa e opt-out vencem tudo', () => {
  it('contato com automação pausada não recebe nada', () => {
    const r = routeMessage(entrada({ contact: pessoa({ automationPaused: true }) }))
    expect(r).toMatchObject({ action: 'ignore', reason: expect.stringMatching(/pausad/i) })
  })

  it('contato com opt-out não recebe nada', () => {
    const r = routeMessage(entrada({ contact: pessoa({ optedOut: true }) }))
    expect(r).toMatchObject({ action: 'ignore', reason: expect.stringMatching(/opt-out|saida|saída/i) })
  })
})

describe('routeMessage — passo 7: botão AUT: abre a sequência', () => {
  it('toque no botão enfileira link e lembrete daquela automação', () => {
    const r = routeMessage(
      entrada({
        text: null,
        quickReplyPayload: 'AUT:auto-1',
        automations: [
          automacao({ reminderEnabled: true, reminderText: 'Ainda dá tempo!' }),
        ],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    expect(r.drafts.map((d) => d.kind)).toEqual(['link', 'reminder'])
  })

  it('o link vai como botão e exige janela aberta', () => {
    const r = routeMessage(
      entrada({
        text: null,
        quickReplyPayload: 'AUT:auto-1',
        automations: [automacao({ reminderEnabled: true, reminderText: 'Volta aqui!' })],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    const link = r.drafts[0]
    expect(link.payload).toEqual({
      type: 'button',
      text: 'Aqui está 👇',
      buttonLabel: 'Acessar',
      buttonUrl: 'https://exemplo.com',
    })
    expect(link.requiresOpenWindow).toBe(true)
  })

  it('o lembrete sai com o atraso configurado', () => {
    const r = routeMessage(
      entrada({
        text: null,
        quickReplyPayload: 'AUT:auto-1',
        automations: [
          automacao({
            reminderEnabled: true,
            reminderText: 'Volta aqui!',
            reminderDelayMinutes: 180,
          }),
        ],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    expect(r.drafts[1]).toMatchObject({
      kind: 'reminder',
      delayMinutes: 180,
      payload: { type: 'text', text: 'Volta aqui!' },
    })
  })

  it('payload de automação inexistente é ignorado sem estourar', () => {
    const r = routeMessage(
      entrada({ text: null, quickReplyPayload: 'AUT:fantasma' })
    )
    expect(r.action).toBe('ignore')
  })

  it('payload do qualificador (QF:) nunca é tratado como automação', () => {
    const r = routeMessage(entrada({ text: null, quickReplyPayload: 'QF:algo' }))
    expect(r.action).toBe('ignore')
  })
})

describe('routeMessage — passo 8: palavra-chave em DM e story', () => {
  it('DM com palavra-chave dispara a automação de DM', () => {
    const r = routeMessage(entrada())
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    expect(r.drafts.map((d) => d.kind)).toEqual(['dm'])
    expect(r.drafts[0].commentId).toBeNull()
  })

  it('automação só de story não dispara em DM comum', () => {
    const r = routeMessage(
      entrada({ automations: [automacao({ triggerDm: false, triggerStory: true })] })
    )
    expect(r.action).toBe('ignore')
  })

  it('resposta de story dispara a automação de story', () => {
    const r = routeMessage(
      entrada({
        isStoryReply: true,
        automations: [automacao({ triggerDm: false, triggerStory: true })],
      })
    )
    expect(r.action).toBe('enqueue')
  })

  it('automação de comentário não dispara em DM', () => {
    const r = routeMessage(
      entrada({
        automations: [automacao({ triggerComment: true, triggerDm: false })],
      })
    )
    expect(r.action).toBe('ignore')
  })

  it('mensagem sem texto e sem payload é ignorada (figurinha, foto)', () => {
    expect(routeMessage(entrada({ text: null })).action).toBe('ignore')
  })

  it('mensagem que não casa nada é ignorada — silêncio é resposta válida', () => {
    expect(routeMessage(entrada({ text: 'bom dia' })).action).toBe('ignore')
  })
})

describe('routeMessage — automação incompleta', () => {
  it('toque no botão de automação sem link não enfileira nada', () => {
    const r = routeMessage(
      entrada({
        text: null,
        quickReplyPayload: 'AUT:auto-1',
        automations: [automacao({ reminderEnabled: true, reminderText: 'Volta aqui!', linkUrl: null })],
      })
    )
    expect(r.action).toBe('ignore')
  })
})

describe('routeMessage — automação nova ganha da conversa antiga', () => {
  it('palavra-chave de automação diferente da última dispara a nova', () => {
    const promo = automacao({ id: 'promo', keywords: ['promo'] })
    const r = routeMessage(
      entrada({
        text: 'promo',
        automations: [promo],
        contact: pessoa({ lastAutomationId: 'auto-antiga' }),
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    expect(r.automationId).toBe('promo')
  })
})
