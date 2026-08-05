import { describe, it, expect } from 'vitest'
import { assinar, compararConstante, verificarAssinatura } from '@/lib/signature'

const SEGREDO = 'segredo-do-app'
const CORPO = '{"object":"instagram","entry":[{"id":"123"}]}'

describe('verificarAssinatura', () => {
  it('aceita a assinatura correta', () => {
    expect(verificarAssinatura(CORPO, assinar(CORPO, SEGREDO), SEGREDO)).toBe(true)
  })

  it('recusa quando o corpo foi alterado', () => {
    const assinatura = assinar(CORPO, SEGREDO)
    expect(verificarAssinatura(CORPO + ' ', assinatura, SEGREDO)).toBe(false)
  })

  it('recusa quando o segredo esta errado', () => {
    expect(verificarAssinatura(CORPO, assinar(CORPO, 'outro'), SEGREDO)).toBe(false)
  })

  it('recusa header ausente', () => {
    expect(verificarAssinatura(CORPO, null, SEGREDO)).toBe(false)
  })

  it('recusa header sem o prefixo sha256=', () => {
    const semPrefixo = assinar(CORPO, SEGREDO).replace('sha256=', '')
    expect(verificarAssinatura(CORPO, semPrefixo, SEGREDO)).toBe(false)
  })

  it('recusa header com prefixo mas hex vazio', () => {
    expect(verificarAssinatura(CORPO, 'sha256=', SEGREDO)).toBe(false)
  })

  it('recusa hex de tamanho diferente sem estourar', () => {
    expect(verificarAssinatura(CORPO, 'sha256=abc', SEGREDO)).toBe(false)
  })

  it('recusa conteudo nao hexadecimal sem estourar', () => {
    const invalido = 'sha256=' + 'z'.repeat(64)
    expect(() => verificarAssinatura(CORPO, invalido, SEGREDO)).not.toThrow()
    expect(verificarAssinatura(CORPO, invalido, SEGREDO)).toBe(false)
  })

  it('preserva bytes exatos do corpo: acento muda a assinatura', () => {
    const comAcento = '{"texto":"promoção"}'
    const assinatura = assinar(comAcento, SEGREDO)
    expect(verificarAssinatura(comAcento, assinatura, SEGREDO)).toBe(true)
    expect(verificarAssinatura('{"texto":"promocao"}', assinatura, SEGREDO)).toBe(false)
  })

  it('recusa header com outro esquema de hash', () => {
    expect(verificarAssinatura(CORPO, 'sha1=' + 'a'.repeat(40), SEGREDO)).toBe(false)
    expect(verificarAssinatura(CORPO, 'SHA256=' + 'a'.repeat(64), SEGREDO)).toBe(false)
  })
})

describe('compararConstante', () => {
  it('aceita quando os valores batem', () => {
    expect(compararConstante('segredo-123', 'segredo-123')).toBe(true)
  })

  it('recusa quando os valores nao batem', () => {
    expect(compararConstante('segredo-errado', 'segredo-123')).toBe(false)
  })

  it('recusa quando recebido e nulo', () => {
    expect(compararConstante(null, 'segredo-123')).toBe(false)
  })

  it('recusa comprimentos diferentes sem estourar', () => {
    expect(() => compararConstante('curto', 'um-valor-bem-mais-longo')).not.toThrow()
    expect(compararConstante('curto', 'um-valor-bem-mais-longo')).toBe(false)
  })
})
