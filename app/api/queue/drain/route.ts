import { NextResponse } from 'next/server'
import { getEnv } from '@/lib/env'
import { lerConfig } from '@/lib/config'
import { buscarContato, registrarEnvioMeu } from '@/lib/contacts'
import { enviarMensagem, responderComentario } from '@/lib/instagram'
import { compararConstante } from '@/lib/signature'
import {
  dmsNaUltimaHora,
  destravarDrenagem,
  marcarEnviada,
  marcarFalha,
  marcarPulada,
  podeEnviar,
  reagendarPorTeto,
  reagendarTentativa,
  resgatarTravadas,
  tentarTravarDrenagem,
  travarLote,
  type LinhaFila,
} from '@/lib/queue'
import { drenar } from '@/lib/worker'

export const dynamic = 'force-dynamic'

function autorizado(request: Request): boolean {
  return compararConstante(request.headers.get('authorization'), `Bearer ${getEnv().CRON_SECRET}`)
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

  // O cron de minuto e o after() do webhook podem bater ao mesmo tempo —
  // sem esta trava, duas execuções em paralelo leem o teto de 200/h
  // separadamente e juntas furam o limite.
  if (!(await tentarTravarDrenagem())) {
    return NextResponse.json({ pulado: 'outra drenagem em andamento' })
  }

  try {
    const resumo = await drenar({
      travarLote,
      resgatarTravadas,
      dmsNaUltimaHora,
      marcarEnviada,
      marcarPulada,
      marcarFalha,
      reagendarTentativa,
      reagendarPorTeto,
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

        if (linha.kind === 'private_reply') {
          if (!linha.comment_id) throw new Error('resposta privada sem comment_id')
          await enviarMensagem(
            token,
            igUserId,
            { tipo: 'comment', commentId: linha.comment_id },
            linha.payload
          )
        } else {
          // Nunca mandar um destinatário vazio para a Meta: se a linha não
          // tem contact_ig_id, é uma inconsistência de dados que precisa
          // falhar localmente (a mesma proteção que já existe acima para
          // public_reply sem comment_id), não virar uma chamada real com
          // igsid: ''.
          if (!linha.contact_ig_id) {
            throw new Error(`mensagem do tipo ${linha.kind} sem contact_ig_id`)
          }
          await enviarMensagem(
            token,
            igUserId,
            { tipo: 'id', igsid: linha.contact_ig_id },
            linha.payload
          )
        }

        // Isolado do try/catch de envio do worker (lib/worker.ts): uma
        // falha aqui é falha ao REGISTRAR, não falha ao ENVIAR. Se
        // propagasse, classificarErro trataria como permanente=true e o
        // worker chamaria marcarFalha numa mensagem que a Meta já aceitou
        // (quebra a UI e deixa o teto de 200/h contar errado, já que só
        // 'sent' entra na conta).
        if (linha.contact_id) {
          try {
            await registrarEnvioMeu(linha.contact_id)
          } catch (erro) {
            console.error(
              `[drain] enviada mas falha ao registrar envio (contato ${linha.contact_id}):`,
              erro instanceof Error ? erro.message : String(erro)
            )
          }
        }
      },
    })

    return NextResponse.json(resumo)
  } finally {
    await destravarDrenagem()
  }
}
