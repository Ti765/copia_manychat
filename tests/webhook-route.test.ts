import { describe, it, expect, vi, beforeEach } from 'vitest'
import { assinar } from '@/lib/signature'

const estado = vi.hoisted(() => ({
  eventos: new Map<string, Record<string, unknown>>(),
  automacoes: [] as Record<string, unknown>[],
  erroAutomacoes: null as { message: string } | null,
}))

vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: () => ({
    from: (tabela: string) => {
      if (tabela === 'automations') {
        return {
          select: () => ({
            eq: () => ({
              order: async () => ({ data: estado.automacoes, error: estado.erroAutomacoes }),
            }),
          }),
        }
      }
      if (tabela === 'events') {
        return {
          insert: async (linha: Record<string, unknown>) => {
            const id = linha.external_id as string
            if (estado.eventos.has(id)) {
              return { error: { code: '23505', message: 'duplicate key value violates unique constraint' } }
            }
            estado.eventos.set(id, { ...linha, status: 'recebido' })
            return { error: null }
          },
          select: () => ({
            eq: (_c: string, id: string) => ({
              eq: (_c2: string, status: string) => ({
                maybeSingle: async () => {
                  const atual = estado.eventos.get(id)
                  return { data: atual?.status === status ? { id } : null, error: null }
                },
              }),
            }),
          }),
          update: (campos: Record<string, unknown>) => ({
            eq: async (_c: string, id: string) => {
              const atual = estado.eventos.get(id)
              if (atual) estado.eventos.set(id, { ...atual, ...campos })
              return { error: null }
            },
          }),
        }
      }
      throw new Error(`tabela nao mockada neste teste: ${tabela}`)
    },
  }),
}))

vi.mock('@/lib/config', () => ({
  lerConfig: vi.fn(async () => ({ ig_user_id: 'dono-1', access_token: 'token-fixo' })),
}))

vi.mock('@/lib/contacts', () => ({
  buscarContato: vi.fn(async () => null),
  garantirContato: vi.fn(async (igUserId: string) => ({ id: `ct-${igUserId}`, username: null })),
  paraEstadoRoteador: vi.fn(() => null),
  registrarAutomacaoUsada: vi.fn(async () => {}),
  registrarRespostaDaPessoa: vi.fn(async () => {}),
  completarUsernameFaltante: vi.fn(async () => {}),
}))

const decisaoMock = vi.hoisted(() => ({
  proxima: { action: 'ignore', reason: 'sem-match' } as
    | { action: 'ignore'; reason: string }
    | { action: 'enqueue'; automationId: string; drafts: unknown[] },
}))

vi.mock('@/lib/router', () => ({
  routeComment: vi.fn(() => decisaoMock.proxima),
  routeMessage: vi.fn(() => decisaoMock.proxima),
}))

vi.mock('@/lib/queue', () => ({
  enfileirar: vi.fn(async (drafts: unknown[]) => drafts.length),
}))

vi.mock('@/lib/webhook-parse', () => ({
  extrairEventos: vi.fn(),
}))

vi.mock('next/server', async (importarReal) => {
  const real = await importarReal<typeof import('next/server')>()
  return { ...real, after: vi.fn((fn: () => unknown) => fn()) }
})

import { extrairEventos } from '@/lib/webhook-parse'
import { enfileirar } from '@/lib/queue'
import { GET, POST } from '@/app/api/webhook/route'

const ORIGINAL_ENV = process.env
const SECRET = 'segredo-do-app'

beforeEach(() => {
  estado.eventos.clear()
  estado.automacoes = []
  estado.erroAutomacoes = null
  decisaoMock.proxima = { action: 'ignore', reason: 'sem-match' }
  vi.mocked(extrairEventos).mockReset()
  vi.mocked(enfileirar).mockClear()
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
  process.env = {
    ...ORIGINAL_ENV,
    SUPABASE_URL: 'https://exemplo.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'chave',
    IG_APP_ID: 'app-id',
    IG_APP_SECRET: SECRET,
    WEBHOOK_VERIFY_TOKEN: 'verify',
    CRON_SECRET: 'segredo-cron',
    PANEL_USER: 'user',
    PANEL_PASSWORD: 'senha',
    APP_URL: 'http://localhost:3000',
  }
})

function evento(externalId: string) {
  return {
    externalId,
    tipo: 'comment' as const,
    fromIgId: 'visitante-1',
    fromUsername: 'visitante',
    commentId: externalId,
    commentText: 'quero',
    commentCreatedAt: new Date().toISOString(),
    mediaId: 'media-1',
  }
}

function requisicao(corpo: string, assinaturaValida = true) {
  const assinatura = assinaturaValida ? assinar(corpo, SECRET) : 'sha256=invalido'
  return new Request('http://localhost:3000/api/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': assinatura },
    body: corpo,
  })
}

