/**
 * Limites confirmados na documentação oficial da Meta (spec, seção 16).
 * Estourar qualquer um faz a Meta recusar a mensagem no envio, e a falha
 * aparece como silêncio — nada na tela indica o motivo.
 */
export const IG_LIMITS = Object.freeze({
  /** Mensagem de texto: 1000 BYTES UTF-8, não caracteres. */
  TEXT_BYTES: 1000,
  /** Texto do button template: 640 caracteres. */
  TEMPLATE_TEXT_CHARS: 640,
  /** Título de botão: não documentado; adotamos o mesmo da quick reply. */
  BUTTON_TITLE_CHARS: 20,
  BUTTONS_MAX: 3,
  QUICK_REPLY_TITLE_CHARS: 20,
  QUICK_REPLIES_MAX: 13,
})

const encoder = new TextEncoder()

export function utf8Bytes(texto: string): number {
  return encoder.encode(texto).length
}

export function validarTexto(texto: string): string | null {
  if (!texto.trim()) return 'O texto não pode ficar vazio.'

  const bytes = utf8Bytes(texto)
  if (bytes > IG_LIMITS.TEXT_BYTES) {
    return `O texto tem ${bytes} bytes e o limite do Instagram é ${IG_LIMITS.TEXT_BYTES} bytes. Cada letra acentuada conta como 2.`
  }

  return null
}

export function validarTextoTemplate(texto: string): string | null {
  if (!texto.trim()) return 'O texto não pode ficar vazio.'

  if (texto.length > IG_LIMITS.TEMPLATE_TEXT_CHARS) {
    return `O texto tem ${texto.length} caracteres e o limite da mensagem com botão é ${IG_LIMITS.TEMPLATE_TEXT_CHARS} caracteres.`
  }

  return null
}

export function validarTituloBotao(titulo: string): string | null {
  if (!titulo.trim()) return 'O rótulo do botão não pode ficar vazio.'

  const tamanho = Array.from(titulo).length
  if (tamanho > IG_LIMITS.BUTTON_TITLE_CHARS) {
    return `O rótulo tem ${tamanho} caracteres e o limite é ${IG_LIMITS.BUTTON_TITLE_CHARS} caracteres.`
  }

  return null
}

export function truncarTitulo(titulo: string): string {
  return Array.from(titulo).slice(0, IG_LIMITS.QUICK_REPLY_TITLE_CHARS).join('')
}
