import 'server-only'
import { z } from 'zod'

const obrigatoria = z.string().trim().min(1)
const urlObrigatoria = z.url({ protocol: /^https?$/ })

const schema = z.object({
  SUPABASE_URL: urlObrigatoria,
  SUPABASE_SERVICE_ROLE_KEY: obrigatoria,
  IG_APP_ID: obrigatoria,
  IG_APP_SECRET: obrigatoria,
  WEBHOOK_VERIFY_TOKEN: obrigatoria,
  CRON_SECRET: obrigatoria,
  PANEL_USER: obrigatoria,
  PANEL_PASSWORD: obrigatoria,
  APP_URL: urlObrigatoria,
})

export type Env = z.infer<typeof schema>

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = schema.safeParse(source)

  if (!result.success) {
    const invalidas = result.error.issues.map((i) => i.path.join('.')).join(', ')
    throw new Error(`Variáveis de ambiente ausentes ou inválidas: ${invalidas}`)
  }

  return { ...result.data, APP_URL: result.data.APP_URL.replace(/\/+$/, '') }
}

let cache: Env | null = null

export function getEnv(): Env {
  cache ??= parseEnv(process.env)
  return cache
}
