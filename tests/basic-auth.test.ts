import { describe, it, expect } from 'vitest'
import { ehRotaPublica, credencialValida } from '@/lib/basic-auth'

describe('ehRotaPublica — o que a senha NAO pode bloquear', () => {
  it('libera o webhook, senao a Meta nunca entrega evento', () => {
    expect(ehRotaPublica('/api/webhook')).toBe(true)
  })

  it('libera a drenagem, senao o worker nunca roda e nada e enviado', () => {
    expect(ehRotaPublica('/api/queue/drain')).toBe(true)
  })

  it('libera os endpoints de cron', () => {
    expect(ehRotaPublica('/api/cron/refresh-token')).toBe(true)
    expect(ehRotaPublica('/api/cron/manutencao')).toBe(true)
  })

  it('libera as paginas que a Meta exige para publicar o app', () => {
    expect(ehRotaPublica('/privacidade')).toBe(true)
    expect(ehRotaPublica('/exclusao-de-dados')).toBe(true)
  })

  it('libera o callback do OAuth, que o Instagram abre sem senha', () => {
    expect(ehRotaPublica('/api/oauth/callback')).toBe(true)
  })

  it('protege o painel', () => {
    expect(ehRotaPublica('/')).toBe(false)
    expect(ehRotaPublica('/automacoes')).toBe(false)
    expect(ehRotaPublica('/eventos')).toBe(false)
  })

  it('nao libera rota que so comeca parecido', () => {
    expect(ehRotaPublica('/privacidade-falsa')).toBe(false)
    expect(ehRotaPublica('/api/webhook-falso')).toBe(false)
  })
})

describe('credencialValida', () => {
  const header = 'Basic ' + Buffer.from('dono:senha123').toString('base64')

  it('aceita a credencial correta', () => {
    expect(credencialValida(header, 'dono', 'senha123')).toBe(true)
  })

  it('recusa senha errada', () => {
    expect(credencialValida(header, 'dono', 'outra')).toBe(false)
  })

  it('recusa usuario errado', () => {
    expect(credencialValida(header, 'outro', 'senha123')).toBe(false)
  })

  it('recusa header ausente', () => {
    expect(credencialValida(null, 'dono', 'senha123')).toBe(false)
  })

  it('recusa header sem o prefixo Basic', () => {
    expect(credencialValida('Bearer abc', 'dono', 'senha123')).toBe(false)
  })

  it('recusa base64 invalido sem estourar', () => {
    expect(() => credencialValida('Basic !!!!', 'dono', 'senha123')).not.toThrow()
    expect(credencialValida('Basic !!!!', 'dono', 'senha123')).toBe(false)
  })

  it('aceita senha que contem dois pontos', () => {
    const comDoisPontos = 'Basic ' + Buffer.from('dono:a:b:c').toString('base64')
    expect(credencialValida(comDoisPontos, 'dono', 'a:b:c')).toBe(true)
  })
})
