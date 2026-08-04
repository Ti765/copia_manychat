export type MatchType = 'contains' | 'exact' | 'any'

export interface CandidatoMatch {
  id: string
  keywords: string[]
  matchType: MatchType
}

export interface ResultadoMatch {
  id: string
  keyword: string
  matchType: MatchType
}

/**
 * Deixa o texto comparável: minúsculas, sem acento, sem pontuação e sem
 * espaço repetido. Sem isso, "PROMOÇÃO!" não casaria com a palavra-chave
 * "promocao" que o dono digitou no painel.
 *
 * A faixa ̀-ͯ é a dos acentos combinantes que o NFD separa das
 * letras — removê-los é o que transforma "ç" em "c".
 */
export function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[!?.,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Quanto maior, mais específico. É a primeira chave do desempate. */
const PRECEDENCIA: Record<MatchType, number> = {
  exact: 3,
  contains: 2,
  any: 1,
}

export function escolherMatch(
  texto: string,
  candidatos: CandidatoMatch[]
): ResultadoMatch | null {
  const alvo = normalizar(texto)
  if (!alvo) return null

  let melhor: ResultadoMatch | null = null
  let melhorPeso = -1
  let melhorTamanho = -1

  for (const candidato of candidatos) {
    for (const resultado of matchesDoCandidato(alvo, candidato)) {
      const peso = PRECEDENCIA[candidato.matchType]
      const tamanho = resultado.keyword.length

      if (peso > melhorPeso || (peso === melhorPeso && tamanho > melhorTamanho)) {
        melhor = resultado
        melhorPeso = peso
        melhorTamanho = tamanho
      }
    }
  }

  return melhor
}

function matchesDoCandidato(alvo: string, candidato: CandidatoMatch): ResultadoMatch[] {
  if (candidato.matchType === 'any') {
    return [{ id: candidato.id, keyword: '', matchType: 'any' }]
  }

  const encontrados: ResultadoMatch[] = []

  for (const bruta of candidato.keywords) {
    const keyword = normalizar(bruta)
    if (!keyword) continue

    const casou =
      candidato.matchType === 'exact' ? alvo === keyword : alvo.includes(keyword)

    if (casou) {
      encontrados.push({ id: candidato.id, keyword, matchType: candidato.matchType })
    }
  }

  return encontrados
}
