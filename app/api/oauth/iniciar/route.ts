import { redirect } from 'next/navigation'
import { getEnv } from '@/lib/env'
import { redirectUriDe, urlDeAutorizacao } from '@/lib/oauth'

export const dynamic = 'force-dynamic'

export async function GET() {
  const env = getEnv()
  redirect(urlDeAutorizacao(env.IG_APP_ID, redirectUriDe(env.APP_URL)))
}
