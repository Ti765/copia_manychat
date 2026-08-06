import { IG_LIMITS, truncarTitulo } from './limits'
import type { SendPayload } from './types'

export const GRAPH = 'https://graph.instagram.com/v25.0'
const OAUTH_TOKEN_URL = 'https://api.instagram.com/oauth/access_token'
const TIMEOUT_PADRAO_MS = 10_000

export type Destino =
  | { tipo: 'id'; igsid: string }
  | { tipo: 'comment'; commentId: string }

export class ErroInstagram extends Error {
  readonly status: number
  readonly code: number | null
  readonly permanente: boolean

  constructor(mensagem: string, status: number, code: number | null) {
    super(mensagem)
    this.name = 'ErroInstagram'
    this.status = status
    this.code = code
    // Temporário: vale tentar de novo (sobrecarga, instabilidade, rede,
    // rate limit). Códigos 4 ("Application request limit reached") e 32
    // ("Page request limit reached") são os limites de taxa clássicos da
    // Meta — às vezes vêm com status diferente de 429, mas são o mesmo
    // tipo de erro. Permanente: a pessoa bloqueou, o comentário foi
    // apagado, falta permissão — repetir só gasta tentativa.
    this.permanente = !(
      status === 429 ||
      status >= 500 ||
      status === 0 ||
      code === 4 ||
      code === 32
    )
  }
}

