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
    secure: true,
    sameSite: 'lax',
    maxAge: 600,
    path: '/api/oauth',
  })

  redirect(urlDeAutorizacao(env.IG_APP_ID, redirectUriDe(env.APP_URL), state))
}
