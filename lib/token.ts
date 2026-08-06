import { diasParaVencer } from './config'

const HORAS_24_MS = 24 * 60 * 60 * 1000

/** Faltando isso ou menos, o painel mostra aviso vermelho. */
export const DIAS_PARA_AVISAR = 10

/**
 * A Meta só renova token com mais de 24h de vida. Sem esta checagem, o
 * primeiro cron depois de conectar falharia e gravaria um erro falso —
 * e o dono acharia que já nasceu quebrado.
 */
export function podeRenovar(
  tokenLastRefreshAt: string | null,
  criadoEm: string | null,
  agora: Date
): boolean {
  const referencia = tokenLastRefreshAt ?? criadoEm
  if (!referencia) return false

  return agora.getTime() - new Date(referencia).getTime() > HORAS_24_MS
}

/**
 * Sem este aviso o app para de enviar em silêncio: o painel abre, as
 * automações estão lá, tudo verde, e nenhuma DM sai. O dono descobriria
 * em semanas.
 */
export function precisaAvisar(
  tokenExpiresAt: string | null,
  tokenLastError: string | null,
  agora: Date
): boolean {
  if (tokenLastError) return true

  const dias = diasParaVencer(tokenExpiresAt, agora)
  if (dias === null) return true

  return dias <= DIAS_PARA_AVISAR
}