async function chamar(
  url: string,
  init: RequestInit & { corpo?: unknown; timeoutMs?: number } = {}
): Promise<unknown> {
  const { corpo, headers, timeoutMs = TIMEOUT_PADRAO_MS, ...resto } = init

  const controlador = new AbortController()
  const timer = setTimeout(() => controlador.abort(), timeoutMs)

  let resposta: Response
  let dados: { error?: { message?: string; code?: number } } | null
  try {
    resposta = await fetch(url, {
      ...resto,
      headers: { ...headers, ...(corpo ? { 'content-type': 'application/json' } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
      signal: controlador.signal,
    })
    // O timer precisa continuar armado até o corpo terminar de ser lido:
    // o fetch resolve assim que os headers chegam, e uma resposta que
    // trava no meio do corpo consumiria o orçamento de execução inteiro
    // se o abort só cobrisse a conexão inicial.
    dados = (await resposta.json().catch((e) => {
      // Abort no meio da leitura do corpo precisa continuar sendo
      // AbortError para o catch de fora — se não relançar aqui, o
      // timeout de verdade seria mascarado como "corpo não é JSON".
      if (e instanceof Error && e.name === 'AbortError') throw e
      return null
    })) as { error?: { message?: string; code?: number } } | null
  } catch (e) {
    // Abort por timeout tem seu próprio nome de erro — sem distinguir,
    // viraria uma mensagem de "falha de rede" genérica e enganosa.
    const foiTimeout = e instanceof Error && e.name === 'AbortError'
    throw new ErroInstagram(
      foiTimeout
        ? `Tempo limite de ${timeoutMs}ms excedido ao chamar a Meta`
        : `Falha de rede: ${(e as Error).message}`,
      0,
      null
    )
  } finally {
    clearTimeout(timer)
  }

  if (!resposta.ok) {
    throw new ErroInstagram(
      dados?.error?.message ?? `HTTP ${resposta.status}`,
      resposta.status,
      dados?.error?.code ?? null
    )
  }

  return dados
}

/**
 * Monta o corpo exato que a Meta espera, por tipo de mensagem.
 * Formatos confirmados na documentação oficial (spec, seção 16).
 */
export function corpoDeEnvio(destino: Destino, payload: SendPayload): unknown {
  const recipient =
    destino.tipo === 'id' ? { id: destino.igsid } : { comment_id: destino.commentId }

  switch (payload.type) {
    case 'text':
    case 'public_reply':
      return { recipient, message: { text: payload.text } }

    case 'button':
      return {
        recipient,
        message: {
          attachment: {
            type: 'template',
            payload: {
              template_type: 'button',
              text: payload.text,
              buttons: [
                {
                  type: 'web_url',
                  url: payload.buttonUrl,
                  title: truncarTitulo(payload.buttonLabel),
                },
              ],
            },
          },
        },
      }

    case 'quick_replies':
      return {
        recipient,
        message: {
          text: payload.text,
          quick_replies: payload.replies
            .slice(0, IG_LIMITS.QUICK_REPLIES_MAX)
            .map((r) => ({
              content_type: 'text',
              title: truncarTitulo(r.title),
              payload: r.payload,
            })),
        },
      }
  }
}

export async function enviarMensagem(
  token: string,
  igUserId: string,
  destino: Destino,
  payload: SendPayload
): Promise<void> {
  const url = `${GRAPH}/${igUserId}/messages`

  try {
    await chamar(url, {
      method: 'POST',
      corpo: corpoDeEnvio(destino, payload),
      headers: { authorization: `Bearer ${token}` },
    })
  } catch (erro) {
    const rico = payload.type === 'button' || payload.type === 'quick_replies'

    // A documentação de resposta privada só exemplifica corpo de texto
    // simples, sem confirmar se aceita template. Se ela recusar o formato
    // rico, reenviamos como texto puro com o link embutido — melhor um
    // link clicável no texto que lead nenhum.
    //
    // erro.permanente é obrigatório aqui, não só "é ErroInstagram": um 429
    // ou uma queda de conexão (status 0) são temporários — insistir na
    // hora soma pressão num rate limit, ou pior, duplica a mensagem se a
    // primeira tentativa já tiver sido entregue antes do erro de rede.
    // Só um 4xx definitivo (a Meta recusou o FORMATO) justifica o fallback.
    if (destino.tipo === 'comment' && rico && erro instanceof ErroInstagram && erro.permanente) {
      await chamar(url, {
        method: 'POST',
        corpo: corpoDeEnvio(destino, { type: 'text', text: textoSimples(payload) }),
        headers: { authorization: `Bearer ${token}` },
      })
      return
    }

    throw erro
  }
}

function textoSimples(payload: SendPayload): string {
  if (payload.type === 'button') {
    return `${payload.text}\n\n${payload.buttonUrl}`
  }
  if (payload.type === 'quick_replies') {
    return payload.text
  }
  return payload.text
}

export async function responderComentario(
  token: string,
  commentId: string,
  texto: string
): Promise<void> {
  await chamar(`${GRAPH}/${commentId}/replies`, {
    method: 'POST',
    corpo: { message: texto },
    headers: { authorization: `Bearer ${token}` },
  })
}

export async function buscarPerfil(token: string) {
  return (await chamar(`${GRAPH}/me?fields=user_id,username,name,profile_picture_url`, {
    headers: { authorization: `Bearer ${token}` },
  })) as {
    user_id: string
    username: string
    name: string | null
    profile_picture_url: string | null
  }
}

/**
 * O evento de comentário já traz o @, mas o de DM e de resposta de story
 * traz só o id numérico. Sem esta busca o painel mostra números.
 * Melhor esforço: nunca deixa o fluxo principal falhar por causa dela.
 */
export async function buscarUsername(
  token: string,
  igsid: string
): Promise<string | null> {
  try {
    const dados = (await chamar(`${GRAPH}/${igsid}?fields=name,username`, {
      headers: { authorization: `Bearer ${token}` },
    })) as { username?: string }
    return dados?.username ?? null
  } catch {
    return null
  }
}

export async function assinarWebhooks(token: string, igUserId: string): Promise<void> {
  // NUNCA incluir message_echoes: é campo separado e traria de volta as
  // mensagens que nós mesmos enviamos, fazendo o app responder a si mesmo.
  await chamar(`${GRAPH}/${igUserId}/subscribed_apps?subscribed_fields=comments,messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  })
}

export interface Midia {
  id: string
  media_type: string
  media_url: string | null
  thumbnail_url: string | null
  caption: string | null
  permalink: string
  timestamp: string
}

export async function listarMidias(
  token: string,
  igUserId: string,
  apos?: string
): Promise<{ itens: Midia[]; proximo: string | null }> {
  const campos = 'id,media_type,media_url,thumbnail_url,caption,permalink,timestamp'
  let url = `${GRAPH}/${igUserId}/media?fields=${campos}&limit=25`
  if (apos) url += `&after=${encodeURIComponent(apos)}`

  const dados = (await chamar(url, { headers: { authorization: `Bearer ${token}` } })) as {
    data?: Midia[]
    paging?: { cursors?: { after?: string }; next?: string }
  }

  return {
    itens: dados?.data ?? [],
    // Só devolve cursor se houver próxima página de fato: o cursor 'after'
    // vem preenchido mesmo na última página, e sem checar 'next' a
    // paginação nunca terminaria.
    proximo: dados?.paging?.next ? dados.paging.cursors?.after ?? null : null,
  }
}

export interface Comentario {
  id: string
  text: string
  timestamp: string
  username: string | null
  fromId: string | null
}

export async function listarComentarios(
  token: string,
  mediaId: string,
  apos?: string
): Promise<{ itens: Comentario[]; proximo: string | null }> {
  let url = `${GRAPH}/${mediaId}/comments?fields=id,text,timestamp,username,from&limit=50`
  if (apos) url += `&after=${encodeURIComponent(apos)}`

  const dados = (await chamar(url, { headers: { authorization: `Bearer ${token}` } })) as {
    data?: Array<{
      id: string
      text?: string
      timestamp: string
      username?: string
      from?: { id?: string; username?: string }
    }>
    paging?: { cursors?: { after?: string }; next?: string }
  }

  return {
    itens: (dados?.data ?? []).map((c) => ({
      id: c.id,
      text: c.text ?? '',
      timestamp: c.timestamp,
      username: c.username ?? c.from?.username ?? null,
      fromId: c.from?.id ?? null,
    })),
    proximo: dados?.paging?.next ? dados.paging.cursors?.after ?? null : null,
  }
}

export async function trocarPorTokenLongo(
  appId: string,
  appSecret: string,
  tokenCurto: string
): Promise<{ access_token: string; expires_in: number }> {
  const url =
    `${GRAPH}/access_token?grant_type=ig_exchange_token` +
    `&client_secret=${encodeURIComponent(appSecret)}` +
    `&access_token=${encodeURIComponent(tokenCurto)}`

  return (await chamar(url)) as { access_token: string; expires_in: number }
}

export async function renovarToken(
  token: string
): Promise<{ access_token: string; expires_in: number }> {
  const url =
    `${GRAPH}/refresh_access_token?grant_type=ig_refresh_token` +
    `&access_token=${encodeURIComponent(token)}`

  return (await chamar(url)) as { access_token: string; expires_in: number }
}

export async function trocarCodigoPorTokenCurto(params: {
  appId: string
  appSecret: string
  redirectUri: string
  code: string
}): Promise<{ access_token: string; user_id: string }> {
  const corpo = new URLSearchParams({
    client_id: params.appId,
    client_secret: params.appSecret,
    grant_type: 'authorization_code',
    redirect_uri: params.redirectUri,
    code: params.code,
  })

  let resposta: Response
  try {
    resposta = await fetch(OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: corpo,
    })
  } catch (e) {
    throw new ErroInstagram(`Falha de rede: ${(e as Error).message}`, 0, null)
  }

  const dados = (await resposta.json().catch(() => null)) as {
    access_token?: string
    user_id?: string
    error_message?: string
  } | null

  if (!resposta.ok || !dados?.access_token) {
    throw new ErroInstagram(
      dados?.error_message ?? `HTTP ${resposta.status} ao trocar o código por token`,
      resposta.status,
      null
    )
  }

  return { access_token: dados.access_token, user_id: String(dados.user_id ?? '') }
}
