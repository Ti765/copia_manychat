import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { getEnv } from '@/lib/env'
import { COOKIE_STATE, gerarState, redirectUriDe, urlDeAutorizacao } from '@/lib/oauth'

export const dynamic = 'force-dynamic'

export async function GET() {
  const env = getEnv()
  const state = gerarState()

  const jar = await cookies()
  jar.set(COOKIE_STATE, state, {
    httpOnly: true,
    // https em produção; http só é aceitável em localhost/túnel de teste
    // local — sem isso, testar o fluxo OAuth localmente falha em
    // navegadores (Safari) que recusam cookie Secure fora de HTTPS.
    secure: env.APP_URL.startsWith('https://'),
    sameSite: 'lax',
    maxAge: 600,
    path: '/api/oauth',
  })

  redirect(urlDeAutorizacao(env.IG_APP_ID, redirectUriDe(env.APP_URL), state))
}
