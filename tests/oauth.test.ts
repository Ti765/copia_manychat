import { describe, it, expect } from 'vitest'
import { SCOPES, gerarState, urlDeAutorizacao, redirectUriDe, expiraEm } from '@/lib/oauth'

describe('redirectUriDe', () => {
  it('monta o caminho do callback', () => {
    expect(redirectUriDe('https://app.vercel.app')).toBe(
      'https://app.vercel.app/api/oauth/callback'
    )
  })

  it('remove barra final do appUrl para nao gerar barra dupla', () => {
    expect(redirectUriDe('https://app.vercel.app/')).toBe(
      'https://app.vercel.app/api/oauth/callback'
    )
  })
})

describe('gerarState', () => {
  it('gera strings aleatorias e nao vazias', () => {
    const a = gerarState()
    const b = gerarState()
    expect(a).not.toBe(b)
    expect(a.length).toBeGreaterThan(16)
  })
})

describe('urlDeAutorizacao', () => {
  const url = new URL(
    urlDeAutorizacao('123', 'https://app.vercel.app/api/oauth/callback', 'estado-abc')
  )

  it('aponta para o host do Instagram, nao do Facebook', () => {
    expect(url.host).toBe('www.instagram.com')
    expect(url.pathname).toBe('/oauth/authorize')
  })

  it('usa o ID do app do Instagram como client_id', () => {
    expect(url.searchParams.get('client_id')).toBe('123')
  })

  it('pede exatamente os tres escopos necessarios', () => {
    expect(url.searchParams.get('scope')).toBe(SCOPES.join(','))
    expect(SCOPES).toEqual([
      'instagram_business_basic',
      'instagram_business_manage_messages',
      'instagram_business_manage_comments',
    ])
  })

  it('pede response_type code', () => {
    expect(url.searchParams.get('response_type')).toBe('code')
  })

  it('inclui o state recebido', () => {
    expect(url.searchParams.get('state')).toBe('estado-abc')
  })
})

describe('expiraEm', () => {
  it('soma os segundos informados a partir de agora', () => {
    const agora = new Date('2026-08-04T12:00:00Z')
    // 60 dias em segundos
    expect(expiraEm(5_184_000, agora)).toBe('2026-10-03T12:00:00.000Z')
  })
})
