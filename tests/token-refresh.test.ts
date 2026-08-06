import { describe, it, expect } from 'vitest'
import { podeRenovar, precisaAvisar } from '@/lib/token'

const AGORA = new Date('2026-08-04T12:00:00Z')

describe('podeRenovar — a Meta exige token com mais de 24h de vida', () => {
  it('recusa token gerado ha 2 horas', () => {
    expect(podeRenovar('2026-08-04T10:00:00Z', null, AGORA)).toBe(false)
  })

  it('aceita token gerado ha 3 dias', () => {
    expect(podeRenovar('2026-08-01T12:00:00Z', null, AGORA)).toBe(true)
  })

  it('aceita exatamente 24h e 1 minuto', () => {
    expect(podeRenovar('2026-08-03T11:59:00Z', null, AGORA)).toBe(true)
  })

  it('sem data de refresh, cai para a data de criacao', () => {
    expect(podeRenovar(null, '2026-08-04T11:00:00Z', AGORA)).toBe(false)
    expect(podeRenovar(null, '2026-07-30T11:00:00Z', AGORA)).toBe(true)
  })

  it('sem nenhuma das duas datas, nao arrisca renovar', () => {
    expect(podeRenovar(null, null, AGORA)).toBe(false)
  })
})

describe('precisaAvisar — aviso vermelho no painel', () => {
  it('avisa faltando 8 dias', () => {
    expect(precisaAvisar('2026-08-12T12:00:00Z', null, AGORA)).toBe(true)
  })

  it('nao avisa faltando 30 dias', () => {
    expect(precisaAvisar('2026-09-03T12:00:00Z', null, AGORA)).toBe(false)
  })

  it('avisa quando existe erro registrado, mesmo com prazo folgado', () => {
    expect(precisaAvisar('2026-09-30T12:00:00Z', 'falhou ontem', AGORA)).toBe(true)
  })

  it('avisa quando o Instagram nunca foi conectado', () => {
    expect(precisaAvisar(null, null, AGORA)).toBe(true)
  })

  it('avisa quando o token ja venceu', () => {
    expect(precisaAvisar('2026-08-01T12:00:00Z', null, AGORA)).toBe(true)
  })
})
