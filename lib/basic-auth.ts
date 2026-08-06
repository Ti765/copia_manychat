/**
 * Rotas que a senha do painel NÃO pode bloquear.
 *
 * Errar esta lista é a falha mais cara do projeto: com o webhook ou a
 * drenagem bloqueados, o app parece morto sem nenhum sinal de erro —
 * eventos chegam e são rejeitados, ou a fila enche e nada sai.
 */
export const ROTAS_PUBLICAS = [
  '/api/webhook',
  '/api/queue/drain',
  '/api/cron',
  '/api/oauth/callback',
  '/privacidade',
  '/exclusao-de-dados',
]

export function ehRotaPublica(pathname: string): boolean {
  return ROTAS_PUBLICAS.some(
    (rota) => pathname === rota || pathname.startsWith(`${rota}/`)
  )
}

export function credencialValida(
  header: string | null,
  usuario: string,
  senha: string
): boolean {
  if (!header?.startsWith('Basic ')) return false

  let decodificado: string
  try {
    decodificado = Buffer.from(header.slice('Basic '.length), 'base64').toString('utf8')
  } catch {
    return false
  }

  const separador = decodificado.indexOf(':')
  if (separador < 0) return false

  const recebidoUsuario = decodificado.slice(0, separador)
  const recebidaSenha = decodificado.slice(separador + 1)

  // As duas comparações rodam sempre, mesmo quando o usuário já está
  // errado — combinar com && direto no retorno faria o tempo de resposta
  // vazar se o usuário informado bateu antes mesmo de olhar a senha.
  const usuarioOk = comparaSeguro(recebidoUsuario, usuario)
  const senhaOk = comparaSeguro(recebidaSenha, senha)

  return usuarioOk && senhaOk
}

/**
 * Comparação em tempo constante sem depender do módulo crypto do Node,
 * porque o proxy do Next roda em runtime restrito.
 */
function comparaSeguro(a: string, b: string): boolean {
  if (a.length !== b.length) return false

  let diferenca = 0
  for (let i = 0; i < a.length; i++) {
    diferenca |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }

  return diferenca === 0
}
