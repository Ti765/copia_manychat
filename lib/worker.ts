import { ErroInstagram } from './instagram'
import { MAX_TENTATIVAS, TETO_DMS_POR_HORA, TIPOS_DE_MENSAGEM, type LinhaFila } from './queue'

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
    const contaNoTeto = TIPOS_DE_MENSAGEM.includes(linha.kind)

    if (contaNoTeto && enviadasNaHora >= TETO_DMS_POR_HORA) {
      resumo.travadoPorTeto = true
      // Devolve para a fila em vez de deixar travada em 'sending'.
      await deps.reagendarTentativa(
        linha.id,
        `Teto de ${TETO_DMS_POR_HORA} mensagens por hora atingido. Reagendada.`,
        linha.attempts
      )
      resumo.reagendadas++
      continue
    }

    const permissao = await deps.podeEnviarLinha(linha, deps.agora())
    if (!permissao.ok) {
      await deps.marcarPulada(linha.id, permissao.motivo)
      resumo.puladas++
      continue
    }

    if (!primeira) await deps.esperar(INTERVALO_MS)
    primeira = false

    try {
      await deps.enviar(linha)
      await deps.marcarEnviada(linha.id)
      resumo.enviadas++
      if (contaNoTeto) enviadasNaHora++
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : String(erro)
      const permanente = erro instanceof ErroInstagram ? erro.permanente : true
      const acabaramTentativas = linha.attempts >= MAX_TENTATIVAS

      if (permanente || acabaramTentativas) {
        await deps.marcarFalha(linha.id, mensagem)
        resumo.falhas++
      } else {
        await deps.reagendarTentativa(linha.id, mensagem, linha.attempts)
        resumo.reagendadas++
      }
    }
  }

  return resumo
}
