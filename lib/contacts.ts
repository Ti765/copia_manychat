import { supabaseAdmin } from './supabase'
import { buscarUsername } from './instagram'
import type { ContactState } from './types'

export interface ContatoRegistro {
  id: string
  ig_user_id: string
  username: string | null
  last_reply_at: string | null
  last_automation_id: string | null
  opted_out: boolean
  automation_paused: boolean
}

const CAMPOS =
  'id, ig_user_id, username, last_reply_at, last_automation_id, opted_out, automation_paused'

export async function buscarContato(igUserId: string): Promise<ContatoRegistro | null> {
  const { data, error } = await supabaseAdmin()
    .from('contacts')
    .select(CAMPOS)
    .eq('ig_user_id', igUserId)
    .maybeSingle()

  if (error) throw new Error(`Falha ao buscar contato: ${error.message}`)

  return (data as ContatoRegistro | null) ?? null
}

export async function garantirContato(
  igUserId: string,
  username?: string | null
): Promise<ContatoRegistro> {
  const existente = await buscarContato(igUserId)

  if (existente) {
    // Só preenche o @ se ainda não tínhamos — nunca sobrescreve com null.
    if (!existente.username && username) {
      await supabaseAdmin()
        .from('contacts')
        .update({ username, updated_at: new Date().toISOString() })
        .eq('id', existente.id)

      return { ...existente, username }
    }
    return existente
  }

  const { data, error } = await supabaseAdmin()
    .from('contacts')
    .insert({ ig_user_id: igUserId, username: username ?? null })
    .select(CAMPOS)
    .single()

  if (error) {
    // Corrida: dois eventos da mesma pessoa chegando juntos. O índice único
    // em ig_user_id rejeita o segundo; buscar de novo resolve.
    const recuperado = await buscarContato(igUserId)
    if (recuperado) return recuperado
    throw new Error(`Falha ao criar contato: ${error.message}`)
  }

  return data as ContatoRegistro
}

/**
 * Marca que a PESSOA falou. É esta data que abre a janela de 24h — nunca
 * confundir com last_message_from_me_at, que serve ao follow-up.
 */
export async function registrarRespostaDaPessoa(igUserId: string): Promise<void> {
  const { error } = await supabaseAdmin()
    .from('contacts')
    .update({ last_reply_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('ig_user_id', igUserId)

  if (error) throw new Error(`Falha ao registrar resposta da pessoa: ${error.message}`)
}

export async function registrarAutomacaoUsada(
  contactId: string,
  automationId: string
): Promise<void> {
  const { error } = await supabaseAdmin()
    .from('contacts')
    .update({ last_automation_id: automationId, updated_at: new Date().toISOString() })
    .eq('id', contactId)

  if (error) throw new Error(`Falha ao registrar automação usada: ${error.message}`)
}

export async function registrarEnvioMeu(contactId: string): Promise<void> {
  const { error } = await supabaseAdmin()
    .from('contacts')
    .update({
      last_message_from_me_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', contactId)

  if (error) throw new Error(`Falha ao registrar envio: ${error.message}`)
}

/**
 * O evento de DM e de resposta de story só traz o id numérico. Sem esta
 * busca o painel mostra números em vez do @. Melhor esforço DE VERDADE:
 * qualquer falha (Graph API ou banco) é engolida e logada — nunca pode
 * derrubar o processamento do evento por causa de um dado cosmético.
 */
export async function completarUsernameFaltante(
  contatoId: string,
  igUserId: string,
  token: string
): Promise<void> {
  try {
    const username = await buscarUsername(token, igUserId)
    if (!username) return

    const { error } = await supabaseAdmin()
      .from('contacts')
      .update({ username, updated_at: new Date().toISOString() })
      .eq('id', contatoId)

    if (error) throw new Error(error.message)
  } catch (erro) {
    console.error(
      '[contacts] falha ao completar username (melhor esforço, ignorado):',
      erro instanceof Error ? erro.message : String(erro)
    )
  }
}

export function paraEstadoRoteador(c: ContatoRegistro | null): ContactState | null {
  if (!c) return null

  return {
    igUserId: c.ig_user_id,
    lastAutomationId: c.last_automation_id,
    optedOut: c.opted_out,
    automationPaused: c.automation_paused,
  }
}