describe('GET /api/webhook — handshake', () => {
  it('devolve o challenge com o token certo', async () => {
    const r = await GET(
      new Request('http://localhost:3000/api/webhook?hub.mode=subscribe&hub.verify_token=verify&hub.challenge=abc123')
    )
    expect(r.status).toBe(200)
    expect(await r.text()).toBe('abc123')
  })

  it('rejeita com token errado', async () => {
    const r = await GET(
      new Request('http://localhost:3000/api/webhook?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=abc123')
    )
    expect(r.status).toBe(403)
  })
})

describe('POST /api/webhook — assinatura', () => {
  it('rejeita assinatura invalida com 401, sem tocar no banco', async () => {
    const r = await POST(requisicao('{"entry":[]}', false))
    expect(r.status).toBe(401)
    expect(estado.eventos.size).toBe(0)
  })
})

describe('POST /api/webhook — JSON malformado nao vira 500', () => {
  it('corpo que nao e JSON valido responde 200, nunca reentregavel em loop', async () => {
    const r = await POST(requisicao('isto nao e json'))
    expect(r.status).toBe(200)
    expect(extrairEventos).not.toHaveBeenCalled()
  })
})

describe('POST /api/webhook — falha de infraestrutura vira 500', () => {
  it('erro ao buscar automacoes responde 500 e nao grava evento', async () => {
    vi.mocked(extrairEventos).mockReturnValue([evento('ev-1')])
    estado.erroAutomacoes = { message: 'conexao perdida' }

    const r = await POST(requisicao('{"entry":[{}]}'))
    expect(r.status).toBe(500)
    expect(estado.eventos.size).toBe(0)
  })

  it('evento que estoura ao tratar fica com status recebido, resposta 500', async () => {
    vi.mocked(extrairEventos).mockReturnValue([evento('ev-2')])
    decisaoMock.proxima = { action: 'enqueue', automationId: 'auto-1', drafts: [{}] }
    vi.mocked(enfileirar).mockRejectedValueOnce(new Error('banco fora do ar'))

    const r = await POST(requisicao('{"entry":[{}]}'))
    expect(r.status).toBe(500)
    expect(estado.eventos.get('ev-2')).toMatchObject({ status: 'recebido' })
  })

  it('um evento falhando nao impede o outro do mesmo lote de ser processado', async () => {
    vi.mocked(extrairEventos).mockReturnValue([evento('ev-3'), evento('ev-4')])
    decisaoMock.proxima = { action: 'enqueue', automationId: 'auto-1', drafts: [{}] }
    vi.mocked(enfileirar)
      .mockRejectedValueOnce(new Error('banco fora do ar'))
      .mockResolvedValueOnce(1)

    const r = await POST(requisicao('{"entry":[{}]}'))
    expect(r.status).toBe(500)
    expect(estado.eventos.get('ev-3')).toMatchObject({ status: 'recebido' })
    expect(estado.eventos.get('ev-4')).toMatchObject({ status: 'processado' })
  })

  it('reentrega de um evento que ficou "recebido" processa de novo, nao e descartada como duplicata', async () => {
    estado.eventos.set('ev-retry', { external_id: 'ev-retry', status: 'recebido' })
    vi.mocked(extrairEventos).mockReturnValue([evento('ev-retry')])
    decisaoMock.proxima = { action: 'enqueue', automationId: 'auto-1', drafts: [{}] }

    const r = await POST(requisicao('{"entry":[{}]}'))
    expect(r.status).toBe(200)
    expect(enfileirar).toHaveBeenCalledTimes(1)
    expect(estado.eventos.get('ev-retry')).toMatchObject({ status: 'processado' })
  })
})

describe('POST /api/webhook — caminho feliz', () => {
  it('evento novo enfileirado responde 200 e dispara a drenagem', async () => {
    vi.mocked(extrairEventos).mockReturnValue([evento('ev-5')])
    decisaoMock.proxima = { action: 'enqueue', automationId: 'auto-1', drafts: [{}, {}] }

    const r = await POST(requisicao('{"entry":[{}]}'))
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ recebido: true })
    expect(estado.eventos.get('ev-5')).toMatchObject({ external_id: 'ev-5', status: 'processado' })
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/queue/drain'),
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('evento ja processado (duplicata de verdade) e ignorado silenciosamente, responde 200', async () => {
    estado.eventos.set('ev-6', { external_id: 'ev-6', status: 'processado' })
    vi.mocked(extrairEventos).mockReturnValue([evento('ev-6')])

    const r = await POST(requisicao('{"entry":[{}]}'))
    expect(r.status).toBe(200)
    expect(enfileirar).not.toHaveBeenCalled()
  })

  it('evento ignorado pelo roteador marca status processado, nao chama enfileirar nem dispara drenagem', async () => {
    vi.mocked(extrairEventos).mockReturnValue([evento('ev-7')])
    decisaoMock.proxima = { action: 'ignore', reason: 'sem-match' }

    const r = await POST(requisicao('{"entry":[{}]}'))
    expect(r.status).toBe(200)
    expect(enfileirar).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(estado.eventos.get('ev-7')).toMatchObject({ status: 'processado' })
  })
})
