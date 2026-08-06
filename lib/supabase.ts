import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { getEnv } from './env'

let cliente: SupabaseClient | null = null

/**
 * Cliente com a service_role — ignora RLS por completo.
 * Só pode ser importado em código de servidor. Nunca em componente cliente.
 */
export function supabaseAdmin(): SupabaseClient {
  if (!cliente) {
    const env = getEnv()
    cliente = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  }
  return cliente
}
