import { supabaseAdmin } from './supabase'

export interface ConfigApp {
  ig_user_id: string | null
  ig_username: string | null
  ig_name: string | null
  profile_picture_url: string | null
  access_token: string | null
  token_expires_at: string | null
  token_last_refresh_at: string | null
  token_last_error: string | null
  backfill_state: unknown
  created_at: string
}

export async function lerConfig(): Promise<ConfigApp> {
  const { data, error } = await supabaseAdmin()
    .from('config')
    .select('*')
    .eq('id', true)
    .single()

  if (error) throw new Error(`Falha ao ler a configuração: ${error.message}`)

  return data as ConfigApp
}

export async function gravarConfig(
  campos: Partial<ConfigApp> & Record<string, unknown>
): Promise<void> {
  const { error } = await supabaseAdmin()
    .from('config')
    .update({ ...campos, updated_at: new Date().toISOString() })
    .eq('id', true)

  if (error) throw new Error(`Falha ao gravar a configuração: ${error.message}`)
}

export function diasParaVencer(
  tokenExpiresAt: string | null,
  agora: Date
): number | null {
  if (!tokenExpiresAt) return null

  const ms = new Date(tokenExpiresAt).getTime() - agora.getTime()
  return Math.floor(ms / (24 * 60 * 60 * 1000))
}
