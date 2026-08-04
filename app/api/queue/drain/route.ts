import { NextResponse } from 'next/server'
import { getEnv } from '@/lib/env'
import { lerConfig } from '@/lib/config'
import { buscarContato, registrarEnvioMeu } from '@/lib/contacts'
import { enviarMensagem, responderComentario } from '@/lib/instagram'
import {
  dmsNaUltimaHora,
  marcarEnviada,
  marcarFalha,
  marcarPulada,
  podeEnviar,
  reagendarTentativa,
  resgatarTravadas,
  travarLote,
  type LinhaFila,
} from '@/lib/queue'
import { drenar } from '@/lib/worker'

export const dynamic = 'force-dynamic'

function autorizado(request: Request): boolean {
  const esperado = `Bearer ${getEnv().CRON_SECRET}`
  return request.headers.get('authorization') === esperado
}

export async function POST(request: Request) {
  if (!autorizado(request)) {
    return NextResponse.json({ erro: 'não autorizado' }, { status: 401 })
  }

  // O cron bate aqui a cada minuto desde antes de o Instagram ser
  // conectado. Sem esta saída limpa, seriam ~1440 erros por dia no log do
  // Supabase e o dono acharia que algo está quebrado.
  const config = await lerConfig()
  if (!config.access_token || !config.ig_user_id) {
    return NextResponse.json({ pulado: 'Instagram não conectado' })
  }

  const { token, igUserId } = { token: config.access_token, igUserId: config.ig_user_id }

  const resumo = await drenar({
    travarLote,
    resgatarTravadas,
    dmsNaUltimaHora,
    marcarEnviada,
    marcarPulada,
    marcarFalha,
    reagendarTentativa,
    agora: () => new Date(),
    esperar: (ms) => new Promise((r) => setTimeout(r, ms)),

    podeEnviarLinha: async (linha, agora) => {
      const contato = linha.contact_ig_id
        ? await buscarContato(linha.contact_ig_id)
        : null

      return podeEnviar(
        linha,
        contato ? { lastReplyAt: contato.last_reply_at } : null,
        agora
      )
    },

    enviar: async (linha: LinhaFila) => {
      if (linha.kind === 'public_reply') {
        if (!linha.comment_id) throw new Error('resposta pública sem comment_id')
        await responderComentario(token, linha.comment_id, linha.payload.text)
        return
      }

      const destino =
        linha.kind === 'private_reply' && linha.comment_id
          ? ({ tipo: 'comment', commentId: linha.comment_id } as const)
          : ({ tipo: 'id', igsid: linha.contact_ig_id ?? '' } as const)

      await enviarMensagem(token, igUserId, destino, linha.payload)

      if (linha.contact_id) await registrarEnvioMeu(linha.contact_id)
    },
  })

  return NextResponse.json(resumo)
}
