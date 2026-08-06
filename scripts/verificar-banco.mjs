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

// Desde a Task 19 esta checagem só confirma EXISTÊNCIA (via pg_proc), sem
// chamar as funções de verdade — claim_queue_batch e reclaim_stale_queue
// mudam estado da fila, e uma verificação não pode arriscar interferir com
// uma drenagem em andamento.
for (const nome of [
  'claim_queue_batch',
  'reclaim_stale_queue',
  'try_lock_drain',
  'unlock_drain',
  'verificar_funcao_existe',
]) {
  const { data: existe, error: erro } = await db.rpc('verificar_funcao_existe', { p_nome: nome })
  if (erro || !existe) {
    console.error(`FALHA  ${nome}: ${erro?.message ?? 'função não encontrada'}`)
    falhas++
  } else {
    console.log(`ok     ${nome} existe`)
  }
}

// Coluna nova da Task 19 (dedupe do webhook por status).
const { error: statusErro } = await db.from('events').select('status').limit(0)
if (statusErro) {
  console.error(`FALHA  events.status: ${statusErro.message}`)
  falhas++
} else {
  console.log('ok     events.status existe')
}

// Teste de escrita real: é aqui que "permission denied" apareceria se os
// GRANTs não tivessem sido aplicados.
let idTeste = null
try {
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
    idTeste = escrita.id
  }
} finally {
  if (idTeste) {
    const { error: limpezaErro } = await db.from('automations').delete().eq('id', idTeste)
    if (limpezaErro) {
      console.error(`FALHA  limpeza do registro de teste: ${limpezaErro.message}`)
      falhas++
    } else {
      console.log('ok     limpeza do registro de teste')
    }
  }
}

console.log(falhas === 0 ? '\nBanco verificado com sucesso.' : `\n${falhas} falha(s).`)
process.exit(falhas === 0 ? 0 : 1)
