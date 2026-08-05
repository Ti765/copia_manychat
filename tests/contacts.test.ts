import { describe, it, expect, vi, beforeEach } from 'vitest'

const estado = vi.hoisted(() => ({
  erroBusca: null as { message: string } | null,
  erroUpdate: null as { message: string } | null,
}))

vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: estado.erroBusca }),
        }),
      }),
      update: () => ({
        eq: async () => ({ error: estado.erroUpdate }),
      }),
    }),
  }),
}))

vi.mock('@/lib/instagram', () => ({
  buscarUsername: vi.fn(async () => 'joao'),
}))

beforeEach(() => {
  estado.erroBusca = null
  estado.erroUpdate = null
})

import {
  buscarContato,
  completarUsernameFaltante,
  paraEstadoRoteador,
  registrarAutomacaoUsada,
  registrarEnvioMeu,
  registrarRespostaDaPessoa,
  type ContatoRegistro,
} from '@/lib/contacts'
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

describe('buscarContato — propaga erro de banco', () => {
  it('lanca quando a consulta falha, em vez de devolver null como se nao existisse', async () => {
    estado.erroBusca = { message: 'conexao perdida' }
    await expect(buscarContato('99')).rejects.toThrow(/conexao perdida/)
  })
})

describe('completarUsernameFaltante — melhor esforco de verdade', () => {
  it('nao lanca quando o update falha, so loga', async () => {
    estado.erroUpdate = { message: 'timeout' }
    await expect(completarUsernameFaltante('ct-1', '99', 'tok')).resolves.toBeUndefined()
  })
})

describe('registros de interacao — propagam erro de banco', () => {
  it('registrarRespostaDaPessoa lanca quando o update falha', async () => {
    estado.erroUpdate = { message: 'timeout' }
    await expect(registrarRespostaDaPessoa('99')).rejects.toThrow(/timeout/)
  })

  it('registrarAutomacaoUsada lanca quando o update falha', async () => {
    estado.erroUpdate = { message: 'timeout' }
    await expect(registrarAutomacaoUsada('ct-1', 'auto-1')).rejects.toThrow(/timeout/)
  })

  it('registrarEnvioMeu lanca quando o update falha', async () => {
    estado.erroUpdate = { message: 'timeout' }
    await expect(registrarEnvioMeu('ct-1')).rejects.toThrow(/timeout/)
  })
})
