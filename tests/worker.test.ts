import { describe, it, expect, vi } from 'vitest'
import { drenar, type DependenciasWorker } from '@/lib/worker'
import { ErroInstagram } from '@/lib/instagram'
import type { LinhaFila } from '@/lib/queue'

function linha(over: Partial<LinhaFila> = {}): LinhaFila {
  return {
    id: 'q-1',
    contact_id: 'ct-1',
    contact_ig_id: '99',
    automation_id: 'auto-1',
    kind: 'dm',
    comment_id: null,
    media_id: null,
    comment_created_at: null,
    payload: { type: 'text', text: 'oi' },
    attempts: 1,
    requires_open_window: true,
    ...over,
  }
}

function deps(over: Partial<DependenciasWorker> = {}): DependenciasWorker {
  return {
    travarLote: vi.fn(async () => [] as LinhaFila[]),
    podeEnviarLinha: vi.fn(async () => ({ ok: true }) as { ok: true }),
    enviar: vi.fn(async () => {}),
    marcarEnviada: vi.fn(async () => {}),
    marcarPulada: vi.fn(async () => {}),
    marcarFalha: vi.fn(async () => {}),
    reagendarTentativa: vi.fn(async () => {}),
    reagendarPorTeto: vi.fn(async () => {}),
    dmsNaUltimaHora: vi.fn(async () => 0),
    resgatarTravadas: vi.fn(async () => 0),
    esperar: vi.fn(async () => {}),
    agora: () => new Date('2026-08-04T12:00:00Z'),
    ...over,
  }
}

describe('drenar — caminho felizes', () => {
  it('envia e marca como enviada', async () => {
    const d = deps({ travarLote: vi.fn(async () => [linha()]) })
    const r = await drenar(d)
    expect(r.enviadas).toBe(1)
    expect(d.marcarEnviada).toHaveBeenCalledWith('q-1')
  })

  it('resgata linhas travadas antes de travar um lote novo', async () => {
    const ordem: string[] = []
    const d = deps({
      resgatarTravadas: vi.fn(async () => {
        ordem.push('resgatar')
        return 3
      }),
      travarLote: vi.fn(async () => {
        ordem.push('travar')
        return []
      }),
    })
    const r = await drenar(d)
    expect(r.resgatadas).toBe(3)
    expect(ordem).toEqual(['resgatar', 'travar'])
  })

  it('nao espera antes do primeiro envio, so entre envios subsequentes', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha({ id: 'a' }), linha({ id: 'b' })]),
    })
    await drenar(d)
    expect(d.esperar).toHaveBeenCalledTimes(1)
  })

  it('lote de uma linha so nao gera nenhuma espera', async () => {
    const d = deps({ travarLote: vi.fn(async () => [linha()]) })
    await drenar(d)
    expect(d.esperar).not.toHaveBeenCalled()
  })
})

describe('drenar — janela fechada', () => {
  it('pula sem enviar e continua com as proximas', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha({ id: 'a' }), linha({ id: 'b' })]),
      podeEnviarLinha: vi.fn(async (l: LinhaFila) =>
        l.id === 'a' ? { ok: false as const, motivo: 'fora da janela' } : { ok: true as const }
      ),
    })
    const r = await drenar(d)
    expect(r.puladas).toBe(1)
    expect(r.enviadas).toBe(1)
    expect(d.marcarPulada).toHaveBeenCalledWith('a', 'fora da janela')
  })
})

