import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { getEnv } from '@/lib/env'
import { COOKIE_STATE, expiraEm, redirectUriDe } from '@/lib/oauth'
import {
  assinarWebhooks,
  buscarPerfil,
  trocarCodigoPorTokenCurto,
  trocarPorTokenLongo,
} from '@/lib/instagram'
import { gravarConfig } from '@/lib/config'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const env = getEnv()
  const params = new URL(request.url).searchParams

  const jar = await cookies()
  const stateEsperado = jar.get(COOKIE_STATE)?.value
  // O cookie foi gravado com path '/api/oauth' (Step 5) — o delete precisa
  // repetir o mesmo path, senão o Set-Cookie de expiração sai com path '/'
  // (comportamento padrão do Next) e não bate com o cookie original: o
  // navegador mantém as duas versões e o state continua reutilizável até
  // o maxAge expirar, quebrando a garantia de uso único.
  jar.delete({ name: COOKIE_STATE, path: '/api/oauth' })

  const erroDoInstagram = params.get('error_description') ?? params.get('error')
  if (erroDoInstagram) {
    return paraPainelComErro(env.APP_URL, erroDoInstagram)
  }

  const stateRecebido = params.get('state')
  if (!stateEsperado || stateRecebido !== stateEsperado) {
    return paraPainelComErro(
      env.APP_URL,
      'Sessão de conexão expirada ou inválida. Tente conectar novamente.'
    )
  }

  const code = params.get('code')
  if (!code) {
    return paraPainelComErro(env.APP_URL, 'O Instagram não devolveu o código de autorização.')
  }

  try {
    const curto = await trocarCodigoPorTokenCurto({
      appId: env.IG_APP_ID,
      appSecret: env.IG_APP_SECRET,
      redirectUri: redirectUriDe(env.APP_URL),
      code,
    })

    const longo = await trocarPorTokenLongo(
      env.IG_APP_ID,
      env.IG_APP_SECRET,
      curto.access_token
    )

    const perfil = await buscarPerfil(longo.access_token)

    await gravarConfig({
      ig_user_id: perfil.user_id,
      ig_username: perfil.username,
      ig_name: perfil.name,
      profile_picture_url: perfil.profile_picture_url,
      access_token: longo.access_token,
      token_expires_at: expiraEm(longo.expires_in, new Date()),
      token_last_refresh_at: new Date().toISOString(),
      token_last_error: null,
    })

    // Assinar os webhooks da conta é o que faz os eventos começarem a
    // chegar. Sem isso o app fica conectado mas nunca recebe nada.
    await assinarWebhooks(longo.access_token, perfil.user_id)

    return NextResponse.redirect(`${env.APP_URL}/?conectado=1`)
  } catch (erro) {
    return paraPainelComErro(env.APP_URL, (erro as Error).message)
  }
}

function paraPainelComErro(appUrl: string, mensagem: string) {
  return NextResponse.redirect(`${appUrl}/?erro=${encodeURIComponent(mensagem)}`)
}
