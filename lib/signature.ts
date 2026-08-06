import { createHmac, timingSafeEqual } from 'node:crypto'

export function assinar(corpoCru: string, appSecret: string): string {
  const hex = createHmac('sha256', appSecret).update(corpoCru, 'utf8').digest('hex')
  return `sha256=${hex}`
}

/**
 * Compara um valor recebido (ex: header Authorization) contra o esperado
 * em tempo constante — para que o tempo de resposta não revele quantos
 * caracteres iniciais um atacante acertou. Reutilizada por qualquer rota
 * que valida um segredo simples (CRON_SECRET), não só a assinatura HMAC
 * do webhook.
 */
export function compararConstante(recebido: string | null, esperado: string): boolean {
  if (!recebido) return false

  const a = Buffer.from(recebido, 'utf8')
  const b = Buffer.from(esperado, 'utf8')

  if (a.length !== b.length) return false

  return timingSafeEqual(a, b)
}

/**
 * Valida o X-Hub-Signature-256 contra o corpo CRU da requisição.
 *
 * O corpo precisa ser exatamente os bytes recebidos: qualquer
 * reserialização (JSON.parse seguido de JSON.stringify) muda o resultado
 * e faz todo evento legítimo ser rejeitado.
 */
export function verificarAssinatura(
  corpoCru: string,
  header: string | null,
  appSecret: string
): boolean {
  if (!header?.startsWith('sha256=')) return false

  const recebida = header.slice('sha256='.length)
  if (!recebida) return false

  const esperada = assinar(corpoCru, appSecret).slice('sha256='.length)

  // Comparamos as strings hex como bytes utf8, não como hex decodificado:
  // Buffer.from('zz…', 'hex') devolve buffer curto em silêncio e o
  // timingSafeEqual estouraria com tamanhos diferentes.
  return compararConstante(recebida, esperada)
}
