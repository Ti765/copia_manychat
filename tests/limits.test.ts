import { describe, it, expect } from 'vitest'
import {
  IG_LIMITS,
  utf8Bytes,
  validarTexto,
  validarTextoTemplate,
  validarTituloBotao,
  truncarTitulo,
} from '@/lib/limits'

describe('utf8Bytes', () => {
  it('conta 1 byte por caractere ASCII', () => {
    expect(utf8Bytes('link')).toBe(4)
  })

  it('conta 2 bytes por caractere acentuado', () => {
    // 'ção' = 3 caracteres: c(1) + ç(2) + ã(2) + o(1)? Não — são c,ç,ã,o?
    // 'ção' tem 3 caracteres: ç(2 bytes) + ã(2 bytes) + o(1 byte) = 5 bytes
    expect(utf8Bytes('ção')).toBe(5)
  })

  it('conta 4 bytes por emoji', () => {
    expect(utf8Bytes('🔥')).toBe(4)
  })
})

describe('validarTexto', () => {
  it('aceita texto dentro do limite', () => {
    expect(validarTexto('Oi! Aqui está o link.')).toBeNull()
  })

  it('recusa texto vazio', () => {
    expect(validarTexto('')).toMatch(/vazi/i)
  })

  it('recusa texto acima de 1000 bytes', () => {
    expect(validarTexto('a'.repeat(1001))).toMatch(/1000 bytes/)
  })

  it('recusa por BYTES, nao por caracteres: 501 acentuadas passam de 1000 bytes', () => {
    const texto = 'ç'.repeat(501) // 501 caracteres, 1002 bytes
    expect(texto.length).toBeLessThan(IG_LIMITS.TEXT_BYTES)
    expect(validarTexto(texto)).toMatch(/1000 bytes/)
  })
})

describe('validarTextoTemplate', () => {
  it('aceita 640 caracteres exatos', () => {
    expect(validarTextoTemplate('a'.repeat(640))).toBeNull()
  })

  it('recusa 641 caracteres', () => {
    expect(validarTextoTemplate('a'.repeat(641))).toMatch(/640 caracteres/)
  })

  it('conta caracteres, nao bytes: 640 acentuadas sao validas', () => {
    expect(validarTextoTemplate('ç'.repeat(640))).toBeNull()
  })
})

describe('validarTituloBotao', () => {
  it('aceita 20 caracteres exatos', () => {
    expect(validarTituloBotao('a'.repeat(20))).toBeNull()
  })

  it('recusa 21 caracteres', () => {
    expect(validarTituloBotao('a'.repeat(21))).toMatch(/20 caracteres/)
  })

  it('recusa titulo vazio', () => {
    expect(validarTituloBotao('   ')).toMatch(/vazi/i)
  })
})

describe('truncarTitulo', () => {
  it('deixa intacto o que cabe', () => {
    expect(truncarTitulo('Quero o link')).toBe('Quero o link')
  })

  it('corta em 20 caracteres', () => {
    expect(truncarTitulo('a'.repeat(30))).toHaveLength(20)
  })
})

describe('truncarTitulo e validarTituloBotao — code point, nao UTF-16', () => {
  it('nao corta um emoji ao meio quando ele cai exatamente no limite', () => {
    const titulo = 'a'.repeat(19) + '🎉'
    expect(truncarTitulo(titulo + 'sobra')).toBe(titulo)
  })

  it('conta emoji como 1 caractere, nao 2', () => {
    const titulo = 'a'.repeat(19) + '🎉'
    expect(validarTituloBotao(titulo)).toBeNull()
  })

  it('recusa quando passa de 20 code points mesmo com emoji', () => {
    const titulo = 'a'.repeat(20) + '🎉'
    expect(validarTituloBotao(titulo)).toMatch(/21 caracteres/)
  })
})
