import { NextResponse, type NextRequest } from 'next/server'
import { credencialValida, ehRotaPublica } from '@/lib/basic-auth'

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  if (ehRotaPublica(pathname)) return NextResponse.next()

  const usuario = process.env.PANEL_USER
  const senha = process.env.PANEL_PASSWORD

  // Sem usuario/senha configurados, credencialValida('', '') aceitaria um
  // header Basic cujo payload decodifica para ":" (usuario e senha vazios)
  // — o painel ficaria aberto para qualquer um que soubesse mandar esse
  // header. Falha fechado: env ausente é acesso negado, nunca liberado.
  if (
    usuario &&
    senha &&
    credencialValida(request.headers.get('authorization'), usuario, senha)
  ) {
    return NextResponse.next()
  }

  return new NextResponse('Acesso restrito', {
    status: 401,
    headers: { 'WWW-Authenticate': 'Basic realm="Gatilho Instagram", charset="UTF-8"' },
  })
}

export const config = {
  // Arquivos estáticos e imagens do Next ficam de fora para não pedir
  // senha em cada recurso da página.
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