describe('drenar — erros', () => {
  it('erro temporario reagenda em vez de falhar', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha({ attempts: 1 })]),
      enviar: vi.fn(async () => {
        throw new ErroInstagram('servidor instavel', 500, null)
      }),
    })
    const r = await drenar(d)
    expect(r.reagendadas).toBe(1)
    expect(r.falhas).toBe(0)
    expect(d.reagendarTentativa).toHaveBeenCalled()
  })

  it('erro temporario na ultima tentativa vira falha definitiva', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha({ attempts: 3 })]),
      enviar: vi.fn(async () => {
        throw new ErroInstagram('servidor instavel', 500, null)
      }),
    })
    const r = await drenar(d)
    expect(r.falhas).toBe(1)
    expect(r.reagendadas).toBe(0)
  })

  it('erro permanente falha de primeira, sem gastar tentativa', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha({ attempts: 1 })]),
      enviar: vi.fn(async () => {
        throw new ErroInstagram('usuario bloqueou', 400, 10)
      }),
    })
    const r = await drenar(d)
    expect(r.falhas).toBe(1)
    expect(d.reagendarTentativa).not.toHaveBeenCalled()
  })

  it('erro inesperado que nao e da Meta tambem nao derruba a drenagem', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha({ id: 'a' }), linha({ id: 'b' })]),
      enviar: vi.fn(async (l: LinhaFila) => {
        if (l.id === 'a') throw new Error('bug interno')
      }),
    })
    const r = await drenar(d)
    expect(r.enviadas).toBe(1)
    expect(r.falhas).toBe(1)
  })
})

describe('drenar — teto de 200 DMs por hora', () => {
  it('nao envia mensagem quando o teto ja foi atingido', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha()]),
      dmsNaUltimaHora: vi.fn(async () => 200),
    })
    const r = await drenar(d)
    expect(r.travadoPorTeto).toBe(true)
    expect(r.enviadas).toBe(0)
    expect(d.enviar).not.toHaveBeenCalled()
  })

  it('resposta publica sai mesmo com o teto de DMs atingido', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [
        linha({ kind: 'public_reply', comment_id: 'c-1', requires_open_window: false }),
      ]),
      dmsNaUltimaHora: vi.fn(async () => 200),
    })
    const r = await drenar(d)
    expect(r.enviadas).toBe(1)
  })

  it('linha nao enviada por teto volta para pending, nao fica travada, sem gastar tentativa', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha({ attempts: 2 })]),
      dmsNaUltimaHora: vi.fn(async () => 200),
    })
    await drenar(d)
    expect(d.reagendarPorTeto).toHaveBeenCalledWith('q-1', 2)
    expect(d.reagendarTentativa).not.toHaveBeenCalled()
  })

  it('linha que nao conta no teto ainda sai depois de uma que foi bloqueada', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [
        linha({ id: 'a', kind: 'dm' }),
        linha({ id: 'b', kind: 'public_reply', comment_id: 'c-1', requires_open_window: false }),
      ]),
      dmsNaUltimaHora: vi.fn(async () => 200),
    })
    const r = await drenar(d)
    expect(r.enviadas).toBe(1)
    expect(r.reagendadas).toBe(1)
    expect(d.enviar).toHaveBeenCalledTimes(1)
    expect(d.enviar).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }))
  })

  it('private_reply conta no teto, mesmo tendo prazo proprio de 7 dias', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [
        linha({ kind: 'private_reply', comment_id: 'c-1', requires_open_window: false }),
      ]),
      dmsNaUltimaHora: vi.fn(async () => 200),
    })
    const r = await drenar(d)
    expect(r.travadoPorTeto).toBe(true)
    expect(d.enviar).not.toHaveBeenCalled()
  })
})

describe('drenar — falha isolada nao derruba o lote', () => {
  it('erro ao checar permissao de envio reagenda so aquela linha, as outras continuam', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha({ id: 'a' }), linha({ id: 'b' })]),
      podeEnviarLinha: vi.fn(async (l: LinhaFila) => {
        if (l.id === 'a') throw new Error('banco fora do ar')
        return { ok: true as const }
      }),
    })
    const r = await drenar(d)
    expect(r.reagendadas).toBe(1)
    expect(r.enviadas).toBe(1)
    expect(d.reagendarTentativa).toHaveBeenCalledWith('a', 'banco fora do ar', 1)
  })

  it('falha ao MARCAR como enviada nao reagenda nem falha a linha (mensagem ja foi enviada de verdade)', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha()]),
      marcarEnviada: vi.fn(async () => {
        throw new Error('timeout no banco')
      }),
    })
    const r = await drenar(d)
    expect(r.enviadas).toBe(1)
    expect(r.falhas).toBe(0)
    expect(r.reagendadas).toBe(0)
    expect(d.marcarFalha).not.toHaveBeenCalled()
    expect(d.reagendarTentativa).not.toHaveBeenCalled()
  })
})
