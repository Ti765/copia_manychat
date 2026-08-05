import { NextResponse } from 'next/server'
import { getEnv } from '@/lib/env'
import { resgatarTravadas } from '@/lib/queue'
import { compararConstante } from '@/lib/signature'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  if (!compararConstante(request.headers.get('authorization'), `Bearer ${getEnv().CRON_SECRET}`)) {
    return NextResponse.json({ erro: 'não autorizado' }, { status: 401 })
  }

  // Rede de segurança extra: a drenagem já resgata a cada rodada, mas se
  // a fila ficar vazia e um resto travado sobrar, aqui ele volta.
  const resgatadas = await resgatarTravadas()

  return NextResponse.json({ resgatadas })
}
