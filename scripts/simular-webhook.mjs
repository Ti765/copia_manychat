import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'

for (const linha of readFileSync('.env.local', 'utf8').split('\n')) {
  const [chave, ...resto] = linha.split('=')
  if (chave && resto.length) process.env[chave.trim()] = resto.join('=').trim()
}

const [, , tipo = 'comment', texto = 'quero'] = process.argv

const OWNER = process.env.IG_USER_ID_TESTE
if (!OWNER) {
  console.error('Defina IG_USER_ID_TESTE no .env.local com o ig_user_id da tabela config.')
  process.exit(1)
}

const agora = Date.now()

const corpo =
  tipo === 'comment'
    ? {
        object: 'instagram',
        entry: [
          {
            id: OWNER,
            changes: [
              {
                field: 'comments',
                value: {
                  id: `teste-comentario-${agora}`,
                  text: texto,
                  timestamp: new Date().toISOString(),
                  media: { id: 'teste-media-1' },
                  from: { id: 'teste-visitante-1', username: 'conta_de_teste' },
                },
              },
            ],
          },
        ],
      }
    : {
        object: 'instagram',
        entry: [
          {
            id: OWNER,
            messaging: [
              {
                sender: { id: 'teste-visitante-1' },
                recipient: { id: OWNER },
                message: { mid: `teste-mid-${agora}`, text: texto },
              },
            ],
          },
        ],
      }

const cru = JSON.stringify(corpo)
const assinatura =
  'sha256=' + createHmac('sha256', process.env.IG_APP_SECRET).update(cru, 'utf8').digest('hex')

const resposta = await fetch(`${process.env.APP_URL}/api/webhook`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-hub-signature-256': assinatura },
  body: cru,
})

console.log(`HTTP ${resposta.status}`, await resposta.text())
