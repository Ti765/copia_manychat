import { describe, it, expect } from 'vitest'
import { formatSaoPaulo, formatSaoPauloShort } from '@/lib/datetime'

describe('formatSaoPaulo', () => {
  it('converte UTC para o horário de São Paulo', () => {
    // 14:02 UTC = 11:02 em São Paulo (UTC-3)
    expect(formatSaoPaulo('2026-08-04T14:02:00Z')).toBe('04/08/2026 11:02')
  })

  it('volta um dia quando a conversão cruza a meia-noite', () => {
    // 02:30 UTC do dia 4 = 23:30 do dia 3 em São Paulo
    expect(formatSaoPaulo('2026-08-04T02:30:00Z')).toBe('03/08/2026 23:30')
  })

  it('aceita objeto Date além de string', () => {
    expect(formatSaoPaulo(new Date('2026-08-04T14:02:00Z'))).toBe('04/08/2026 11:02')
  })

  it('formato curto mostra só hora e minuto', () => {
    expect(formatSaoPauloShort('2026-08-04T14:02:00Z')).toBe('11:02')
  })
})
