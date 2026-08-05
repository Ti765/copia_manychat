export const SCOPES = [
  'instagram_business_basic',
  'instagram_business_manage_messages',
  'instagram_business_manage_comments',
]

export function redirectUriDe(appUrl: string): string {
  return `${appUrl}/api/oauth/callback`
}

/**
 * Autorização vai para www.instagram.com, não para o Facebook.
 * O client_id é o ID do app do INSTAGRAM (não o do app do Facebook), e o
 * redirect URI precisa estar cadastrado em Casos de uso > API do Instagram
 * > Personalizar > "Configurar o login da empresa no Instagram" — não em
 * "Login do Facebook para Empresas", que é produto diferente.
 */
export function urlDeAutorizacao(appId: string, redirectUri: string): string {
  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(','),
  })

  return `https://www.instagram.com/oauth/authorize?${params}`
}

export function expiraEm(segundos: number, agora: Date): string {
  return new Date(agora.getTime() + segundos * 1000).toISOString()
}
