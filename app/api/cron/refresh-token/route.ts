import { NextResponse } from 'next/server'
import { getEnv } from '@/lib/env'
import { lerConfig, gravarConfig } from '@/lib/config'
import { renovarToken } from '@/lib/instagram'
import { expiraEm } from '@/lib/oauth'
import { podeRenovar } from '@/lib/token'
import { compararConstante } from '@/lib/signature'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  if (!compararConstante(request.headers.get('authorization'), `Bearer ${getEnv().CRON_SECRET}`)) {
    return NextResponse.json({ erro: 'não autorizado' }, { status: 401 })
  }

  const config = await lerConfig()

  if (!config.access_token) {
    return NextResponse.json({ pulado: 'Instagram não conectado' })
  }

  const agora = new Date()

  // O fallback é a data de criação da LINHA de config (sempre existe desde
  // a migration), não token_expires_at — esse é o vencimento do token, um
  // instante no FUTURO, então usá-lo aqui inverteria a checagem.
  if (!podeRenovar(config.token_last_refresh_at, config.created_at, agora)) {
    return NextResponse.json({ pulado: 'token tem menos de 24h de vida' })
  }

  try {
    const novo = await renovarToken(config.access_token)

    await gravarConfig({
      access_token: novo.access_token,
      token_expires_at: expiraEm(novo.expires_in, agora),
      token_last_refresh_at: agora.toISOString(),
      token_last_error: null,
    })

    return NextResponse.json({ renovado: true })
  } catch (erro) {
    // Gravar o erro é o que faz o aviso vermelho aparecer no painel.
    await gravarConfig({ token_last_error: (erro as Error).message })
    return NextResponse.json({ erro: (erro as Error).message }, { status: 500 })
  }
}
