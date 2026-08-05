import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  corpoDeEnvio,
  enviarMensagem,
  buscarUsername,
  assinarWebhooks,
  listarMidias,
  listarComentarios,
  ErroInstagram,
} from '@/lib/instagram'

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Cria um fetch falso que devolve as respostas na ordem informada. */
function fetchFalso(respostas: Array<{ status: number; body: unknown }>) {
  const chamadas: Array<{ url: string; body: unknown; headers: Record<string, string> }> = []
  let i = 0

  const fake = vi.fn(async (url: string, init?: RequestInit) => {
    chamadas.push({
      url,
      body: init?.body ? JSON.parse(String(init.body)) : null,
      headers: (init?.headers as Record<string, string>) ?? {},
    })
    const r = respostas[Math.min(i, respostas.length - 1)]
    i++
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: async () => r.body,
      text: async () => JSON.stringify(r.body),
    } as Response
  })

  vi.stubGlobal('fetch', fake)
  return chamadas
}

describe('corpoDeEnvio — formatos confirmados na doc da Meta', () => {
  it('texto simples', () => {
    expect(corpoDeEnvio({ tipo: 'id', igsid: '99' }, { type: 'text', text: 'oi' })).toEqual({
      recipient: { id: '99' },
      message: { text: 'oi' },
    })
  })

  it('button template com web_url', () => {
    const corpo = corpoDeEnvio(
      { tipo: 'id', igsid: '99' },
      { type: 'button', text: 'Aqui', buttonLabel: 'Acessar', buttonUrl: 'https://x.com' }
    )
    expect(corpo).toEqual({
      recipient: { id: '99' },
      message: {
        attachment: {
          type: 'template',
          payload: {
            template_type: 'button',
            text: 'Aqui',
            buttons: [{ type: 'web_url', url: 'https://x.com', title: 'Acessar' }],
          },
        },
      },
    })
  })

  it('quick replies', () => {
    const corpo = corpoDeEnvio(
      { tipo: 'id', igsid: '99' },
      {
        type: 'quick_replies',
        text: 'Quer?',
        replies: [{ title: 'Quero o link', payload: 'AUT:1' }],
      }
    )
    expect(corpo).toEqual({
      recipient: { id: '99' },
      message: {
        text: 'Quer?',
        quick_replies: [
          { content_type: 'text', title: 'Quero o link', payload: 'AUT:1' },
        ],
      },
    })
  })

  it('trunca titulo de quick reply em 20 caracteres', () => {
    const corpo = corpoDeEnvio(
      { tipo: 'id', igsid: '99' },
      {
        type: 'quick_replies',
        text: 'Quer?',
        replies: [{ title: 'a'.repeat(30), payload: 'AUT:1' }],
      }
    ) as { message: { quick_replies: Array<{ title: string }> } }
    expect(corpo.message.quick_replies[0].title).toHaveLength(20)
  })

  it('resposta privada usa comment_id no recipient', () => {
    expect(
      corpoDeEnvio({ tipo: 'comment', commentId: 'c-1' }, { type: 'text', text: 'oi' })
    ).toEqual({
      recipient: { comment_id: 'c-1' },
      message: { text: 'oi' },
    })
  })
})

describe('enviarMensagem — degradacao graciosa da resposta privada', () => {
  it('resposta privada com botao cai para texto com link embutido se a Meta recusar', async () => {
    const chamadas = fetchFalso([
      { status: 400, body: { error: { message: 'template nao suportado', code: 100 } } },
      { status: 200, body: { message_id: 'm1' } },
    ])

    await enviarMensagem('tok', '1', { tipo: 'comment', commentId: 'c-1' }, {
      type: 'button',
      text: 'Aqui está',
      buttonLabel: 'Acessar',
      buttonUrl: 'https://exemplo.com',
    })

    expect(chamadas).toHaveLength(2)
    expect(chamadas[1].body).toEqual({
      recipient: { comment_id: 'c-1' },
      message: { text: 'Aqui está\n\nhttps://exemplo.com' },
    })
  })

  it('DM normal com botao NAO tenta fallback: o formato e documentado', async () => {
    const chamadas = fetchFalso([
      { status: 400, body: { error: { message: 'erro qualquer', code: 100 } } },
    ])

    await expect(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '99' }, {
        type: 'button',
        text: 'Aqui',
        buttonLabel: 'Acessar',
        buttonUrl: 'https://x.com',
      })
    ).rejects.toBeInstanceOf(ErroInstagram)

    expect(chamadas).toHaveLength(1)
  })

  it('sucesso de primeira nao gera segunda chamada', async () => {
    const chamadas = fetchFalso([{ status: 200, body: { message_id: 'm1' } }])
    await enviarMensagem('tok', '1', { tipo: 'id', igsid: '99' }, { type: 'text', text: 'oi' })
    expect(chamadas).toHaveLength(1)
  })

  it('erro temporario (429) NAO aciona o fallback: insistir agora so pioraria', async () => {
    const chamadas = fetchFalso([
      { status: 429, body: { error: { message: 'rate limit', code: 4 } } },
    ])

    await expect(
      enviarMensagem('tok', '1', { tipo: 'comment', commentId: 'c-1' }, {
        type: 'button',
        text: 'Aqui está',
        buttonLabel: 'Acessar',
        buttonUrl: 'https://exemplo.com',
      })
    ).rejects.toMatchObject({ permanente: false })

    expect(chamadas).toHaveLength(1)
  })
})

