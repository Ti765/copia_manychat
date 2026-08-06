import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { proxy } from '@/proxy'

const ORIGINAL_ENV = process.env

afterEach(() => {
  process.env = ORIGINAL_ENV
})

function requisicao(pathname: string, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost:3000${pathname}`, { headers })
}

describe('proxy — PANEL_USER/PANEL_PASSWORD ausentes falha fechado', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, PANEL_USER: '', PANEL_PASSWORD: '' }
  })

  it('nao aceita usuario e senha vazios mesmo com header Basic ":"', () => {
    const header = 'Basic ' + Buffer.from(':').toString('base64')
    const r = proxy(requisicao('/', { authorization: header }))
    expect(r.status).toBe(401)
  })

  it('rota publica continua liberada mesmo sem env configurado', () => {
    const r = proxy(requisicao('/api/webhook'))
    expect(r.status).not.toBe(401)
  })
})

describe('proxy — credencial correta com env configurado', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, PANEL_USER: 'dono', PANEL_PASSWORD: 'senha123' }
  })

  it('libera com a senha certa', () => {
    const header = 'Basic ' + Buffer.from('dono:senha123').toString('base64')
    const r = proxy(requisicao('/', { authorization: header }))
    expect(r.status).not.toBe(401)
  })

  it('bloqueia sem header', () => {
    const r = proxy(requisicao('/'))
    expect(r.status).toBe(401)
  })
})
