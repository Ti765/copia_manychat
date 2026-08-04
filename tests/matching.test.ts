import { describe, it, expect } from 'vitest'
import { normalizar, escolherMatch, type CandidatoMatch } from '@/lib/matching'

describe('normalizar', () => {
  it('passa para minusculas', () => {
    expect(normalizar('QUERO')).toBe('quero')
  })

  it('remove acentos', () => {
    expect(normalizar('promoção')).toBe('promocao')
  })

  it('colapsa espacos repetidos e apara as pontas', () => {
    expect(normalizar('  quero   o  link  ')).toBe('quero o link')
  })

  it('remove pontuacao para nao atrapalhar o match exato', () => {
    expect(normalizar('quero!')).toBe('quero')
  })
})

describe('escolherMatch — contains', () => {
  const candidatos: CandidatoMatch[] = [
    { id: 'a', keywords: ['quero'], matchType: 'contains' },
  ]

  it('acha a palavra dentro da frase', () => {
    expect(escolherMatch('oi, eu quero saber mais', candidatos)?.id).toBe('a')
  })

  it('ignora diferenca de maiusculas e acentos', () => {
    const comAcento: CandidatoMatch[] = [
      { id: 'a', keywords: ['promoção'], matchType: 'contains' },
    ]
    expect(escolherMatch('tem PROMOCAO ainda?', comAcento)?.id).toBe('a')
  })

  it('devolve null quando nada casa', () => {
    expect(escolherMatch('bom dia', candidatos)).toBeNull()
  })
})

describe('escolherMatch — exact', () => {
  const candidatos: CandidatoMatch[] = [
    { id: 'a', keywords: ['quero'], matchType: 'exact' },
  ]

  it('casa quando o texto inteiro e a palavra', () => {
    expect(escolherMatch('QUERO', candidatos)?.id).toBe('a')
  })

  it('nao casa quando a palavra esta dentro de uma frase maior', () => {
    expect(escolherMatch('eu quero sim', candidatos)).toBeNull()
  })
})

describe('escolherMatch — any', () => {
  const candidatos: CandidatoMatch[] = [
    { id: 'a', keywords: [], matchType: 'any' },
  ]

  it('casa com qualquer texto', () => {
    expect(escolherMatch('qualquer coisa aqui', candidatos)?.id).toBe('a')
  })

  it('nao casa com texto vazio', () => {
    expect(escolherMatch('   ', candidatos)).toBeNull()
  })
})

describe('escolherMatch — desempate', () => {
  it('exact ganha de contains', () => {
    const candidatos: CandidatoMatch[] = [
      { id: 'contem', keywords: ['quero'], matchType: 'contains' },
      { id: 'exato', keywords: ['quero'], matchType: 'exact' },
    ]
    expect(escolherMatch('quero', candidatos)?.id).toBe('exato')
  })

  it('contains ganha de any', () => {
    const candidatos: CandidatoMatch[] = [
      { id: 'qualquer', keywords: [], matchType: 'any' },
      { id: 'contem', keywords: ['quero'], matchType: 'contains' },
    ]
    expect(escolherMatch('eu quero', candidatos)?.id).toBe('contem')
  })

  it('entre dois contains, a palavra-chave mais longa ganha', () => {
    const candidatos: CandidatoMatch[] = [
      { id: 'curta', keywords: ['quero'], matchType: 'contains' },
      { id: 'longa', keywords: ['quero o link'], matchType: 'contains' },
    ]
    expect(escolherMatch('quero o link por favor', candidatos)?.id).toBe('longa')
  })

  it('devolve qual palavra-chave casou, nao so a automacao', () => {
    const candidatos: CandidatoMatch[] = [
      { id: 'a', keywords: ['promo', 'desconto'], matchType: 'contains' },
    ]
    expect(escolherMatch('tem desconto?', candidatos)?.keyword).toBe('desconto')
  })

  it('ordem dos candidatos nao muda o resultado', () => {
    const base: CandidatoMatch[] = [
      { id: 'curta', keywords: ['quero'], matchType: 'contains' },
      { id: 'longa', keywords: ['quero o link'], matchType: 'contains' },
    ]
    const invertido = [...base].reverse()
    expect(escolherMatch('quero o link', base)?.id).toBe(
      escolherMatch('quero o link', invertido)?.id
    )
  })
})
