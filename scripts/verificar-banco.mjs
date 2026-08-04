import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'node:fs'

for (const linha of readFileSync('.env.local', 'utf8').split('\n')) {
  const [chave, ...resto] = linha.split('=')
  if (chave && resto.length) process.env[chave.trim()] = resto.join('=').trim()
}

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
})

const tabelas = [
  'config', 'automations', 'contacts', 'followups', 'conversation_messages',
  'queue', 'events', 'lead_qualifiers', 'qualifier_questions', 'qualifier_options',
  'lead_qualification_sessions', 'lead_qualification_answers',
]

let falhas = 0

for (const tabela of tabelas) {
  const { error } = await db.from(tabela).select('*', { head: true, count: 'exact' })
  if (error) {
    console.error(`FALHA  ${tabela}: ${error.message}`)
    falhas++
  } else {
    console.log(`ok     ${tabela}`)
  }
}

// A linha única de config precisa existir
const { data: cfg, error: cfgErro } = await db.from('config').select('id')
if (cfgErro || cfg?.length !== 1) {
  console.error(`FALHA  config deveria ter exatamente 1 linha, tem ${cfg?.length ?? 'erro'}`)
  falhas++
} else {
  console.log('ok     config tem exatamente 1 linha')
}

// As funções de fila precisam existir e ser chamáveis
const { error: claimErro } = await db.rpc('claim_queue_batch', { p_limit: 1 })
if (claimErro) {
  console.error(`FALHA  claim_queue_batch: ${claimErro.message}`)
  falhas++
} else {
  console.log('ok     claim_queue_batch responde')
}

const { error: reclaimErro } = await db.rpc('reclaim_stale_queue')
if (reclaimErro) {
  console.error(`FALHA  reclaim_stale_queue: ${reclaimErro.message}`)
  falhas++
} else {
  console.log('ok     reclaim_stale_queue responde')
}

// Teste de escrita real: é aqui que "permission denied" apareceria se os
// GRANTs não tivessem sido aplicados.
const { data: escrita, error: escritaErro } = await db
  .from('automations')
  .insert({ name: 'teste de escrita' })
  .select('id')
  .single()

if (escritaErro) {
  console.error(`FALHA  escrita em automations: ${escritaErro.message}`)
  falhas++
} else {
  console.log('ok     escrita em automations')
  await db.from('automations').delete().eq('id', escrita.id)
  console.log('ok     limpeza do registro de teste')
}

console.log(falhas === 0 ? '\nBanco verificado com sucesso.' : `\n${falhas} falha(s).`)
process.exit(falhas === 0 ? 0 : 1)
