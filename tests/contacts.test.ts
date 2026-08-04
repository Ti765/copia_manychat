import { describe, it, expect } from 'vitest'
import { paraEstadoRoteador, type ContatoRegistro } from '@/lib/contacts'
import { diasParaVencer } from '@/lib/config'

const AGORA = new Date('2026-08-04T12:00:00Z')

function registro(over: Partial<ContatoRegistro> = {}): ContatoRegistro {
  return {
    id: 'ct-1',
    ig_user_id: '99',
    username: 'joao',
    last_reply_at: null,
    last_automation_id: null,
    opted_out: false,
    automation_paused: false,
    ...over,
  }
}

describe('paraEstadoRoteador', () => {
  it('converte o registro do banco no formato que o roteador espera', () => {
    expect(paraEstadoRoteador(registro({ last_automation_id: 'auto-9' }))).toEqual({
      igUserId: '99',
      lastAutomationId: 'auto-9',
      optedOut: false,
      automationPaused: false,
    })
  })

  it('contato inexistente vira null, nao objeto vazio', () => {
    expect(paraEstadoRoteador(null)).toBeNull()
  })

  it('preserva as travas de pausa e opt-out', () => {
    const estado = paraEstadoRoteador(
      registro({ opted_out: true, automation_paused: true })
    )
    expect(estado).toMatchObject({ optedOut: true, automationPaused: true })
  })
})

describe('diasParaVencer', () => {
  it('calcula os dias restantes arredondando para baixo', () => {
    expect(diasParaVencer('2026-08-14T12:00:00Z', AGORA)).toBe(10)
  })

  it('devolve numero negativo para token ja vencido', () => {
    expect(diasParaVencer('2026-08-01T12:00:00Z', AGORA)).toBeLessThan(0)
  })

  it('devolve null quando nao existe data (Instagram nunca conectado)', () => {
    expect(diasParaVencer(null, AGORA)).toBeNull()
  })
})
