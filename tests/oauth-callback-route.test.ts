import { describe, it, expect, vi, beforeEach } from 'vitest'

const cookieStore = new Map<string, string>()

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (nome: string) => (cookieStore.has(nome) ? { value: cookieStore.get(nome) } : undefined),
    set: (nome: string, valor: string) => cookieStore.set(nome, valor),
    delete: (nome: string) => cookieStore.delete(nome),
  })),
}))

vi.mock('@/lib/instagram', () => ({
  trocarCodigoPorTokenCurto: vi.fn(),
  trocarPorTokenLongo: vi.fn(),
  buscarPerfil: vi.fn(),
  assinarWebhooks: vi.fn(),
}))

vi.mock('@/lib/config', () => ({ gravarConfig: vi.fn() }))

import { GET } from '@/app/api/oauth/callback/route'
import { trocarCodigoPorTokenCurto } from '@/lib/instagram'
import { COOKIE_STATE } from '@/lib/oauth'

const ORIGINAL_ENV = process.env

beforeEach(() => {
  cookieStore.clear()
  process.env = {
    ...ORIGINAL_ENV,
    SUPABASE_URL: 'https://exemplo.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'chave',
    IG_APP_ID: 'app-id',
    IG_APP_SECRET: 'app-secret',
    WEBHOOK_VERIFY_TOKEN: 'verify',
    CRON_SECRET: 'segredo',
    PANEL_USER: 'user',
    PANEL_PASSWORD: 'senha',
    APP_URL: 'http://localhost:3000',
  }
  vi.mocked(trocarCodigoPorTokenCurto).mockReset()
})

function requisicao(query: string) {
  return new Request(`http://localhost:3000/api/oauth/callback${query}`)
}

describe('GET /api/oauth/callback — protecao de state', () => {
  it('rejeita quando nao ha cookie de state', async () => {
    const r = await GET(requisicao('?code=abc&state=qualquer'))
    expect(r.status).toBe(307)
    expect(r.headers.get('location')).toContain('/?erro=')
    expect(trocarCodigoPorTokenCurto).not.toHaveBeenCalled()
  })

  it('rejeita quando o state da URL nao bate com o cookie', async () => {
    cookieStore.set(COOKIE_STATE, 'state-correto')
    const r = await GET(requisicao('?code=abc&state=state-forjado'))
    expect(r.status).toBe(307)
    expect(r.headers.get('location')).toContain('/?erro=')
    expect(trocarCodigoPorTokenCurto).not.toHaveBeenCalled()
  })

  it('segue a troca quando o state bate', async () => {
    cookieStore.set(COOKIE_STATE, 'state-correto')
    vi.mocked(trocarCodigoPorTokenCurto).mockRejectedValue(new Error('parar aqui'))
    await GET(requisicao('?code=abc&state=state-correto'))
    expect(trocarCodigoPorTokenCurto).toHaveBeenCalledTimes(1)
  })

  it('consome o cookie mesmo quando o state e valido (uso unico)', async () => {
    cookieStore.set(COOKIE_STATE, 'state-correto')
    vi.mocked(trocarCodigoPorTokenCurto).mockRejectedValue(new Error('parar aqui'))
    await GET(requisicao('?code=abc&state=state-correto'))
    expect(cookieStore.has(COOKIE_STATE)).toBe(false)
  })
})
