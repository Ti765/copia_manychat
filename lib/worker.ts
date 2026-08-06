import { ErroInstagram } from './instagram'
import {
  MAX_TENTATIVAS,
  TETO_DMS_POR_HORA,
  TIPOS_QUE_CONTAM_NO_TETO,
  type LinhaFila,
} from './queue'

export interface DependenciasWorker {
  travarLote: (limite: number) => Promise<LinhaFila[]>
  podeEnviarLinha: (
    linha: LinhaFila,
    agora: Date
  ) => Promise<{ ok: true } | { ok: false; motivo: string }>
  enviar: (linha: LinhaFila) => Promise<void>
  marcarEnviada: (id: string) => Promise<void>
  marcarPulada: (id: string, motivo: string) => Promise<void>
  marcarFalha: (id: string, erro: string) => Promise<void>
  reagendarTentativa: (id: string, erro: string, attempts: number) => Promise<void>
  reagendarPorTeto: (id: string, attempts: number) => Promise<void>
  dmsNaUltimaHora: () => Promise<number>
  resgatarTravadas: () => Promise<number>
  esperar: (ms: number) => Promise<void>
  agora: () => Date
}

export interface ResumoDrenagem {
  enviadas: number
  puladas: number
  falhas: number
  reagendadas: number
  resgatadas: number
  travadoPorTeto: boolean
}

/** ~2 envios por segundo. */
const INTERVALO_MS = 500

/**
 * Lote pequeno de propósito: a Vercel corta a execução em 10 segundos, e
 * com 500ms entre envios um lote de 10 leva ~5s, deixando folga para as
 * idas ao banco. O que não couber fica para a rodada do minuto seguinte.
 */
const LOTE_PADRAO = 10

function classificarErro(erro: unknown): { mensagem: string; permanente: boolean } {
  const mensagem = erro instanceof Error ? erro.message : String(erro)
  const permanente = erro instanceof ErroInstagram ? erro.permanente : true
  return { mensagem, permanente }
}

export async function drenar(
  deps: DependenciasWorker,
  limite = LOTE_PADRAO
): Promise<ResumoDrenagem> {
  const resumo: ResumoDrenagem = {
    enviadas: 0,
    puladas: 0,
    falhas: 0,
    reagendadas: 0,
    resgatadas: 0,
    travadoPorTeto: false,
  }

  // Antes de qualquer coisa: devolver à fila o que ficou com dono fantasma.
  resumo.resgatadas = await deps.resgatarTravadas()

  const linhas = await deps.travarLote(limite)
  if (linhas.length === 0) return resumo

  let enviadasNaHora = await deps.dmsNaUltimaHora()
  let primeira = true

  for (const linha of linhas) {
    const contaNoTeto = TIPOS_QUE_CONTAM_NO_TETO.includes(linha.kind)

    if (contaNoTeto && enviadasNaHora >= TETO_DMS_POR_HORA) {
      resumo.travadoPorTeto = true
      // Devolve para a fila em vez de deixar travada em 'sending', sem
      // gastar o orçamento de tentativas (isto não é uma falha de envio).
      await deps.reagendarPorTeto(linha.id, linha.attempts)
      resumo.reagendadas++
      continue
    }

    // Isolado do resto do lote: uma falha aqui (ex: erro de banco ao
    // buscar o contato para checar a janela de 24h) não pode derrubar as
    // linhas seguintes — trata como o mesmo tipo de falha temporária que
    // um erro de envio, reagendando ou desistindo pelo mesmo orçamento de
    // tentativas.
    let permissao: { ok: true } | { ok: false; motivo: string }
    try {
      permissao = await deps.podeEnviarLinha(linha, deps.agora())
    } catch (erro) {
      // Nunca é ErroInstagram aqui — podeEnviarLinha só lê o banco, não
      // fala com a Meta — então classificarErro sempre devolveria
      // permanente=true e nunca reagendaria. O orçamento de tentativas já
      // limita o retrabalho, então basta ele para decidir entre reagendar
      // e desistir.
      const mensagem = erro instanceof Error ? erro.message : String(erro)
      if (linha.attempts >= MAX_TENTATIVAS) {
        await deps.marcarFalha(linha.id, mensagem)
        resumo.falhas++
      } else {
        await deps.reagendarTentativa(linha.id, mensagem, linha.attempts)
        resumo.reagendadas++
      }
      continue
    }

    if (!permissao.ok) {
      await deps.marcarPulada(linha.id, permissao.motivo)
      resumo.puladas++
      continue
    }

    if (!primeira) await deps.esperar(INTERVALO_MS)
    primeira = false

    try {
      await deps.enviar(linha)
    } catch (erro) {
      const { mensagem, permanente } = classificarErro(erro)
      const acabaramTentativas = linha.attempts >= MAX_TENTATIVAS

      if (permanente || acabaramTentativas) {
        await deps.marcarFalha(linha.id, mensagem)
        resumo.falhas++
      } else {
        await deps.reagendarTentativa(linha.id, mensagem, linha.attempts)
        resumo.reagendadas++
      }
      continue
    }

    // A partir daqui a mensagem JÁ FOI ENVIADA DE VERDADE — nada abaixo
    // pode reagendar nem falhar esta linha, senão a próxima rodada manda a
    // MESMA mensagem de novo para uma pessoa real.
    resumo.enviadas++
    if (contaNoTeto) enviadasNaHora++

    try {
      await deps.marcarEnviada(linha.id)
    } catch (erro) {
      // Fica travada em 'sending'; o resgate de linha travada (5 min)
      // resolve sozinho, do mesmo jeito que resolveria se o processo
      // tivesse morrido aqui por corte da Vercel.
      console.error(
        `[worker] enviada mas falha ao registrar (linha ${linha.id}):`,
        erro instanceof Error ? erro.message : String(erro)
      )
    }
  }

  return resumo
}