/**
 * Espera que a promessa rejeite com ErroInstagram e devolve o erro já
 * tipado. Sem isso, `.catch((e) => e as ErroInstagram)` sobre uma
 * `Promise<void>` produz `Promise<void | ErroInstagram>` e o tsc recusa
 * qualquer acesso a `.permanente`/`.message` no resultado.
 */
async function erroDe(promessa: Promise<unknown>): Promise<ErroInstagram> {
  try {
    await promessa
  } catch (e) {
    if (e instanceof ErroInstagram) return e
    throw e
  }
  throw new Error('esperava que a promessa rejeitasse com ErroInstagram')
}

describe('ErroInstagram — classificacao temporario x permanente', () => {
  it('429 e temporario', async () => {
    fetchFalso([{ status: 429, body: { error: { message: 'rate limit', code: 4 } } }])
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.permanente).toBe(false)
  })

  it('500 e temporario', async () => {
    fetchFalso([{ status: 500, body: { error: { message: 'servidor', code: 2 } } }])
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.permanente).toBe(false)
  })

  it('400 e permanente: tentar de novo nunca vai passar', async () => {
    fetchFalso([{ status: 400, body: { error: { message: 'bloqueado', code: 10 } } }])
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.permanente).toBe(true)
  })

  it('falha de rede e temporaria', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.permanente).toBe(false)
  })

  it('mensagem do erro guarda o texto que a Meta devolveu', async () => {
    fetchFalso([{ status: 400, body: { error: { message: 'usuario bloqueou', code: 10 } } }])
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.message).toMatch(/usuario bloqueou/)
  })
})

describe('buscarUsername — melhor esforco', () => {
  it('devolve o username quando a chamada funciona', async () => {
    fetchFalso([{ status: 200, body: { username: 'joao' } }])
    expect(await buscarUsername('tok', '99')).toBe('joao')
  })

  it('devolve null em erro em vez de estourar, para nao travar o resto', async () => {
    fetchFalso([{ status: 400, body: { error: { message: 'sem permissao' } } }])
    expect(await buscarUsername('tok', '99')).toBeNull()
  })

  it('devolve null em falha de rede', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('rede') }))
    expect(await buscarUsername('tok', '99')).toBeNull()
  })
})

describe('assinarWebhooks — nunca inclui message_echoes', () => {
  it('assina so comments e messages', async () => {
    const chamadas = fetchFalso([{ status: 200, body: {} }])
    await assinarWebhooks('tok', '1')
    expect(chamadas[0].url).toContain('subscribed_fields=comments,messages')
    expect(chamadas[0].url).not.toContain('message_echoes')
  })
})

describe('paginacao — so continua quando existe proxima pagina de verdade', () => {
  it('devolve o cursor quando paging.next existe', async () => {
    fetchFalso([
      {
        status: 200,
        body: {
          data: [{ id: 'm-1', media_type: 'IMAGE', timestamp: '2026-08-01T00:00:00Z' }],
          paging: { cursors: { after: 'cursor-abc' }, next: 'https://graph.instagram.com/...' },
        },
      },
    ])
    const r = await listarMidias('tok', '1')
    expect(r.proximo).toBe('cursor-abc')
  })

  it('devolve null quando o cursor existe mas nao ha paging.next — senao a varredura nunca termina', async () => {
    fetchFalso([
      {
        status: 200,
        body: {
          data: [{ id: 'c-1', text: 'oi', timestamp: '2026-08-01T00:00:00Z' }],
          paging: { cursors: { after: 'cursor-que-nao-deveria-ser-usado' } },
        },
      },
    ])
    const r = await listarComentarios('tok', 'm-1')
    expect(r.proximo).toBeNull()
  })
})

describe('token via header, nunca via query string', () => {
  it('enviarMensagem manda o token no header Authorization, nao na URL', async () => {
    const chamadas = fetchFalso([{ status: 200, body: { message_id: 'm1' } }])
    await enviarMensagem('tok-secreto', '1', { tipo: 'id', igsid: '99' }, { type: 'text', text: 'oi' })
    expect(chamadas[0].url).not.toContain('tok-secreto')
    expect(chamadas[0].headers.authorization).toBe('Bearer tok-secreto')
  })

  it('assinarWebhooks tambem usa o header', async () => {
    const chamadas = fetchFalso([{ status: 200, body: {} }])
    await assinarWebhooks('tok-secreto', '1')
    expect(chamadas[0].url).not.toContain('tok-secreto')
    expect(chamadas[0].headers.authorization).toBe('Bearer tok-secreto')
  })
})

describe('ErroInstagram — codigos 4 e 32 sao temporarios mesmo sem status 429', () => {
  it('codigo 4 (limite de chamadas do app)', async () => {
    fetchFalso([{ status: 400, body: { error: { message: 'limite', code: 4 } } }])
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.permanente).toBe(false)
  })

  it('codigo 32 (limite de chamadas da pagina)', async () => {
    fetchFalso([{ status: 400, body: { error: { message: 'limite', code: 32 } } }])
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.permanente).toBe(false)
  })
})

describe('chamar — timeout', () => {
  it('abortada por timeout vira ErroInstagram temporario', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          })
        })
      })
    )
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.permanente).toBe(false)
    expect(erro.message).toMatch(/[Tt]empo limite/)
  }, 15_000)

  it('abort durante a leitura do corpo (apos os headers chegarem) tambem vira timeout', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        // Simula uma resposta cujos headers chegam na hora, mas cujo
        // corpo trava — é exatamente o caminho que clearTimeout no
        // finally do fetch deixava desprotegido.
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
              })
            }),
          text: async () => '',
        } as unknown as Response)
      })
    )
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.permanente).toBe(false)
    expect(erro.message).toMatch(/[Tt]empo limite/)
  }, 15_000)
})
