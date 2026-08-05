import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { parseEnv } from '@/lib/env'

const completo = {
  SUPABASE_URL: 'https://abc.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'chave-servico',
  IG_APP_ID: '123',
  IG_APP_SECRET: 'segredo',
  WEBHOOK_VERIFY_TOKEN: 'verifica',
  CRON_SECRET: 'cron',
  PANEL_USER: 'dono',
  PANEL_PASSWORD: 'senha',
  APP_URL: 'https://app.vercel.app',
}

describe('parseEnv', () => {
  it('aceita um ambiente completo', () => {
    expect(parseEnv(completo).IG_APP_ID).toBe('123')
  })

  it('falha citando o nome da variável ausente', () => {
    const { IG_APP_SECRET, ...incompleto } = completo
    expect(() => parseEnv(incompleto)).toThrow(/IG_APP_SECRET/)
  })

  it('falha quando a variável existe mas está vazia', () => {
    expect(() => parseEnv({ ...completo, CRON_SECRET: '' })).toThrow(/CRON_SECRET/)
  })

  it('remove a barra final do APP_URL para não gerar URL com barra dupla', () => {
    expect(parseEnv({ ...completo, APP_URL: 'https://app.vercel.app/' }).APP_URL).toBe(
      'https://app.vercel.app'
    )
  })
})

describe('parseEnv — URL de APP_URL e SUPABASE_URL', () => {
  it('aceita http://localhost para desenvolvimento local', () => {
    expect(parseEnv({ ...completo, APP_URL: 'http://localhost:3000' }).APP_URL).toBe(
      'http://localhost:3000'
    )
  })

  it('recusa caminho relativo', () => {
    expect(() => parseEnv({ ...completo, APP_URL: '/' })).toThrow(/APP_URL/)
  })

  it('recusa URL incompleta', () => {
    expect(() => parseEnv({ ...completo, SUPABASE_URL: 'https://' })).toThrow(/SUPABASE_URL/)
  })

  it('recusa protocolo que nao seja http/https', () => {
    expect(() => parseEnv({ ...completo, APP_URL: 'ftp://exemplo.com' })).toThrow(/APP_URL/)
  })
})
