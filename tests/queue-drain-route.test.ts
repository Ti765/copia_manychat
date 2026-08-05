import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/config', () => ({ lerConfig: vi.fn() }))
vi.mock('@/lib/contacts', () => ({ buscarContato: vi.fn(), registrarEnvioMeu: vi.fn() }))
vi.mock('@/lib/instagram', () => ({ enviarMensagem: vi.fn(), responderComentario: vi.fn() }))
vi.mock('@/lib/queue', async () => {
  const real = await vi.importActual('@/lib/queue')
  return {
    ...real,
    travarLote: vi.fn(async () => []),
    resgatarTravadas: vi.fn(async () => 0),
    dmsNaUltimaHora: vi.fn(async () => 0),
    marcarEnviada: vi.fn(),
    marcarPulada: vi.fn(),
    marcarFalha: vi.fn(),
    reagendarTentativa: vi.fn(),
    reagendarPorTeto: vi.fn(),
    tentarTravarDrenagem: vi.fn(async () => true),
    destravarDrenagem: vi.fn(async () => {}),
  }
})

import { lerConfig, type ConfigApp } from '@/lib/config'
import { POST } from '@/app/api/queue/drain/route'

const ORIGINAL_ENV = process.env

beforeEach(() => {
  process.env = {
    ...ORIGINAL_ENV,
    SUPABASE_URL: 'https://exemplo.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'chave',
    IG_APP_ID: 'app-id',
    IG_APP_SECRET: 'app-secret',
    WEBHOOK_VERIFY_TOKEN: 'verify',
    CRON_SECRET: 'segredo-de-teste',
    PANEL_USER: 'user',
    PANEL_PASSWORD: 'senha',
    APP_URL: 'http://localhost:3000',
  }
  vi.mocked(lerConfig).mockReset()
})

function requisicao(headers: Record<string, string> = {}) {
  return new Request('http://localhost/api/queue/drain', { method: 'POST', headers })
}

describe('POST /api/queue/drain', () => {
  it('rejeita sem o header de autorizacao', async () => {
    const r = await POST(requisicao())
    expect(r.status).toBe(401)
  })

  it('rejeita com CRON_SECRET errado', async () => {
    const r = await POST(requisicao({ authorization: 'Bearer errado' }))
    expect(r.status).toBe(401)
  })

  it('sai limpo (200) quando o Instagram nao esta conectado', async () => {
    vi.mocked(lerConfig).mockResolvedValue({
      access_token: null,
      ig_user_id: null,
    } as ConfigApp)
    const r = await POST(requisicao({ authorization: 'Bearer segredo-de-teste' }))
    expect(r.status).toBe(200)
    const corpo = await r.json()
    expect(corpo).toMatchObject({ pulado: expect.any(String) })
  })
})
