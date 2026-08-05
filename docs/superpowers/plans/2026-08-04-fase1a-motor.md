# Gatilho Instagram — Fase 1A: O Motor — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Construir o backend completo do Gatilho Instagram — schema do banco, webhook validado, roteador de eventos, fila com trava atômica, cliente da API do Instagram e OAuth — de modo que uma automação inserida no banco faça uma DM real sair quando alguém comenta a palavra-chave.

**Architecture:** Quatro peças com fronteiras rígidas: a **Borda** (`app/api/webhook`) valida assinatura e descarta duplicata; o **Roteador** (`lib/router.ts`) é função pura que decide quem responde sem tocar em rede ou banco; o **Motor** (`lib/queue.ts` + `lib/instagram.ts` + `app/api/queue/drain`) enfileira, trava atomicamente e envia; o **Cérebro** (IA) não existe nesta fase. Regra invariável: nada envia mensagem direto — todo envio passa pela fila.

**Tech Stack:** Next.js 16 (App Router, TypeScript), Tailwind v4, Supabase (Postgres + pg_cron + pg_net), Vitest, API do Instagram com Login do Instagram v25.0.

## Global Constraints

Estes valores valem para todas as tarefas. Copiados literalmente da spec (`docs/superpowers/specs/2026-08-03-gatilho-instagram-design.md`).

- **Base da API:** `https://graph.instagram.com`, versão **v25.0**. OAuth em `https://www.instagram.com/oauth/authorize` e `https://api.instagram.com/oauth/access_token`.
- **Campos de webhook assinados:** `comments,messages` — **nunca** `message_echoes` (seção 16 da spec).
- **Limites da Meta:** texto `1000` **bytes** UTF-8; texto de button template `640` caracteres; título de botão e de quick reply `20` caracteres; máximo `13` quick replies; máximo `3` botões.
- **Prazos:** janela de `24h` desde a última mensagem **da pessoa** para envios de mensagem; `7 dias` desde o comentário para resposta privada; apenas **uma** resposta privada por comentário.
- **Ritmo de envio:** ~`2` por segundo, teto de `200` DMs/hora.
- **Resgate de linha travada:** `sending` há mais de `5 minutos` volta para `pending`.
- **Tentativas:** erro temporário (429, 5xx, rede) até `3` tentativas com espera crescente; erro definitivo desiste na primeira.
- **Fuso:** banco em UTC; toda exibição em `America/Sao_Paulo` via um único helper.
- **Segredos:** `SUPABASE_SERVICE_ROLE_KEY` só no servidor, nunca com prefixo `NEXT_PUBLIC`. Token do Instagram vive na tabela `config`, nunca em variável de ambiente.
- **Idioma:** todo texto de interface, mensagem de erro e commit em português.
- **Next 16:** `middleware.ts` não existe — o arquivo é `proxy.ts` exportando `proxy`. `params`, `searchParams` e `cookies()` são assíncronos (`await`).

## File Structure

| Arquivo | Responsabilidade |
|---|---|
| `db/schema.sql` | As 12 tabelas, travas de unicidade, RLS, grants, funções de fila |
| `db/cron.sql` | Os agendamentos pg_cron (drenagem, manutenção, refresh de token) |
| `lib/env.ts` | Lê e valida variáveis de ambiente uma única vez |
| `lib/supabase.ts` | Cliente `service_role` (apenas servidor) |
| `lib/datetime.ts` | Formatação em `America/Sao_Paulo` |
| `lib/limits.ts` | Limites da Meta + validação por bytes |
| `lib/matching.ts` | Normalização e match de palavra-chave com desempate |
| `lib/types.ts` | Tipos compartilhados entre roteador, fila e cliente da API |
| `lib/router.ts` | Cascata de decisão (função pura, sem I/O) |
| `lib/signature.ts` | HMAC-SHA256 do webhook, comparação em tempo constante |
| `lib/instagram.ts` | Todas as chamadas à Graph API, com degradação graciosa |
| `lib/queue.ts` | Enfileirar, travar, classificar erro, checar janela |
| `lib/contacts.ts` | Upsert de contato e busca do @ em melhor esforço |
| `app/api/webhook/route.ts` | GET handshake + POST de eventos |
| `app/api/queue/drain/route.ts` | Worker de drenagem |
| `app/api/oauth/callback/route.ts` | Troca de código por token + assinatura de webhooks |
| `app/api/cron/refresh-token/route.ts` | Renovação semanal do token |
| `proxy.ts` | Basic Auth com lista de exceções |

---

## Task 1: Scaffold, identidade visual e o primeiro teste

**Files:**
- Create: `package.json`, `tsconfig.json`, `next.config.ts`, `app/layout.tsx`, `app/globals.css`, `app/page.tsx`, `vitest.config.ts`
- Create: `lib/datetime.ts`
- Test: `tests/datetime.test.ts`

**Interfaces:**
- Consumes: nada (primeira tarefa)
- Produces: `formatSaoPaulo(date: Date | string): string` e `formatSaoPauloShort(date: Date | string): string` de `lib/datetime.ts`

- [ ] **Step 1: Criar o projeto Next**

Rodar na raiz `c:\projetos\copia_manychat` (a pasta já tem `.git`, `docs/` e `.gitignore` — o `create-next-app` precisa aceitar diretório não vazio):

```bash
npx create-next-app@latest . --typescript --tailwind --app --no-src-dir --no-eslint --use-npm --yes
```

Se ele reclamar de diretório não vazio, criar em pasta temporária e mover:

```bash
npx create-next-app@latest .tmp-app --typescript --tailwind --app --no-src-dir --no-eslint --use-npm --yes
cp -r .tmp-app/. . && rm -rf .tmp-app
```

- [ ] **Step 2: Instalar dependências do projeto**

```bash
npm install @supabase/supabase-js zod
npm install -D vitest
```

- [ ] **Step 3: Configurar o Vitest**

Criar `vitest.config.ts`:

```typescript
import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
  resolve: {
    alias: { '@': resolve(__dirname, '.') },
  },
})
```

Adicionar em `package.json`, dentro de `"scripts"`:

```json
"test": "vitest run",
"test:watch": "vitest"
```

- [ ] **Step 4: Escrever o teste que falha**

Criar `tests/datetime.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { formatSaoPaulo, formatSaoPauloShort } from '@/lib/datetime'

describe('formatSaoPaulo', () => {
  it('converte UTC para o horário de São Paulo', () => {
    // 14:02 UTC = 11:02 em São Paulo (UTC-3)
    expect(formatSaoPaulo('2026-08-04T14:02:00Z')).toBe('04/08/2026 11:02')
  })

  it('volta um dia quando a conversão cruza a meia-noite', () => {
    // 02:30 UTC do dia 4 = 23:30 do dia 3 em São Paulo
    expect(formatSaoPaulo('2026-08-04T02:30:00Z')).toBe('03/08/2026 23:30')
  })

  it('aceita objeto Date além de string', () => {
    expect(formatSaoPaulo(new Date('2026-08-04T14:02:00Z'))).toBe('04/08/2026 11:02')
  })

  it('formato curto mostra só hora e minuto', () => {
    expect(formatSaoPauloShort('2026-08-04T14:02:00Z')).toBe('11:02')
  })
})
```

- [ ] **Step 5: Rodar o teste e confirmar que falha**

Run: `npm test`
Expected: FAIL — `Cannot find module '@/lib/datetime'`

- [ ] **Step 6: Implementar o helper**

Criar `lib/datetime.ts`:

```typescript
const TIMEZONE = 'America/Sao_Paulo'

function toDate(value: Date | string): Date {
  return typeof value === 'string' ? new Date(value) : value
}

export function formatSaoPaulo(value: Date | string): string {
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(toDate(value))

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`
}

export function formatSaoPauloShort(value: Date | string): string {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(toDate(value))
}
```

- [ ] **Step 7: Rodar o teste e confirmar que passa**

Run: `npm test`
Expected: PASS — 4 testes

- [ ] **Step 8: Aplicar a identidade visual**

Substituir todo o conteúdo de `app/globals.css`:

```css
@import "tailwindcss";

@theme {
  --color-marca: #1B43FF;
  --color-marca-escura: #0A27CC;
  --color-preto: #0A0A0A;
  --font-sans: var(--font-montserrat), ui-sans-serif, system-ui, sans-serif;
}

body {
  background-color: #ffffff;
  color: var(--color-preto);
}
```

Substituir todo o conteúdo de `app/layout.tsx`:

```typescript
import type { Metadata } from 'next'
import { Montserrat } from 'next/font/google'
import './globals.css'

const montserrat = Montserrat({
  subsets: ['latin'],
  weight: ['400', '500', '700'],
  variable: '--font-montserrat',
})

export const metadata: Metadata = {
  title: 'Gatilho Instagram',
  description: 'Automação de comentário para DM no Instagram',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" className={montserrat.variable}>
      <body className="font-sans antialiased">{children}</body>
    </html>
  )
}
```

Substituir todo o conteúdo de `app/page.tsx` por um marcador provisório (o painel real é o Plano 1B):

```typescript
export default function Home() {
  return (
    <main className="p-8">
      <h1 className="text-2xl font-bold text-preto">Gatilho Instagram</h1>
      <p className="mt-2 text-neutral-600">Motor em construção.</p>
    </main>
  )
}
```

- [ ] **Step 9: Confirmar que o projeto compila**

Run: `npx tsc --noEmit && npm run build`
Expected: sem erros de tipo, build concluído

- [ ] **Step 10: Commit**

```bash
git add -A
git commit -m "Cria scaffold do Next com identidade visual e helper de fuso

Projeto Next 16 com App Router, Tailwind v4 e Vitest configurados.
Identidade visual da marca (#1B43FF, #0A27CC, #0A0A0A, Montserrat)
aplicada no tema. Helper de data trava a exibição em America/Sao_Paulo,
com teste cobrindo a virada de dia — o servidor roda em UTC e formatar
data solta pelo código é como o horário errado vaza para a tela."
```

---

## Task 2: Variáveis de ambiente e cliente do Supabase

**Files:**
- Create: `lib/env.ts`, `lib/supabase.ts`, `.env.example`, `.env.local`
- Test: `tests/env.test.ts`

**Interfaces:**
- Consumes: nada
- Produces:
  - `getEnv(): Env` de `lib/env.ts`, onde `Env` tem as chaves `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `IG_APP_ID`, `IG_APP_SECRET`, `WEBHOOK_VERIFY_TOKEN`, `CRON_SECRET`, `PANEL_USER`, `PANEL_PASSWORD`, `APP_URL` (todas `string`)
  - `supabaseAdmin(): SupabaseClient` de `lib/supabase.ts`

- [ ] **Step 1: Escrever o teste que falha**

Criar `tests/env.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { parseEnv } from '@/lib/env'

const completo = {
  SUPABASE_URL: 'https://abc.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'chave-servico',
  IG_APP_ID: '123',
  IG_APP_SECRET: 'segredo',
  WEBHOOK_VERIFY_TOKEN: 'verifica',
  CRON_SECRET: 'cron',
  PANEL_USER: 'dono',
  PANEL_PASSWORD: 'senha',
  APP_URL: 'https://app.vercel.app',
}

describe('parseEnv', () => {
  it('aceita um ambiente completo', () => {
    expect(parseEnv(completo).IG_APP_ID).toBe('123')
  })

  it('falha citando o nome da variável ausente', () => {
    const { IG_APP_SECRET, ...incompleto } = completo
    expect(() => parseEnv(incompleto)).toThrow(/IG_APP_SECRET/)
  })

  it('falha quando a variável existe mas está vazia', () => {
    expect(() => parseEnv({ ...completo, CRON_SECRET: '' })).toThrow(/CRON_SECRET/)
  })

  it('remove a barra final do APP_URL para não gerar URL com barra dupla', () => {
    expect(parseEnv({ ...completo, APP_URL: 'https://app.vercel.app/' }).APP_URL).toBe(
      'https://app.vercel.app'
    )
  })
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

Run: `npm test tests/env.test.ts`
Expected: FAIL — `Cannot find module '@/lib/env'`

- [ ] **Step 3: Implementar a validação**

Criar `lib/env.ts`:

```typescript
import { z } from 'zod'

const obrigatoria = z.string().trim().min(1)

const schema = z.object({
  SUPABASE_URL: obrigatoria,
  SUPABASE_SERVICE_ROLE_KEY: obrigatoria,
  IG_APP_ID: obrigatoria,
  IG_APP_SECRET: obrigatoria,
  WEBHOOK_VERIFY_TOKEN: obrigatoria,
  CRON_SECRET: obrigatoria,
  PANEL_USER: obrigatoria,
  PANEL_PASSWORD: obrigatoria,
  APP_URL: obrigatoria,
})

export type Env = z.infer<typeof schema>

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = schema.safeParse(source)

  if (!result.success) {
    const faltando = result.error.issues.map((i) => i.path.join('.')).join(', ')
    throw new Error(`Variáveis de ambiente ausentes ou vazias: ${faltando}`)
  }

  return { ...result.data, APP_URL: result.data.APP_URL.replace(/\/+$/, '') }
}

let cache: Env | null = null

export function getEnv(): Env {
  cache ??= parseEnv(process.env)
  return cache
}
```

- [ ] **Step 4: Rodar o teste e confirmar que passa**

Run: `npm test tests/env.test.ts`
Expected: PASS — 4 testes

- [ ] **Step 5: Criar o cliente do Supabase**

Criar `lib/supabase.ts`:

```typescript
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
```

- [ ] **Step 6: Criar os arquivos de ambiente**

Criar `.env.example` (este vai para o git — sem valores reais):

```bash
SUPABASE_URL=https://SEU-PROJETO.supabase.co
SUPABASE_SERVICE_ROLE_KEY=
IG_APP_ID=
IG_APP_SECRET=
WEBHOOK_VERIFY_TOKEN=
CRON_SECRET=
PANEL_USER=
PANEL_PASSWORD=
APP_URL=http://localhost:3000
```

Criar `.env.local` com o mesmo conteúdo (este NÃO vai para o git — o `.gitignore` já cobre `.env*` com exceção do `.env.example`). Os valores reais serão preenchidos na Task 3 e no Plano 1B.

- [ ] **Step 7: Confirmar que o `.env.local` está fora do git**

Run: `git status --short && git check-ignore -v .env.local`
Expected: `.env.local` não aparece em `git status`; o `check-ignore` confirma a regra que o ignora

- [ ] **Step 8: Commit**

```bash
git add lib/env.ts lib/supabase.ts .env.example tests/env.test.ts
git commit -m "Adiciona validação de ambiente e cliente do Supabase

parseEnv falha na largada citando o nome da variável ausente, em vez de
deixar o app subir e quebrar no meio de um envio com 'undefined'.
Remove barra final do APP_URL porque ela geraria redirect URI com barra
dupla — e o OAuth do Instagram compara a URI byte a byte.

Cliente do Supabase usa service_role e é isolado em módulo de servidor;
a chave nunca recebe prefixo NEXT_PUBLIC."
```

---

## Task 3: Schema do banco

**Files:**
- Create: `db/schema.sql`
- Test: verificação real contra o Supabase (passo 5)

**Interfaces:**
- Consumes: `supabaseAdmin()` da Task 2
- Produces: as 12 tabelas, as funções `claim_queue_batch(p_limit int)` e `reclaim_stale_queue()`, e a linha única de `config`

- [ ] **Step 1: Escrever o schema**

Criar `db/schema.sql`:

```sql
-- Gatilho Instagram — schema completo (Fase 1, 2 e 3)
-- Criado de uma vez para não exigir migration nas fases seguintes.

create extension if not exists pgcrypto;

-- ============================================================
-- CONFIG (uma única linha)
-- ============================================================
create table if not exists config (
  id                    boolean primary key default true,
  ig_user_id            text,
  ig_username           text,
  ig_name               text,
  profile_picture_url   text,
  access_token          text,
  token_expires_at      timestamptz,
  token_last_refresh_at timestamptz,
  token_last_error      text,
  backfill_state        jsonb,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint config_linha_unica check (id)
);

insert into config (id) values (true) on conflict (id) do nothing;

-- ============================================================
-- AUTOMATIONS
-- ============================================================
create table if not exists automations (
  id                       uuid primary key default gen_random_uuid(),
  name                     text not null,
  is_active                boolean not null default false,
  trigger_comment          boolean not null default true,
  trigger_story            boolean not null default false,
  trigger_dm               boolean not null default false,
  keywords                 text[] not null default '{}',
  match_type               text not null default 'contains'
                             check (match_type in ('contains', 'exact', 'any')),
  media_id                 text,
  public_reply_enabled     boolean not null default false,
  public_reply_variations  text[] not null default '{}',
  welcome_dm               text,
  quick_reply_label        text,
  link_text                text,
  link_button_label        text,
  link_url                 text,
  reminder_enabled         boolean not null default false,
  reminder_text            text,
  reminder_delay_minutes   integer not null default 60,
  ai_enabled               boolean not null default false,
  ai_business_context      text,
  ai_followup_enabled      boolean not null default false,
  ai_followup_after_hours  integer not null default 6,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);

create index if not exists automations_ativas_idx on automations (is_active)
  where is_active;

-- ============================================================
-- CONTACTS
-- ============================================================
create table if not exists contacts (
  id                       uuid primary key default gen_random_uuid(),
  ig_user_id               text not null unique,
  username                 text,
  first_contact_at         timestamptz not null default now(),
  last_reply_at            timestamptz,
  last_message_from_me_at  timestamptz,
  last_automation_id       uuid references automations (id) on delete set null,
  lead_status              text check (lead_status in ('lead_quente', 'curioso', 'suporte', 'spam')),
  lead_reason              text,
  automation_paused        boolean not null default false,
  paused_at                timestamptz,
  opted_out                boolean not null default false,
  opted_out_at             timestamptz,
  tags                     text[] not null default '{}',
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);

-- ============================================================
-- FOLLOWUPS (materializados quando a janela de 24h abre)
-- ============================================================
create table if not exists followups (
  id             uuid primary key default gen_random_uuid(),
  automation_id  uuid not null references automations (id) on delete cascade,
  contact_id     uuid not null references contacts (id) on delete cascade,
  step_order     integer not null,
  kind           text not null check (kind in ('link', 'reminder')),
  text           text,
  button_label   text,
  button_url     text,
  delay_minutes  integer not null default 0,
  created_at     timestamptz not null default now()
);

-- ============================================================
-- CONVERSATION_MESSAGES (memória da IA — Fase 2)
-- ============================================================
create table if not exists conversation_messages (
  id          uuid primary key default gen_random_uuid(),
  contact_id  uuid not null references contacts (id) on delete cascade,
  role        text not null check (role in ('user', 'assistant')),
  content     text not null,
  created_at  timestamptz not null default now()
);

create index if not exists conversation_messages_contato_idx
  on conversation_messages (contact_id, created_at);

-- ============================================================
-- QUEUE
-- ============================================================
create table if not exists queue (
  id                    uuid primary key default gen_random_uuid(),
  contact_id            uuid references contacts (id) on delete cascade,
  contact_ig_id         text,
  automation_id         uuid references automations (id) on delete cascade,
  qualifier_session_id  uuid,
  kind                  text not null check (kind in (
                          'public_reply', 'private_reply', 'dm', 'link', 'reminder',
                          'ai_reply', 'qualifier_question', 'qualifier_final', 'manual')),
  comment_id            text,
  media_id              text,
  comment_created_at    timestamptz,
  payload               jsonb not null,
  status                text not null default 'pending'
                          check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts              integer not null default 0,
  claimed_at            timestamptz,
  scheduled_for         timestamptz,
  sent_at               timestamptz,
  error                 text,
  requires_open_window  boolean not null default true,
  created_at            timestamptz not null default now()
);

-- TRAVA 1: uma reação por comentário por tipo.
-- Resposta pública e resposta privada do mesmo comentário coexistem,
-- mas nenhuma delas pode ser enfileirada duas vezes.
create unique index if not exists queue_comentario_tipo_unico
  on queue (comment_id, kind)
  where comment_id is not null;

-- TRAVA 2: uma DM por pessoa por post por automação.
-- COALESCE é obrigatório: automação de DM/story tem media_id nulo, e o
-- Postgres nunca considera dois NULL iguais num índice único — sem ele a
-- trava não pegaria duplicata nesse caminho.
create unique index if not exists queue_dm_por_pessoa_por_post_unica
  on queue (automation_id, contact_ig_id, coalesce(media_id, 'sem-post'))
  where kind = 'private_reply';

create index if not exists queue_pendentes_idx
  on queue (status, scheduled_for)
  where status = 'pending';

create index if not exists queue_travadas_idx
  on queue (status, claimed_at)
  where status = 'sending';

create index if not exists queue_enviadas_recentes_idx
  on queue (sent_at)
  where status = 'sent';

-- ============================================================
-- EVENTS
-- ============================================================
create table if not exists events (
  id             uuid primary key default gen_random_uuid(),
  external_id    text not null unique,
  type           text not null check (type in ('comment', 'message', 'postback')),
  contact_ig_id  text,
  handled_by     text,
  decision       text,
  raw            jsonb not null,
  created_at     timestamptz not null default now()
);

create index if not exists events_recentes_idx on events (created_at desc);

-- ============================================================
-- QUALIFICADOR (Fase 3 — criado agora para evitar migration)
-- ============================================================
create table if not exists lead_qualifiers (
  id                         uuid primary key default gen_random_uuid(),
  name                       text not null,
  is_active                  boolean not null default false,
  trigger_type               text not null default 'keyword'
                               check (trigger_type in ('keyword', 'ai_intent')),
  keywords                   text[] not null default '{}',
  intro_message              text,
  threshold_warm             integer not null default 3,
  threshold_hot              integer not null default 6,
  message_cold               text,
  message_warm               text,
  message_hot                text,
  whatsapp_number            text,
  whatsapp_message           text,
  allow_requalify_after_days integer,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now()
);

create table if not exists qualifier_questions (
  id            uuid primary key default gen_random_uuid(),
  qualifier_id  uuid not null references lead_qualifiers (id) on delete cascade,
  position      integer not null,
  text          text not null,
  created_at    timestamptz not null default now()
);

create table if not exists qualifier_options (
  id           uuid primary key default gen_random_uuid(),
  question_id  uuid not null references qualifier_questions (id) on delete cascade,
  position     integer not null,
  label        text not null,
  points       integer not null default 0,
  created_at   timestamptz not null default now()
);

create table if not exists lead_qualification_sessions (
  id                  uuid primary key default gen_random_uuid(),
  qualifier_id        uuid not null references lead_qualifiers (id) on delete cascade,
  contact_id          uuid not null references contacts (id) on delete cascade,
  current_question_id uuid references qualifier_questions (id) on delete set null,
  score               integer not null default 0,
  status              text not null default 'em_andamento'
                        check (status in ('em_andamento', 'concluida', 'abandonada', 'incompleta')),
  classification      text check (classification in ('frio', 'morno', 'quente')),
  ai_summary          text,
  misunderstand_count integer not null default 0,
  last_question_sent_at timestamptz,
  completed_at        timestamptz,
  created_at          timestamptz not null default now()
);

-- TRAVA 4: uma sessão em andamento por qualificador por contato.
create unique index if not exists sessao_em_andamento_unica
  on lead_qualification_sessions (qualifier_id, contact_id)
  where status = 'em_andamento';

create table if not exists lead_qualification_answers (
  id           uuid primary key default gen_random_uuid(),
  session_id   uuid not null references lead_qualification_sessions (id) on delete cascade,
  question_id  uuid not null references qualifier_questions (id) on delete cascade,
  option_id    uuid references qualifier_options (id) on delete set null,
  raw_text     text,
  points       integer not null default 0,
  created_at   timestamptz not null default now()
);

-- ============================================================
-- TRAVA 6: claim atômico da fila
-- FOR UPDATE SKIP LOCKED garante que dois workers concorrentes nunca
-- peguem a mesma linha: quem não conseguir o lock simplesmente pula.
-- ============================================================
create or replace function claim_queue_batch(p_limit integer)
returns setof queue
language sql
as $$
  update queue
     set status = 'sending',
         claimed_at = now(),
         attempts = attempts + 1
   where id in (
     select id
       from queue
      where status = 'pending'
        and (scheduled_for is null or scheduled_for <= now())
      order by created_at
      limit p_limit
      for update skip locked
   )
  returning *;
$$;

-- Resgate de linha travada: execução cortada pela Vercel depois de travar
-- a linha e antes de confirmar o envio deixaria a mensagem com dono
-- fantasma. Depois de 5 minutos, volta para a fila.
create or replace function reclaim_stale_queue()
returns integer
language sql
as $$
  with resgatadas as (
    update queue
       set status = 'pending',
           claimed_at = null
     where status = 'sending'
       and claimed_at < now() - interval '5 minutes'
    returning 1
  )
  select coalesce(count(*), 0)::integer from resgatadas;
$$;

-- ============================================================
-- RLS: ligado em todas, sem nenhuma política.
-- Ninguém acessa pelo navegador; só o servidor com service_role,
-- que ignora RLS por definição.
-- ============================================================
alter table config                      enable row level security;
alter table automations                 enable row level security;
alter table contacts                    enable row level security;
alter table followups                   enable row level security;
alter table conversation_messages       enable row level security;
alter table queue                       enable row level security;
alter table events                      enable row level security;
alter table lead_qualifiers             enable row level security;
alter table qualifier_questions         enable row level security;
alter table qualifier_options           enable row level security;
alter table lead_qualification_sessions enable row level security;
alter table lead_qualification_answers  enable row level security;

-- ============================================================
-- GRANTS: cobrem o caso de o projeto ter sido criado com
-- "Automatically expose new tables" desmarcado, que deixa a
-- service_role sem permissão de escrita (erro "permission denied").
-- ============================================================
grant usage on schema public to service_role;
grant all on all tables    in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant all on all functions in schema public to service_role;

alter default privileges in schema public grant all on tables    to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant all on functions to service_role;
```

- [ ] **Step 2: Aplicar o schema no Supabase**

Este passo é do dono do projeto, no navegador. Abrir o projeto no Supabase → **SQL Editor** → **New query** → colar o conteúdo inteiro de `db/schema.sql` → **Run**.

Resultado esperado: `Success. No rows returned`.

- [ ] **Step 3: Preencher as credenciais do Supabase no `.env.local`**

No Supabase: **Project Settings → API**. Copiar `Project URL` para `SUPABASE_URL` e a chave `service_role` (não a `anon`) para `SUPABASE_SERVICE_ROLE_KEY` em `.env.local`.

Preencher também os valores que já podem ser gerados agora:

```bash
WEBHOOK_VERIFY_TOKEN=$(openssl rand -hex 16)
CRON_SECRET=$(openssl rand -hex 32)
```

`IG_APP_ID`, `IG_APP_SECRET`, `PANEL_USER` e `PANEL_PASSWORD` ficam pendentes até o Plano 1B. Para não travar o `getEnv()` nesta fase, preencher com marcadores provisórios (`pendente`).

- [ ] **Step 4: Escrever o script de verificação**

Criar `scripts/verificar-banco.mjs`:

```javascript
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
```

- [ ] **Step 5: Rodar a verificação**

Run: `node scripts/verificar-banco.mjs`
Expected: todas as linhas com `ok`, terminando em `Banco verificado com sucesso.` e código de saída 0

Se aparecer `permission denied`, a seção de GRANTs do schema não foi aplicada — rodar de novo apenas aquele bloco no SQL Editor.

- [ ] **Step 6: Commit**

```bash
git add db/schema.sql scripts/verificar-banco.mjs
git commit -m "Adiciona schema completo do banco e verificação de aplicação

As 12 tabelas criadas de uma vez (incluindo as do qualificador, da Fase 3)
para não exigir migration depois. RLS ligado em todas sem nenhuma
política: acesso só pelo servidor com service_role.

As travas que sustentam o app:
- queue (comment_id, kind): resposta pública e DM do mesmo comentário
  coexistem, mas nenhuma duplica.
- queue (automation_id, contact_ig_id, COALESCE(media_id, 'sem-post')):
  uma DM por pessoa por post. O COALESCE é obrigatório porque automação
  de DM/story tem media_id nulo e o Postgres não trata NULL como igual
  a NULL em índice único.
- claim_queue_batch usa FOR UPDATE SKIP LOCKED para que dois workers
  concorrentes nunca peguem a mesma linha.
- reclaim_stale_queue devolve à fila o que ficou travado em 'sending'
  por mais de 5 minutos (execução cortada no meio pela Vercel).

O script de verificação testa escrita real, que é onde 'permission
denied' aparece quando os GRANTs para service_role faltam."
```

---

## Task 4: Limites da Meta

**Files:**
- Create: `lib/limits.ts`
- Test: `tests/limits.test.ts`

**Interfaces:**
- Consumes: nada
- Produces de `lib/limits.ts`:
  - `IG_LIMITS` (objeto congelado: `TEXT_BYTES: 1000`, `TEMPLATE_TEXT_CHARS: 640`, `BUTTON_TITLE_CHARS: 20`, `BUTTONS_MAX: 3`, `QUICK_REPLY_TITLE_CHARS: 20`, `QUICK_REPLIES_MAX: 13`)
  - `utf8Bytes(texto: string): number`
  - `validarTexto(texto: string): string | null` — devolve a mensagem de erro em português, ou `null` se válido
  - `validarTextoTemplate(texto: string): string | null`
  - `validarTituloBotao(titulo: string): string | null`
  - `truncarTitulo(titulo: string): string`

- [ ] **Step 1: Escrever o teste que falha**

Criar `tests/limits.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import {
  IG_LIMITS,
  utf8Bytes,
  validarTexto,
  validarTextoTemplate,
  validarTituloBotao,
  truncarTitulo,
} from '@/lib/limits'

describe('utf8Bytes', () => {
  it('conta 1 byte por caractere ASCII', () => {
    expect(utf8Bytes('link')).toBe(4)
  })

  it('conta 2 bytes por caractere acentuado', () => {
    // 'ção' = 3 caracteres: c(1) + ç(2) + ã(2) + o(1)? Não — são c,ç,ã,o?
    // 'ção' tem 3 caracteres: ç(2 bytes) + ã(2 bytes) + o(1 byte) = 5 bytes
    expect(utf8Bytes('ção')).toBe(5)
  })

  it('conta 4 bytes por emoji', () => {
    expect(utf8Bytes('🔥')).toBe(4)
  })
})

describe('validarTexto', () => {
  it('aceita texto dentro do limite', () => {
    expect(validarTexto('Oi! Aqui está o link.')).toBeNull()
  })

  it('recusa texto vazio', () => {
    expect(validarTexto('')).toMatch(/vazi/i)
  })

  it('recusa texto acima de 1000 bytes', () => {
    expect(validarTexto('a'.repeat(1001))).toMatch(/1000 bytes/)
  })

  it('recusa por BYTES, nao por caracteres: 501 acentuadas passam de 1000 bytes', () => {
    const texto = 'ç'.repeat(501) // 501 caracteres, 1002 bytes
    expect(texto.length).toBeLessThan(IG_LIMITS.TEXT_BYTES)
    expect(validarTexto(texto)).toMatch(/1000 bytes/)
  })
})

describe('validarTextoTemplate', () => {
  it('aceita 640 caracteres exatos', () => {
    expect(validarTextoTemplate('a'.repeat(640))).toBeNull()
  })

  it('recusa 641 caracteres', () => {
    expect(validarTextoTemplate('a'.repeat(641))).toMatch(/640 caracteres/)
  })

  it('conta caracteres, nao bytes: 640 acentuadas sao validas', () => {
    expect(validarTextoTemplate('ç'.repeat(640))).toBeNull()
  })
})

describe('validarTituloBotao', () => {
  it('aceita 20 caracteres exatos', () => {
    expect(validarTituloBotao('a'.repeat(20))).toBeNull()
  })

  it('recusa 21 caracteres', () => {
    expect(validarTituloBotao('a'.repeat(21))).toMatch(/20 caracteres/)
  })

  it('recusa titulo vazio', () => {
    expect(validarTituloBotao('   ')).toMatch(/vazi/i)
  })
})

describe('truncarTitulo', () => {
  it('deixa intacto o que cabe', () => {
    expect(truncarTitulo('Quero o link')).toBe('Quero o link')
  })

  it('corta em 20 caracteres', () => {
    expect(truncarTitulo('a'.repeat(30))).toHaveLength(20)
  })
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

Run: `npm test tests/limits.test.ts`
Expected: FAIL — `Cannot find module '@/lib/limits'`

- [ ] **Step 3: Implementar**

Criar `lib/limits.ts`:

```typescript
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

  if (titulo.length > IG_LIMITS.BUTTON_TITLE_CHARS) {
    return `O rótulo tem ${titulo.length} caracteres e o limite é ${IG_LIMITS.BUTTON_TITLE_CHARS}.`
  }

  return null
}

export function truncarTitulo(titulo: string): string {
  return titulo.slice(0, IG_LIMITS.QUICK_REPLY_TITLE_CHARS)
}
```

- [ ] **Step 4: Rodar o teste e confirmar que passa**

Run: `npm test tests/limits.test.ts`
Expected: PASS — 15 testes

- [ ] **Step 5: Commit**

```bash
git add lib/limits.ts tests/limits.test.ts
git commit -m "Adiciona validacao dos limites de mensagem do Instagram"
```

O corpo da mensagem de commit deve registrar: valores confirmados na documentação oficial; o limite de texto é 1000 **bytes**, não caracteres, e em português cada acentuada consome 2, então 501 `ç` estouram o limite mesmo parecendo metade dele; sem essa validação a Meta recusa no envio e a falha aparece como silêncio.

---

## Task 5: Match de palavra-chave

**Files:**
- Create: `lib/matching.ts`
- Test: `tests/matching.test.ts`

**Interfaces:**
- Consumes: nada
- Produces de `lib/matching.ts`:
  - `type MatchType = 'contains' | 'exact' | 'any'`
  - `interface CandidatoMatch { id: string; keywords: string[]; matchType: MatchType }`
  - `interface ResultadoMatch { id: string; keyword: string; matchType: MatchType }`
  - `normalizar(texto: string): string`
  - `escolherMatch(texto: string, candidatos: CandidatoMatch[]): ResultadoMatch | null`

- [ ] **Step 1: Escrever o teste que falha**

Criar `tests/matching.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { normalizar, escolherMatch, type CandidatoMatch } from '@/lib/matching'

describe('normalizar', () => {
  it('passa para minusculas', () => {
    expect(normalizar('QUERO')).toBe('quero')
  })

  it('remove acentos', () => {
    expect(normalizar('promoção')).toBe('promocao')
  })

  it('colapsa espacos repetidos e apara as pontas', () => {
    expect(normalizar('  quero   o  link  ')).toBe('quero o link')
  })

  it('remove pontuacao para nao atrapalhar o match exato', () => {
    expect(normalizar('quero!')).toBe('quero')
  })
})

describe('escolherMatch — contains', () => {
  const candidatos: CandidatoMatch[] = [
    { id: 'a', keywords: ['quero'], matchType: 'contains' },
  ]

  it('acha a palavra dentro da frase', () => {
    expect(escolherMatch('oi, eu quero saber mais', candidatos)?.id).toBe('a')
  })

  it('ignora diferenca de maiusculas e acentos', () => {
    const comAcento: CandidatoMatch[] = [
      { id: 'a', keywords: ['promoção'], matchType: 'contains' },
    ]
    expect(escolherMatch('tem PROMOCAO ainda?', comAcento)?.id).toBe('a')
  })

  it('devolve null quando nada casa', () => {
    expect(escolherMatch('bom dia', candidatos)).toBeNull()
  })
})

describe('escolherMatch — exact', () => {
  const candidatos: CandidatoMatch[] = [
    { id: 'a', keywords: ['quero'], matchType: 'exact' },
  ]

  it('casa quando o texto inteiro e a palavra', () => {
    expect(escolherMatch('QUERO', candidatos)?.id).toBe('a')
  })

  it('nao casa quando a palavra esta dentro de uma frase maior', () => {
    expect(escolherMatch('eu quero sim', candidatos)).toBeNull()
  })
})

describe('escolherMatch — any', () => {
  const candidatos: CandidatoMatch[] = [
    { id: 'a', keywords: [], matchType: 'any' },
  ]

  it('casa com qualquer texto', () => {
    expect(escolherMatch('qualquer coisa aqui', candidatos)?.id).toBe('a')
  })

  it('nao casa com texto vazio', () => {
    expect(escolherMatch('   ', candidatos)).toBeNull()
  })
})

describe('escolherMatch — desempate', () => {
  it('exact ganha de contains', () => {
    const candidatos: CandidatoMatch[] = [
      { id: 'contem', keywords: ['quero'], matchType: 'contains' },
      { id: 'exato', keywords: ['quero'], matchType: 'exact' },
    ]
    expect(escolherMatch('quero', candidatos)?.id).toBe('exato')
  })

  it('contains ganha de any', () => {
    const candidatos: CandidatoMatch[] = [
      { id: 'qualquer', keywords: [], matchType: 'any' },
      { id: 'contem', keywords: ['quero'], matchType: 'contains' },
    ]
    expect(escolherMatch('eu quero', candidatos)?.id).toBe('contem')
  })

  it('entre dois contains, a palavra-chave mais longa ganha', () => {
    const candidatos: CandidatoMatch[] = [
      { id: 'curta', keywords: ['quero'], matchType: 'contains' },
      { id: 'longa', keywords: ['quero o link'], matchType: 'contains' },
    ]
    expect(escolherMatch('quero o link por favor', candidatos)?.id).toBe('longa')
  })

  it('devolve qual palavra-chave casou, nao so a automacao', () => {
    const candidatos: CandidatoMatch[] = [
      { id: 'a', keywords: ['promo', 'desconto'], matchType: 'contains' },
    ]
    expect(escolherMatch('tem desconto?', candidatos)?.keyword).toBe('desconto')
  })

  it('ordem dos candidatos nao muda o resultado', () => {
    const base: CandidatoMatch[] = [
      { id: 'curta', keywords: ['quero'], matchType: 'contains' },
      { id: 'longa', keywords: ['quero o link'], matchType: 'contains' },
    ]
    const invertido = [...base].reverse()
    expect(escolherMatch('quero o link', base)?.id).toBe(
      escolherMatch('quero o link', invertido)?.id
    )
  })
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

Run: `npm test tests/matching.test.ts`
Expected: FAIL — `Cannot find module '@/lib/matching'`

- [ ] **Step 3: Implementar**

Criar `lib/matching.ts`:

```typescript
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
```

- [ ] **Step 4: Rodar o teste e confirmar que passa**

Run: `npm test tests/matching.test.ts`
Expected: PASS — 15 testes

- [ ] **Step 5: Commit**

```bash
git add lib/matching.ts tests/matching.test.ts
git commit -m "Adiciona match de palavra-chave com desempate deterministico"
```

O corpo do commit deve registrar: normaliza antes de comparar (minúsculas, sem acento, sem pontuação) senão "PROMOÇÃO!" não casaria com "promocao"; o desempate é exact > contains > any e, entre iguais, a palavra-chave mais longa; há um teste garantindo que inverter a ordem dos candidatos não muda o resultado — sem ele, qual automação responde dependeria da ordem em que o banco devolveu as linhas.

---

## Task 6: Assinatura do webhook

**Files:**
- Create: `lib/signature.ts`
- Test: `tests/signature.test.ts`

**Interfaces:**
- Consumes: nada
- Produces de `lib/signature.ts`:
  - `assinar(corpoCru: string, appSecret: string): string` — devolve no formato `sha256=<hex>`
  - `verificarAssinatura(corpoCru: string, header: string | null, appSecret: string): boolean`

- [ ] **Step 1: Escrever o teste que falha**

Criar `tests/signature.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { assinar, verificarAssinatura } from '@/lib/signature'

const SEGREDO = 'segredo-do-app'
const CORPO = '{"object":"instagram","entry":[{"id":"123"}]}'

describe('verificarAssinatura', () => {
  it('aceita a assinatura correta', () => {
    expect(verificarAssinatura(CORPO, assinar(CORPO, SEGREDO), SEGREDO)).toBe(true)
  })

  it('recusa quando o corpo foi alterado', () => {
    const assinatura = assinar(CORPO, SEGREDO)
    expect(verificarAssinatura(CORPO + ' ', assinatura, SEGREDO)).toBe(false)
  })

  it('recusa quando o segredo esta errado', () => {
    expect(verificarAssinatura(CORPO, assinar(CORPO, 'outro'), SEGREDO)).toBe(false)
  })

  it('recusa header ausente', () => {
    expect(verificarAssinatura(CORPO, null, SEGREDO)).toBe(false)
  })

  it('recusa header sem o prefixo sha256=', () => {
    const semPrefixo = assinar(CORPO, SEGREDO).replace('sha256=', '')
    expect(verificarAssinatura(CORPO, semPrefixo, SEGREDO)).toBe(false)
  })

  it('recusa header com prefixo mas hex vazio', () => {
    expect(verificarAssinatura(CORPO, 'sha256=', SEGREDO)).toBe(false)
  })

  it('recusa hex de tamanho diferente sem estourar', () => {
    expect(verificarAssinatura(CORPO, 'sha256=abc', SEGREDO)).toBe(false)
  })

  it('recusa conteudo nao hexadecimal sem estourar', () => {
    const invalido = 'sha256=' + 'z'.repeat(64)
    expect(() => verificarAssinatura(CORPO, invalido, SEGREDO)).not.toThrow()
    expect(verificarAssinatura(CORPO, invalido, SEGREDO)).toBe(false)
  })

  it('preserva bytes exatos do corpo: acento muda a assinatura', () => {
    const comAcento = '{"texto":"promoção"}'
    const assinatura = assinar(comAcento, SEGREDO)
    expect(verificarAssinatura(comAcento, assinatura, SEGREDO)).toBe(true)
    expect(verificarAssinatura('{"texto":"promocao"}', assinatura, SEGREDO)).toBe(false)
  })
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

Run: `npm test tests/signature.test.ts`
Expected: FAIL — `Cannot find module '@/lib/signature'`

- [ ] **Step 3: Implementar**

Criar `lib/signature.ts`:

```typescript
import { createHmac, timingSafeEqual } from 'node:crypto'

export function assinar(corpoCru: string, appSecret: string): string {
  const hex = createHmac('sha256', appSecret).update(corpoCru, 'utf8').digest('hex')
  return `sha256=${hex}`
}

/**
 * Valida o X-Hub-Signature-256 contra o corpo CRU da requisição.
 *
 * O corpo precisa ser exatamente os bytes recebidos: qualquer
 * reserialização (JSON.parse seguido de JSON.stringify) muda o resultado
 * e faz todo evento legítimo ser rejeitado.
 *
 * A comparação é em tempo constante para que o tempo de resposta não
 * revele quantos caracteres iniciais um atacante acertou.
 */
export function verificarAssinatura(
  corpoCru: string,
  header: string | null,
  appSecret: string
): boolean {
  if (!header?.startsWith('sha256=')) return false

  const recebida = header.slice('sha256='.length)
  if (!recebida) return false

  const esperada = assinar(corpoCru, appSecret).slice('sha256='.length)

  // Comparamos as strings hex como bytes utf8, não como hex decodificado:
  // Buffer.from('zz…', 'hex') devolve buffer curto em silêncio e o
  // timingSafeEqual estouraria com tamanhos diferentes.
  const a = Buffer.from(recebida, 'utf8')
  const b = Buffer.from(esperada, 'utf8')

  if (a.length !== b.length) return false

  return timingSafeEqual(a, b)
}
```

- [ ] **Step 4: Rodar o teste e confirmar que passa**

Run: `npm test tests/signature.test.ts`
Expected: PASS — 9 testes

- [ ] **Step 5: Commit**

```bash
git add lib/signature.ts tests/signature.test.ts
git commit -m "Adiciona verificacao HMAC-SHA256 da assinatura do webhook"
```

O corpo do commit deve registrar: compara contra o corpo cru, porque reserializar o JSON muda os bytes e faria todo evento legítimo ser rejeitado; comparação em tempo constante; as strings hex são comparadas como bytes utf8 e não decodificadas, porque `Buffer.from` de hex inválido devolve buffer curto em silêncio e o `timingSafeEqual` estouraria com tamanhos diferentes.

---

## Task 7: Tipos compartilhados e roteador de comentário

**Files:**
- Create: `lib/types.ts`, `lib/router.ts`
- Test: `tests/router-comentario.test.ts`

**Interfaces:**
- Consumes: `escolherMatch`, `type MatchType` de `lib/matching.ts` (Task 5)
- Produces de `lib/types.ts`:

```typescript
export type QueueKind =
  | 'public_reply' | 'private_reply' | 'dm' | 'link' | 'reminder'
  | 'ai_reply' | 'qualifier_question' | 'qualifier_final' | 'manual'

export type SendPayload =
  | { type: 'text'; text: string }
  | { type: 'public_reply'; text: string }
  | { type: 'button'; text: string; buttonLabel: string; buttonUrl: string }
  | { type: 'quick_replies'; text: string; replies: Array<{ title: string; payload: string }> }

export interface AutomationForRouting {
  id: string
  keywords: string[]
  matchType: MatchType
  mediaId: string | null
  triggerComment: boolean
  triggerStory: boolean
  triggerDm: boolean
  publicReplyEnabled: boolean
  publicReplyVariations: string[]
  welcomeDm: string | null
  quickReplyLabel: string | null
  linkText: string | null
  linkButtonLabel: string | null
  linkUrl: string | null
  reminderEnabled: boolean
  reminderText: string | null
  reminderDelayMinutes: number
}

export interface ContactState {
  igUserId: string
  lastAutomationId: string | null
  optedOut: boolean
  automationPaused: boolean
}

export interface QueueDraft {
  kind: QueueKind
  automationId: string
  contactIgId: string | null
  commentId: string | null
  mediaId: string | null
  commentCreatedAt: string | null
  payload: SendPayload
  delayMinutes: number
  requiresOpenWindow: boolean
}

export type RouteResult =
  | { action: 'ignore'; reason: string }
  | { action: 'enqueue'; automationId: string; drafts: QueueDraft[] }
```

- Produces de `lib/router.ts`:
  - `routeComment(input: CommentInput): RouteResult`
  - `interface CommentInput { commentId: string; commentText: string; commentCreatedAt: string; mediaId: string; fromIgId: string; ownerIgId: string; automations: AutomationForRouting[]; contact: ContactState | null; sorteio?: (n: number) => number }`
  - `primeiroContato(a: AutomationForRouting, alvo: { contactIgId: string | null; commentId: string | null; mediaId: string | null; commentCreatedAt: string | null }): QueueDraft[]`

- [ ] **Step 1: Escrever o teste que falha**

Criar `tests/router-comentario.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { routeComment } from '@/lib/router'
import type { AutomationForRouting, ContactState } from '@/lib/types'

const DONO = 'owner-1'

function automacao(over: Partial<AutomationForRouting> = {}): AutomationForRouting {
  return {
    id: 'auto-1',
    keywords: ['quero'],
    matchType: 'contains',
    mediaId: null,
    triggerComment: true,
    triggerStory: false,
    triggerDm: false,
    publicReplyEnabled: false,
    publicReplyVariations: [],
    welcomeDm: 'Oi! Te mandei o link.',
    quickReplyLabel: 'Quero o link',
    linkText: 'Aqui está 👇',
    linkButtonLabel: 'Acessar',
    linkUrl: 'https://exemplo.com',
    reminderEnabled: false,
    reminderText: null,
    reminderDelayMinutes: 60,
    ...over,
  }
}

function entrada(over: Partial<Parameters<typeof routeComment>[0]> = {}) {
  return {
    commentId: 'c-1',
    commentText: 'quero',
    commentCreatedAt: '2026-08-04T12:00:00Z',
    mediaId: 'm-1',
    fromIgId: 'visitante-1',
    ownerIgId: DONO,
    automations: [automacao()],
    contact: null as ContactState | null,
    ...over,
  }
}

describe('routeComment — proteções', () => {
  it('ignora comentário da própria conta, senão o robô reage ao próprio emoji em loop', () => {
    const r = routeComment(entrada({ fromIgId: DONO }))
    expect(r.action).toBe('ignore')
    expect(r).toMatchObject({ reason: expect.stringMatching(/propria conta|própria conta/i) })
  })

  it('ignora quando nenhuma automação casa a palavra-chave', () => {
    expect(routeComment(entrada({ commentText: 'bom dia' })).action).toBe('ignore')
  })

  it('ignora automação cujo gatilho de comentário está desligado', () => {
    const r = routeComment(entrada({ automations: [automacao({ triggerComment: false })] }))
    expect(r.action).toBe('ignore')
  })

  it('respeita post específico: automação de outro post não dispara', () => {
    const r = routeComment(entrada({ automations: [automacao({ mediaId: 'outro-post' })] }))
    expect(r.action).toBe('ignore')
  })

  it('automação de post específico dispara no post certo', () => {
    const r = routeComment(entrada({ automations: [automacao({ mediaId: 'm-1' })] }))
    expect(r.action).toBe('enqueue')
  })
})

describe('routeComment — modo só engajamento', () => {
  it('sem DM de boas-vindas, só a resposta pública é enfileirada', () => {
    const r = routeComment(
      entrada({
        automations: [
          automacao({
            welcomeDm: null,
            publicReplyEnabled: true,
            publicReplyVariations: ['🔥'],
          }),
        ],
      })
    )
    expect(r.action).toBe('enqueue')
    if (r.action !== 'enqueue') return
    expect(r.drafts).toHaveLength(1)
    expect(r.drafts[0].kind).toBe('public_reply')
  })

  it('sem DM e sem resposta pública, nada é enfileirado', () => {
    const r = routeComment(
      entrada({ automations: [automacao({ welcomeDm: null, publicReplyEnabled: false })] })
    )
    expect(r.action).toBe('ignore')
  })
})

describe('routeComment — resposta pública', () => {
  it('sorteia entre as variações usando o sorteio injetado', () => {
    const r = routeComment(
      entrada({
        automations: [
          automacao({ publicReplyEnabled: true, publicReplyVariations: ['🔥', '👏', '💙'] }),
        ],
        sorteio: () => 2,
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    const publica = r.drafts.find((d) => d.kind === 'public_reply')
    expect(publica?.payload).toEqual({ type: 'public_reply', text: '💙' })
  })

  it('resposta pública nunca exige janela aberta', () => {
    const r = routeComment(
      entrada({
        automations: [automacao({ publicReplyEnabled: true, publicReplyVariations: ['🔥'] })],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    const publica = r.drafts.find((d) => d.kind === 'public_reply')
    expect(publica?.requiresOpenWindow).toBe(false)
  })
})

describe('routeComment — link direto x lembrete', () => {
  it('sem lembrete, a primeira DM já leva o botão do link', () => {
    const r = routeComment(entrada({ automations: [automacao({ reminderEnabled: false })] }))
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    const dm = r.drafts.find((d) => d.kind === 'private_reply')
    expect(dm?.payload).toEqual({
      type: 'button',
      text: 'Oi! Te mandei o link.',
      buttonLabel: 'Acessar',
      buttonUrl: 'https://exemplo.com',
    })
  })

  it('com lembrete, a primeira DM leva o botão de resposta rápida com prefixo AUT:', () => {
    const r = routeComment(
      entrada({
        automations: [
          automacao({ reminderEnabled: true, reminderText: 'Ainda dá tempo!' }),
        ],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    const dm = r.drafts.find((d) => d.kind === 'private_reply')
    expect(dm?.payload).toEqual({
      type: 'quick_replies',
      text: 'Oi! Te mandei o link.',
      replies: [{ title: 'Quero o link', payload: 'AUT:auto-1' }],
    })
  })

  it('com lembrete, o link NÃO vai na primeira mensagem', () => {
    const r = routeComment(
      entrada({
        automations: [automacao({ reminderEnabled: true, reminderText: 'Ainda dá tempo!' })],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    expect(r.drafts.filter((d) => d.kind === 'link')).toHaveLength(0)
  })

  it('resposta privada carrega comment_id, media_id e a data do comentário', () => {
    const r = routeComment(entrada())
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    const dm = r.drafts.find((d) => d.kind === 'private_reply')
    expect(dm).toMatchObject({
      commentId: 'c-1',
      mediaId: 'm-1',
      commentCreatedAt: '2026-08-04T12:00:00Z',
      contactIgId: 'visitante-1',
      requiresOpenWindow: false,
    })
  })
})

describe('routeComment — desempate entre automações', () => {
  it('a mais específica ganha (exact acima de contains)', () => {
    const r = routeComment(
      entrada({
        commentText: 'quero',
        automations: [
          automacao({ id: 'contem', matchType: 'contains' }),
          automacao({ id: 'exato', matchType: 'exact' }),
        ],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    expect(r.automationId).toBe('exato')
  })
})

describe('routeComment — opt-out e pausa', () => {
  const pessoa = (over: Partial<ContactState>): ContactState => ({
    igUserId: 'visitante-1',
    lastAutomationId: null,
    optedOut: false,
    automationPaused: false,
    ...over,
  })

  it('contato com opt-out não recebe DM, mas a resposta pública continua', () => {
    const r = routeComment(
      entrada({
        contact: pessoa({ optedOut: true }),
        automations: [
          automacao({ publicReplyEnabled: true, publicReplyVariations: ['🔥'] }),
        ],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar a pública')
    expect(r.drafts.map((d) => d.kind)).toEqual(['public_reply'])
  })

  it('contato com automação pausada não recebe DM automática', () => {
    const r = routeComment(
      entrada({
        contact: pessoa({ automationPaused: true }),
        automations: [
          automacao({ publicReplyEnabled: true, publicReplyVariations: ['🔥'] }),
        ],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar a pública')
    expect(r.drafts.map((d) => d.kind)).toEqual(['public_reply'])
  })

  it('opt-out sem resposta pública resulta em ignore', () => {
    const r = routeComment(entrada({ contact: pessoa({ optedOut: true }) }))
    expect(r.action).toBe('ignore')
  })
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

Run: `npm test tests/router-comentario.test.ts`
Expected: FAIL — `Cannot find module '@/lib/router'`

- [ ] **Step 3: Criar os tipos**

Criar `lib/types.ts` com exatamente o conteúdo do bloco **Produces de `lib/types.ts`** acima, precedido de:

```typescript
import type { MatchType } from './matching'
```

- [ ] **Step 4: Implementar o roteador de comentário**

Criar `lib/router.ts`:

```typescript
import { escolherMatch, type CandidatoMatch } from './matching'
import type {
  AutomationForRouting,
  ContactState,
  QueueDraft,
  RouteResult,
} from './types'

export interface CommentInput {
  commentId: string
  commentText: string
  commentCreatedAt: string
  mediaId: string
  fromIgId: string
  ownerIgId: string
  automations: AutomationForRouting[]
  contact: ContactState | null
  /** Injetável para o teste ser determinístico. Devolve índice em [0, n). */
  sorteio?: (n: number) => number
}

const sorteioPadrao = (n: number) => Math.floor(Math.random() * n)

export function routeComment(input: CommentInput): RouteResult {
  // Sem isso, a resposta pública do robô vira um comentário novo e o app
  // reage a si mesmo indefinidamente.
  if (input.fromIgId === input.ownerIgId) {
    return { action: 'ignore', reason: 'comentario da propria conta' }
  }

  const elegiveis = input.automations.filter(
    (a) => a.triggerComment && (a.mediaId === null || a.mediaId === input.mediaId)
  )

  if (elegiveis.length === 0) {
    return { action: 'ignore', reason: 'nenhuma automacao de comentario elegivel' }
  }

  const candidatos: CandidatoMatch[] = elegiveis.map((a) => ({
    id: a.id,
    keywords: a.keywords,
    matchType: a.matchType,
  }))

  const vencedor = escolherMatch(input.commentText, candidatos)
  if (!vencedor) {
    return { action: 'ignore', reason: 'palavra-chave nao casou' }
  }

  const automacao = elegiveis.find((a) => a.id === vencedor.id)!
  const drafts: QueueDraft[] = []

  if (automacao.publicReplyEnabled && automacao.publicReplyVariations.length > 0) {
    const escolher = input.sorteio ?? sorteioPadrao
    const indice = escolher(automacao.publicReplyVariations.length)
    const texto = automacao.publicReplyVariations[indice]

    drafts.push({
      kind: 'public_reply',
      automationId: automacao.id,
      contactIgId: input.fromIgId,
      commentId: input.commentId,
      mediaId: input.mediaId,
      commentCreatedAt: input.commentCreatedAt,
      payload: { type: 'public_reply', text: texto },
      delayMinutes: 0,
      // Comentário não passa pela API de mensagens: não existe janela de 24h.
      requiresOpenWindow: false,
    })
  }

  const bloqueado = input.contact?.optedOut || input.contact?.automationPaused

  if (automacao.welcomeDm && !bloqueado) {
    drafts.push(
      ...primeiroContato(automacao, {
        contactIgId: input.fromIgId,
        commentId: input.commentId,
        mediaId: input.mediaId,
        commentCreatedAt: input.commentCreatedAt,
      })
    )
  }

  if (drafts.length === 0) {
    return { action: 'ignore', reason: 'nada a enviar para esta automacao' }
  }

  return { action: 'enqueue', automationId: automacao.id, drafts }
}

export interface AlvoPrimeiroContato {
  contactIgId: string | null
  commentId: string | null
  mediaId: string | null
  commentCreatedAt: string | null
}

/**
 * A primeira mensagem da automação.
 *
 * Sem lembrete: o link vai junto, num botão. Um toque e acabou.
 * Com lembrete: vai um botão de resposta rápida, porque só a resposta da
 * pessoa abre a janela de 24h — e sem essa janela aberta a Meta não
 * entrega o lembrete depois.
 */
export function primeiroContato(
  a: AutomationForRouting,
  alvo: AlvoPrimeiroContato
): QueueDraft[] {
  const kind = alvo.commentId ? 'private_reply' : 'dm'
  const texto = a.welcomeDm ?? ''

  const base = {
    kind,
    automationId: a.id,
    contactIgId: alvo.contactIgId,
    commentId: alvo.commentId,
    mediaId: alvo.mediaId,
    commentCreatedAt: alvo.commentCreatedAt,
    delayMinutes: 0,
    // Resposta privada não tem conceito de janela de 24h — tem prazo
    // próprio (7 dias do comentário, checado na fila). DM de primeiro
    // contato não precisa checar porque responde a uma mensagem que a
    // pessoa acabou de mandar, então a janela está necessariamente aberta.
    requiresOpenWindow: false,
  } as const

  if (a.reminderEnabled) {
    return [
      {
        ...base,
        payload: {
          type: 'quick_replies',
          text: texto,
          replies: [
            { title: a.quickReplyLabel ?? 'Quero o link', payload: `AUT:${a.id}` },
          ],
        },
      },
    ]
  }

  // Sem lembrete, o link vai já nesta mensagem — mas só se ele existir.
  // Automação mal configurada (sem lembrete e sem link) não pode virar
  // uma chamada real à Meta com botão de URL vazia: isso manda uma
  // mensagem quebrada para uma pessoa de verdade. Trata como automação
  // incompleta e não enfileira nada.
  if (!a.linkUrl) {
    return []
  }

  return [
    {
      ...base,
      payload: {
        type: 'button',
        text: texto,
        buttonLabel: a.linkButtonLabel ?? 'Acessar',
        buttonUrl: a.linkUrl,
      },
    },
  ]
}
```

- [ ] **Step 5: Rodar o teste e confirmar que passa**

Run: `npm test tests/router-comentario.test.ts`
Expected: PASS — 17 testes

- [ ] **Step 6: Commit**

```bash
git add lib/types.ts lib/router.ts tests/router-comentario.test.ts
git commit -m "Adiciona roteador de comentario como funcao pura"
```

O corpo do commit deve registrar: o roteador não toca em rede nem em banco, o que permite testar a cascata inteira sem subir nada; ignora comentário da própria conta porque a resposta pública do robô vira um comentário novo e geraria loop; modo só engajamento (DM em branco) enfileira apenas a resposta pública; sem lembrete o link vai já no primeiro contato, com lembrete vai um botão de resposta rápida porque só a resposta da pessoa abre a janela de 24h; resposta pública nunca exige janela porque comentário não passa pela API de mensagens; o sorteio das variações é injetável para o teste ser determinístico.

---

## Task 8: Roteador de mensagem

**Files:**
- Modify: `lib/router.ts`
- Test: `tests/router-mensagem.test.ts`

**Interfaces:**
- Consumes: `escolherMatch` (Task 5), `primeiroContato` e os tipos (Task 7)
- Produces de `lib/router.ts`:
  - `routeMessage(input: MessageInput): RouteResult`
  - `interface MessageInput { text: string | null; quickReplyPayload: string | null; isStoryReply: boolean; fromIgId: string; automations: AutomationForRouting[]; contact: ContactState | null }`
  - `followupDrafts(a: AutomationForRouting, contactIgId: string): QueueDraft[]`
  - `PREFIXO_AUTOMACAO = 'AUT:'`

- [ ] **Step 1: Escrever o teste que falha**

Criar `tests/router-mensagem.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { routeMessage } from '@/lib/router'
import type { AutomationForRouting, ContactState } from '@/lib/types'

function automacao(over: Partial<AutomationForRouting> = {}): AutomationForRouting {
  return {
    id: 'auto-1',
    keywords: ['quero'],
    matchType: 'contains',
    mediaId: null,
    triggerComment: false,
    triggerStory: false,
    triggerDm: true,
    publicReplyEnabled: false,
    publicReplyVariations: [],
    welcomeDm: 'Oi! Te mandei o link.',
    quickReplyLabel: 'Quero o link',
    linkText: 'Aqui está 👇',
    linkButtonLabel: 'Acessar',
    linkUrl: 'https://exemplo.com',
    reminderEnabled: false,
    reminderText: null,
    reminderDelayMinutes: 60,
    ...over,
  }
}

function pessoa(over: Partial<ContactState> = {}): ContactState {
  return {
    igUserId: 'visitante-1',
    lastAutomationId: null,
    optedOut: false,
    automationPaused: false,
    ...over,
  }
}

function entrada(over: Partial<Parameters<typeof routeMessage>[0]> = {}) {
  return {
    text: 'quero',
    quickReplyPayload: null,
    isStoryReply: false,
    fromIgId: 'visitante-1',
    automations: [automacao()],
    contact: null as ContactState | null,
    ...over,
  }
}

describe('routeMessage — passo 1 e 3: pausa e opt-out vencem tudo', () => {
  it('contato com automação pausada não recebe nada', () => {
    const r = routeMessage(entrada({ contact: pessoa({ automationPaused: true }) }))
    expect(r).toMatchObject({ action: 'ignore', reason: expect.stringMatching(/pausad/i) })
  })

  it('contato com opt-out não recebe nada', () => {
    const r = routeMessage(entrada({ contact: pessoa({ optedOut: true }) }))
    expect(r).toMatchObject({ action: 'ignore', reason: expect.stringMatching(/opt-out|saida|saída/i) })
  })
})

describe('routeMessage — passo 7: botão AUT: abre a sequência', () => {
  it('toque no botão enfileira link e lembrete daquela automação', () => {
    const r = routeMessage(
      entrada({
        text: null,
        quickReplyPayload: 'AUT:auto-1',
        automations: [
          automacao({ reminderEnabled: true, reminderText: 'Ainda dá tempo!' }),
        ],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    expect(r.drafts.map((d) => d.kind)).toEqual(['link', 'reminder'])
  })

  it('o link vai como botão e exige janela aberta', () => {
    const r = routeMessage(
      entrada({
        text: null,
        quickReplyPayload: 'AUT:auto-1',
        automations: [automacao({ reminderEnabled: true, reminderText: 'Volta aqui!' })],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    const link = r.drafts[0]
    expect(link.payload).toEqual({
      type: 'button',
      text: 'Aqui está 👇',
      buttonLabel: 'Acessar',
      buttonUrl: 'https://exemplo.com',
    })
    expect(link.requiresOpenWindow).toBe(true)
  })

  it('o lembrete sai com o atraso configurado', () => {
    const r = routeMessage(
      entrada({
        text: null,
        quickReplyPayload: 'AUT:auto-1',
        automations: [
          automacao({
            reminderEnabled: true,
            reminderText: 'Volta aqui!',
            reminderDelayMinutes: 180,
          }),
        ],
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    expect(r.drafts[1]).toMatchObject({
      kind: 'reminder',
      delayMinutes: 180,
      payload: { type: 'text', text: 'Volta aqui!' },
    })
  })

  it('payload de automação inexistente é ignorado sem estourar', () => {
    const r = routeMessage(
      entrada({ text: null, quickReplyPayload: 'AUT:fantasma' })
    )
    expect(r.action).toBe('ignore')
  })

  it('payload do qualificador (QF:) nunca é tratado como automação', () => {
    const r = routeMessage(entrada({ text: null, quickReplyPayload: 'QF:algo' }))
    expect(r.action).toBe('ignore')
  })
})

describe('routeMessage — passo 8: palavra-chave em DM e story', () => {
  it('DM com palavra-chave dispara a automação de DM', () => {
    const r = routeMessage(entrada())
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    expect(r.drafts.map((d) => d.kind)).toEqual(['dm'])
    expect(r.drafts[0].commentId).toBeNull()
  })

  it('automação só de story não dispara em DM comum', () => {
    const r = routeMessage(
      entrada({ automations: [automacao({ triggerDm: false, triggerStory: true })] })
    )
    expect(r.action).toBe('ignore')
  })

  it('resposta de story dispara a automação de story', () => {
    const r = routeMessage(
      entrada({
        isStoryReply: true,
        automations: [automacao({ triggerDm: false, triggerStory: true })],
      })
    )
    expect(r.action).toBe('enqueue')
  })

  it('automação de comentário não dispara em DM', () => {
    const r = routeMessage(
      entrada({
        automations: [automacao({ triggerComment: true, triggerDm: false })],
      })
    )
    expect(r.action).toBe('ignore')
  })

  it('mensagem sem texto e sem payload é ignorada (figurinha, foto)', () => {
    expect(routeMessage(entrada({ text: null })).action).toBe('ignore')
  })

  it('mensagem que não casa nada é ignorada — silêncio é resposta válida', () => {
    expect(routeMessage(entrada({ text: 'bom dia' })).action).toBe('ignore')
  })
})

describe('routeMessage — automação nova ganha da conversa antiga', () => {
  it('palavra-chave de automação diferente da última dispara a nova', () => {
    const promo = automacao({ id: 'promo', keywords: ['promo'] })
    const r = routeMessage(
      entrada({
        text: 'promo',
        automations: [promo],
        contact: pessoa({ lastAutomationId: 'auto-antiga' }),
      })
    )
    if (r.action !== 'enqueue') throw new Error('deveria enfileirar')
    expect(r.automationId).toBe('promo')
  })
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

Run: `npm test tests/router-mensagem.test.ts`
Expected: FAIL — `routeMessage is not a function`

- [ ] **Step 3: Implementar**

Adicionar ao final de `lib/router.ts`:

```typescript
/**
 * Prefixo do payload dos botões de automação.
 *
 * O qualificador da Fase 3 usa 'QF:'. Prefixos distintos são o que impede
 * um fluxo de roubar o clique do outro quando a pessoa tem botões dos dois
 * na mesma conversa. O id vai embutido para que, com dois botões de
 * automações diferentes na tela, o link enviado seja o da automação certa.
 */
export const PREFIXO_AUTOMACAO = 'AUT:'

export interface MessageInput {
  text: string | null
  quickReplyPayload: string | null
  isStoryReply: boolean
  fromIgId: string
  automations: AutomationForRouting[]
  contact: ContactState | null
}

export function routeMessage(input: MessageInput): RouteResult {
  // Passo 1: o dono assumiu esta conversa. Nada automático responde.
  if (input.contact?.automationPaused) {
    return { action: 'ignore', reason: 'conversa pausada pelo dono' }
  }

  // Passo 3: a pessoa pediu para parar.
  if (input.contact?.optedOut) {
    return { action: 'ignore', reason: 'contato com opt-out ativo' }
  }

  // Passo 7: toque no botão de uma automação.
  if (input.quickReplyPayload?.startsWith(PREFIXO_AUTOMACAO)) {
    const id = input.quickReplyPayload.slice(PREFIXO_AUTOMACAO.length)
    const automacao = input.automations.find((a) => a.id === id)

    if (!automacao) {
      return { action: 'ignore', reason: 'automacao do botao nao existe mais' }
    }

    return paraResultado(automacao.id, followupDrafts(automacao, input.fromIgId))
  }

  // Qualquer outro payload de botão não é nosso (ex: 'QF:' do qualificador).
  if (input.quickReplyPayload) {
    return { action: 'ignore', reason: 'payload de outro fluxo' }
  }

  if (!input.text?.trim()) {
    return { action: 'ignore', reason: 'mensagem sem texto' }
  }

  // Passo 8: palavra-chave de automação com o gatilho correspondente ligado.
  const elegiveis = input.automations.filter((a) =>
    input.isStoryReply ? a.triggerStory : a.triggerDm
  )

  if (elegiveis.length === 0) {
    return { action: 'ignore', reason: 'nenhuma automacao de mensagem elegivel' }
  }

  const vencedor = escolherMatch(
    input.text,
    elegiveis.map((a) => ({ id: a.id, keywords: a.keywords, matchType: a.matchType }))
  )

  if (!vencedor) {
    return { action: 'ignore', reason: 'palavra-chave nao casou' }
  }

  const automacao = elegiveis.find((a) => a.id === vencedor.id)!

  if (!automacao.welcomeDm) {
    return { action: 'ignore', reason: 'automacao sem DM de boas-vindas' }
  }

  return paraResultado(
    automacao.id,
    primeiroContato(automacao, {
      contactIgId: input.fromIgId,
      commentId: null,
      mediaId: null,
      commentCreatedAt: null,
    })
  )
}

/**
 * Um "enqueue" sem nenhum draft não pode chegar ao chamador: ele marcaria
 * a automação como usada (last_automation_id) sem nada ter sido enviado —
 * a pessoa fica presa numa automação "ativa" que nunca mandou mensagem.
 * Acontece quando a automação está incompleta (sem link, seção anterior).
 */
function paraResultado(automationId: string, drafts: QueueDraft[]): RouteResult {
  if (drafts.length === 0) {
    return { action: 'ignore', reason: 'automacao incompleta, nada a enviar' }
  }
  return { action: 'enqueue', automationId, drafts }
}

/**
 * A sequência que sai depois da pessoa tocar no botão: o link e, com o
 * atraso configurado, o lembrete. Só chega aqui quando o lembrete está
 * ligado — sem lembrete o link já foi na primeira mensagem.
 */
export function followupDrafts(
  a: AutomationForRouting,
  contactIgId: string
): QueueDraft[] {
  // Automação incompleta (sem link cadastrado) não pode virar uma chamada
  // real à Meta com botão de URL vazia — mesma proteção de primeiroContato.
  if (!a.linkUrl) {
    return []
  }

  const base = {
    automationId: a.id,
    contactIgId,
    commentId: null,
    mediaId: null,
    commentCreatedAt: null,
    // Daqui para frente é DM comum: a janela de 24h vale e é conferida
    // no momento do envio, não agora.
    requiresOpenWindow: true,
  } as const

  const drafts: QueueDraft[] = [
    {
      ...base,
      kind: 'link',
      delayMinutes: 0,
      payload: {
        type: 'button',
        text: a.linkText ?? '',
        buttonLabel: a.linkButtonLabel ?? 'Acessar',
        buttonUrl: a.linkUrl,
      },
    },
  ]

  if (a.reminderEnabled && a.reminderText) {
    drafts.push({
      ...base,
      kind: 'reminder',
      delayMinutes: a.reminderDelayMinutes,
      payload: { type: 'text', text: a.reminderText },
    })
  }

  return drafts
}
```

- [ ] **Step 4: Rodar o teste e confirmar que passa**

Run: `npm test tests/router-mensagem.test.ts`
Expected: PASS — 14 testes

- [ ] **Step 5: Rodar a suíte inteira**

Run: `npm test`
Expected: PASS — todos os testes das Tasks 1 a 8

- [ ] **Step 6: Commit**

```bash
git add lib/router.ts tests/router-mensagem.test.ts
git commit -m "Adiciona roteador de mensagem com a cascata de prioridade"
```

O corpo do commit deve registrar: a cascata para no primeiro que casar, e pausa/opt-out vencem tudo; o payload do botão carrega o id da automação (`AUT:<id>`) porque com dois botões na conversa o app precisa saber qual link mandar; payload de outro fluxo (`QF:` do qualificador) nunca é confundido; o link do passo 7 exige janela aberta enquanto o primeiro contato não, porque ali a pessoa acabou de interagir.

---

## Task 9: Cliente da API do Instagram

**Files:**
- Create: `lib/instagram.ts`
- Test: `tests/instagram.test.ts`

**Interfaces:**
- Consumes: `SendPayload` de `lib/types.ts` (Task 7)
- Produces de `lib/instagram.ts`:
  - `const GRAPH = 'https://graph.instagram.com/v25.0'`
  - `class ErroInstagram extends Error { readonly status: number; readonly code: number | null; readonly permanente: boolean }`
  - `corpoDeEnvio(destino: Destino, payload: SendPayload): unknown` — monta o JSON exato da Meta
  - `type Destino = { tipo: 'id'; igsid: string } | { tipo: 'comment'; commentId: string }`
  - `enviarMensagem(token: string, igUserId: string, destino: Destino, payload: SendPayload): Promise<void>`
  - `responderComentario(token: string, commentId: string, texto: string): Promise<void>`
  - `buscarPerfil(token: string): Promise<{ user_id: string; username: string; name: string | null; profile_picture_url: string | null }>`
  - `buscarUsername(token: string, igsid: string): Promise<string | null>` — melhor esforço, devolve `null` em qualquer falha
  - `assinarWebhooks(token: string, igUserId: string): Promise<void>`
  - `listarMidias(token: string, igUserId: string, apos?: string): Promise<{ itens: Midia[]; proximo: string | null }>`
  - `listarComentarios(token: string, mediaId: string, apos?: string): Promise<{ itens: Comentario[]; proximo: string | null }>`
  - `trocarCodigoPorTokenCurto(params: { appId: string; appSecret: string; redirectUri: string; code: string }): Promise<{ access_token: string; user_id: string }>`
  - `trocarPorTokenLongo(appId: string, appSecret: string, tokenCurto: string): Promise<{ access_token: string; expires_in: number }>`
  - `renovarToken(token: string): Promise<{ access_token: string; expires_in: number }>`
  - `interface Midia { id: string; media_type: string; media_url: string | null; thumbnail_url: string | null; caption: string | null; permalink: string; timestamp: string }`
  - `interface Comentario { id: string; text: string; timestamp: string; username: string | null; fromId: string | null }`

- [ ] **Step 1: Escrever o teste que falha**

Criar `tests/instagram.test.ts`:

```typescript
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  corpoDeEnvio,
  enviarMensagem,
  buscarUsername,
  assinarWebhooks,
  listarMidias,
  listarComentarios,
  ErroInstagram,
} from '@/lib/instagram'

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Cria um fetch falso que devolve as respostas na ordem informada. */
function fetchFalso(respostas: Array<{ status: number; body: unknown }>) {
  const chamadas: Array<{ url: string; body: unknown }> = []
  let i = 0

  const fake = vi.fn(async (url: string, init?: RequestInit) => {
    chamadas.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null })
    const r = respostas[Math.min(i, respostas.length - 1)]
    i++
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: async () => r.body,
      text: async () => JSON.stringify(r.body),
    } as Response
  })

  vi.stubGlobal('fetch', fake)
  return chamadas
}

describe('corpoDeEnvio — formatos confirmados na doc da Meta', () => {
  it('texto simples', () => {
    expect(corpoDeEnvio({ tipo: 'id', igsid: '99' }, { type: 'text', text: 'oi' })).toEqual({
      recipient: { id: '99' },
      message: { text: 'oi' },
    })
  })

  it('button template com web_url', () => {
    const corpo = corpoDeEnvio(
      { tipo: 'id', igsid: '99' },
      { type: 'button', text: 'Aqui', buttonLabel: 'Acessar', buttonUrl: 'https://x.com' }
    )
    expect(corpo).toEqual({
      recipient: { id: '99' },
      message: {
        attachment: {
          type: 'template',
          payload: {
            template_type: 'button',
            text: 'Aqui',
            buttons: [{ type: 'web_url', url: 'https://x.com', title: 'Acessar' }],
          },
        },
      },
    })
  })

  it('quick replies', () => {
    const corpo = corpoDeEnvio(
      { tipo: 'id', igsid: '99' },
      {
        type: 'quick_replies',
        text: 'Quer?',
        replies: [{ title: 'Quero o link', payload: 'AUT:1' }],
      }
    )
    expect(corpo).toEqual({
      recipient: { id: '99' },
      message: {
        text: 'Quer?',
        quick_replies: [
          { content_type: 'text', title: 'Quero o link', payload: 'AUT:1' },
        ],
      },
    })
  })

  it('trunca titulo de quick reply em 20 caracteres', () => {
    const corpo = corpoDeEnvio(
      { tipo: 'id', igsid: '99' },
      {
        type: 'quick_replies',
        text: 'Quer?',
        replies: [{ title: 'a'.repeat(30), payload: 'AUT:1' }],
      }
    ) as { message: { quick_replies: Array<{ title: string }> } }
    expect(corpo.message.quick_replies[0].title).toHaveLength(20)
  })

  it('resposta privada usa comment_id no recipient', () => {
    expect(
      corpoDeEnvio({ tipo: 'comment', commentId: 'c-1' }, { type: 'text', text: 'oi' })
    ).toEqual({
      recipient: { comment_id: 'c-1' },
      message: { text: 'oi' },
    })
  })
})

describe('enviarMensagem — degradacao graciosa da resposta privada', () => {
  it('resposta privada com botao cai para texto com link embutido se a Meta recusar', async () => {
    const chamadas = fetchFalso([
      { status: 400, body: { error: { message: 'template nao suportado', code: 100 } } },
      { status: 200, body: { message_id: 'm1' } },
    ])

    await enviarMensagem('tok', '1', { tipo: 'comment', commentId: 'c-1' }, {
      type: 'button',
      text: 'Aqui está',
      buttonLabel: 'Acessar',
      buttonUrl: 'https://exemplo.com',
    })

    expect(chamadas).toHaveLength(2)
    expect(chamadas[1].body).toEqual({
      recipient: { comment_id: 'c-1' },
      message: { text: 'Aqui está\n\nhttps://exemplo.com' },
    })
  })

  it('DM normal com botao NAO tenta fallback: o formato e documentado', async () => {
    const chamadas = fetchFalso([
      { status: 400, body: { error: { message: 'erro qualquer', code: 100 } } },
    ])

    await expect(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '99' }, {
        type: 'button',
        text: 'Aqui',
        buttonLabel: 'Acessar',
        buttonUrl: 'https://x.com',
      })
    ).rejects.toBeInstanceOf(ErroInstagram)

    expect(chamadas).toHaveLength(1)
  })

  it('sucesso de primeira nao gera segunda chamada', async () => {
    const chamadas = fetchFalso([{ status: 200, body: { message_id: 'm1' } }])
    await enviarMensagem('tok', '1', { tipo: 'id', igsid: '99' }, { type: 'text', text: 'oi' })
    expect(chamadas).toHaveLength(1)
  })

  it('erro temporario (429) NAO aciona o fallback: insistir agora so pioraria', async () => {
    const chamadas = fetchFalso([
      { status: 429, body: { error: { message: 'rate limit', code: 4 } } },
    ])

    await expect(
      enviarMensagem('tok', '1', { tipo: 'comment', commentId: 'c-1' }, {
        type: 'button',
        text: 'Aqui está',
        buttonLabel: 'Acessar',
        buttonUrl: 'https://exemplo.com',
      })
    ).rejects.toMatchObject({ permanente: false })

    expect(chamadas).toHaveLength(1)
  })
})

/**
 * Espera que a promessa rejeite com ErroInstagram e devolve o erro já
 * tipado. Sem isso, `.catch((e) => e as ErroInstagram)` sobre uma
 * `Promise<void>` produz `Promise<void | ErroInstagram>` e o tsc recusa
 * qualquer acesso a `.permanente`/`.message` no resultado.
 */
async function erroDe(promessa: Promise<unknown>): Promise<ErroInstagram> {
  try {
    await promessa
  } catch (e) {
    if (e instanceof ErroInstagram) return e
    throw e
  }
  throw new Error('esperava que a promessa rejeitasse com ErroInstagram')
}

describe('ErroInstagram — classificacao temporario x permanente', () => {
  it('429 e temporario', async () => {
    fetchFalso([{ status: 429, body: { error: { message: 'rate limit', code: 4 } } }])
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.permanente).toBe(false)
  })

  it('500 e temporario', async () => {
    fetchFalso([{ status: 500, body: { error: { message: 'servidor', code: 2 } } }])
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.permanente).toBe(false)
  })

  it('400 e permanente: tentar de novo nunca vai passar', async () => {
    fetchFalso([{ status: 400, body: { error: { message: 'bloqueado', code: 10 } } }])
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.permanente).toBe(true)
  })

  it('falha de rede e temporaria', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.permanente).toBe(false)
  })

  it('mensagem do erro guarda o texto que a Meta devolveu', async () => {
    fetchFalso([{ status: 400, body: { error: { message: 'usuario bloqueou', code: 10 } } }])
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.message).toMatch(/usuario bloqueou/)
  })
})

describe('buscarUsername — melhor esforco', () => {
  it('devolve o username quando a chamada funciona', async () => {
    fetchFalso([{ status: 200, body: { username: 'joao' } }])
    expect(await buscarUsername('tok', '99')).toBe('joao')
  })

  it('devolve null em erro em vez de estourar, para nao travar o resto', async () => {
    fetchFalso([{ status: 400, body: { error: { message: 'sem permissao' } } }])
    expect(await buscarUsername('tok', '99')).toBeNull()
  })

  it('devolve null em falha de rede', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('rede') }))
    expect(await buscarUsername('tok', '99')).toBeNull()
  })
})

describe('assinarWebhooks — nunca inclui message_echoes', () => {
  it('assina so comments e messages', async () => {
    const chamadas = fetchFalso([{ status: 200, body: {} }])
    await assinarWebhooks('tok', '1')
    expect(chamadas[0].url).toContain('subscribed_fields=comments,messages')
    expect(chamadas[0].url).not.toContain('message_echoes')
  })
})

describe('paginacao — so continua quando existe proxima pagina de verdade', () => {
  it('devolve o cursor quando paging.next existe', async () => {
    fetchFalso([
      {
        status: 200,
        body: {
          data: [{ id: 'm-1', media_type: 'IMAGE', timestamp: '2026-08-01T00:00:00Z' }],
          paging: { cursors: { after: 'cursor-abc' }, next: 'https://graph.instagram.com/...' },
        },
      },
    ])
    const r = await listarMidias('tok', '1')
    expect(r.proximo).toBe('cursor-abc')
  })

  it('devolve null quando o cursor existe mas nao ha paging.next — senao a varredura nunca termina', async () => {
    fetchFalso([
      {
        status: 200,
        body: {
          data: [{ id: 'c-1', text: 'oi', timestamp: '2026-08-01T00:00:00Z' }],
          paging: { cursors: { after: 'cursor-que-nao-deveria-ser-usado' } },
        },
      },
    ])
    const r = await listarComentarios('tok', 'm-1')
    expect(r.proximo).toBeNull()
  })
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

Run: `npm test tests/instagram.test.ts`
Expected: FAIL — `Cannot find module '@/lib/instagram'`

- [ ] **Step 3: Implementar**

Criar `lib/instagram.ts`:

```typescript
import { IG_LIMITS, truncarTitulo } from './limits'
import type { SendPayload } from './types'

export const GRAPH = 'https://graph.instagram.com/v25.0'
const OAUTH_TOKEN_URL = 'https://api.instagram.com/oauth/access_token'

export type Destino =
  | { tipo: 'id'; igsid: string }
  | { tipo: 'comment'; commentId: string }

export class ErroInstagram extends Error {
  readonly status: number
  readonly code: number | null
  readonly permanente: boolean

  constructor(mensagem: string, status: number, code: number | null) {
    super(mensagem)
    this.name = 'ErroInstagram'
    this.status = status
    this.code = code
    // Temporário: vale tentar de novo (sobrecarga, instabilidade, rede).
    // Permanente: a pessoa bloqueou, o comentário foi apagado, falta
    // permissão — repetir só gasta tentativa e enche o painel de ruído.
    this.permanente = !(status === 429 || status >= 500 || status === 0)
  }
}

async function chamar(
  url: string,
  init: RequestInit & { corpo?: unknown } = {}
): Promise<unknown> {
  const { corpo, ...resto } = init

  let resposta: Response
  try {
    resposta = await fetch(url, {
      ...resto,
      headers: corpo ? { 'content-type': 'application/json' } : undefined,
      body: corpo ? JSON.stringify(corpo) : undefined,
    })
  } catch (e) {
    // status 0 = nunca chegou resposta. Sempre temporário.
    throw new ErroInstagram(`Falha de rede: ${(e as Error).message}`, 0, null)
  }

  const dados = (await resposta.json().catch(() => null)) as
    | { error?: { message?: string; code?: number } }
    | null

  if (!resposta.ok) {
    throw new ErroInstagram(
      dados?.error?.message ?? `HTTP ${resposta.status}`,
      resposta.status,
      dados?.error?.code ?? null
    )
  }

  return dados
}

/**
 * Monta o corpo exato que a Meta espera, por tipo de mensagem.
 * Formatos confirmados na documentação oficial (spec, seção 16).
 */
export function corpoDeEnvio(destino: Destino, payload: SendPayload): unknown {
  const recipient =
    destino.tipo === 'id' ? { id: destino.igsid } : { comment_id: destino.commentId }

  switch (payload.type) {
    case 'text':
    case 'public_reply':
      return { recipient, message: { text: payload.text } }

    case 'button':
      return {
        recipient,
        message: {
          attachment: {
            type: 'template',
            payload: {
              template_type: 'button',
              text: payload.text,
              buttons: [
                {
                  type: 'web_url',
                  url: payload.buttonUrl,
                  title: truncarTitulo(payload.buttonLabel),
                },
              ],
            },
          },
        },
      }

    case 'quick_replies':
      return {
        recipient,
        message: {
          text: payload.text,
          quick_replies: payload.replies
            .slice(0, IG_LIMITS.QUICK_REPLIES_MAX)
            .map((r) => ({
              content_type: 'text',
              title: truncarTitulo(r.title),
              payload: r.payload,
            })),
        },
      }
  }
}

export async function enviarMensagem(
  token: string,
  igUserId: string,
  destino: Destino,
  payload: SendPayload
): Promise<void> {
  const url = `${GRAPH}/${igUserId}/messages?access_token=${encodeURIComponent(token)}`

  try {
    await chamar(url, { method: 'POST', corpo: corpoDeEnvio(destino, payload) })
  } catch (erro) {
    const rico = payload.type === 'button' || payload.type === 'quick_replies'

    // A documentação de resposta privada só exemplifica corpo de texto
    // simples, sem confirmar se aceita template. Se ela recusar o formato
    // rico, reenviamos como texto puro com o link embutido — melhor um
    // link clicável no texto que lead nenhum.
    //
    // erro.permanente é obrigatório aqui, não só "é ErroInstagram": um 429
    // ou uma queda de conexão (status 0) são temporários — insistir na
    // hora soma pressão num rate limit, ou pior, duplica a mensagem se a
    // primeira tentativa já tiver sido entregue antes do erro de rede.
    // Só um 4xx definitivo (a Meta recusou o FORMATO) justifica o fallback.
    if (destino.tipo === 'comment' && rico && erro instanceof ErroInstagram && erro.permanente) {
      await chamar(url, {
        method: 'POST',
        corpo: corpoDeEnvio(destino, { type: 'text', text: textoSimples(payload) }),
      })
      return
    }

    throw erro
  }
}

function textoSimples(payload: SendPayload): string {
  if (payload.type === 'button') {
    return `${payload.text}\n\n${payload.buttonUrl}`
  }
  if (payload.type === 'quick_replies') {
    return payload.text
  }
  return payload.text
}

export async function responderComentario(
  token: string,
  commentId: string,
  texto: string
): Promise<void> {
  await chamar(
    `${GRAPH}/${commentId}/replies?access_token=${encodeURIComponent(token)}`,
    { method: 'POST', corpo: { message: texto } }
  )
}

export async function buscarPerfil(token: string) {
  return (await chamar(
    `${GRAPH}/me?fields=user_id,username,name,profile_picture_url&access_token=${encodeURIComponent(token)}`
  )) as {
    user_id: string
    username: string
    name: string | null
    profile_picture_url: string | null
  }
}

/**
 * O evento de comentário já traz o @, mas o de DM e de resposta de story
 * traz só o id numérico. Sem esta busca o painel mostra números.
 * Melhor esforço: nunca deixa o fluxo principal falhar por causa dela.
 */
export async function buscarUsername(
  token: string,
  igsid: string
): Promise<string | null> {
  try {
    const dados = (await chamar(
      `${GRAPH}/${igsid}?fields=name,username&access_token=${encodeURIComponent(token)}`
    )) as { username?: string }
    return dados?.username ?? null
  } catch {
    return null
  }
}

export async function assinarWebhooks(token: string, igUserId: string): Promise<void> {
  // NUNCA incluir message_echoes: é campo separado e traria de volta as
  // mensagens que nós mesmos enviamos, fazendo o app responder a si mesmo.
  await chamar(
    `${GRAPH}/${igUserId}/subscribed_apps?subscribed_fields=comments,messages&access_token=${encodeURIComponent(token)}`,
    { method: 'POST' }
  )
}

export interface Midia {
  id: string
  media_type: string
  media_url: string | null
  thumbnail_url: string | null
  caption: string | null
  permalink: string
  timestamp: string
}

export async function listarMidias(
  token: string,
  igUserId: string,
  apos?: string
): Promise<{ itens: Midia[]; proximo: string | null }> {
  const campos = 'id,media_type,media_url,thumbnail_url,caption,permalink,timestamp'
  let url = `${GRAPH}/${igUserId}/media?fields=${campos}&limit=25&access_token=${encodeURIComponent(token)}`
  if (apos) url += `&after=${encodeURIComponent(apos)}`

  const dados = (await chamar(url)) as {
    data?: Midia[]
    paging?: { cursors?: { after?: string }; next?: string }
  }

  return {
    itens: dados?.data ?? [],
    // Só devolve cursor se houver próxima página de fato: o cursor 'after'
    // vem preenchido mesmo na última página, e sem checar 'next' a
    // paginação nunca terminaria.
    proximo: dados?.paging?.next ? dados.paging.cursors?.after ?? null : null,
  }
}

export interface Comentario {
  id: string
  text: string
  timestamp: string
  username: string | null
  fromId: string | null
}

export async function listarComentarios(
  token: string,
  mediaId: string,
  apos?: string
): Promise<{ itens: Comentario[]; proximo: string | null }> {
  let url = `${GRAPH}/${mediaId}/comments?fields=id,text,timestamp,username,from&limit=50&access_token=${encodeURIComponent(token)}`
  if (apos) url += `&after=${encodeURIComponent(apos)}`

  const dados = (await chamar(url)) as {
    data?: Array<{
      id: string
      text?: string
      timestamp: string
      username?: string
      from?: { id?: string; username?: string }
    }>
    paging?: { cursors?: { after?: string }; next?: string }
  }

  return {
    itens: (dados?.data ?? []).map((c) => ({
      id: c.id,
      text: c.text ?? '',
      timestamp: c.timestamp,
      username: c.username ?? c.from?.username ?? null,
      fromId: c.from?.id ?? null,
    })),
    proximo: dados?.paging?.next ? dados.paging.cursors?.after ?? null : null,
  }
}

export async function trocarPorTokenLongo(
  appId: string,
  appSecret: string,
  tokenCurto: string
): Promise<{ access_token: string; expires_in: number }> {
  const url =
    `${GRAPH}/access_token?grant_type=ig_exchange_token` +
    `&client_secret=${encodeURIComponent(appSecret)}` +
    `&access_token=${encodeURIComponent(tokenCurto)}`

  return (await chamar(url)) as { access_token: string; expires_in: number }
}

export async function renovarToken(
  token: string
): Promise<{ access_token: string; expires_in: number }> {
  const url =
    `${GRAPH}/refresh_access_token?grant_type=ig_refresh_token` +
    `&access_token=${encodeURIComponent(token)}`

  return (await chamar(url)) as { access_token: string; expires_in: number }
}

export async function trocarCodigoPorTokenCurto(params: {
  appId: string
  appSecret: string
  redirectUri: string
  code: string
}): Promise<{ access_token: string; user_id: string }> {
  const corpo = new URLSearchParams({
    client_id: params.appId,
    client_secret: params.appSecret,
    grant_type: 'authorization_code',
    redirect_uri: params.redirectUri,
    code: params.code,
  })

  let resposta: Response
  try {
    resposta = await fetch(OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: corpo,
    })
  } catch (e) {
    throw new ErroInstagram(`Falha de rede: ${(e as Error).message}`, 0, null)
  }

  const dados = (await resposta.json().catch(() => null)) as {
    access_token?: string
    user_id?: string
    error_message?: string
  } | null

  if (!resposta.ok || !dados?.access_token) {
    throw new ErroInstagram(
      dados?.error_message ?? `HTTP ${resposta.status} ao trocar o código por token`,
      resposta.status,
      null
    )
  }

  return { access_token: dados.access_token, user_id: String(dados.user_id ?? '') }
}
```

- [ ] **Step 4: Rodar o teste e confirmar que passa**

Run: `npm test tests/instagram.test.ts`
Expected: PASS — 21 testes

- [ ] **Step 5: Commit**

```bash
git add lib/instagram.ts tests/instagram.test.ts
git commit -m "Adiciona cliente da API do Instagram com classificacao de erro"
```

O corpo do commit deve registrar: formatos de mensagem confirmados na documentação oficial (button template com `web_url` é suportado); classificação de erro temporário (429, 5xx, rede) contra permanente (400, bloqueio, comentário apagado) porque repetir um erro permanente só gasta tentativa; resposta privada com formato rico cai para texto com link embutido se a Meta recusar, já que a doc só exemplifica texto simples nesse caso; `buscarUsername` devolve `null` em qualquer falha para nunca travar o fluxo principal; a paginação só devolve cursor quando existe `paging.next`, porque o cursor `after` vem preenchido mesmo na última página e a varredura nunca terminaria; `assinarWebhooks` nunca inclui `message_echoes`.

---

## Task 10: Fila — enfileirar, travar, janela e tentativas

**Files:**
- Create: `lib/queue.ts`
- Test: `tests/queue.test.ts`

**Interfaces:**
- Consumes: `supabaseAdmin()` (Task 2), `QueueDraft`/`SendPayload` (Task 7), `ErroInstagram` (Task 9)
- Produces de `lib/queue.ts`:
  - `janelaAberta(lastReplyAt: string | null, agora: Date): boolean`
  - `comentarioRespondivel(commentCreatedAt: string | null, agora: Date): boolean`
  - `podeEnviar(linha: LinhaFila, contato: { lastReplyAt: string | null } | null, agora: Date): { ok: true } | { ok: false; motivo: string }`
  - `proximaTentativa(attempts: number): number` — minutos de espera
  - `enfileirar(drafts: QueueDraft[], contactId: string | null): Promise<number>` — devolve quantas linhas foram criadas de fato
  - `travarLote(limite: number): Promise<LinhaFila[]>`
  - `marcarEnviada(id: string): Promise<void>`
  - `marcarPulada(id: string, motivo: string): Promise<void>`
  - `marcarFalha(id: string, erro: string): Promise<void>`
  - `reagendarTentativa(id: string, erro: string, attempts: number): Promise<void>`
  - `resgatarTravadas(): Promise<number>`
  - `dmsNaUltimaHora(): Promise<number>`
  - `interface LinhaFila { id: string; contact_id: string | null; contact_ig_id: string | null; automation_id: string | null; kind: QueueKind; comment_id: string | null; media_id: string | null; comment_created_at: string | null; payload: SendPayload; attempts: number; requires_open_window: boolean }`
  - `const TIPOS_DE_MENSAGEM: QueueKind[]` — os que passam pela janela de 24h

- [ ] **Step 1: Escrever o teste que falha**

Criar `tests/queue.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import {
  janelaAberta,
  comentarioRespondivel,
  podeEnviar,
  proximaTentativa,
  type LinhaFila,
} from '@/lib/queue'

const AGORA = new Date('2026-08-04T12:00:00Z')

function linha(over: Partial<LinhaFila> = {}): LinhaFila {
  return {
    id: 'q-1',
    contact_id: 'ct-1',
    contact_ig_id: '99',
    automation_id: 'auto-1',
    kind: 'dm',
    comment_id: null,
    media_id: null,
    comment_created_at: null,
    payload: { type: 'text', text: 'oi' },
    attempts: 1,
    requires_open_window: true,
    ...over,
  }
}

describe('janelaAberta — 24h desde a ultima mensagem DELA', () => {
  it('aberta com 23h59', () => {
    expect(janelaAberta('2026-08-03T12:01:00Z', AGORA)).toBe(true)
  })

  it('fechada com 24h01', () => {
    expect(janelaAberta('2026-08-03T11:59:00Z', AGORA)).toBe(false)
  })

  it('fechada quando a pessoa nunca respondeu', () => {
    expect(janelaAberta(null, AGORA)).toBe(false)
  })

  it('exatamente 24h ainda conta como aberta', () => {
    expect(janelaAberta('2026-08-03T12:00:00Z', AGORA)).toBe(true)
  })
})

describe('comentarioRespondivel — 7 dias desde o comentario', () => {
  it('respondivel com 6 dias', () => {
    expect(comentarioRespondivel('2026-07-29T12:00:00Z', AGORA)).toBe(true)
  })

  it('nao respondivel com 8 dias', () => {
    expect(comentarioRespondivel('2026-07-27T12:00:00Z', AGORA)).toBe(false)
  })

  it('sem data do comentario, nao arrisca', () => {
    expect(comentarioRespondivel(null, AGORA)).toBe(false)
  })
})

describe('podeEnviar — resposta publica nunca passa pela janela', () => {
  it('resposta publica sai mesmo sem o contato ter respondido nunca', () => {
    const r = podeEnviar(
      linha({ kind: 'public_reply', requires_open_window: false, comment_id: 'c-1' }),
      null,
      AGORA
    )
    expect(r.ok).toBe(true)
  })
})

describe('podeEnviar — resposta privada usa o prazo de 7 dias, nao o de 24h', () => {
  it('sai com comentario de 3 dias mesmo sem a pessoa ter respondido nada', () => {
    const r = podeEnviar(
      linha({
        kind: 'private_reply',
        requires_open_window: false,
        comment_id: 'c-1',
        comment_created_at: '2026-08-01T12:00:00Z',
      }),
      { lastReplyAt: null },
      AGORA
    )
    expect(r.ok).toBe(true)
  })

  it('e pulada quando o comentario passou de 7 dias', () => {
    const r = podeEnviar(
      linha({
        kind: 'private_reply',
        requires_open_window: false,
        comment_id: 'c-1',
        comment_created_at: '2026-07-20T12:00:00Z',
      }),
      { lastReplyAt: null },
      AGORA
    )
    expect(r).toMatchObject({ ok: false, motivo: expect.stringMatching(/7 dias/) })
  })
})

describe('podeEnviar — mensagens comuns respeitam a janela de 24h', () => {
  it('sai dentro da janela', () => {
    const r = podeEnviar(linha({ kind: 'reminder' }), { lastReplyAt: '2026-08-04T06:00:00Z' }, AGORA)
    expect(r.ok).toBe(true)
  })

  it('e pulada fora da janela, com motivo em portugues', () => {
    const r = podeEnviar(linha({ kind: 'reminder' }), { lastReplyAt: '2026-08-01T06:00:00Z' }, AGORA)
    expect(r).toMatchObject({ ok: false, motivo: expect.stringMatching(/24h|24 h/) })
  })

  it('e pulada quando nao existe contato para conferir a janela', () => {
    const r = podeEnviar(linha({ kind: 'link' }), null, AGORA)
    expect(r.ok).toBe(false)
  })
})

describe('proximaTentativa — espera crescente', () => {
  it('cresce a cada tentativa', () => {
    expect(proximaTentativa(1)).toBeLessThan(proximaTentativa(2))
    expect(proximaTentativa(2)).toBeLessThan(proximaTentativa(3))
  })

  it('a primeira espera e curta o suficiente para o proximo cron pegar', () => {
    expect(proximaTentativa(1)).toBeLessThanOrEqual(5)
  })
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

Run: `npm test tests/queue.test.ts`
Expected: FAIL — `Cannot find module '@/lib/queue'`

- [ ] **Step 3: Implementar**

Criar `lib/queue.ts`:

```typescript
import { supabaseAdmin } from './supabase'
import type { QueueDraft, QueueKind, SendPayload } from './types'

const HORAS_24_MS = 24 * 60 * 60 * 1000
const DIAS_7_MS = 7 * 24 * 60 * 60 * 1000

export const MAX_TENTATIVAS = 3
export const TETO_DMS_POR_HORA = 200

/**
 * Tipos que passam pela API de mensagens e portanto respeitam a janela
 * de 24h. `public_reply` não está aqui porque é comentário, e
 * `private_reply` não está porque tem prazo próprio de 7 dias.
 */
export const TIPOS_DE_MENSAGEM: QueueKind[] = [
  'dm',
  'link',
  'reminder',
  'ai_reply',
  'qualifier_question',
  'qualifier_final',
  'manual',
]

export interface LinhaFila {
  id: string
  contact_id: string | null
  contact_ig_id: string | null
  automation_id: string | null
  kind: QueueKind
  comment_id: string | null
  media_id: string | null
  comment_created_at: string | null
  payload: SendPayload
  attempts: number
  requires_open_window: boolean
}

export function janelaAberta(lastReplyAt: string | null, agora: Date): boolean {
  if (!lastReplyAt) return false
  return agora.getTime() - new Date(lastReplyAt).getTime() <= HORAS_24_MS
}

export function comentarioRespondivel(
  commentCreatedAt: string | null,
  agora: Date
): boolean {
  if (!commentCreatedAt) return false
  return agora.getTime() - new Date(commentCreatedAt).getTime() <= DIAS_7_MS
}

/**
 * Decide se esta linha pode ser enviada AGORA.
 *
 * Três regras diferentes, não uma com exceções:
 * - resposta pública: sem prazo nenhum (é comentário)
 * - resposta privada: 7 dias desde o comentário
 * - qualquer mensagem: 24h desde a última mensagem DA PESSOA
 */
export function podeEnviar(
  linha: LinhaFila,
  contato: { lastReplyAt: string | null } | null,
  agora: Date
): { ok: true } | { ok: false; motivo: string } {
  if (linha.kind === 'public_reply') {
    return { ok: true }
  }

  if (linha.kind === 'private_reply') {
    return comentarioRespondivel(linha.comment_created_at, agora)
      ? { ok: true }
      : {
          ok: false,
          motivo:
            'O comentário tem mais de 7 dias e a Meta não aceita mais resposta privada.',
        }
  }

  if (!contato) {
    return { ok: false, motivo: 'Contato não encontrado para conferir a janela de 24h.' }
  }

  return janelaAberta(contato.lastReplyAt, agora)
    ? { ok: true }
    : {
        ok: false,
        motivo:
          'Passaram-se mais de 24h desde a última mensagem da pessoa. A Meta bloqueia o envio até ela interagir de novo.',
      }
}

/** Espera crescente: 2, 8, 18 minutos. */
export function proximaTentativa(attempts: number): number {
  return 2 * attempts * attempts
}

export async function enfileirar(
  drafts: QueueDraft[],
  contactId: string | null
): Promise<number> {
  if (drafts.length === 0) return 0

  const agora = Date.now()

  const linhas = drafts.map((d) => ({
    contact_id: contactId,
    contact_ig_id: d.contactIgId,
    automation_id: d.automationId,
    kind: d.kind,
    comment_id: d.commentId,
    media_id: d.mediaId,
    comment_created_at: d.commentCreatedAt,
    payload: d.payload,
    requires_open_window: d.requiresOpenWindow,
    scheduled_for:
      d.delayMinutes > 0
        ? new Date(agora + d.delayMinutes * 60_000).toISOString()
        : null,
  }))

  let criadas = 0

  // Inserção linha por linha de propósito. As travas de unicidade precisam
  // agir como FILTRO, não como erro — processar comentários antigos duas
  // vezes tem que simplesmente não inserir nada de novo. Um insert em lote
  // aborta o lote inteiro na primeira duplicata, o que descartaria envios
  // legítimos junto. São no máximo 2 ou 3 linhas por evento, então o custo
  // de fazer uma por uma é irrelevante.
  for (const linha of linhas) {
    const { error } = await supabaseAdmin().from('queue').insert(linha)

    if (!error) {
      criadas++
      continue
    }

    // 23505 = violação de unicidade. É a trava funcionando: esta reação já
    // existe na fila. Qualquer outro código é falha real.
    if (error.code !== '23505') {
      throw new Error(`Falha ao enfileirar: ${error.message}`)
    }
  }

  return criadas
}

export async function travarLote(limite: number): Promise<LinhaFila[]> {
  const { data, error } = await supabaseAdmin().rpc('claim_queue_batch', {
    p_limit: limite,
  })

  if (error) throw new Error(`Falha ao travar lote da fila: ${error.message}`)

  return (data ?? []) as LinhaFila[]
}

export async function marcarEnviada(id: string): Promise<void> {
  const { error } = await supabaseAdmin()
    .from('queue')
    .update({ status: 'sent', sent_at: new Date().toISOString(), error: null })
    .eq('id', id)

  if (error) throw new Error(`Falha ao marcar como enviada: ${error.message}`)
}

export async function marcarPulada(id: string, motivo: string): Promise<void> {
  await supabaseAdmin().from('queue').update({ status: 'skipped', error: motivo }).eq('id', id)
}

export async function marcarFalha(id: string, erro: string): Promise<void> {
  await supabaseAdmin().from('queue').update({ status: 'failed', error: erro }).eq('id', id)
}

export async function reagendarTentativa(
  id: string,
  erro: string,
  attempts: number
): Promise<void> {
  const quando = new Date(Date.now() + proximaTentativa(attempts) * 60_000)

  await supabaseAdmin()
    .from('queue')
    .update({
      status: 'pending',
      claimed_at: null,
      error: erro,
      scheduled_for: quando.toISOString(),
    })
    .eq('id', id)
}

export async function resgatarTravadas(): Promise<number> {
  const { data, error } = await supabaseAdmin().rpc('reclaim_stale_queue')
  if (error) return 0
  return (data as number) ?? 0
}

export async function dmsNaUltimaHora(): Promise<number> {
  const desde = new Date(Date.now() - 60 * 60 * 1000).toISOString()

  const { count } = await supabaseAdmin()
    .from('queue')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'sent')
    .gte('sent_at', desde)
    .in('kind', TIPOS_DE_MENSAGEM)

  return count ?? 0
}
```

- [ ] **Step 4: Rodar o teste e confirmar que passa**

Run: `npm test tests/queue.test.ts`
Expected: PASS — 14 testes

- [ ] **Step 5: Commit**

```bash
git add lib/queue.ts tests/queue.test.ts
git commit -m "Adiciona fila com tres regras de prazo distintas"
```

O corpo do commit deve registrar: são três regras separadas e não uma com exceções — resposta pública sem prazo (é comentário, não passa pela API de mensagens), resposta privada com prazo de 7 dias desde o comentário, e qualquer mensagem com a janela de 24h desde a última mensagem da pessoa; confundir as duas últimas fazia o app pular respostas privadas legítimas; `enfileirar` insere linha por linha e trata o código `23505` como filtro, porque um insert em lote abortaria o lote inteiro na primeira duplicata e descartaria envios legítimos junto — é isso que permite reprocessar comentários antigos sem duplicar nem perder nada; espera crescente entre tentativas com a primeira curta o bastante para o cron do minuto seguinte pegar.

---

## Task 11: Contatos e configuração

**Files:**
- Create: `lib/contacts.ts`, `lib/config.ts`
- Test: `tests/contacts.test.ts`

**Interfaces:**
- Consumes: `supabaseAdmin()` (Task 2), `buscarUsername` (Task 9)
- Produces de `lib/config.ts`:
  - `interface ConfigApp { ig_user_id: string | null; ig_username: string | null; ig_name: string | null; profile_picture_url: string | null; access_token: string | null; token_expires_at: string | null; token_last_refresh_at: string | null; token_last_error: string | null; backfill_state: unknown; created_at: string }`
  - `lerConfig(): Promise<ConfigApp>`
  - `gravarConfig(campos: Partial<ConfigApp> & Record<string, unknown>): Promise<void>`
  - `diasParaVencer(tokenExpiresAt: string | null, agora: Date): number | null`
- Produces de `lib/contacts.ts`:
  - `interface ContatoRegistro { id: string; ig_user_id: string; username: string | null; last_reply_at: string | null; last_automation_id: string | null; opted_out: boolean; automation_paused: boolean }`
  - `garantirContato(igUserId: string, username?: string | null): Promise<ContatoRegistro>`
  - `registrarRespostaDaPessoa(igUserId: string): Promise<void>` — atualiza `last_reply_at`, que é o que abre a janela de 24h
  - `registrarAutomacaoUsada(contactId: string, automationId: string): Promise<void>`
  - `registrarEnvioMeu(contactId: string): Promise<void>` — atualiza `last_message_from_me_at`
  - `completarUsernameFaltante(contatoId: string, igUserId: string, token: string): Promise<void>`
  - `paraEstadoRoteador(c: ContatoRegistro | null): ContactState | null`

- [ ] **Step 1: Escrever o teste que falha**

Criar `tests/contacts.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { paraEstadoRoteador, type ContatoRegistro } from '@/lib/contacts'
import { diasParaVencer } from '@/lib/config'

const AGORA = new Date('2026-08-04T12:00:00Z')

function registro(over: Partial<ContatoRegistro> = {}): ContatoRegistro {
  return {
    id: 'ct-1',
    ig_user_id: '99',
    username: 'joao',
    last_reply_at: null,
    last_automation_id: null,
    opted_out: false,
    automation_paused: false,
    ...over,
  }
}

describe('paraEstadoRoteador', () => {
  it('converte o registro do banco no formato que o roteador espera', () => {
    expect(paraEstadoRoteador(registro({ last_automation_id: 'auto-9' }))).toEqual({
      igUserId: '99',
      lastAutomationId: 'auto-9',
      optedOut: false,
      automationPaused: false,
    })
  })

  it('contato inexistente vira null, nao objeto vazio', () => {
    expect(paraEstadoRoteador(null)).toBeNull()
  })

  it('preserva as travas de pausa e opt-out', () => {
    const estado = paraEstadoRoteador(
      registro({ opted_out: true, automation_paused: true })
    )
    expect(estado).toMatchObject({ optedOut: true, automationPaused: true })
  })
})

describe('diasParaVencer', () => {
  it('calcula os dias restantes arredondando para baixo', () => {
    expect(diasParaVencer('2026-08-14T12:00:00Z', AGORA)).toBe(10)
  })

  it('devolve numero negativo para token ja vencido', () => {
    expect(diasParaVencer('2026-08-01T12:00:00Z', AGORA)).toBeLessThan(0)
  })

  it('devolve null quando nao existe data (Instagram nunca conectado)', () => {
    expect(diasParaVencer(null, AGORA)).toBeNull()
  })
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

Run: `npm test tests/contacts.test.ts`
Expected: FAIL — `Cannot find module '@/lib/contacts'`

- [ ] **Step 3: Implementar `lib/config.ts`**

```typescript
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
```

- [ ] **Step 4: Implementar `lib/contacts.ts`**

```typescript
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
  const { data } = await supabaseAdmin()
    .from('contacts')
    .select(CAMPOS)
    .eq('ig_user_id', igUserId)
    .maybeSingle()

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
  await supabaseAdmin()
    .from('contacts')
    .update({ last_reply_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('ig_user_id', igUserId)
}

export async function registrarAutomacaoUsada(
  contactId: string,
  automationId: string
): Promise<void> {
  await supabaseAdmin()
    .from('contacts')
    .update({ last_automation_id: automationId, updated_at: new Date().toISOString() })
    .eq('id', contactId)
}

export async function registrarEnvioMeu(contactId: string): Promise<void> {
  await supabaseAdmin()
    .from('contacts')
    .update({
      last_message_from_me_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', contactId)
}

/**
 * O evento de DM e de resposta de story só traz o id numérico. Sem esta
 * busca o painel mostra números em vez do @. Melhor esforço: falhar aqui
 * não pode travar o envio.
 */
export async function completarUsernameFaltante(
  contatoId: string,
  igUserId: string,
  token: string
): Promise<void> {
  const username = await buscarUsername(token, igUserId)
  if (!username) return

  await supabaseAdmin()
    .from('contacts')
    .update({ username, updated_at: new Date().toISOString() })
    .eq('id', contatoId)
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
```

- [ ] **Step 5: Rodar o teste e confirmar que passa**

Run: `npm test tests/contacts.test.ts`
Expected: PASS — 6 testes

- [ ] **Step 6: Commit**

```bash
git add lib/config.ts lib/contacts.ts tests/contacts.test.ts
git commit -m "Adiciona acesso a config e contatos"
```

O corpo do commit deve registrar: `last_reply_at` (a pessoa falou, abre a janela de 24h) e `last_message_from_me_at` (eu falei, base do follow-up) são campos distintos com funções distintas e nunca se confundem; `garantirContato` trata a corrida de dois eventos da mesma pessoa chegando juntos buscando de novo depois do conflito de unicidade; o `@` nunca é sobrescrito com nulo; `diasParaVencer` alimenta o aviso de token do painel.

---

## Task 12: Worker de drenagem

**Files:**
- Create: `lib/worker.ts`, `app/api/queue/drain/route.ts`
- Test: `tests/worker.test.ts`

**Interfaces:**
- Consumes: tudo das Tasks 9, 10, 11
- Produces de `lib/worker.ts`:
  - `interface DependenciasWorker { travarLote; podeEnviarLinha; enviar; marcarEnviada; marcarPulada; marcarFalha; reagendarTentativa; dmsNaUltimaHora; resgatarTravadas; esperar; agora }`
  - `drenar(deps: DependenciasWorker, limite?: number): Promise<ResumoDrenagem>`
  - `interface ResumoDrenagem { enviadas: number; puladas: number; falhas: number; reagendadas: number; resgatadas: number; travadoPorTeto: boolean }`

- [ ] **Step 1: Escrever o teste que falha**

Criar `tests/worker.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest'
import { drenar, type DependenciasWorker } from '@/lib/worker'
import { ErroInstagram } from '@/lib/instagram'
import type { LinhaFila } from '@/lib/queue'

function linha(over: Partial<LinhaFila> = {}): LinhaFila {
  return {
    id: 'q-1',
    contact_id: 'ct-1',
    contact_ig_id: '99',
    automation_id: 'auto-1',
    kind: 'dm',
    comment_id: null,
    media_id: null,
    comment_created_at: null,
    payload: { type: 'text', text: 'oi' },
    attempts: 1,
    requires_open_window: true,
    ...over,
  }
}

function deps(over: Partial<DependenciasWorker> = {}): DependenciasWorker {
  return {
    travarLote: vi.fn(async () => [] as LinhaFila[]),
    podeEnviarLinha: vi.fn(async () => ({ ok: true }) as { ok: true }),
    enviar: vi.fn(async () => {}),
    marcarEnviada: vi.fn(async () => {}),
    marcarPulada: vi.fn(async () => {}),
    marcarFalha: vi.fn(async () => {}),
    reagendarTentativa: vi.fn(async () => {}),
    dmsNaUltimaHora: vi.fn(async () => 0),
    resgatarTravadas: vi.fn(async () => 0),
    esperar: vi.fn(async () => {}),
    agora: () => new Date('2026-08-04T12:00:00Z'),
    ...over,
  }
}

describe('drenar — caminho felizes', () => {
  it('envia e marca como enviada', async () => {
    const d = deps({ travarLote: vi.fn(async () => [linha()]) })
    const r = await drenar(d)
    expect(r.enviadas).toBe(1)
    expect(d.marcarEnviada).toHaveBeenCalledWith('q-1')
  })

  it('resgata linhas travadas antes de comecar', async () => {
    const d = deps({ resgatarTravadas: vi.fn(async () => 3) })
    const r = await drenar(d)
    expect(r.resgatadas).toBe(3)
    expect(d.resgatarTravadas).toHaveBeenCalled()
  })

  it('espera entre envios para respeitar o ritmo de ~2 por segundo', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha({ id: 'a' }), linha({ id: 'b' })]),
    })
    await drenar(d)
    expect(d.esperar).toHaveBeenCalled()
  })
})

describe('drenar — janela fechada', () => {
  it('pula sem enviar e continua com as proximas', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha({ id: 'a' }), linha({ id: 'b' })]),
      podeEnviarLinha: vi.fn(async (l: LinhaFila) =>
        l.id === 'a' ? { ok: false as const, motivo: 'fora da janela' } : { ok: true as const }
      ),
    })
    const r = await drenar(d)
    expect(r.puladas).toBe(1)
    expect(r.enviadas).toBe(1)
    expect(d.marcarPulada).toHaveBeenCalledWith('a', 'fora da janela')
  })
})

describe('drenar — erros', () => {
  it('erro temporario reagenda em vez de falhar', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha({ attempts: 1 })]),
      enviar: vi.fn(async () => {
        throw new ErroInstagram('servidor instavel', 500, null)
      }),
    })
    const r = await drenar(d)
    expect(r.reagendadas).toBe(1)
    expect(r.falhas).toBe(0)
    expect(d.reagendarTentativa).toHaveBeenCalled()
  })

  it('erro temporario na ultima tentativa vira falha definitiva', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha({ attempts: 3 })]),
      enviar: vi.fn(async () => {
        throw new ErroInstagram('servidor instavel', 500, null)
      }),
    })
    const r = await drenar(d)
    expect(r.falhas).toBe(1)
    expect(r.reagendadas).toBe(0)
  })

  it('erro permanente falha de primeira, sem gastar tentativa', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha({ attempts: 1 })]),
      enviar: vi.fn(async () => {
        throw new ErroInstagram('usuario bloqueou', 400, 10)
      }),
    })
    const r = await drenar(d)
    expect(r.falhas).toBe(1)
    expect(d.reagendarTentativa).not.toHaveBeenCalled()
  })

  it('erro inesperado que nao e da Meta tambem nao derruba a drenagem', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha({ id: 'a' }), linha({ id: 'b' })]),
      enviar: vi.fn(async (l: LinhaFila) => {
        if (l.id === 'a') throw new Error('bug interno')
      }),
    })
    const r = await drenar(d)
    expect(r.enviadas).toBe(1)
    expect(r.falhas).toBe(1)
  })
})

describe('drenar — teto de 200 DMs por hora', () => {
  it('nao envia mensagem quando o teto ja foi atingido', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha()]),
      dmsNaUltimaHora: vi.fn(async () => 200),
    })
    const r = await drenar(d)
    expect(r.travadoPorTeto).toBe(true)
    expect(r.enviadas).toBe(0)
    expect(d.enviar).not.toHaveBeenCalled()
  })

  it('resposta publica sai mesmo com o teto de DMs atingido', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [
        linha({ kind: 'public_reply', comment_id: 'c-1', requires_open_window: false }),
      ]),
      dmsNaUltimaHora: vi.fn(async () => 200),
    })
    const r = await drenar(d)
    expect(r.enviadas).toBe(1)
  })

  it('linha nao enviada por teto volta para pending, nao fica travada', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha()]),
      dmsNaUltimaHora: vi.fn(async () => 200),
    })
    await drenar(d)
    expect(d.reagendarTentativa).toHaveBeenCalled()
  })
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

Run: `npm test tests/worker.test.ts`
Expected: FAIL — `Cannot find module '@/lib/worker'`

- [ ] **Step 3: Implementar `lib/worker.ts`**

```typescript
import { ErroInstagram } from './instagram'
import { MAX_TENTATIVAS, TETO_DMS_POR_HORA, TIPOS_DE_MENSAGEM, type LinhaFila } from './queue'

export interface DependenciasWorker {
  travarLote: (limite: number) => Promise<LinhaFila[]>
  podeEnviarLinha: (
    linha: LinhaFila,
    agora: Date
  ) => Promise<{ ok: true } | { ok: false; motivo: string }>
  enviar: (linha: LinhaFila) => Promise<void>
  marcarEnviada: (id: string) => Promise<void>
  marcarPulada: (id: string, motivo: string) => Promise<void>
  marcarFalha: (id: string, erro: string) => Promise<void>
  reagendarTentativa: (id: string, erro: string, attempts: number) => Promise<void>
  dmsNaUltimaHora: () => Promise<number>
  resgatarTravadas: () => Promise<number>
  esperar: (ms: number) => Promise<void>
  agora: () => Date
}

export interface ResumoDrenagem {
  enviadas: number
  puladas: number
  falhas: number
  reagendadas: number
  resgatadas: number
  travadoPorTeto: boolean
}

/** ~2 envios por segundo. */
const INTERVALO_MS = 500

/**
 * Lote pequeno de propósito: a Vercel corta a execução em 10 segundos, e
 * com 500ms entre envios um lote de 10 leva ~5s, deixando folga para as
 * idas ao banco. O que não couber fica para a rodada do minuto seguinte.
 */
const LOTE_PADRAO = 10

export async function drenar(
  deps: DependenciasWorker,
  limite = LOTE_PADRAO
): Promise<ResumoDrenagem> {
  const resumo: ResumoDrenagem = {
    enviadas: 0,
    puladas: 0,
    falhas: 0,
    reagendadas: 0,
    resgatadas: 0,
    travadoPorTeto: false,
  }

  // Antes de qualquer coisa: devolver à fila o que ficou com dono fantasma.
  resumo.resgatadas = await deps.resgatarTravadas()

  const linhas = await deps.travarLote(limite)
  if (linhas.length === 0) return resumo

  let enviadasNaHora = await deps.dmsNaUltimaHora()
  let primeira = true

  for (const linha of linhas) {
    const contaNoTeto = TIPOS_DE_MENSAGEM.includes(linha.kind)

    if (contaNoTeto && enviadasNaHora >= TETO_DMS_POR_HORA) {
      resumo.travadoPorTeto = true
      // Devolve para a fila em vez de deixar travada em 'sending'.
      await deps.reagendarTentativa(
        linha.id,
        `Teto de ${TETO_DMS_POR_HORA} mensagens por hora atingido. Reagendada.`,
        linha.attempts
      )
      resumo.reagendadas++
      continue
    }

    const permissao = await deps.podeEnviarLinha(linha, deps.agora())
    if (!permissao.ok) {
      await deps.marcarPulada(linha.id, permissao.motivo)
      resumo.puladas++
      continue
    }

    if (!primeira) await deps.esperar(INTERVALO_MS)
    primeira = false

    try {
      await deps.enviar(linha)
      await deps.marcarEnviada(linha.id)
      resumo.enviadas++
      if (contaNoTeto) enviadasNaHora++
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : String(erro)
      const permanente = erro instanceof ErroInstagram ? erro.permanente : true
      const acabaramTentativas = linha.attempts >= MAX_TENTATIVAS

      if (permanente || acabaramTentativas) {
        await deps.marcarFalha(linha.id, mensagem)
        resumo.falhas++
      } else {
        await deps.reagendarTentativa(linha.id, mensagem, linha.attempts)
        resumo.reagendadas++
      }
    }
  }

  return resumo
}
```

- [ ] **Step 4: Rodar o teste e confirmar que passa**

Run: `npm test tests/worker.test.ts`
Expected: PASS — 11 testes

- [ ] **Step 5: Criar o endpoint de drenagem**

Criar `app/api/queue/drain/route.ts`:

```typescript
import { NextResponse } from 'next/server'
import { getEnv } from '@/lib/env'
import { lerConfig } from '@/lib/config'
import { buscarContato, registrarEnvioMeu } from '@/lib/contacts'
import { enviarMensagem, responderComentario } from '@/lib/instagram'
import {
  dmsNaUltimaHora,
  marcarEnviada,
  marcarFalha,
  marcarPulada,
  podeEnviar,
  reagendarTentativa,
  resgatarTravadas,
  travarLote,
  type LinhaFila,
} from '@/lib/queue'
import { drenar } from '@/lib/worker'

export const dynamic = 'force-dynamic'

function autorizado(request: Request): boolean {
  const esperado = `Bearer ${getEnv().CRON_SECRET}`
  return request.headers.get('authorization') === esperado
}

export async function POST(request: Request) {
  if (!autorizado(request)) {
    return NextResponse.json({ erro: 'não autorizado' }, { status: 401 })
  }

  // O cron bate aqui a cada minuto desde antes de o Instagram ser
  // conectado. Sem esta saída limpa, seriam ~1440 erros por dia no log do
  // Supabase e o dono acharia que algo está quebrado.
  const config = await lerConfig()
  if (!config.access_token || !config.ig_user_id) {
    return NextResponse.json({ pulado: 'Instagram não conectado' })
  }

  const { token, igUserId } = { token: config.access_token, igUserId: config.ig_user_id }

  const resumo = await drenar({
    travarLote,
    resgatarTravadas,
    dmsNaUltimaHora,
    marcarEnviada,
    marcarPulada,
    marcarFalha,
    reagendarTentativa,
    agora: () => new Date(),
    esperar: (ms) => new Promise((r) => setTimeout(r, ms)),

    podeEnviarLinha: async (linha, agora) => {
      const contato = linha.contact_ig_id
        ? await buscarContato(linha.contact_ig_id)
        : null

      return podeEnviar(
        linha,
        contato ? { lastReplyAt: contato.last_reply_at } : null,
        agora
      )
    },

    enviar: async (linha: LinhaFila) => {
      if (linha.kind === 'public_reply') {
        if (!linha.comment_id) throw new Error('resposta pública sem comment_id')
        await responderComentario(token, linha.comment_id, linha.payload.text)
        return
      }

      const destino =
        linha.kind === 'private_reply' && linha.comment_id
          ? ({ tipo: 'comment', commentId: linha.comment_id } as const)
          : ({ tipo: 'id', igsid: linha.contact_ig_id ?? '' } as const)

      await enviarMensagem(token, igUserId, destino, linha.payload)

      if (linha.contact_id) await registrarEnvioMeu(linha.contact_id)
    },
  })

  return NextResponse.json(resumo)
}
```

- [ ] **Step 6: Confirmar que compila**

Run: `npx tsc --noEmit`
Expected: sem erros

- [ ] **Step 7: Commit**

```bash
git add lib/worker.ts app/api/queue/drain/route.ts tests/worker.test.ts
git commit -m "Adiciona worker de drenagem da fila"
```

O corpo do commit deve registrar: o worker recebe suas dependências por parâmetro, o que permite testar teto, retry e janela sem banco nem rede; resgata linhas travadas antes de tudo; lote de 10 com 500ms entre envios cabe folgado nos 10 segundos da Vercel; linha bloqueada pelo teto volta para `pending` em vez de ficar travada em `sending`; resposta pública não conta no teto de mensagens; erro permanente falha de primeira e erro temporário usa as 3 tentativas; erro inesperado que não vem da Meta é tratado como permanente mas não derruba o resto do lote.

---

## Task 13: Webhook

**Files:**
- Create: `lib/webhook-parse.ts`, `app/api/webhook/route.ts`
- Test: `tests/webhook-parse.test.ts`

**Interfaces:**
- Consumes: `verificarAssinatura` (Task 6), roteador (Tasks 7-8), fila (Task 10), contatos (Task 11)
- Produces de `lib/webhook-parse.ts`:
  - `type EventoRecebido = { tipo: 'comment'; externalId: string; commentId: string; commentText: string; commentCreatedAt: string; mediaId: string; fromIgId: string; fromUsername: string | null } | { tipo: 'message'; externalId: string; fromIgId: string; text: string | null; quickReplyPayload: string | null; isStoryReply: boolean }`
  - `extrairEventos(corpo: unknown, ownerIgId: string): EventoRecebido[]`

- [ ] **Step 1: Escrever o teste que falha**

Criar `tests/webhook-parse.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { extrairEventos } from '@/lib/webhook-parse'

const DONO = 'owner-1'

describe('extrairEventos — comentario', () => {
  it('extrai os campos do evento de comentario', () => {
    const corpo = {
      object: 'instagram',
      entry: [
        {
          id: DONO,
          time: 1754308920,
          changes: [
            {
              field: 'comments',
              value: {
                id: 'c-1',
                text: 'quero',
                timestamp: '2026-08-04T12:00:00+0000',
                media: { id: 'm-1' },
                from: { id: 'visitante-1', username: 'joao' },
              },
            },
          ],
        },
      ],
    }

    expect(extrairEventos(corpo, DONO)).toEqual([
      {
        tipo: 'comment',
        externalId: 'c-1',
        commentId: 'c-1',
        commentText: 'quero',
        commentCreatedAt: '2026-08-04T12:00:00+0000',
        mediaId: 'm-1',
        fromIgId: 'visitante-1',
        fromUsername: 'joao',
      },
    ])
  })

  it('ignora mudanca de campo que nao seja comments', () => {
    const corpo = {
      entry: [{ id: DONO, changes: [{ field: 'mentions', value: { id: 'x' } }] }],
    }
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('descarta comentario sem id', () => {
    const corpo = {
      entry: [
        {
          id: DONO,
          changes: [
            {
              field: 'comments',
              value: { text: 'oi', media: { id: 'm-1' }, from: { id: 'v-1' } },
            },
          ],
        },
      ],
    }
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('descarta comentario sem from.id', () => {
    const corpo = {
      entry: [
        {
          id: DONO,
          changes: [
            { field: 'comments', value: { id: 'c-1', text: 'oi', media: { id: 'm-1' } } },
          ],
        },
      ],
    }
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('descarta comentario sem media.id', () => {
    const corpo = {
      entry: [
        {
          id: DONO,
          changes: [
            { field: 'comments', value: { id: 'c-1', text: 'oi', from: { id: 'v-1' } } },
          ],
        },
      ],
    }
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })
})

describe('extrairEventos — mensagem', () => {
  it('extrai DM comum', () => {
    const corpo = {
      entry: [
        {
          id: DONO,
          messaging: [
            {
              sender: { id: 'visitante-1' },
              recipient: { id: DONO },
              message: { mid: 'mid-1', text: 'quero' },
            },
          ],
        },
      ],
    }

    expect(extrairEventos(corpo, DONO)).toEqual([
      {
        tipo: 'message',
        externalId: 'mid-1',
        fromIgId: 'visitante-1',
        text: 'quero',
        quickReplyPayload: null,
        isStoryReply: false,
      },
    ])
  })

  it('reconhece resposta de story pelo reply_to.story', () => {
    const corpo = {
      entry: [
        {
          id: DONO,
          messaging: [
            {
              sender: { id: 'visitante-1' },
              message: {
                mid: 'mid-2',
                text: 'legal',
                reply_to: { story: { id: 's-1', url: 'https://x' } },
              },
            },
          ],
        },
      ],
    }

    expect(extrairEventos(corpo, DONO)[0]).toMatchObject({ isStoryReply: true })
  })

  it('extrai o payload do botao de resposta rapida', () => {
    const corpo = {
      entry: [
        {
          id: DONO,
          messaging: [
            {
              sender: { id: 'visitante-1' },
              message: {
                mid: 'mid-3',
                text: 'Quero o link',
                quick_reply: { payload: 'AUT:auto-1' },
              },
            },
          ],
        },
      ],
    }

    expect(extrairEventos(corpo, DONO)[0]).toMatchObject({
      quickReplyPayload: 'AUT:auto-1',
    })
  })

  it('descarta mensagem enviada pela propria conta, caso um echo chegue', () => {
    const corpo = {
      entry: [
        {
          id: DONO,
          messaging: [
            {
              sender: { id: DONO },
              recipient: { id: 'visitante-1' },
              message: { mid: 'mid-4', text: 'oi', is_echo: true },
            },
          ],
        },
      ],
    }

    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('descarta por is_echo mesmo vindo de outro remetente que nao o dono', () => {
    const corpo = {
      entry: [
        {
          id: DONO,
          messaging: [
            { sender: { id: 'terceiro' }, message: { mid: 'mid-echo', text: 'oi', is_echo: true } },
          ],
        },
      ],
    }
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('descarta por remetente ser o dono mesmo sem is_echo', () => {
    const corpo = {
      entry: [
        { id: DONO, messaging: [{ sender: { id: DONO }, message: { mid: 'mid-dono', text: 'oi' } }] },
      ],
    }
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('descarta mensagem sem mid, que nao daria como deduplicar', () => {
    const corpo = {
      entry: [
        { id: DONO, messaging: [{ sender: { id: 'v-1' }, message: { text: 'oi' } }] },
      ],
    }
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('mensagem so com anexo vira texto nulo, nao string vazia enganosa', () => {
    const corpo = {
      entry: [
        {
          id: DONO,
          messaging: [
            {
              sender: { id: 'v-1' },
              message: { mid: 'mid-5', attachments: [{ type: 'image' }] },
            },
          ],
        },
      ],
    }
    expect(extrairEventos(corpo, DONO)[0]).toMatchObject({ text: null })
  })
})

describe('extrairEventos — robustez', () => {
  it('corpo vazio nao estoura', () => {
    expect(extrairEventos({}, DONO)).toEqual([])
  })

  it('corpo nulo nao estoura', () => {
    expect(extrairEventos(null, DONO)).toEqual([])
  })

  it('entry sem changes nem messaging nao estoura', () => {
    expect(extrairEventos({ entry: [{ id: DONO }] }, DONO)).toEqual([])
  })

  it('item nulo dentro de entry nao estoura e nao afeta os outros itens', () => {
    const corpo = {
      entry: [
        null,
        { id: DONO, messaging: [{ sender: { id: 'v-1' }, message: { mid: 'm-1', text: 'oi' } }] },
      ],
    }
    expect(extrairEventos(corpo, DONO)).toHaveLength(1)
  })

  it('changes que nao e array nao estoura', () => {
    expect(() =>
      extrairEventos({ entry: [{ id: DONO, changes: {} }] }, DONO)
    ).not.toThrow()
    expect(extrairEventos({ entry: [{ id: DONO, changes: {} }] }, DONO)).toEqual([])
  })

  it('messaging que nao e array nao estoura', () => {
    expect(() =>
      extrairEventos({ entry: [{ id: DONO, messaging: 5 }] }, DONO)
    ).not.toThrow()
    expect(extrairEventos({ entry: [{ id: DONO, messaging: 5 }] }, DONO)).toEqual([])
  })

  it('item nulo dentro de messaging nao estoura', () => {
    const corpo = { entry: [{ id: DONO, messaging: [null] }] }
    expect(() => extrairEventos(corpo, DONO)).not.toThrow()
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('item nulo dentro de changes nao estoura', () => {
    const corpo = { entry: [{ id: DONO, changes: [null] }] }
    expect(() => extrairEventos(corpo, DONO)).not.toThrow()
    expect(extrairEventos(corpo, DONO)).toEqual([])
  })

  it('varios eventos no mesmo corpo sao todos extraidos', () => {
    const corpo = {
      entry: [
        {
          id: DONO,
          messaging: [
            { sender: { id: 'a' }, message: { mid: 'm-a', text: 'oi' } },
            { sender: { id: 'b' }, message: { mid: 'm-b', text: 'ola' } },
          ],
        },
      ],
    }
    expect(extrairEventos(corpo, DONO)).toHaveLength(2)
  })
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

Run: `npm test tests/webhook-parse.test.ts`
Expected: FAIL — `Cannot find module '@/lib/webhook-parse'`

- [ ] **Step 3: Implementar `lib/webhook-parse.ts`**

```typescript
export type EventoRecebido =
  | {
      tipo: 'comment'
      externalId: string
      commentId: string
      commentText: string
      commentCreatedAt: string
      mediaId: string
      fromIgId: string
      fromUsername: string | null
    }
  | {
      tipo: 'message'
      externalId: string
      fromIgId: string
      text: string | null
      quickReplyPayload: string | null
      isStoryReply: boolean
    }

/**
 * Traduz o corpo do webhook da Meta para eventos internos.
 *
 * Tolerante de propósito: campo faltando é descartado em silêncio em vez
 * de estourar. Um evento malformado não pode derrubar o webhook, senão a
 * Meta passa a considerar o endpoint instável e reduz a entrega.
 */
export function extrairEventos(corpo: unknown, ownerIgId: string): EventoRecebido[] {
  const raiz = corpo as { entry?: unknown[] } | null
  if (!raiz?.entry || !Array.isArray(raiz.entry)) return []

  const eventos: EventoRecebido[] = []

  for (const bruto of raiz.entry) {
    if (!bruto || typeof bruto !== 'object') continue

    const entrada = bruto as {
      changes?: unknown
      messaging?: unknown
    }

    // Array.isArray aqui, e não só `?? []`, porque um campo malformado
    // (objeto, número, null dentro de um item que existe) não pode
    // derrubar o `for` com "is not iterable" — um único evento ruim no
    // lote não pode custar os outros.
    const changes = Array.isArray(entrada.changes) ? entrada.changes : []
    const messaging = Array.isArray(entrada.messaging) ? entrada.messaging : []

    for (const mudancaBruta of changes) {
      if (!mudancaBruta || typeof mudancaBruta !== 'object') continue

      const mudanca = mudancaBruta as {
        field?: string
        value?: {
          id?: string
          text?: string
          timestamp?: string
          media?: { id?: string }
          from?: { id?: string; username?: string }
        }
      }

      if (mudanca.field !== 'comments') continue

      const v = mudanca.value
      if (!v?.id || !v.from?.id || !v.media?.id) continue

      eventos.push({
        tipo: 'comment',
        externalId: v.id,
        commentId: v.id,
        commentText: v.text ?? '',
        commentCreatedAt: v.timestamp ?? new Date().toISOString(),
        mediaId: v.media.id,
        fromIgId: v.from.id,
        fromUsername: v.from.username ?? null,
      })
    }

    for (const mensagemBruta of messaging) {
      if (!mensagemBruta || typeof mensagemBruta !== 'object') continue

      const m = mensagemBruta as {
        sender?: { id?: string }
        message?: {
          mid?: string
          text?: string
          is_echo?: boolean
          quick_reply?: { payload?: string }
          reply_to?: { story?: unknown }
          attachments?: unknown[]
        }
      }

      const remetente = m.sender?.id
      const msg = m.message

      if (!remetente || !msg?.mid) continue

      // Não assinamos message_echoes, então isso não deveria chegar — mas
      // se chegar, tratar como entrada faria a IA responder às próprias
      // falas do dono.
      if (msg.is_echo || remetente === ownerIgId) continue

      eventos.push({
        tipo: 'message',
        externalId: msg.mid,
        fromIgId: remetente,
        text: msg.text ?? null,
        quickReplyPayload: msg.quick_reply?.payload ?? null,
        isStoryReply: Boolean(msg.reply_to?.story),
      })
    }
  }

  return eventos
}
```

- [ ] **Step 4: Rodar o teste e confirmar que passa**

Run: `npm test tests/webhook-parse.test.ts`
Expected: PASS — 22 testes

- [ ] **Step 5: Implementar o endpoint do webhook**

Criar `app/api/webhook/route.ts`:

```typescript
import { after } from 'next/server'
import { NextResponse } from 'next/server'
import { getEnv } from '@/lib/env'
import { verificarAssinatura } from '@/lib/signature'
import { extrairEventos, type EventoRecebido } from '@/lib/webhook-parse'
import { lerConfig } from '@/lib/config'
import { supabaseAdmin } from '@/lib/supabase'
import {
  buscarContato,
  completarUsernameFaltante,
  garantirContato,
  paraEstadoRoteador,
  registrarAutomacaoUsada,
  registrarRespostaDaPessoa,
} from '@/lib/contacts'
import { routeComment, routeMessage } from '@/lib/router'
import { enfileirar } from '@/lib/queue'
import type { AutomationForRouting } from '@/lib/types'

export const dynamic = 'force-dynamic'

/** Handshake de verificação da Meta. */
export async function GET(request: Request) {
  const env = getEnv()
  const params = new URL(request.url).searchParams

  const modo = params.get('hub.mode')
  const token = params.get('hub.verify_token')
  const challenge = params.get('hub.challenge')

  if (modo === 'subscribe' && token === env.WEBHOOK_VERIFY_TOKEN && challenge) {
    return new Response(challenge, {
      status: 200,
      headers: { 'content-type': 'text/plain' },
    })
  }

  return new Response('token de verificação inválido', { status: 403 })
}

export async function POST(request: Request) {
  const env = getEnv()

  // O corpo CRU: reserializar mudaria os bytes e a assinatura nunca bateria.
  const corpoCru = await request.text()
  const assinatura = request.headers.get('x-hub-signature-256')

  if (!verificarAssinatura(corpoCru, assinatura, env.IG_APP_SECRET)) {
    return NextResponse.json({ erro: 'assinatura inválida' }, { status: 401 })
  }

  // Sempre 200 daqui para frente: a Meta reduz a entrega de endpoints que
  // devolvem erro, e um payload estranho não pode ter esse custo.
  try {
    await processar(corpoCru)
  } catch (erro) {
    console.error('[webhook] falha ao processar:', (erro as Error).message)
  }

  return NextResponse.json({ recebido: true })
}

async function processar(corpoCru: string): Promise<void> {
  const config = await lerConfig()
  if (!config.ig_user_id || !config.access_token) return

  const eventos = extrairEventos(JSON.parse(corpoCru), config.ig_user_id)
  if (eventos.length === 0) return

  const { data, error: erroAutomacoes } = await supabaseAdmin()
    .from('automations')
    .select('*')
    .eq('is_active', true)

  // Sem isso, um soluço de conexão faz automacoes virar [], todo evento do
  // lote é roteado para "ignore", a linha em events já foi inserida com
  // sucesso mais abaixo, e o endpoint devolve 200 — a Meta nunca reentrega
  // um evento que na prática nunca foi analisado de verdade.
  if (erroAutomacoes) {
    throw new Error(`Falha ao buscar automações ativas: ${erroAutomacoes.message}`)
  }

  const automacoes = (data ?? []).map(paraAutomacaoRoteador)
  let algoEnfileirado = false

  for (const evento of eventos) {
    // Trava contra reentrega: se o external_id já existe, este evento já
    // foi processado e não pode gerar envio de novo.
    const { error: erroEvento } = await supabaseAdmin().from('events').insert({
      external_id: evento.externalId,
      type: evento.tipo,
      contact_ig_id: evento.fromIgId,
      raw: evento as unknown as Record<string, unknown>,
    })

    if (erroEvento) {
      // 23505 = já existe: evento duplicado, ignora silenciosamente.
      // Qualquer outro código é falha real — não pode ser confundido com
      // duplicata, senão um erro de conexão apaga o evento em silêncio.
      if (erroEvento.code === '23505') continue
      console.error('[webhook] falha ao gravar evento:', erroEvento.message)
      continue
    }

    // Um evento com defeito não pode derrubar os outros do mesmo lote: a
    // Meta manda vários por payload, e cada um já foi gravado em events
    // acima — se um throw escapasse daqui, os eventos seguintes nunca
    // seriam processados nem os já enfileirados disparariam a drenagem.
    try {
      const enfileirou = await tratarEvento(evento, automacoes, config)
      algoEnfileirado = algoEnfileirado || enfileirou
    } catch (erro) {
      console.error('[webhook] falha ao tratar evento:', (erro as Error).message)
    }
  }

  // Dispara a drenagem já, para o envio parecer instantâneo. A trava
  // atômica da fila garante que rodar junto com o cron não envia em dobro.
  if (algoEnfileirado) {
    after(async () => {
      await fetch(`${getEnv().APP_URL}/api/queue/drain`, {
        method: 'POST',
        headers: { authorization: `Bearer ${getEnv().CRON_SECRET}` },
      }).catch(() => {})
    })
  }
}

async function tratarEvento(
  evento: EventoRecebido,
  automacoes: AutomationForRouting[],
  config: { ig_user_id: string | null; access_token: string | null }
): Promise<boolean> {
  let contatoExistente = await buscarContato(evento.fromIgId)

  // Mensagem da pessoa abre a janela de 24h, mesmo quando o texto não casa
  // nenhuma automação — a Meta considera a janela aberta por QUALQUER
  // mensagem recebida, não só pelas que disparam alguma automação.
  // Comentário não abre: a Meta trata comentário e conversa como coisas
  // separadas.
  //
  // Precisa existir uma linha de contato para a atualização ter efeito —
  // por isso garantimos o contato aqui (mesmo que nada acabe casando) em
  // vez de só criá-lo lá embaixo no caminho de enfileiramento. Sem isso, a
  // primeira mensagem de alguém que já bate uma automação registraria
  // last_reply_at ANTES de o contato existir (UPDATE em zero linhas, sem
  // efeito), e o próprio envio que essa mensagem dispara veria a janela
  // fechada.
  if (evento.tipo === 'message') {
    contatoExistente ??= await garantirContato(evento.fromIgId, null)
    await registrarRespostaDaPessoa(evento.fromIgId)
  }

  const resultado =
    evento.tipo === 'comment'
      ? routeComment({
          commentId: evento.commentId,
          commentText: evento.commentText,
          commentCreatedAt: evento.commentCreatedAt,
          mediaId: evento.mediaId,
          fromIgId: evento.fromIgId,
          ownerIgId: config.ig_user_id ?? '',
          automations: automacoes,
          contact: paraEstadoRoteador(contatoExistente),
        })
      : routeMessage({
          text: evento.text,
          quickReplyPayload: evento.quickReplyPayload,
          isStoryReply: evento.isStoryReply,
          fromIgId: evento.fromIgId,
          automations: automacoes,
          contact: paraEstadoRoteador(contatoExistente),
        })

  await supabaseAdmin()
    .from('events')
    .update({
      handled_by: resultado.action === 'enqueue' ? resultado.automationId : null,
      decision: resultado.action === 'enqueue' ? 'enfileirado' : resultado.reason,
    })
    .eq('external_id', evento.externalId)

  if (resultado.action === 'ignore') return false

  const contato =
    contatoExistente ??
    (await garantirContato(
      evento.fromIgId,
      evento.tipo === 'comment' ? evento.fromUsername : null
    ))

  if (!contato.username && config.access_token) {
    await completarUsernameFaltante(contato.id, evento.fromIgId, config.access_token)
  }

  await registrarAutomacaoUsada(contato.id, resultado.automationId)

  const criadas = await enfileirar(resultado.drafts, contato.id)
  return criadas > 0
}

function paraAutomacaoRoteador(linha: Record<string, unknown>): AutomationForRouting {
  return {
    id: String(linha.id),
    keywords: (linha.keywords as string[]) ?? [],
    matchType: linha.match_type as AutomationForRouting['matchType'],
    mediaId: (linha.media_id as string | null) ?? null,
    triggerComment: Boolean(linha.trigger_comment),
    triggerStory: Boolean(linha.trigger_story),
    triggerDm: Boolean(linha.trigger_dm),
    publicReplyEnabled: Boolean(linha.public_reply_enabled),
    publicReplyVariations: (linha.public_reply_variations as string[]) ?? [],
    welcomeDm: (linha.welcome_dm as string | null) ?? null,
    quickReplyLabel: (linha.quick_reply_label as string | null) ?? null,
    linkText: (linha.link_text as string | null) ?? null,
    linkButtonLabel: (linha.link_button_label as string | null) ?? null,
    linkUrl: (linha.link_url as string | null) ?? null,
    reminderEnabled: Boolean(linha.reminder_enabled),
    reminderText: (linha.reminder_text as string | null) ?? null,
    reminderDelayMinutes: Number(linha.reminder_delay_minutes ?? 60),
  }
}
```

- [ ] **Step 6: Confirmar que compila e a suíte passa**

Run: `npx tsc --noEmit && npm test`
Expected: sem erros de tipo; todos os testes passando

- [ ] **Step 7: Commit**

```bash
git add lib/webhook-parse.ts app/api/webhook/route.ts tests/webhook-parse.test.ts
git commit -m "Adiciona webhook com validacao de assinatura e deduplicacao"
```

O corpo do commit deve registrar: valida o HMAC contra o corpo cru antes de qualquer coisa; a inserção em `events` com `external_id` único é a trava contra reentrega da Meta — se o insert falha por duplicidade, o evento já foi processado e não gera envio novo; responde 200 mesmo em erro interno porque a Meta reduz a entrega de endpoints que devolvem erro; mensagem da pessoa atualiza `last_reply_at` (abre a janela de 24h) mas comentário não; dispara a drenagem com `after()` para o envio parecer instantâneo, confiando na trava atômica da fila; o parser é tolerante e descarta evento malformado em silêncio.

---

## Task 14: Login do Instagram (OAuth)

**Files:**
- Create: `lib/oauth.ts`, `app/api/oauth/iniciar/route.ts`, `app/api/oauth/callback/route.ts`
- Test: `tests/oauth.test.ts`

**Interfaces:**
- Consumes: `getEnv()` (Task 2), `trocarCodigoPorTokenCurto`/`trocarPorTokenLongo`/`buscarPerfil`/`assinarWebhooks` (Task 9), `gravarConfig` (Task 11)
- Produces de `lib/oauth.ts`:
  - `SCOPES: string[]`
  - `COOKIE_STATE: string` — nome do cookie que guarda o `state` do OAuth
  - `gerarState(): string` — token aleatório para proteção CSRF do fluxo OAuth
  - `urlDeAutorizacao(appId: string, redirectUri: string, state: string): string`
  - `redirectUriDe(appUrl: string): string`
  - `expiraEm(segundos: number, agora: Date): string` — ISO da data de expiração

- [ ] **Step 1: Escrever o teste que falha**

Criar `tests/oauth.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { SCOPES, gerarState, urlDeAutorizacao, redirectUriDe, expiraEm } from '@/lib/oauth'

describe('redirectUriDe', () => {
  it('monta o caminho do callback', () => {
    expect(redirectUriDe('https://app.vercel.app')).toBe(
      'https://app.vercel.app/api/oauth/callback'
    )
  })
})

describe('gerarState', () => {
  it('gera strings aleatorias e nao vazias', () => {
    const a = gerarState()
    const b = gerarState()
    expect(a).not.toBe(b)
    expect(a.length).toBeGreaterThan(16)
  })
})

describe('urlDeAutorizacao', () => {
  const url = new URL(
    urlDeAutorizacao('123', 'https://app.vercel.app/api/oauth/callback', 'estado-abc')
  )

  it('aponta para o host do Instagram, nao do Facebook', () => {
    expect(url.host).toBe('www.instagram.com')
    expect(url.pathname).toBe('/oauth/authorize')
  })

  it('usa o ID do app do Instagram como client_id', () => {
    expect(url.searchParams.get('client_id')).toBe('123')
  })

  it('pede exatamente os tres escopos necessarios', () => {
    expect(url.searchParams.get('scope')).toBe(SCOPES.join(','))
    expect(SCOPES).toEqual([
      'instagram_business_basic',
      'instagram_business_manage_messages',
      'instagram_business_manage_comments',
    ])
  })

  it('pede response_type code', () => {
    expect(url.searchParams.get('response_type')).toBe('code')
  })

  it('inclui o state recebido', () => {
    expect(url.searchParams.get('state')).toBe('estado-abc')
  })
})

describe('expiraEm', () => {
  it('soma os segundos informados a partir de agora', () => {
    const agora = new Date('2026-08-04T12:00:00Z')
    // 60 dias em segundos
    expect(expiraEm(5_184_000, agora)).toBe('2026-10-03T12:00:00.000Z')
  })
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

Run: `npm test tests/oauth.test.ts`
Expected: FAIL — `Cannot find module '@/lib/oauth'`

- [ ] **Step 3: Implementar `lib/oauth.ts`**

```typescript
export const SCOPES = [
  'instagram_business_basic',
  'instagram_business_manage_messages',
  'instagram_business_manage_comments',
]

export function redirectUriDe(appUrl: string): string {
  return `${appUrl}/api/oauth/callback`
}

/**
 * Autorização vai para www.instagram.com, não para o Facebook.
 * O client_id é o ID do app do INSTAGRAM (não o do app do Facebook), e o
 * redirect URI precisa estar cadastrado em Casos de uso > API do Instagram
 * > Personalizar > "Configurar o login da empresa no Instagram" — não em
 * "Login do Facebook para Empresas", que é produto diferente.
 */
export function urlDeAutorizacao(appId: string, redirectUri: string): string {
  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(','),
  })

  return `https://www.instagram.com/oauth/authorize?${params}`
}

export function expiraEm(segundos: number, agora: Date): string {
  return new Date(agora.getTime() + segundos * 1000).toISOString()
}
```

- [ ] **Step 4: Rodar o teste e confirmar que passa**

Run: `npm test tests/oauth.test.ts`
Expected: PASS — 7 testes

- [ ] **Step 4.1: Adicionar `gerarState` e o `state` na URL de autorização**

Sem `state`, o callback aceita qualquer `code` de qualquer origem — um
terceiro pode chamar `/api/oauth/callback` com um `code` da própria conta
dele e sobrescrever a linha de `config` (token, `ig_user_id`, perfil),
sequestrando a conexão do app. `state` é um valor aleatório de uso único
que o app gera, guarda num cookie ao iniciar o login, e confere de volta
no callback.

Editar `lib/oauth.ts` — adicionar o import de `randomBytes`, a constante
`COOKIE_STATE`, a função `gerarState`, e o parâmetro `state` em
`urlDeAutorizacao`:

```typescript
import { randomBytes } from 'node:crypto'

export const COOKIE_STATE = 'ig_oauth_state'

export function gerarState(): string {
  return randomBytes(16).toString('hex')
}

export function redirectUriDe(appUrl: string): string {
  return `${appUrl}/api/oauth/callback`
}

/**
 * Autorização vai para www.instagram.com, não para o Facebook.
 * O client_id é o ID do app do INSTAGRAM (não o do app do Facebook), e o
 * redirect URI precisa estar cadastrado em Casos de uso > API do Instagram
 * > Personalizar > "Configurar o login da empresa no Instagram" — não em
 * "Login do Facebook para Empresas", que é produto diferente.
 */
export function urlDeAutorizacao(appId: string, redirectUri: string, state: string): string {
  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(','),
    state,
  })

  return `https://www.instagram.com/oauth/authorize?${params}`
}
```

Run: `npm test tests/oauth.test.ts`
Expected: PASS — 8 testes

- [ ] **Step 5: Criar o endpoint que inicia o login**

Criar `app/api/oauth/iniciar/route.ts`. Gera o `state`, guarda num cookie
`httpOnly` (o JS do navegador nunca precisa ler esse valor — só o próprio
servidor, no callback) restrito ao caminho `/api/oauth`, e manda para o
Instagram:

```typescript
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { getEnv } from '@/lib/env'
import { COOKIE_STATE, gerarState, redirectUriDe, urlDeAutorizacao } from '@/lib/oauth'

export const dynamic = 'force-dynamic'

export async function GET() {
  const env = getEnv()
  const state = gerarState()

  const jar = await cookies()
  jar.set(COOKIE_STATE, state, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    maxAge: 600,
    path: '/api/oauth',
  })

  redirect(urlDeAutorizacao(env.IG_APP_ID, redirectUriDe(env.APP_URL), state))
}
```

- [ ] **Step 6: Criar o callback**

Criar `app/api/oauth/callback/route.ts`. O `state` é conferido logo após o
erro do provedor (uma negação do próprio usuário não é um ataque — nada de
sensível acontece até a troca do `code`) e antes de qualquer troca de
token:

```typescript
import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { getEnv } from '@/lib/env'
import { COOKIE_STATE, expiraEm, redirectUriDe } from '@/lib/oauth'
import {
  assinarWebhooks,
  buscarPerfil,
  trocarCodigoPorTokenCurto,
  trocarPorTokenLongo,
} from '@/lib/instagram'
import { gravarConfig } from '@/lib/config'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const env = getEnv()
  const params = new URL(request.url).searchParams

  const jar = await cookies()
  const stateEsperado = jar.get(COOKIE_STATE)?.value
  // O cookie foi gravado com path '/api/oauth' (Step 5) — o delete precisa
  // repetir o mesmo path, senão o Set-Cookie de expiração sai com path '/'
  // (comportamento padrão do Next) e não bate com o cookie original: o
  // navegador mantém as duas versões e o state continua reutilizável até
  // o maxAge expirar, quebrando a garantia de uso único.
  jar.delete({ name: COOKIE_STATE, path: '/api/oauth' })

  const erroDoInstagram = params.get('error_description') ?? params.get('error')
  if (erroDoInstagram) {
    return paraPainelComErro(env.APP_URL, erroDoInstagram)
  }

  const stateRecebido = params.get('state')
  if (!stateEsperado || stateRecebido !== stateEsperado) {
    return paraPainelComErro(
      env.APP_URL,
      'Sessão de conexão expirada ou inválida. Tente conectar novamente.'
    )
  }

  const code = params.get('code')
  if (!code) {
    return paraPainelComErro(env.APP_URL, 'O Instagram não devolveu o código de autorização.')
  }

  try {
    const curto = await trocarCodigoPorTokenCurto({
      appId: env.IG_APP_ID,
      appSecret: env.IG_APP_SECRET,
      redirectUri: redirectUriDe(env.APP_URL),
      code,
    })

    const longo = await trocarPorTokenLongo(
      env.IG_APP_ID,
      env.IG_APP_SECRET,
      curto.access_token
    )

    const perfil = await buscarPerfil(longo.access_token)

    await gravarConfig({
      ig_user_id: perfil.user_id,
      ig_username: perfil.username,
      ig_name: perfil.name,
      profile_picture_url: perfil.profile_picture_url,
      access_token: longo.access_token,
      token_expires_at: expiraEm(longo.expires_in, new Date()),
      token_last_refresh_at: new Date().toISOString(),
      token_last_error: null,
    })

    // Assinar os webhooks da conta é o que faz os eventos começarem a
    // chegar. Sem isso o app fica conectado mas nunca recebe nada.
    await assinarWebhooks(longo.access_token, perfil.user_id)

    return NextResponse.redirect(`${env.APP_URL}/?conectado=1`)
  } catch (erro) {
    return paraPainelComErro(env.APP_URL, (erro as Error).message)
  }
}

function paraPainelComErro(appUrl: string, mensagem: string) {
  return NextResponse.redirect(`${appUrl}/?erro=${encodeURIComponent(mensagem)}`)
}
```

- [ ] **Step 6.1: Testar a proteção de `state` no callback**

Criar `tests/oauth-callback-route.test.ts` — cobre o caminho que os testes
de `lib/oauth.ts` não alcançam: o wiring do cookie dentro do route handler.

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest'

// O mock reproduz a regra real de cookies que causou o bug desta tarefa:
// um Set-Cookie de expiração só remove o cookie se o path bater EXATAMENTE
// com o path usado no set original. path '/' (o default do Next quando
// delete(nome) é chamado sem opções) nunca remove um cookie gravado com
// path '/api/oauth' — por isso o teste abaixo pega a regressão de path
// que um mock ingênuo (delete por nome, ignorando path) deixaria passar.
const cookieStore = new Map<string, { value: string; path: string }>()

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (nome: string) =>
      cookieStore.has(nome) ? { value: cookieStore.get(nome)!.value } : undefined,
    set: (nome: string, valor: string, opcoes?: { path?: string }) =>
      cookieStore.set(nome, { value: valor, path: opcoes?.path ?? '/' }),
    delete: (nomeOuOpcoes: string | { name: string; path?: string }) => {
      const nome = typeof nomeOuOpcoes === 'string' ? nomeOuOpcoes : nomeOuOpcoes.name
      const pathDoDelete = typeof nomeOuOpcoes === 'string' ? '/' : (nomeOuOpcoes.path ?? '/')
      const atual = cookieStore.get(nome)
      if (atual && atual.path === pathDoDelete) cookieStore.delete(nome)
    },
  })),
}))

vi.mock('@/lib/instagram', () => ({
  trocarCodigoPorTokenCurto: vi.fn(),
  trocarPorTokenLongo: vi.fn(),
  buscarPerfil: vi.fn(),
  assinarWebhooks: vi.fn(),
}))

vi.mock('@/lib/config', () => ({ gravarConfig: vi.fn() }))

import { GET } from '@/app/api/oauth/callback/route'
import { trocarCodigoPorTokenCurto } from '@/lib/instagram'
import { COOKIE_STATE } from '@/lib/oauth'

const ORIGINAL_ENV = process.env

beforeEach(() => {
  cookieStore.clear()
  process.env = {
    ...ORIGINAL_ENV,
    SUPABASE_URL: 'https://exemplo.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'chave',
    IG_APP_ID: 'app-id',
    IG_APP_SECRET: 'app-secret',
    WEBHOOK_VERIFY_TOKEN: 'verify',
    CRON_SECRET: 'segredo',
    PANEL_USER: 'user',
    PANEL_PASSWORD: 'senha',
    APP_URL: 'http://localhost:3000',
  }
  vi.mocked(trocarCodigoPorTokenCurto).mockReset()
})

function requisicao(query: string) {
  return new Request(`http://localhost:3000/api/oauth/callback${query}`)
}

describe('GET /api/oauth/callback — protecao de state', () => {
  it('rejeita quando nao ha cookie de state', async () => {
    const r = await GET(requisicao('?code=abc&state=qualquer'))
    expect(r.status).toBe(307)
    expect(r.headers.get('location')).toContain('/?erro=')
    expect(trocarCodigoPorTokenCurto).not.toHaveBeenCalled()
  })

  it('rejeita quando o state da URL nao bate com o cookie', async () => {
    cookieStore.set(COOKIE_STATE, { value: 'state-correto', path: '/api/oauth' })
    const r = await GET(requisicao('?code=abc&state=state-forjado'))
    expect(r.status).toBe(307)
    expect(r.headers.get('location')).toContain('/?erro=')
    expect(trocarCodigoPorTokenCurto).not.toHaveBeenCalled()
  })

  it('segue a troca quando o state bate', async () => {
    cookieStore.set(COOKIE_STATE, { value: 'state-correto', path: '/api/oauth' })
    vi.mocked(trocarCodigoPorTokenCurto).mockRejectedValue(new Error('parar aqui'))
    await GET(requisicao('?code=abc&state=state-correto'))
    expect(trocarCodigoPorTokenCurto).toHaveBeenCalledTimes(1)
  })

  it('consome o cookie mesmo quando o state e valido (uso unico)', async () => {
    cookieStore.set(COOKIE_STATE, { value: 'state-correto', path: '/api/oauth' })
    vi.mocked(trocarCodigoPorTokenCurto).mockRejectedValue(new Error('parar aqui'))
    await GET(requisicao('?code=abc&state=state-correto'))
    expect(cookieStore.has(COOKIE_STATE)).toBe(false)
  })
})
```

Run: `npm test tests/oauth-callback-route.test.ts`
Expected: PASS — 4 testes

- [ ] **Step 7: Confirmar que compila**

Run: `npx tsc --noEmit`
Expected: sem erros

- [ ] **Step 8: Commit**

```bash
git add lib/oauth.ts app/api/oauth tests/oauth.test.ts tests/oauth-callback-route.test.ts
git commit -m "Adiciona login do Instagram com troca, assinatura de webhooks e protecao de state"
```

O corpo do commit deve registrar: a autorização vai para `www.instagram.com` e o `client_id` é o do app do Instagram, não o do Facebook; o fluxo completo é código → token curto → token longo de 60 dias → perfil → gravar → assinar webhooks; assinar os webhooks no callback é o que faz os eventos começarem a chegar (sem isso o app fica conectado mas nunca recebe nada); qualquer falha volta para o painel com a mensagem em vez de mostrar tela de erro do Next; `state` gerado em `/api/oauth/iniciar` e guardado em cookie httpOnly de uso único é a proteção contra um terceiro forjar o callback com o próprio `code` dele e sequestrar a conexão gravada em `config`.

---

## Task 15: Basic Auth com exceções

**Files:**
- Create: `proxy.ts`, `lib/basic-auth.ts`
- Test: `tests/basic-auth.test.ts`

**Interfaces:**
- Consumes: nada (o proxy lê `process.env` direto, porque roda em runtime separado)
- Produces de `lib/basic-auth.ts`:
  - `ROTAS_PUBLICAS: string[]`
  - `ehRotaPublica(pathname: string): boolean`
  - `credencialValida(header: string | null, usuario: string, senha: string): boolean`

- [ ] **Step 1: Escrever o teste que falha**

Criar `tests/basic-auth.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { ehRotaPublica, credencialValida } from '@/lib/basic-auth'

describe('ehRotaPublica — o que a senha NAO pode bloquear', () => {
  it('libera o webhook, senao a Meta nunca entrega evento', () => {
    expect(ehRotaPublica('/api/webhook')).toBe(true)
  })

  it('libera a drenagem, senao o worker nunca roda e nada e enviado', () => {
    expect(ehRotaPublica('/api/queue/drain')).toBe(true)
  })

  it('libera os endpoints de cron', () => {
    expect(ehRotaPublica('/api/cron/refresh-token')).toBe(true)
    expect(ehRotaPublica('/api/cron/manutencao')).toBe(true)
  })

  it('libera as paginas que a Meta exige para publicar o app', () => {
    expect(ehRotaPublica('/privacidade')).toBe(true)
    expect(ehRotaPublica('/exclusao-de-dados')).toBe(true)
  })

  it('libera o callback do OAuth, que o Instagram abre sem senha', () => {
    expect(ehRotaPublica('/api/oauth/callback')).toBe(true)
  })

  it('protege o painel', () => {
    expect(ehRotaPublica('/')).toBe(false)
    expect(ehRotaPublica('/automacoes')).toBe(false)
    expect(ehRotaPublica('/eventos')).toBe(false)
  })

  it('nao libera rota que so comeca parecido', () => {
    expect(ehRotaPublica('/privacidade-falsa')).toBe(false)
    expect(ehRotaPublica('/api/webhook-falso')).toBe(false)
  })
})

describe('credencialValida', () => {
  const header = 'Basic ' + Buffer.from('dono:senha123').toString('base64')

  it('aceita a credencial correta', () => {
    expect(credencialValida(header, 'dono', 'senha123')).toBe(true)
  })

  it('recusa senha errada', () => {
    expect(credencialValida(header, 'dono', 'outra')).toBe(false)
  })

  it('recusa usuario errado', () => {
    expect(credencialValida(header, 'outro', 'senha123')).toBe(false)
  })

  it('recusa header ausente', () => {
    expect(credencialValida(null, 'dono', 'senha123')).toBe(false)
  })

  it('recusa header sem o prefixo Basic', () => {
    expect(credencialValida('Bearer abc', 'dono', 'senha123')).toBe(false)
  })

  it('recusa base64 invalido sem estourar', () => {
    expect(() => credencialValida('Basic !!!!', 'dono', 'senha123')).not.toThrow()
    expect(credencialValida('Basic !!!!', 'dono', 'senha123')).toBe(false)
  })

  it('aceita senha que contem dois pontos', () => {
    const comDoisPontos = 'Basic ' + Buffer.from('dono:a:b:c').toString('base64')
    expect(credencialValida(comDoisPontos, 'dono', 'a:b:c')).toBe(true)
  })
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

Run: `npm test tests/basic-auth.test.ts`
Expected: FAIL — `Cannot find module '@/lib/basic-auth'`

- [ ] **Step 3: Implementar `lib/basic-auth.ts`**

```typescript
/**
 * Rotas que a senha do painel NÃO pode bloquear.
 *
 * Errar esta lista é a falha mais cara do projeto: com o webhook ou a
 * drenagem bloqueados, o app parece morto sem nenhum sinal de erro —
 * eventos chegam e são rejeitados, ou a fila enche e nada sai.
 */
export const ROTAS_PUBLICAS = [
  '/api/webhook',
  '/api/queue/drain',
  '/api/cron',
  '/api/oauth/callback',
  '/privacidade',
  '/exclusao-de-dados',
]

export function ehRotaPublica(pathname: string): boolean {
  return ROTAS_PUBLICAS.some(
    (rota) => pathname === rota || pathname.startsWith(`${rota}/`)
  )
}

export function credencialValida(
  header: string | null,
  usuario: string,
  senha: string
): boolean {
  if (!header?.startsWith('Basic ')) return false

  let decodificado: string
  try {
    decodificado = Buffer.from(header.slice('Basic '.length), 'base64').toString('utf8')
  } catch {
    return false
  }

  const separador = decodificado.indexOf(':')
  if (separador < 0) return false

  const recebidoUsuario = decodificado.slice(0, separador)
  const recebidaSenha = decodificado.slice(separador + 1)

  // As duas comparações rodam sempre, mesmo quando o usuário já está
  // errado — combinar com && direto no retorno faria o tempo de resposta
  // vazar se o usuário informado bateu antes mesmo de olhar a senha.
  const usuarioOk = comparaSeguro(recebidoUsuario, usuario)
  const senhaOk = comparaSeguro(recebidaSenha, senha)

  return usuarioOk && senhaOk
}

/**
 * Comparação em tempo constante sem depender do módulo crypto do Node,
 * porque o proxy do Next roda em runtime restrito.
 */
function comparaSeguro(a: string, b: string): boolean {
  if (a.length !== b.length) return false

  let diferenca = 0
  for (let i = 0; i < a.length; i++) {
    diferenca |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }

  return diferenca === 0
}
```

- [ ] **Step 4: Rodar o teste e confirmar que passa**

Run: `npm test tests/basic-auth.test.ts`
Expected: PASS — 14 testes

- [ ] **Step 5: Criar o `proxy.ts`**

No Next 16 o arquivo é `proxy.ts` (o antigo `middleware.ts`) e exporta uma função `proxy`. Criar na raiz do projeto:

```typescript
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
```

- [ ] **Step 5.1: Testar que env ausente falha fechado**

Criar `tests/proxy.test.ts` — cobre o caminho que `tests/basic-auth.test.ts`
não alcança: o wiring de `process.env` dentro do próprio `proxy.ts`.

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { proxy } from '@/proxy'

const ORIGINAL_ENV = process.env

afterEach(() => {
  process.env = ORIGINAL_ENV
})

function requisicao(pathname: string, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost:3000${pathname}`, { headers })
}

describe('proxy — PANEL_USER/PANEL_PASSWORD ausentes falha fechado', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, PANEL_USER: '', PANEL_PASSWORD: '' }
  })

  it('nao aceita usuario e senha vazios mesmo com header Basic ":"', () => {
    const header = 'Basic ' + Buffer.from(':').toString('base64')
    const r = proxy(requisicao('/', { authorization: header }))
    expect(r.status).toBe(401)
  })

  it('rota publica continua liberada mesmo sem env configurado', () => {
    const r = proxy(requisicao('/api/webhook'))
    expect(r.status).not.toBe(401)
  })
})

describe('proxy — credencial correta com env configurado', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, PANEL_USER: 'dono', PANEL_PASSWORD: 'senha123' }
  })

  it('libera com a senha certa', () => {
    const header = 'Basic ' + Buffer.from('dono:senha123').toString('base64')
    const r = proxy(requisicao('/', { authorization: header }))
    expect(r.status).not.toBe(401)
  })

  it('bloqueia sem header', () => {
    const r = proxy(requisicao('/'))
    expect(r.status).toBe(401)
  })
})
```

Run: `npm test tests/proxy.test.ts`
Expected: PASS — 4 testes

- [ ] **Step 6: Verificar na prática**

Preencher `PANEL_USER` e `PANEL_PASSWORD` em `.env.local`, então:

Run: `npm run dev` e, em outro terminal:

```bash
curl -s -o /dev/null -w "%{http_code} painel sem senha\n" http://localhost:3000/
curl -s -o /dev/null -w "%{http_code} painel com senha\n" -u "$PANEL_USER:$PANEL_PASSWORD" http://localhost:3000/
curl -s -o /dev/null -w "%{http_code} webhook (deve passar sem senha)\n" "http://localhost:3000/api/webhook?hub.mode=subscribe&hub.verify_token=errado"
curl -s -o /dev/null -w "%{http_code} privacidade (deve passar sem senha)\n" http://localhost:3000/privacidade
```

Expected: `401` no painel sem senha, `200` com senha, `403` no webhook (passou a senha e caiu na validação do token, que é o comportamento certo), e no `/privacidade` qualquer coisa diferente de `401` (a página só existe no Plano 1B — `404` aqui já prova que a senha não bloqueou).

- [ ] **Step 7: Commit**

```bash
git add proxy.ts lib/basic-auth.ts tests/basic-auth.test.ts tests/proxy.test.ts
git commit -m "Adiciona Basic Auth no painel com lista de excecoes"
```

O corpo do commit deve registrar: no Next 16 o arquivo é `proxy.ts` e não `middleware.ts`; a lista de exceções cobre webhook, drenagem, crons, callback do OAuth e as duas páginas públicas exigidas pela Meta — bloquear qualquer uma delas faz o app parecer morto sem nenhum sinal de erro; a comparação é em tempo constante e implementada sem o módulo `crypto` porque o proxy roda em runtime restrito; o teste garante que rota parecida (`/privacidade-falsa`) não é liberada por engano; usuário e senha são comparados sem short-circuit para não vazar por timing qual dos dois errou primeiro; env ausente falha fechado em vez de aceitar credencial vazia.

---

## Task 16: Renovação de token e agendamentos

**Files:**
- Create: `lib/token.ts`, `app/api/cron/refresh-token/route.ts`, `app/api/cron/manutencao/route.ts`, `db/cron.sql`
- Test: `tests/token-refresh.test.ts`

**Interfaces:**
- Consumes: `renovarToken` (Task 9), `lerConfig`/`gravarConfig` (Task 11, `ConfigApp` inclui `created_at: string`), `resgatarTravadas` (Task 10)
- Produces de `lib/token.ts`:
  - `podeRenovar(tokenLastRefreshAt: string | null, criadoEm: string | null, agora: Date): boolean`
  - `precisaAvisar(tokenExpiresAt: string | null, tokenLastError: string | null, agora: Date): boolean`

- [ ] **Step 1: Escrever o teste que falha**

Criar `tests/token-refresh.test.ts`:

```typescript
import { describe, it, expect } from 'vitest'
import { podeRenovar, precisaAvisar } from '@/lib/token'

const AGORA = new Date('2026-08-04T12:00:00Z')

describe('podeRenovar — a Meta exige token com mais de 24h de vida', () => {
  it('recusa token gerado ha 2 horas', () => {
    expect(podeRenovar('2026-08-04T10:00:00Z', null, AGORA)).toBe(false)
  })

  it('aceita token gerado ha 3 dias', () => {
    expect(podeRenovar('2026-08-01T12:00:00Z', null, AGORA)).toBe(true)
  })

  it('aceita exatamente 24h e 1 minuto', () => {
    expect(podeRenovar('2026-08-03T11:59:00Z', null, AGORA)).toBe(true)
  })

  it('sem data de refresh, cai para a data de criacao', () => {
    expect(podeRenovar(null, '2026-08-04T11:00:00Z', AGORA)).toBe(false)
    expect(podeRenovar(null, '2026-07-30T11:00:00Z', AGORA)).toBe(true)
  })

  it('sem nenhuma das duas datas, nao arrisca renovar', () => {
    expect(podeRenovar(null, null, AGORA)).toBe(false)
  })
})

describe('precisaAvisar — aviso vermelho no painel', () => {
  it('avisa faltando 8 dias', () => {
    expect(precisaAvisar('2026-08-12T12:00:00Z', null, AGORA)).toBe(true)
  })

  it('nao avisa faltando 30 dias', () => {
    expect(precisaAvisar('2026-09-03T12:00:00Z', null, AGORA)).toBe(false)
  })

  it('avisa quando existe erro registrado, mesmo com prazo folgado', () => {
    expect(precisaAvisar('2026-09-30T12:00:00Z', 'falhou ontem', AGORA)).toBe(true)
  })

  it('avisa quando o Instagram nunca foi conectado', () => {
    expect(precisaAvisar(null, null, AGORA)).toBe(true)
  })

  it('avisa quando o token ja venceu', () => {
    expect(precisaAvisar('2026-08-01T12:00:00Z', null, AGORA)).toBe(true)
  })
})
```

- [ ] **Step 2: Rodar o teste e confirmar que falha**

Run: `npm test tests/token-refresh.test.ts`
Expected: FAIL — `Cannot find module '@/lib/token'`

- [ ] **Step 3: Implementar `lib/token.ts`**

```typescript
import { diasParaVencer } from './config'

const HORAS_24_MS = 24 * 60 * 60 * 1000

/** Faltando isso ou menos, o painel mostra aviso vermelho. */
export const DIAS_PARA_AVISAR = 10

/**
 * A Meta só renova token com mais de 24h de vida. Sem esta checagem, o
 * primeiro cron depois de conectar falharia e gravaria um erro falso —
 * e o dono acharia que já nasceu quebrado.
 */
export function podeRenovar(
  tokenLastRefreshAt: string | null,
  criadoEm: string | null,
  agora: Date
): boolean {
  const referencia = tokenLastRefreshAt ?? criadoEm
  if (!referencia) return false

  return agora.getTime() - new Date(referencia).getTime() > HORAS_24_MS
}

/**
 * Sem este aviso o app para de enviar em silêncio: o painel abre, as
 * automações estão lá, tudo verde, e nenhuma DM sai. O dono descobriria
 * em semanas.
 */
export function precisaAvisar(
  tokenExpiresAt: string | null,
  tokenLastError: string | null,
  agora: Date
): boolean {
  if (tokenLastError) return true

  const dias = diasParaVencer(tokenExpiresAt, agora)
  if (dias === null) return true

  return dias <= DIAS_PARA_AVISAR
}
```

- [ ] **Step 4: Rodar o teste e confirmar que passa**

Run: `npm test tests/token-refresh.test.ts`
Expected: PASS — 10 testes

- [ ] **Step 5: Criar o endpoint de renovação**

Criar `app/api/cron/refresh-token/route.ts`:

```typescript
import { NextResponse } from 'next/server'
import { getEnv } from '@/lib/env'
import { lerConfig, gravarConfig } from '@/lib/config'
import { renovarToken } from '@/lib/instagram'
import { expiraEm } from '@/lib/oauth'
import { podeRenovar } from '@/lib/token'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  if (request.headers.get('authorization') !== `Bearer ${getEnv().CRON_SECRET}`) {
    return NextResponse.json({ erro: 'não autorizado' }, { status: 401 })
  }

  const config = await lerConfig()

  if (!config.access_token) {
    return NextResponse.json({ pulado: 'Instagram não conectado' })
  }

  const agora = new Date()

  // O fallback é a data de criação da LINHA de config (sempre existe desde
  // a migration), não token_expires_at — esse é o vencimento do token, um
  // instante no FUTURO, então usá-lo aqui inverteria a checagem.
  if (!podeRenovar(config.token_last_refresh_at, config.created_at, agora)) {
    return NextResponse.json({ pulado: 'token tem menos de 24h de vida' })
  }

  try {
    const novo = await renovarToken(config.access_token)

    await gravarConfig({
      access_token: novo.access_token,
      token_expires_at: expiraEm(novo.expires_in, agora),
      token_last_refresh_at: agora.toISOString(),
      token_last_error: null,
    })

    return NextResponse.json({ renovado: true })
  } catch (erro) {
    // Gravar o erro é o que faz o aviso vermelho aparecer no painel.
    await gravarConfig({ token_last_error: (erro as Error).message })
    return NextResponse.json({ erro: (erro as Error).message }, { status: 500 })
  }
}
```

- [ ] **Step 6: Criar o endpoint de manutenção horária**

Criar `app/api/cron/manutencao/route.ts`. Na Fase 1 ele só resgata linhas travadas; o follow-up da IA (Fase 2) e o abandono de sessões do qualificador (Fase 3) entram aqui depois.

```typescript
import { NextResponse } from 'next/server'
import { getEnv } from '@/lib/env'
import { resgatarTravadas } from '@/lib/queue'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  if (request.headers.get('authorization') !== `Bearer ${getEnv().CRON_SECRET}`) {
    return NextResponse.json({ erro: 'não autorizado' }, { status: 401 })
  }

  // Rede de segurança extra: a drenagem já resgata a cada rodada, mas se
  // a fila ficar vazia e um resto travado sobrar, aqui ele volta.
  const resgatadas = await resgatarTravadas()

  return NextResponse.json({ resgatadas })
}
```

- [ ] **Step 7: Criar `db/cron.sql`**

```sql
-- Agendamentos do Gatilho Instagram (pg_cron + pg_net)
--
-- A Vercel no plano Hobby não tem cron de minuto e corta execução em 10s.
-- O agendador vive no Supabase e apenas bate nos endpoints do app.
--
-- ANTES DE RODAR: substituir SEU_APP_URL e SEU_CRON_SECRET pelos valores
-- reais (o mesmo CRON_SECRET das variáveis de ambiente da Vercel).

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Remove agendamentos anteriores para o script poder ser rodado de novo
-- sem duplicar jobs.
select cron.unschedule(jobname)
  from cron.job
 where jobname in ('gatilho_drenar', 'gatilho_manutencao', 'gatilho_renovar_token');

-- A cada minuto: drena a fila.
select cron.schedule(
  'gatilho_drenar',
  '* * * * *',
  $$
  select net.http_post(
    url     := 'SEU_APP_URL/api/queue/drain',
    headers := '{"Content-Type":"application/json","Authorization":"Bearer SEU_CRON_SECRET"}'::jsonb,
    body    := '{}'::jsonb
  );
  $$
);

-- A cada hora: manutenção (resgate de linhas travadas; na Fase 2 também o
-- follow-up da IA, e na Fase 3 o abandono de sessões do qualificador).
select cron.schedule(
  'gatilho_manutencao',
  '0 * * * *',
  $$
  select net.http_post(
    url     := 'SEU_APP_URL/api/cron/manutencao',
    headers := '{"Content-Type":"application/json","Authorization":"Bearer SEU_CRON_SECRET"}'::jsonb,
    body    := '{}'::jsonb
  );
  $$
);

-- Domingo às 3h da manhã (UTC): renova o token de 60 dias.
-- Semanal dá cerca de 8 tentativas de folga antes do vencimento.
select cron.schedule(
  'gatilho_renovar_token',
  '0 3 * * 0',
  $$
  select net.http_post(
    url     := 'SEU_APP_URL/api/cron/refresh-token',
    headers := '{"Content-Type":"application/json","Authorization":"Bearer SEU_CRON_SECRET"}'::jsonb,
    body    := '{}'::jsonb
  );
  $$
);

-- Conferir:
--   select jobname, schedule, active from cron.job;
--   select jobname, status, return_message, start_time
--     from cron.job_run_details order by start_time desc limit 20;
```

- [ ] **Step 8: Confirmar que compila e a suíte passa**

Run: `npx tsc --noEmit && npm test`
Expected: sem erros; todos os testes passando

- [ ] **Step 9: Commit**

```bash
git add lib/token.ts app/api/cron db/cron.sql tests/token-refresh.test.ts
git commit -m "Adiciona renovacao de token e agendamentos do pg_cron"
```

O corpo do commit deve registrar: a Meta exige token com mais de 24h de vida, então a primeira execução após conectar é pulada em vez de gravar erro falso; falha de renovação grava `token_last_error`, que é o que faz o aviso vermelho aparecer no painel — sem isso o app para de enviar em silêncio e o dono descobre em semanas; os três agendamentos vivem no pg_cron porque a Vercel Hobby não tem cron de minuto; o script pode ser rodado de novo sem duplicar jobs.

---

## Task 17: Verificação ponta a ponta com o Instagram real

Esta tarefa não escreve código: prova que o motor funciona de verdade. Depende do app publicado e do app da Meta configurado, que é o Plano 1B. Se executada antes, use um túnel local (`npx untun@latest tunnel http://localhost:3000`) e cadastre a URL do túnel na Meta.

**Files:**
- Create: `scripts/simular-webhook.mjs`

- [ ] **Step 1: Criar o simulador de webhook**

O simulador assina o corpo com o `IG_APP_SECRET` exatamente como a Meta faz. É o que permite testar o caminho inteiro sem depender de alguém comentar.

Criar `scripts/simular-webhook.mjs`:

```javascript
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
```

- [ ] **Step 2: Criar uma automação de teste no banco**

No SQL Editor do Supabase:

```sql
insert into automations (
  name, is_active, trigger_comment, trigger_dm, keywords, match_type,
  public_reply_enabled, public_reply_variations,
  welcome_dm, link_text, link_button_label, link_url,
  reminder_enabled
) values (
  'Teste do motor', true, true, true, array['quero'], 'contains',
  true, array['🔥'],
  'Oi! Aqui está o link que você pediu 👇',
  'Aqui está 👇', 'Acessar', 'https://exemplo.com',
  false
);
```

- [ ] **Step 3: Confirmar que a assinatura inválida é rejeitada**

```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST "$APP_URL/api/webhook" \
  -H 'content-type: application/json' \
  -H 'x-hub-signature-256: sha256=invalido' \
  -d '{"entry":[]}'
```

Expected: `401`

- [ ] **Step 4: Simular um comentário e conferir o banco**

Run: `node scripts/simular-webhook.mjs comment quero`
Expected: `HTTP 200 {"recebido":true}`

Conferir no SQL Editor:

```sql
select external_id, type, decision, handled_by from events order by created_at desc limit 3;
select kind, status, error, attempts from queue order by created_at desc limit 5;
```

Expected: um evento com `decision = 'enfileirado'`; duas linhas na fila (`public_reply` e `private_reply`). O status será `failed` porque os ids são fictícios e a Meta recusa — isso é o esperado e prova que o envio foi tentado de verdade. A mensagem de erro em `error` deve vir da Meta, em texto legível.

- [ ] **Step 5: Confirmar que reentrega não duplica**

Rodar o mesmo comando duas vezes com o mesmo `external_id`. Como o script usa timestamp, force a duplicata reenviando o corpo idêntico:

```bash
node scripts/simular-webhook.mjs comment quero > /tmp/primeira.txt
# Rodar de novo imediatamente não repete o external_id (usa timestamp em ms).
# Para testar a trava, repita a inserção manual no SQL Editor:
```

```sql
-- Deve falhar com violação de unicidade, provando a trava contra reentrega:
insert into events (external_id, type, raw)
select external_id, type, raw from events order by created_at desc limit 1;
```

Expected: erro `duplicate key value violates unique constraint` — é exatamente a proteção funcionando.

- [ ] **Step 6: Confirmar a trava de uma DM por pessoa por post**

```sql
-- Segunda resposta privada da mesma pessoa no mesmo post: deve ser
-- silenciosamente ignorada pela trava (0 linhas inseridas).
insert into queue (automation_id, contact_ig_id, media_id, kind, payload)
select automation_id, contact_ig_id, media_id, kind, payload
  from queue where kind = 'private_reply' limit 1
on conflict do nothing;

select count(*) from queue where kind = 'private_reply';
```

Expected: a contagem não aumenta.

- [ ] **Step 7: Confirmar o resgate de linha travada**

```sql
-- Simula execução cortada no meio: linha travada há 10 minutos.
update queue
   set status = 'sending', claimed_at = now() - interval '10 minutes'
 where id = (select id from queue limit 1);

select reclaim_stale_queue();
select status from queue where claimed_at is null and status = 'pending';
```

Expected: `reclaim_stale_queue` devolve `1` e a linha volta para `pending`.

- [ ] **Step 8: Teste final com comentário humano de verdade**

Depois do Plano 1B (app publicado e app da Meta ao vivo): comentar a palavra-chave de **outra conta** do Instagram, no post real.

Expected, conferindo no banco: evento chegou com `decision = 'enfileirado'`, a fila tem `status = 'sent'` nas duas linhas, o comentário recebeu o 🔥 público e a DM chegou no celular da outra conta.

- [ ] **Step 9: Commit**

```bash
git add scripts/simular-webhook.mjs
git commit -m "Adiciona simulador de webhook assinado para verificacao local"
```

O corpo do commit deve registrar: o simulador assina o corpo com o `IG_APP_SECRET` exatamente como a Meta faz, o que permite exercitar o caminho inteiro (assinatura, deduplicação, roteamento, fila, tentativa de envio) sem depender de alguém comentar; as verificações cobrem as travas de unicidade e o resgate de linha travada diretamente no banco, que é a única forma honesta de provar que funcionam.

---

## Task 18: Correções da revisão final da branch (ritmo/teto sob rajada + resiliência do webhook)

A revisão ampla de toda a branch (depois das 17 tarefas, cada uma já aprovada em gate próprio) achou 1 problema Critical e 4 Important que só aparecem na COSTURA entre tarefas — nenhum gate por tarefa poderia ter visto isso sozinho. Uma segunda passada (revisão externa via CodeRabbit, triada linha a linha contra o código real) confirmou mais 3 problemas na mesma área e uma correção melhor para o mecanismo de dedupe do webhook — descrita abaixo já na versão final, substituindo a primeira ideia (que usava `delete()` da linha de evento; a nova versão usa uma coluna de status e nunca depende de um `delete()` ter sucesso).

1. **Critical — rajada de comentários fura o ritmo e o teto de envio.** O webhook (Task 13) dispara uma drenagem (`after()`) a cada POST que enfileirou algo. Um post viral gera dezenas de POSTs por segundo → dezenas de execuções de `drenar` em paralelo. A trava atômica da fila (`FOR UPDATE SKIP LOCKED`) impede duas execuções de pegar a MESMA linha, mas não impede que enviem ao mesmo tempo: o ritmo de ~2/s (Task 12) é por invocação, e o teto de 200/h é lido uma vez no início de cada `drenar` — dez invocações concorrentes leem todas o mesmo número e todas concluem que há folga. Correção: trava de execução única para a drenagem, reaproveitando o padrão de "linha única" já usado na tabela `config`.
2. **Important — `private_reply` não conta no teto de 200/h**, embora passe pela mesma API de mensagens que as DMs. `TIPOS_DE_MENSAGEM` foi criada com a semântica "respeita a janela de 24h" e reusada para uma pergunta diferente ("conta no teto"). Correção: lista separada para o teto.
3. **Important — `dmsNaUltimaHora` falha aberto.** Se a contagem der erro no banco, o código de hoje devolve `0`, liberando o lote inteiro bem na hora em que o teto mais protege a conta. Correção: falhar fechado.
4. **Important — bloqueio por teto consome o orçamento de 3 tentativas.** `claim_queue_batch` incrementa `attempts` em TODO claim, não só em falha. Reagendar por teto usando `reagendarTentativa` (que não muda `attempts`, mas o próximo claim incrementa de novo) faz uma linha bloqueada 3 vezes pelo teto perder o direito a qualquer tentativa real depois. Correção: um caminho de reagendamento específico para teto que devolve o `attempts` consumido pelo claim.
5. **Important — decisão de produto sobre 500 vs 200 no webhook** (já decidida com o dono) — hoje o endpoint sempre responde 200, mesmo quando falha por infraestrutura nossa (não payload malformado), então a Meta nunca reentrega e o evento se perde de vez. Correção: distinguir infraestrutura de payload estranho, respondendo 500 só no primeiro caso.
6. **Important (CodeRabbit) — o mecanismo de dedupe do webhook não distinguia "recebido" de "processado de verdade".** A primeira versão desta correção resolvia isso apagando a linha de `events` quando `tratarEvento` falhava — mas se o próprio `delete()` falhasse, a reentrega da Meta continuaria sendo descartada pelo `23505` como se já tivesse sido tratada, e não haveria como saber. Correção melhor, sem `delete()` nenhum: a tabela `events` ganha uma coluna `status` (`'recebido'` por padrão, `'processado'` só depois que o roteamento e o enfileiramento terminam de verdade). Ao colidir com `23505`, o código verifica o `status` da linha existente: `'processado'` é duplicata de verdade (ignora); `'recebido'` é uma tentativa anterior que não terminou (processa de novo, reaproveitando a mesma linha).
7. **Important (CodeRabbit) — `enviarMensagem` podia ser chamada com `igsid: ''`** quando uma linha da fila (não `private_reply`) estava sem `contact_ig_id`, gerando uma chamada real à Meta com destinatário vazio em vez de falhar localmente — o mesmo padrão de proteção que já existe para `comment_id` ausente em `public_reply` não cobria este caminho.
8. **Important (CodeRabbit) — comparação de segredos sem tempo constante.** `autorizado()` (drenagem) e a checagem inline de `CRON_SECRET` na manutenção e na renovação de token comparam o header com `!==`/`===` direto — o projeto já tem o padrão certo (`timingSafeEqual`) em `lib/signature.ts`; falta reusá-lo aqui.
9. **Important (CodeRabbit) — falha em `podeEnviarLinha` (que chama `buscarContato`) crashava o lote inteiro.** Ao corrigir `buscarContato` para propagar erro de banco em vez de silenciá-lo como "contato não existe" (próxima seção), uma falha ali precisa ficar isolada à própria linha (reagendável), não propagar para fora do `for` e derrubar as linhas seguintes do mesmo lote.
10. **Important (CodeRabbit) — falha ao GRAVAR que uma mensagem foi enviada era tratada como falha de ENVIO.** Se `enviar()` tem sucesso (a mensagem realmente chegou à pessoa) mas `marcarEnviada()` (um `UPDATE` no banco) falha, o código de hoje cai no mesmo `catch` que trata falha de envio — podendo reagendar ou marcar como falha uma linha que JÁ FOI ENVIADA DE VERDADE, arriscando reenviar a mesma mensagem para uma pessoa real na próxima rodada.

**Files:**
- Modify: `db/schema.sql`, `lib/queue.ts`, `lib/worker.ts`, `lib/signature.ts`, `app/api/queue/drain/route.ts`, `app/api/cron/manutencao/route.ts`, `app/api/cron/refresh-token/route.ts`, `app/api/webhook/route.ts`, `lib/contacts.ts`, `tests/worker.test.ts`, `tests/contacts.test.ts`
- Create: `tests/webhook-route.test.ts`

**Interfaces:**
- Consumes: tudo das Tasks 10, 11, 12, 13 (mesmos módulos, sem mudança de assinatura pública exceto o exposto abaixo)
- Produces novo de `lib/queue.ts`:
  - `TIPOS_QUE_CONTAM_NO_TETO: QueueKind[]`
  - `reagendarPorTeto(id: string, attempts: number): Promise<void>`
  - `tentarTravarDrenagem(): Promise<boolean>`
  - `destravarDrenagem(): Promise<void>`
- Produces novo de `lib/signature.ts`:
  - `compararConstante(recebido: string | null, esperado: string): boolean`
- `DependenciasWorker` (lib/worker.ts) ganha o campo `reagendarPorTeto: (id: string, attempts: number) => Promise<void>`
- `buscarContato` (lib/contacts.ts) agora pode REJEITAR a promise (antes só resolvia, nunca lançava)

- [ ] **Step 1: Schema — trava de execução única da drenagem, status do evento, e endurecer TRAVA 2 e `claim_queue_batch`**

Editar `db/schema.sql`. Quatro mudanças, todas idempotentes:

**(a)** Adicionar a coluna `status` em `events`, logo depois de `decision`:

```sql
create table if not exists events (
  id             uuid primary key default gen_random_uuid(),
  external_id    text not null unique,
  type           text not null check (type in ('comment', 'message', 'postback')),
  contact_ig_id  text,
  handled_by     text,
  decision       text,
  status         text not null default 'recebido'
                   check (status in ('recebido', 'processado')),
  raw            jsonb not null,
  created_at     timestamptz not null default now()
);
```

Se a tabela já existir de uma aplicação anterior do schema (ambiente já usado), adicionar via migration idempotente logo depois da definição da tabela:

```sql
alter table events add column if not exists status text not null default 'recebido';
alter table events drop constraint if exists events_status_check;
alter table events add constraint events_status_check check (status in ('recebido', 'processado'));
```

**(b)** Endurecer a TRAVA 2 — hoje o índice único de "uma DM por pessoa por post por automação" só cobre `media_id` com `COALESCE`; `automation_id` e `contact_ig_id` nulos não colidem entre si (Postgres nunca considera dois `NULL` iguais num índice único). Na prática o roteador sempre preenche os dois para `private_reply` (vem de comentário, que sempre tem `from.id`, e a automação sempre tem `id`), mas o schema não OBRIGA isso — adicionar um `check` explícito que documenta e garante a invariante:

```sql
alter table queue drop constraint if exists queue_private_reply_precisa_automacao_e_contato;
alter table queue add constraint queue_private_reply_precisa_automacao_e_contato
  check (kind <> 'private_reply' or (automation_id is not null and contact_ig_id is not null));
```

**(c)** Endurecer `claim_queue_batch` contra um `p_limit` nulo ou fora de faixa (defesa em profundidade — hoje nada no código chama com valor inválido, mas a função é uma RPC exposta e não custa nada):

```sql
create or replace function claim_queue_batch(p_limit integer)
returns setof queue
language sql
as $$
  update queue
     set status = 'sending',
         claimed_at = now(),
         attempts = attempts + 1
   where id in (
     select id
       from queue
      where status = 'pending'
        and (scheduled_for is null or scheduled_for <= now())
      order by created_at
      limit least(greatest(coalesce(p_limit, 10), 1), 100)
      for update skip locked
   )
  returning *;
$$;
```

**(d)** Trava de execução única da drenagem (depois de `reclaim_stale_queue`, antes do bloco de RLS):

```sql
alter table config add column if not exists drain_locked_at timestamptz;

-- ============================================================
-- TRAVA 7: execução única da drenagem
-- O webhook dispara drenagem a cada evento enfileirado, além do cron de
-- minuto — sem isto, um post viral gera dezenas de drenagens concorrentes
-- que juntas furam o ritmo de ~2/s e o teto de 200/h (cada uma lê o teto
-- sozinha, sem saber das outras). p_stale_after_seconds destrava sozinho
-- se uma execução morrer sem liberar (a Vercel corta em 10s).
-- ============================================================
create or replace function try_lock_drain(p_stale_after_seconds integer)
returns boolean
language sql
as $$
  update config
     set drain_locked_at = now()
   where id = true
     and (drain_locked_at is null
          or drain_locked_at < now() - make_interval(secs => p_stale_after_seconds))
  returning true;
$$;

create or replace function unlock_drain()
returns void
language sql
as $$
  update config set drain_locked_at = null where id = true;
$$;
```

Rodar tudo no SQL Editor do Supabase (idempotente, pode rodar de novo sem erro).

- [ ] **Step 2: `lib/signature.ts` — comparação em tempo constante reutilizável**

Editar `lib/signature.ts`. Extrair a comparação já usada em `verificarAssinatura` para uma função reutilizável por qualquer segredo simples (não só o HMAC do webhook):

```typescript
import { createHmac, timingSafeEqual } from 'node:crypto'

export function assinar(corpoCru: string, appSecret: string): string {
  const hex = createHmac('sha256', appSecret).update(corpoCru, 'utf8').digest('hex')
  return `sha256=${hex}`
}

/**
 * Compara um valor recebido (ex: header Authorization) contra o esperado
 * em tempo constante — para que o tempo de resposta não revele quantos
 * caracteres iniciais um atacante acertou. Reutilizada por qualquer rota
 * que valida um segredo simples (CRON_SECRET), não só a assinatura HMAC
 * do webhook.
 */
export function compararConstante(recebido: string | null, esperado: string): boolean {
  if (!recebido) return false

  const a = Buffer.from(recebido, 'utf8')
  const b = Buffer.from(esperado, 'utf8')

  if (a.length !== b.length) return false

  return timingSafeEqual(a, b)
}

/**
 * Valida o X-Hub-Signature-256 contra o corpo CRU da requisição.
 *
 * O corpo precisa ser exatamente os bytes recebidos: qualquer
 * reserialização (JSON.parse seguido de JSON.stringify) muda o resultado
 * e faz todo evento legítimo ser rejeitado.
 */
export function verificarAssinatura(
  corpoCru: string,
  header: string | null,
  appSecret: string
): boolean {
  if (!header?.startsWith('sha256=')) return false

  const recebida = header.slice('sha256='.length)
  if (!recebida) return false

  const esperada = assinar(corpoCru, appSecret).slice('sha256='.length)

  // Comparamos as strings hex como bytes utf8, não como hex decodificado:
  // Buffer.from('zz…', 'hex') devolve buffer curto em silêncio e o
  // timingSafeEqual estouraria com tamanhos diferentes.
  return compararConstante(recebida, esperada)
}
```

- [ ] **Step 3: Testar `compararConstante`**

Adicionar a `tests/signature.test.ts` (arquivo já existe da Task 6):

```typescript
describe('compararConstante', () => {
  it('aceita quando os valores batem', () => {
    expect(compararConstante('segredo-123', 'segredo-123')).toBe(true)
  })

  it('recusa quando os valores nao batem', () => {
    expect(compararConstante('segredo-errado', 'segredo-123')).toBe(false)
  })

  it('recusa quando recebido e nulo', () => {
    expect(compararConstante(null, 'segredo-123')).toBe(false)
  })

  it('recusa comprimentos diferentes sem estourar', () => {
    expect(() => compararConstante('curto', 'um-valor-bem-mais-longo')).not.toThrow()
    expect(compararConstante('curto', 'um-valor-bem-mais-longo')).toBe(false)
  })
})
```

Atualizar o import no topo do arquivo para incluir `compararConstante` junto de `assinar`/`verificarAssinatura`.

Run: `npm test tests/signature.test.ts`
Expected: PASS — 4 testes novos

- [ ] **Step 4: `lib/queue.ts` — teto separado, falha fechada, reagendamento sem gastar tentativa, trava de drenagem**

Editar `lib/queue.ts`:

```typescript
/**
 * Tipos que contam no teto de mensagens/hora. Diferente de
 * TIPOS_DE_MENSAGEM (que é sobre a janela de 24h): private_reply não tem
 * janela de 24h, mas passa pela mesma API de mensagens da Meta e conta
 * nos limites de mensageria como qualquer DM.
 */
export const TIPOS_QUE_CONTAM_NO_TETO: QueueKind[] = [...TIPOS_DE_MENSAGEM, 'private_reply']
```

(colocar logo depois da declaração de `TIPOS_DE_MENSAGEM`)

Substituir `dmsNaUltimaHora` por:

```typescript
export async function dmsNaUltimaHora(): Promise<number> {
  const desde = new Date(Date.now() - 60 * 60 * 1000).toISOString()

  const { count, error } = await supabaseAdmin()
    .from('queue')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'sent')
    .gte('sent_at', desde)
    .in('kind', TIPOS_QUE_CONTAM_NO_TETO)

  // Falha ao contar não pode virar "zero enviadas": isso liberaria o teto
  // por engano bem na hora em que ele mais protege a conta contra
  // restrição da Meta. Falha fechado.
  if (error) return TETO_DMS_POR_HORA

  return count ?? 0
}

/**
 * Reagendamento específico para bloqueio por teto — diferente de
 * reagendarTentativa, que é para FALHA de envio. claim_queue_batch
 * incrementa attempts em todo claim, então uma linha bloqueada pelo teto
 * já "gastou" uma tentativa sem nunca ter sido enviada; sem devolver isso,
 * 3 bloqueios por teto esgotam o orçamento de retentativas de verdade.
 * Também não grava `error`: a linha não falhou, só esperou a vez.
 */
export async function reagendarPorTeto(id: string, attempts: number): Promise<void> {
  const quando = new Date(Date.now() + 2 * 60_000)

  await supabaseAdmin()
    .from('queue')
    .update({
      status: 'pending',
      claimed_at: null,
      attempts: Math.max(0, attempts - 1),
      scheduled_for: quando.toISOString(),
    })
    .eq('id', id)
}

/**
 * Trava de execução única: só uma drenagem roda por vez, mesmo que o cron
 * de minuto e o after() do webhook disparem ao mesmo tempo. 180s de folga
 * é generoso perto do corte de 10s da Vercel — se uma execução morrer sem
 * chamar destravarDrenagem, a próxima destrava sozinha depois disso.
 */
export async function tentarTravarDrenagem(): Promise<boolean> {
  const { data, error } = await supabaseAdmin().rpc('try_lock_drain', {
    p_stale_after_seconds: 180,
  })

  if (error) throw new Error(`Falha ao tentar travar a drenagem: ${error.message}`)

  return data === true
}

export async function destravarDrenagem(): Promise<void> {
  const { error } = await supabaseAdmin().rpc('unlock_drain')
  if (error) throw new Error(`Falha ao destravar a drenagem: ${error.message}`)
}
```

- [ ] **Step 5: `lib/worker.ts` — nova lista de teto, reagendamento sem gastar tentativa, isolar falha de `podeEnviarLinha`, e não confundir falha de registro com falha de envio**

Substituir o arquivo inteiro por:

```typescript
import { ErroInstagram } from './instagram'
import {
  MAX_TENTATIVAS,
  TETO_DMS_POR_HORA,
  TIPOS_QUE_CONTAM_NO_TETO,
  type LinhaFila,
} from './queue'

export interface DependenciasWorker {
  travarLote: (limite: number) => Promise<LinhaFila[]>
  podeEnviarLinha: (
    linha: LinhaFila,
    agora: Date
  ) => Promise<{ ok: true } | { ok: false; motivo: string }>
  enviar: (linha: LinhaFila) => Promise<void>
  marcarEnviada: (id: string) => Promise<void>
  marcarPulada: (id: string, motivo: string) => Promise<void>
  marcarFalha: (id: string, erro: string) => Promise<void>
  reagendarTentativa: (id: string, erro: string, attempts: number) => Promise<void>
  reagendarPorTeto: (id: string, attempts: number) => Promise<void>
  dmsNaUltimaHora: () => Promise<number>
  resgatarTravadas: () => Promise<number>
  esperar: (ms: number) => Promise<void>
  agora: () => Date
}

export interface ResumoDrenagem {
  enviadas: number
  puladas: number
  falhas: number
  reagendadas: number
  resgatadas: number
  travadoPorTeto: boolean
}

/** ~2 envios por segundo. */
const INTERVALO_MS = 500

/**
 * Lote pequeno de propósito: a Vercel corta a execução em 10 segundos, e
 * com 500ms entre envios um lote de 10 leva ~5s, deixando folga para as
 * idas ao banco. O que não couber fica para a rodada do minuto seguinte.
 */
const LOTE_PADRAO = 10

function classificarErro(erro: unknown): { mensagem: string; permanente: boolean } {
  const mensagem = erro instanceof Error ? erro.message : String(erro)
  const permanente = erro instanceof ErroInstagram ? erro.permanente : true
  return { mensagem, permanente }
}

export async function drenar(
  deps: DependenciasWorker,
  limite = LOTE_PADRAO
): Promise<ResumoDrenagem> {
  const resumo: ResumoDrenagem = {
    enviadas: 0,
    puladas: 0,
    falhas: 0,
    reagendadas: 0,
    resgatadas: 0,
    travadoPorTeto: false,
  }

  // Antes de qualquer coisa: devolver à fila o que ficou com dono fantasma.
  resumo.resgatadas = await deps.resgatarTravadas()

  const linhas = await deps.travarLote(limite)
  if (linhas.length === 0) return resumo

  let enviadasNaHora = await deps.dmsNaUltimaHora()
  let primeira = true

  for (const linha of linhas) {
    const contaNoTeto = TIPOS_QUE_CONTAM_NO_TETO.includes(linha.kind)

    if (contaNoTeto && enviadasNaHora >= TETO_DMS_POR_HORA) {
      resumo.travadoPorTeto = true
      // Devolve para a fila em vez de deixar travada em 'sending', sem
      // gastar o orçamento de tentativas (isto não é uma falha de envio).
      await deps.reagendarPorTeto(linha.id, linha.attempts)
      resumo.reagendadas++
      continue
    }

    // Isolado do resto do lote: uma falha aqui (ex: erro de banco ao
    // buscar o contato para checar a janela de 24h) não pode derrubar as
    // linhas seguintes. Não usa classificarErro: podeEnviarLinha só lê o
    // banco, nunca fala com a Meta, então o erro nunca é ErroInstagram —
    // classificarErro sempre devolveria permanente=true e nunca
    // reagendaria. O orçamento de tentativas já limita o retrabalho, então
    // basta ele para decidir entre reagendar e desistir.
    let permissao: { ok: true } | { ok: false; motivo: string }
    try {
      permissao = await deps.podeEnviarLinha(linha, deps.agora())
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : String(erro)
      if (linha.attempts >= MAX_TENTATIVAS) {
        await deps.marcarFalha(linha.id, mensagem)
        resumo.falhas++
      } else {
        await deps.reagendarTentativa(linha.id, mensagem, linha.attempts)
        resumo.reagendadas++
      }
      continue
    }

    if (!permissao.ok) {
      await deps.marcarPulada(linha.id, permissao.motivo)
      resumo.puladas++
      continue
    }

    if (!primeira) await deps.esperar(INTERVALO_MS)
    primeira = false

    try {
      await deps.enviar(linha)
    } catch (erro) {
      const { mensagem, permanente } = classificarErro(erro)
      const acabaramTentativas = linha.attempts >= MAX_TENTATIVAS

      if (permanente || acabaramTentativas) {
        await deps.marcarFalha(linha.id, mensagem)
        resumo.falhas++
      } else {
        await deps.reagendarTentativa(linha.id, mensagem, linha.attempts)
        resumo.reagendadas++
      }
      continue
    }

    // A partir daqui a mensagem JÁ FOI ENVIADA DE VERDADE — nada abaixo
    // pode reagendar nem falhar esta linha, senão a próxima rodada manda a
    // MESMA mensagem de novo para uma pessoa real.
    resumo.enviadas++
    if (contaNoTeto) enviadasNaHora++

    try {
      await deps.marcarEnviada(linha.id)
    } catch (erro) {
      // Fica travada em 'sending'; o resgate de linha travada (5 min)
      // resolve sozinho, do mesmo jeito que resolveria se o processo
      // tivesse morrido aqui por corte da Vercel.
      console.error(
        `[worker] enviada mas falha ao registrar (linha ${linha.id}):`,
        erro instanceof Error ? erro.message : String(erro)
      )
    }
  }

  return resumo
}
```

- [ ] **Step 6: Atualizar `tests/worker.test.ts`**

No helper `deps()`, adicionar `reagendarPorTeto: vi.fn(async () => {})` ao objeto retornado.

Trocar o teste que hoje verifica `reagendarTentativa` no bloqueio por teto:

```typescript
  it('linha nao enviada por teto volta para pending, nao fica travada, sem gastar tentativa', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha({ attempts: 2 })]),
      dmsNaUltimaHora: vi.fn(async () => 200),
    })
    await drenar(d)
    expect(d.reagendarPorTeto).toHaveBeenCalledWith('q-1', 2)
    expect(d.reagendarTentativa).not.toHaveBeenCalled()
  })
```

Adicionar, no describe de teto:

```typescript
  it('private_reply conta no teto, mesmo tendo prazo proprio de 7 dias', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [
        linha({ kind: 'private_reply', comment_id: 'c-1', requires_open_window: false }),
      ]),
      dmsNaUltimaHora: vi.fn(async () => 200),
    })
    const r = await drenar(d)
    expect(r.travadoPorTeto).toBe(true)
    expect(d.enviar).not.toHaveBeenCalled()
  })
```

Adicionar um novo describe para os dois casos de isolamento de falha:

```typescript
describe('drenar — falha isolada nao derruba o lote', () => {
  it('erro ao checar permissao de envio reagenda so aquela linha, as outras continuam', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha({ id: 'a' }), linha({ id: 'b' })]),
      podeEnviarLinha: vi.fn(async (l: LinhaFila) => {
        if (l.id === 'a') throw new Error('banco fora do ar')
        return { ok: true as const }
      }),
    })
    const r = await drenar(d)
    expect(r.reagendadas).toBe(1)
    expect(r.enviadas).toBe(1)
    expect(d.reagendarTentativa).toHaveBeenCalledWith('a', 'banco fora do ar', 1)
  })

  it('falha ao MARCAR como enviada nao reagenda nem falha a linha (mensagem ja foi enviada de verdade)', async () => {
    const d = deps({
      travarLote: vi.fn(async () => [linha()]),
      marcarEnviada: vi.fn(async () => {
        throw new Error('timeout no banco')
      }),
    })
    const r = await drenar(d)
    expect(r.enviadas).toBe(1)
    expect(r.falhas).toBe(0)
    expect(r.reagendadas).toBe(0)
    expect(d.marcarFalha).not.toHaveBeenCalled()
    expect(d.reagendarTentativa).not.toHaveBeenCalled()
  })
})
```

Run: `npm test tests/worker.test.ts`
Expected: PASS — 14 testes (2 alterados, 4 novos)

- [ ] **Step 7: `lib/contacts.ts` — propagar erro de `buscarContato`, e tornar `completarUsernameFaltante` um melhor-esforço de verdade**

Editar `lib/contacts.ts`. Duas funções mudam:

```typescript
export async function buscarContato(igUserId: string): Promise<ContatoRegistro | null> {
  const { data, error } = await supabaseAdmin()
    .from('contacts')
    .select(CAMPOS)
    .eq('ig_user_id', igUserId)
    .maybeSingle()

  if (error) throw new Error(`Falha ao buscar contato: ${error.message}`)

  return (data as ContatoRegistro | null) ?? null
}
```

(o resto de `garantirContato`, `registrarRespostaDaPessoa`, etc. não muda)

```typescript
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
```

- [ ] **Step 8: Testar as duas mudanças em `tests/contacts.test.ts`**

Adicionar ao arquivo (mockando `@/lib/supabase` e `@/lib/instagram` pela primeira vez neste arquivo):

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest'

const estado = vi.hoisted(() => ({
  erroBusca: null as { message: string } | null,
  erroUpdate: null as { message: string } | null,
}))

vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: estado.erroBusca }),
        }),
      }),
      update: () => ({
        eq: async () => ({ error: estado.erroUpdate }),
      }),
    }),
  }),
}))

vi.mock('@/lib/instagram', () => ({
  buscarUsername: vi.fn(async () => 'joao'),
}))

beforeEach(() => {
  estado.erroBusca = null
  estado.erroUpdate = null
})

describe('buscarContato — propaga erro de banco', () => {
  it('lanca quando a consulta falha, em vez de devolver null como se nao existisse', async () => {
    estado.erroBusca = { message: 'conexao perdida' }
    await expect(buscarContato('99')).rejects.toThrow(/conexao perdida/)
  })
})

describe('completarUsernameFaltante — melhor esforco de verdade', () => {
  it('nao lanca quando o update falha, so loga', async () => {
    estado.erroUpdate = { message: 'timeout' }
    await expect(completarUsernameFaltante('ct-1', '99', 'tok')).resolves.toBeUndefined()
  })
})
```

Atualizar o import no topo do arquivo para incluir `buscarContato` e `completarUsernameFaltante` junto de `paraEstadoRoteador`.

Run: `npm test tests/contacts.test.ts`
Expected: PASS — 8 testes (2 novos)

- [ ] **Step 9: Comparação em tempo constante nas 3 rotas de cron**

Editar `app/api/queue/drain/route.ts` — trocar `autorizado`:

```typescript
import { compararConstante } from '@/lib/signature'

function autorizado(request: Request): boolean {
  return compararConstante(request.headers.get('authorization'), `Bearer ${getEnv().CRON_SECRET}`)
}
```

Editar `app/api/cron/manutencao/route.ts` e `app/api/cron/refresh-token/route.ts` — trocar a checagem inline (`request.headers.get('authorization') !== \`Bearer ${getEnv().CRON_SECRET}\``) por:

```typescript
import { compararConstante } from '@/lib/signature'

// ...

if (!compararConstante(request.headers.get('authorization'), `Bearer ${getEnv().CRON_SECRET}`)) {
  return NextResponse.json({ erro: 'não autorizado' }, { status: 401 })
}
```

- [ ] **Step 10: Corrigir `enviarMensagem` na drenagem para não mandar `igsid: ''`, e travar/destravar a drenagem**

Substituir `app/api/queue/drain/route.ts` inteiro por:

```typescript
import { NextResponse } from 'next/server'
import { getEnv } from '@/lib/env'
import { lerConfig } from '@/lib/config'
import { buscarContato, registrarEnvioMeu } from '@/lib/contacts'
import { enviarMensagem, responderComentario } from '@/lib/instagram'
import { compararConstante } from '@/lib/signature'
import {
  dmsNaUltimaHora,
  destravarDrenagem,
  marcarEnviada,
  marcarFalha,
  marcarPulada,
  podeEnviar,
  reagendarPorTeto,
  reagendarTentativa,
  resgatarTravadas,
  tentarTravarDrenagem,
  travarLote,
  type LinhaFila,
} from '@/lib/queue'
import { drenar } from '@/lib/worker'

export const dynamic = 'force-dynamic'

function autorizado(request: Request): boolean {
  return compararConstante(request.headers.get('authorization'), `Bearer ${getEnv().CRON_SECRET}`)
}

export async function POST(request: Request) {
  if (!autorizado(request)) {
    return NextResponse.json({ erro: 'não autorizado' }, { status: 401 })
  }

  // O cron bate aqui a cada minuto desde antes de o Instagram ser
  // conectado. Sem esta saída limpa, seriam ~1440 erros por dia no log do
  // Supabase e o dono acharia que algo está quebrado.
  const config = await lerConfig()
  if (!config.access_token || !config.ig_user_id) {
    return NextResponse.json({ pulado: 'Instagram não conectado' })
  }

  const { token, igUserId } = { token: config.access_token, igUserId: config.ig_user_id }

  // O cron de minuto e o after() do webhook podem bater ao mesmo tempo —
  // sem esta trava, duas execuções em paralelo leem o teto de 200/h
  // separadamente e juntas furam o limite.
  if (!(await tentarTravarDrenagem())) {
    return NextResponse.json({ pulado: 'outra drenagem em andamento' })
  }

  try {
    const resumo = await drenar({
      travarLote,
      resgatarTravadas,
      dmsNaUltimaHora,
      marcarEnviada,
      marcarPulada,
      marcarFalha,
      reagendarTentativa,
      reagendarPorTeto,
      agora: () => new Date(),
      esperar: (ms) => new Promise((r) => setTimeout(r, ms)),

      podeEnviarLinha: async (linha, agora) => {
        const contato = linha.contact_ig_id
          ? await buscarContato(linha.contact_ig_id)
          : null

        return podeEnviar(
          linha,
          contato ? { lastReplyAt: contato.last_reply_at } : null,
          agora
        )
      },

      enviar: async (linha: LinhaFila) => {
        if (linha.kind === 'public_reply') {
          if (!linha.comment_id) throw new Error('resposta pública sem comment_id')
          await responderComentario(token, linha.comment_id, linha.payload.text)
          return
        }

        if (linha.kind === 'private_reply') {
          if (!linha.comment_id) throw new Error('resposta privada sem comment_id')
          await enviarMensagem(
            token,
            igUserId,
            { tipo: 'comment', commentId: linha.comment_id },
            linha.payload
          )
        } else {
          // Nunca mandar um destinatário vazio para a Meta: se a linha não
          // tem contact_ig_id, é uma inconsistência de dados que precisa
          // falhar localmente (a mesma proteção que já existe acima para
          // public_reply sem comment_id), não virar uma chamada real com
          // igsid: ''.
          if (!linha.contact_ig_id) {
            throw new Error(`mensagem do tipo ${linha.kind} sem contact_ig_id`)
          }
          await enviarMensagem(
            token,
            igUserId,
            { tipo: 'id', igsid: linha.contact_ig_id },
            linha.payload
          )
        }

        if (linha.contact_id) await registrarEnvioMeu(linha.contact_id)
      },
    })

    return NextResponse.json(resumo)
  } finally {
    await destravarDrenagem()
  }
}
```

- [ ] **Step 11: Confirmar que compila e a suíte passa**

Run: `npx tsc --noEmit && npm test tests/worker.test.ts tests/queue-drain-route.test.ts tests/contacts.test.ts tests/signature.test.ts`
Expected: sem erros; todos os testes passando (o teste de `queue-drain-route.test.ts` existente continua passando — ele já mocka `@/lib/queue` inteiro, então a trava nova também vem mockada como no-op quando o módulo é mockado com `vi.mock('@/lib/queue', ...)` sem incluir `tentarTravarDrenagem`/`destravarDrenagem` explicitamente: adicionar `tentarTravarDrenagem: vi.fn(async () => true)` e `destravarDrenagem: vi.fn(async () => {})` ao mock em `tests/queue-drain-route.test.ts`, senão as chamadas reais tentam falar com o Supabase de verdade e o teste quebra)

- [ ] **Step 12: Distinguir falha de infraestrutura de payload estranho no webhook, com dedupe por status (não mais delete)**

Editar `app/api/webhook/route.ts` por completo:

```typescript
import { after } from 'next/server'
import { NextResponse } from 'next/server'
import { getEnv } from '@/lib/env'
import { verificarAssinatura } from '@/lib/signature'
import { extrairEventos, type EventoRecebido } from '@/lib/webhook-parse'
import { lerConfig } from '@/lib/config'
import { supabaseAdmin } from '@/lib/supabase'
import {
  buscarContato,
  completarUsernameFaltante,
  garantirContato,
  paraEstadoRoteador,
  registrarAutomacaoUsada,
  registrarRespostaDaPessoa,
} from '@/lib/contacts'
import { routeComment, routeMessage } from '@/lib/router'
import { enfileirar } from '@/lib/queue'
import type { AutomationForRouting } from '@/lib/types'

export const dynamic = 'force-dynamic'

/** Handshake de verificação da Meta. */
export async function GET(request: Request) {
  const env = getEnv()
  const params = new URL(request.url).searchParams

  const modo = params.get('hub.mode')
  const token = params.get('hub.verify_token')
  const challenge = params.get('hub.challenge')

  if (modo === 'subscribe' && token === env.WEBHOOK_VERIFY_TOKEN && challenge) {
    return new Response(challenge, {
      status: 200,
      headers: { 'content-type': 'text/plain' },
    })
  }

  return new Response('token de verificação inválido', { status: 403 })
}

export async function POST(request: Request) {
  const env = getEnv()

  // O corpo CRU: reserializar mudaria os bytes e a assinatura nunca bateria.
  const corpoCru = await request.text()
  const assinatura = request.headers.get('x-hub-signature-256')

  if (!verificarAssinatura(corpoCru, assinatura, env.IG_APP_SECRET)) {
    return NextResponse.json({ erro: 'assinatura inválida' }, { status: 401 })
  }

  // JSON quebrado não é infraestrutura NOSSA — é a Meta (ou um terceiro)
  // mandando algo malformado. Precisa ficar FORA do try que vira 500: se
  // entrasse ali, a Meta reentregaria o mesmo payload quebrado pra sempre
  // sem nenhuma chance de um dia dar certo.
  let corpo: unknown
  try {
    corpo = JSON.parse(corpoCru)
  } catch {
    return NextResponse.json({ recebido: true })
  }

  // Falha de INFRAESTRUTURA NOSSA é diferente de payload estranho: se o
  // evento não foi processado de verdade (status continua 'recebido' em
  // vez de 'processado' — ver processar()), devolver 500 aqui é o que faz
  // a Meta reentregar sozinha, com backoff.
  try {
    await processar(corpo)
  } catch (erro) {
    console.error('[webhook] falha ao processar:', (erro as Error).message)
    return NextResponse.json({ erro: 'falha ao processar, tente novamente' }, { status: 500 })
  }

  return NextResponse.json({ recebido: true })
}

async function processar(corpo: unknown): Promise<void> {
  const config = await lerConfig()
  if (!config.ig_user_id || !config.access_token) return

  const eventos = extrairEventos(corpo, config.ig_user_id)
  if (eventos.length === 0) return

  // order('created_at') torna o desempate de escolherMatch (lib/matching.ts)
  // determinístico: sem ORDER BY o Postgres não garante a ordem das linhas
  // devolvidas, e duas automações com peso/tamanho de keyword EMPATADOS
  // poderiam trocar de vencedora entre uma execução e outra sem nenhuma
  // mudança de código — a mais antiga sempre vence o empate agora.
  const { data, error: erroAutomacoes } = await supabaseAdmin()
    .from('automations')
    .select('*')
    .eq('is_active', true)
    .order('created_at')

  // Sem isso, um soluço de conexão faz automacoes virar [], todo evento do
  // lote é roteado para "ignore", a linha em events já foi inserida com
  // sucesso mais abaixo, e o endpoint devolvia 200 — a Meta nunca
  // reentregava um evento que na prática nunca foi analisado de verdade.
  if (erroAutomacoes) {
    throw new Error(`Falha ao buscar automações ativas: ${erroAutomacoes.message}`)
  }

  const automacoes = (data ?? []).map(paraAutomacaoRoteador)
  let algoEnfileirado = false
  let falhaDeInfra = false

  for (const evento of eventos) {
    // Trava contra reentrega: se o external_id já existe, confere o
    // status. 'processado' é duplicata de verdade — ignora. 'recebido' é
    // uma tentativa anterior que não terminou (ex: o processo morreu no
    // meio) — processa de novo, é exatamente o que a reentrega da Meta
    // deveria conseguir fazer.
    const { error: erroEvento } = await supabaseAdmin().from('events').insert({
      external_id: evento.externalId,
      type: evento.tipo,
      contact_ig_id: evento.fromIgId,
      raw: evento as unknown as Record<string, unknown>,
    })

    if (erroEvento) {
      if (erroEvento.code === '23505') {
        const { data: existente, error: erroConsulta } = await supabaseAdmin()
          .from('events')
          .select('id')
          .eq('external_id', evento.externalId)
          .eq('status', 'processado')
          .maybeSingle()

        // Sem saber se já foi processado de verdade, não dá pra decidir
        // com segurança entre "ignora" e "processa de novo" — a direção
        // errada aqui reenviaria uma DM pra uma pessoa real. Trata como
        // falha de infra: a Meta reentrega e a checagem roda de novo.
        if (erroConsulta) {
          console.error(
            '[webhook] falha ao checar status do evento duplicado:',
            erroConsulta.message
          )
          falhaDeInfra = true
          continue
        }

        if (existente) continue
        // status ainda 'recebido': cai para tratarEvento abaixo, sem inserir
        // linha nova — reaproveita a que já existe.
      } else {
        console.error('[webhook] falha ao gravar evento:', erroEvento.message)
        falhaDeInfra = true
        continue
      }
    }

    // Um evento com defeito não pode derrubar os outros do mesmo lote: a
    // Meta manda vários por payload, e cada um já foi gravado em events
    // acima — se um throw escapasse daqui, os eventos seguintes nunca
    // seriam processados nem os já enfileirados disparariam a drenagem.
    try {
      const enfileirou = await tratarEvento(evento, automacoes, config)
      algoEnfileirado = algoEnfileirado || enfileirou
    } catch (erro) {
      console.error('[webhook] falha ao tratar evento:', (erro as Error).message)
      falhaDeInfra = true
      // NÃO marca como processado — status continua 'recebido', então uma
      // reentrega da Meta (ou uma futura tentativa) vai tentar de novo.
    }
  }

  // Dispara a drenagem já, para o envio parecer instantâneo. A trava
  // atômica da fila garante que rodar junto com o cron não envia em
  // dobro, e a trava de execução única (drain lock) garante que múltiplas
  // drenagens disparadas por uma rajada de eventos não rodem em paralelo.
  if (algoEnfileirado) {
    after(async () => {
      await fetch(`${getEnv().APP_URL}/api/queue/drain`, {
        method: 'POST',
        headers: { authorization: `Bearer ${getEnv().CRON_SECRET}` },
      }).catch(() => {})
    })
  }

  if (falhaDeInfra) {
    throw new Error('Falha ao processar um ou mais eventos do lote — ver logs.')
  }
}

async function tratarEvento(
  evento: EventoRecebido,
  automacoes: AutomationForRouting[],
  config: { ig_user_id: string | null; access_token: string | null }
): Promise<boolean> {
  let contatoExistente = await buscarContato(evento.fromIgId)

  // Mensagem da pessoa abre a janela de 24h, mesmo quando o texto não casa
  // nenhuma automação — a Meta considera a janela aberta por QUALQUER
  // mensagem recebida, não só pelas que disparam alguma automação.
  // Comentário não abre: a Meta trata comentário e conversa como coisas
  // separadas.
  //
  // Precisa existir uma linha de contato para a atualização ter efeito —
  // por isso garantimos o contato aqui (mesmo que nada acabe casando) em
  // vez de só criá-lo lá embaixo no caminho de enfileiramento. Sem isso, a
  // primeira mensagem de alguém que já bate uma automação registraria
  // last_reply_at ANTES de o contato existir (UPDATE em zero linhas, sem
  // efeito), e o próprio envio que essa mensagem dispara veria a janela
  // fechada.
  if (evento.tipo === 'message') {
    contatoExistente ??= await garantirContato(evento.fromIgId, null)
    await registrarRespostaDaPessoa(evento.fromIgId)
  }

  const resultado =
    evento.tipo === 'comment'
      ? routeComment({
          commentId: evento.commentId,
          commentText: evento.commentText,
          commentCreatedAt: evento.commentCreatedAt,
          mediaId: evento.mediaId,
          fromIgId: evento.fromIgId,
          ownerIgId: config.ig_user_id ?? '',
          automations: automacoes,
          contact: paraEstadoRoteador(contatoExistente),
        })
      : routeMessage({
          text: evento.text,
          quickReplyPayload: evento.quickReplyPayload,
          isStoryReply: evento.isStoryReply,
          fromIgId: evento.fromIgId,
          automations: automacoes,
          contact: paraEstadoRoteador(contatoExistente),
        })

  if (resultado.action === 'ignore') {
    // Marca como processado AQUI: não há mais nenhum efeito colateral
    // pendente para este evento, então é seguro dizer "terminado" — uma
    // reentrega da Meta a partir daqui seria uma duplicata de verdade.
    // O erro precisa propagar: se o UPDATE falhar, a linha fica 'recebido'
    // com o trabalho já terminado, e SEM o throw ninguém saberia — o
    // mecanismo inteiro de dedupe por status depende deste UPDATE ter
    // sucesso ou o chamador saber que não teve.
    const { error } = await supabaseAdmin()
      .from('events')
      .update({ handled_by: null, decision: resultado.reason, status: 'processado' })
      .eq('external_id', evento.externalId)
    if (error) throw new Error(`Falha ao marcar evento como processado: ${error.message}`)
    return false
  }

  const contato =
    contatoExistente ??
    (await garantirContato(
      evento.fromIgId,
      evento.tipo === 'comment' ? evento.fromUsername : null
    ))

  if (!contato.username && config.access_token) {
    await completarUsernameFaltante(contato.id, evento.fromIgId, config.access_token)
  }

  await registrarAutomacaoUsada(contato.id, resultado.automationId)

  const criadas = await enfileirar(resultado.drafts, contato.id)

  // Só marca 'processado' DEPOIS que enfileirar termina: se qualquer coisa
  // acima (registrarAutomacaoUsada, enfileirar) lançar, o catch em
  // processar() pega, o status fica 'recebido', e uma reentrega tenta de
  // novo em vez de achar isto marcado como terminado sem ter enfileirado
  // nada. Pela mesma razão, o erro deste UPDATE precisa propagar — senão
  // o enfileiramento já aconteceu, mas nada registra que terminou, e o
  // mecanismo de dedupe por status perde exatamente a garantia que existe
  // pra dar.
  const { error: erroFinal } = await supabaseAdmin()
    .from('events')
    .update({
      handled_by: resultado.automationId,
      decision: 'enfileirado',
      status: 'processado',
    })
    .eq('external_id', evento.externalId)
  if (erroFinal) throw new Error(`Falha ao marcar evento como processado: ${erroFinal.message}`)

  return criadas > 0
}

function paraAutomacaoRoteador(linha: Record<string, unknown>): AutomationForRouting {
  return {
    id: String(linha.id),
    keywords: (linha.keywords as string[]) ?? [],
    matchType: linha.match_type as AutomationForRouting['matchType'],
    mediaId: (linha.media_id as string | null) ?? null,
    triggerComment: Boolean(linha.trigger_comment),
    triggerStory: Boolean(linha.trigger_story),
    triggerDm: Boolean(linha.trigger_dm),
    publicReplyEnabled: Boolean(linha.public_reply_enabled),
    publicReplyVariations: (linha.public_reply_variations as string[]) ?? [],
    welcomeDm: (linha.welcome_dm as string | null) ?? null,
    quickReplyLabel: (linha.quick_reply_label as string | null) ?? null,
    linkText: (linha.link_text as string | null) ?? null,
    linkButtonLabel: (linha.link_button_label as string | null) ?? null,
    linkUrl: (linha.link_url as string | null) ?? null,
    reminderEnabled: Boolean(linha.reminder_enabled),
    reminderText: (linha.reminder_text as string | null) ?? null,
    reminderDelayMinutes: Number(linha.reminder_delay_minutes ?? 60),
  }
}
```

- [ ] **Step 13: Testar o comportamento da rota do webhook**

Criar `tests/webhook-route.test.ts`. Mocka os módulos que o route handler consome (não o cliente Supabase real) e uma tabela `events`/`automations` falsa em memória com o campo `status`, do jeito mais simples que ainda exercita o handler de verdade:

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { assinar } from '@/lib/signature'

const estado = vi.hoisted(() => ({
  eventos: new Map<string, Record<string, unknown>>(),
  automacoes: [] as Record<string, unknown>[],
  erroAutomacoes: null as { message: string } | null,
}))

vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: () => ({
    from: (tabela: string) => {
      if (tabela === 'automations') {
        return {
          select: () => ({
            eq: () => ({
              order: async () => ({ data: estado.automacoes, error: estado.erroAutomacoes }),
            }),
          }),
        }
      }
      if (tabela === 'events') {
        return {
          insert: async (linha: Record<string, unknown>) => {
            const id = linha.external_id as string
            if (estado.eventos.has(id)) {
              return { error: { code: '23505', message: 'duplicate key value violates unique constraint' } }
            }
            estado.eventos.set(id, { ...linha, status: 'recebido' })
            return { error: null }
          },
          select: () => ({
            eq: (_c: string, id: string) => ({
              eq: (_c2: string, status: string) => ({
                maybeSingle: async () => {
                  const atual = estado.eventos.get(id)
                  return { data: atual?.status === status ? { id } : null, error: null }
                },
              }),
            }),
          }),
          update: (campos: Record<string, unknown>) => ({
            eq: async (_c: string, id: string) => {
              const atual = estado.eventos.get(id)
              if (atual) estado.eventos.set(id, { ...atual, ...campos })
              return { error: null }
            },
          }),
        }
      }
      throw new Error(`tabela nao mockada neste teste: ${tabela}`)
    },
  }),
}))

vi.mock('@/lib/config', () => ({
  lerConfig: vi.fn(async () => ({ ig_user_id: 'dono-1', access_token: 'token-fixo' })),
}))

vi.mock('@/lib/contacts', () => ({
  buscarContato: vi.fn(async () => null),
  garantirContato: vi.fn(async (igUserId: string) => ({ id: `ct-${igUserId}`, username: null })),
  paraEstadoRoteador: vi.fn(() => null),
  registrarAutomacaoUsada: vi.fn(async () => {}),
  registrarRespostaDaPessoa: vi.fn(async () => {}),
  completarUsernameFaltante: vi.fn(async () => {}),
}))

const decisaoMock = vi.hoisted(() => ({
  proxima: { action: 'ignore', reason: 'sem-match' } as
    | { action: 'ignore'; reason: string }
    | { action: 'enqueue'; automationId: string; drafts: unknown[] },
}))

vi.mock('@/lib/router', () => ({
  routeComment: vi.fn(() => decisaoMock.proxima),
  routeMessage: vi.fn(() => decisaoMock.proxima),
}))

vi.mock('@/lib/queue', () => ({
  enfileirar: vi.fn(async (drafts: unknown[]) => drafts.length),
}))

vi.mock('@/lib/webhook-parse', () => ({
  extrairEventos: vi.fn(),
}))

vi.mock('next/server', async (importarReal) => {
  const real = await importarReal<typeof import('next/server')>()
  return { ...real, after: vi.fn((fn: () => unknown) => fn()) }
})

import { extrairEventos } from '@/lib/webhook-parse'
import { enfileirar } from '@/lib/queue'
import { GET, POST } from '@/app/api/webhook/route'

const ORIGINAL_ENV = process.env
const SECRET = 'segredo-do-app'

beforeEach(() => {
  estado.eventos.clear()
  estado.automacoes = []
  estado.erroAutomacoes = null
  decisaoMock.proxima = { action: 'ignore', reason: 'sem-match' }
  vi.mocked(extrairEventos).mockReset()
  vi.mocked(enfileirar).mockClear()
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
  process.env = {
    ...ORIGINAL_ENV,
    SUPABASE_URL: 'https://exemplo.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'chave',
    IG_APP_ID: 'app-id',
    IG_APP_SECRET: SECRET,
    WEBHOOK_VERIFY_TOKEN: 'verify',
    CRON_SECRET: 'segredo-cron',
    PANEL_USER: 'user',
    PANEL_PASSWORD: 'senha',
    APP_URL: 'http://localhost:3000',
  }
})

function evento(externalId: string) {
  return {
    externalId,
    tipo: 'comment' as const,
    fromIgId: 'visitante-1',
    fromUsername: 'visitante',
    commentId: externalId,
    commentText: 'quero',
    commentCreatedAt: new Date().toISOString(),
    mediaId: 'media-1',
  }
}

function requisicao(corpo: string, assinaturaValida = true) {
  const assinatura = assinaturaValida ? assinar(corpo, SECRET) : 'sha256=invalido'
  return new Request('http://localhost:3000/api/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': assinatura },
    body: corpo,
  })
}

describe('GET /api/webhook — handshake', () => {
  it('devolve o challenge com o token certo', async () => {
    const r = await GET(
      new Request('http://localhost:3000/api/webhook?hub.mode=subscribe&hub.verify_token=verify&hub.challenge=abc123')
    )
    expect(r.status).toBe(200)
    expect(await r.text()).toBe('abc123')
  })

  it('rejeita com token errado', async () => {
    const r = await GET(
      new Request('http://localhost:3000/api/webhook?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=abc123')
    )
    expect(r.status).toBe(403)
  })
})

describe('POST /api/webhook — assinatura', () => {
  it('rejeita assinatura invalida com 401, sem tocar no banco', async () => {
    const r = await POST(requisicao('{"entry":[]}', false))
    expect(r.status).toBe(401)
    expect(estado.eventos.size).toBe(0)
  })
})

describe('POST /api/webhook — JSON malformado nao vira 500', () => {
  it('corpo que nao e JSON valido responde 200, nunca reentregavel em loop', async () => {
    const r = await POST(requisicao('isto nao e json'))
    expect(r.status).toBe(200)
    expect(extrairEventos).not.toHaveBeenCalled()
  })
})

describe('POST /api/webhook — falha de infraestrutura vira 500', () => {
  it('erro ao buscar automacoes responde 500 e nao grava evento', async () => {
    vi.mocked(extrairEventos).mockReturnValue([evento('ev-1')])
    estado.erroAutomacoes = { message: 'conexao perdida' }

    const r = await POST(requisicao('{"entry":[{}]}'))
    expect(r.status).toBe(500)
    expect(estado.eventos.size).toBe(0)
  })

  it('evento que estoura ao tratar fica com status recebido, resposta 500', async () => {
    vi.mocked(extrairEventos).mockReturnValue([evento('ev-2')])
    decisaoMock.proxima = { action: 'enqueue', automationId: 'auto-1', drafts: [{}] }
    vi.mocked(enfileirar).mockRejectedValueOnce(new Error('banco fora do ar'))

    const r = await POST(requisicao('{"entry":[{}]}'))
    expect(r.status).toBe(500)
    expect(estado.eventos.get('ev-2')).toMatchObject({ status: 'recebido' })
  })

  it('um evento falhando nao impede o outro do mesmo lote de ser processado', async () => {
    vi.mocked(extrairEventos).mockReturnValue([evento('ev-3'), evento('ev-4')])
    decisaoMock.proxima = { action: 'enqueue', automationId: 'auto-1', drafts: [{}] }
    vi.mocked(enfileirar)
      .mockRejectedValueOnce(new Error('banco fora do ar'))
      .mockResolvedValueOnce(1)

    const r = await POST(requisicao('{"entry":[{}]}'))
    expect(r.status).toBe(500)
    expect(estado.eventos.get('ev-3')).toMatchObject({ status: 'recebido' })
    expect(estado.eventos.get('ev-4')).toMatchObject({ status: 'processado' })
  })

  it('reentrega de um evento que ficou "recebido" processa de novo, nao e descartada como duplicata', async () => {
    estado.eventos.set('ev-retry', { external_id: 'ev-retry', status: 'recebido' })
    vi.mocked(extrairEventos).mockReturnValue([evento('ev-retry')])
    decisaoMock.proxima = { action: 'enqueue', automationId: 'auto-1', drafts: [{}] }

    const r = await POST(requisicao('{"entry":[{}]}'))
    expect(r.status).toBe(200)
    expect(enfileirar).toHaveBeenCalledTimes(1)
    expect(estado.eventos.get('ev-retry')).toMatchObject({ status: 'processado' })
  })
})

describe('POST /api/webhook — caminho feliz', () => {
  it('evento novo enfileirado responde 200 e dispara a drenagem', async () => {
    vi.mocked(extrairEventos).mockReturnValue([evento('ev-5')])
    decisaoMock.proxima = { action: 'enqueue', automationId: 'auto-1', drafts: [{}, {}] }

    const r = await POST(requisicao('{"entry":[{}]}'))
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ recebido: true })
    expect(estado.eventos.get('ev-5')).toMatchObject({ external_id: 'ev-5', status: 'processado' })
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/queue/drain'),
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('evento ja processado (duplicata de verdade) e ignorado silenciosamente, responde 200', async () => {
    estado.eventos.set('ev-6', { external_id: 'ev-6', status: 'processado' })
    vi.mocked(extrairEventos).mockReturnValue([evento('ev-6')])

    const r = await POST(requisicao('{"entry":[{}]}'))
    expect(r.status).toBe(200)
    expect(enfileirar).not.toHaveBeenCalled()
  })

  it('evento ignorado pelo roteador marca status processado, nao chama enfileirar nem dispara drenagem', async () => {
    vi.mocked(extrairEventos).mockReturnValue([evento('ev-7')])
    decisaoMock.proxima = { action: 'ignore', reason: 'sem-match' }

    const r = await POST(requisicao('{"entry":[{}]}'))
    expect(r.status).toBe(200)
    expect(enfileirar).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(estado.eventos.get('ev-7')).toMatchObject({ status: 'processado' })
  })
})
```

Run: `npm test tests/webhook-route.test.ts`
Expected: PASS — 11 testes

- [ ] **Step 14: Confirmar que a suíte inteira passa**

Run: `npx tsc --noEmit && npm test`
Expected: sem erros; todos os testes passando

- [ ] **Step 15: Commit**

```bash
git add db/schema.sql lib/queue.ts lib/worker.ts lib/signature.ts lib/contacts.ts app/api/queue/drain/route.ts app/api/cron/manutencao/route.ts app/api/cron/refresh-token/route.ts app/api/webhook/route.ts tests/worker.test.ts tests/contacts.test.ts tests/signature.test.ts tests/webhook-route.test.ts tests/queue-drain-route.test.ts
git commit -m "Corrige teto/ritmo sob rajada, dedupe do webhook por status e falhas isoladas"
```

O corpo do commit deve registrar: drenagem disparada pelo webhook a cada evento podia rodar em paralelo com o cron de minuto e consigo mesma numa rajada, furando o ritmo de ~2/s e o teto de 200/h — corrigido com trava de execução única na tabela `config`; `private_reply` passou a contar no teto; falha ao contar mensagens da última hora agora falha fechado; bloqueio por teto não consome mais o orçamento de 3 tentativas; webhook responde 500 quando falha por infraestrutura nossa e marca o evento como `'recebido'` (nunca `'processado'`) nesse caso, para a Meta poder reentregar sem depender de um `delete()` ter sucesso; falha ao checar permissão de envio ou ao registrar que uma mensagem foi enviada não é mais confundida com falha de ENVIO (a segunda em especial evita reenviar uma mensagem que já chegou de verdade); `enviarMensagem` nunca mais é chamada com destinatário vazio; comparação de `CRON_SECRET` em tempo constante nas 3 rotas de cron; `buscarContato` propaga erro de banco em vez de fingir "contato não existe"; `completarUsernameFaltante` é melhor-esforço de verdade agora; ordem determinística na consulta de automações ativas evita que o desempate de palavra-chave dependa da ordem não garantida do Postgres.

---

## Task 19: Correções de segurança e conformidade com a API real do Instagram (revisão externa)

Uma revisão externa (CodeRabbit) sobre o código já mergeado encontrou mais 9 problemas, verificados um a um contra o código e, quando necessário, contra a documentação oficial da Meta (Graph API) e da Zod. Um item (punctuation list em `lib/matching.ts`) foi avaliado e descartado — sem evidência de um contrato mais amplo no spec, e o comentário existente já explica o propósito exato do conjunto atual; mudar sem um caso de falha concreto arriscaria over-engineering. Outro (escapar a mensagem de erro em `app/page.tsx`) foi descartado porque a página ainda é um stub da Fase 1B — não existe renderização de `?erro=` hoje para sanitizar; a observação já está registrada no ledger para quando o painel for construído.

1. **Important — cookie de `state` do OAuth com `secure: true` fixo** bloqueia o próprio login em `http://localhost` durante testes locais (Safari recusa `Secure` sem HTTPS; Chrome/Firefox aceitam, então o problema só aparece em alguns navegadores). Zero efeito em produção (HTTPS), mas atrapalha a verificação com túnel local da Task 17.
2. **Important — `lib/instagram.ts` manda o `access_token` na query string** em vez do header `Authorization: Bearer`. A documentação oficial da Meta para `/messages` (verificado agora) mostra exatamente o header como forma correta — a query string funciona mas aparece em log de proxy/CDN/access log, o que é o tipo exato de vazamento que o projeto já evita em outros lugares (HMAC em tempo constante, segredo nunca em `NEXT_PUBLIC_`).
3. **Important — `ErroInstagram` não classificava os códigos 4 e 32 como temporários.** Confirmado contra a documentação da Meta: código 4 é "Application request limit reached" e código 32 é "Page request limit reached" — são limites de taxa, exatamente o tipo de erro que já é tratado como temporário via HTTP 429, só que a Meta às vezes devolve esses códigos com outro status HTTP.
4. **Important — `truncarTitulo`/`validarTituloBotao` cortam e contam por unidade UTF-16, não por caractere real.** Um emoji é um par substituto (2 unidades UTF-16); cortar no meio quebra o emoji em um caractere inválido, e contar por unidade torna o limite de 20 mais apertado do que deveria para título com emoji.
5. **Important — nenhum timeout configurável nas chamadas à Graph API.** Uma chamada pendurada consome o tempo de execução inteiro da função (10s na Vercel Hobby) sem nenhuma proteção.
6. **Important — `lib/env.ts` sem o guard `server-only`** e sem validação de formato de URL para `APP_URL`/`SUPABASE_URL` (hoje aceitam qualquer string não vazia, incluindo `"/"` ou `"https://"` incompletos).
7. **Minor — `lib/webhook-parse.ts` confia cegamente em `v.timestamp` como string ISO.** A documentação disponível não fecha 100% o formato exato que a Meta envia no webhook de comentário (a API REST usa ISO 8601 confirmado; o webhook não tem exemplo público completo), mas o código de hoje não valida NADA — se o valor vier em outro formato ou tipo, ele é gravado sem checar se produz uma data válida.
8. **Minor — `scripts/verificar-banco.mjs` chama funções que MUTAM a fila** (`claim_queue_batch`, `reclaim_stale_queue`) como parte de uma verificação que deveria ser só leitura.
9. **Minor — o mesmo script insere uma linha de teste sem `try/finally`**, arriscando deixar lixo em `automations` se algo falhar entre o insert e o delete.

**Files:**
- Modify: `app/api/oauth/iniciar/route.ts`, `lib/instagram.ts`, `lib/limits.ts`, `lib/env.ts`, `lib/oauth.ts`, `lib/webhook-parse.ts`, `scripts/verificar-banco.mjs`, `db/schema.sql`, `tests/instagram.test.ts`, `tests/limits.test.ts`, `tests/oauth.test.ts`, `tests/webhook-parse.test.ts`
- Create: none

**Interfaces:**
- `chamar()` (lib/instagram.ts, interno) ganha suporte a `headers` próprios e a `timeoutMs`
- Nenhuma assinatura pública exportada muda

- [ ] **Step 1: Cookie de `state` com `secure` condicional ao protocolo**

Editar `app/api/oauth/iniciar/route.ts`:

```typescript
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { getEnv } from '@/lib/env'
import { COOKIE_STATE, gerarState, redirectUriDe, urlDeAutorizacao } from '@/lib/oauth'

export const dynamic = 'force-dynamic'

export async function GET() {
  const env = getEnv()
  const state = gerarState()

  const jar = await cookies()
  jar.set(COOKIE_STATE, state, {
    httpOnly: true,
    // https em produção; http só é aceitável em localhost/túnel de teste
    // local — sem isso, testar o fluxo OAuth localmente falha em
    // navegadores (Safari) que recusam cookie Secure fora de HTTPS.
    secure: env.APP_URL.startsWith('https://'),
    sameSite: 'lax',
    maxAge: 600,
    path: '/api/oauth',
  })

  redirect(urlDeAutorizacao(env.IG_APP_ID, redirectUriDe(env.APP_URL), state))
}
```

- [ ] **Step 2: `lib/instagram.ts` — token via header, timeout, e códigos 4/32 como temporários**

Substituir o topo do arquivo (até o fim de `chamar`) por:

```typescript
import { IG_LIMITS, truncarTitulo } from './limits'
import type { SendPayload } from './types'

export const GRAPH = 'https://graph.instagram.com/v25.0'
const OAUTH_TOKEN_URL = 'https://api.instagram.com/oauth/access_token'
const TIMEOUT_PADRAO_MS = 10_000

export type Destino =
  | { tipo: 'id'; igsid: string }
  | { tipo: 'comment'; commentId: string }

export class ErroInstagram extends Error {
  readonly status: number
  readonly code: number | null
  readonly permanente: boolean

  constructor(mensagem: string, status: number, code: number | null) {
    super(mensagem)
    this.name = 'ErroInstagram'
    this.status = status
    this.code = code
    // Temporário: vale tentar de novo (sobrecarga, instabilidade, rede,
    // rate limit). Códigos 4 ("Application request limit reached") e 32
    // ("Page request limit reached") são os limites de taxa clássicos da
    // Meta — às vezes vêm com status diferente de 429, mas são o mesmo
    // tipo de erro. Permanente: a pessoa bloqueou, o comentário foi
    // apagado, falta permissão — repetir só gasta tentativa.
    this.permanente = !(
      status === 429 ||
      status >= 500 ||
      status === 0 ||
      code === 4 ||
      code === 32
    )
  }
}

async function chamar(
  url: string,
  init: RequestInit & { corpo?: unknown; timeoutMs?: number } = {}
): Promise<unknown> {
  const { corpo, headers, timeoutMs = TIMEOUT_PADRAO_MS, ...resto } = init

  const controlador = new AbortController()
  const timer = setTimeout(() => controlador.abort(), timeoutMs)

  let resposta: Response
  try {
    resposta = await fetch(url, {
      ...resto,
      headers: { ...headers, ...(corpo ? { 'content-type': 'application/json' } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
      signal: controlador.signal,
    })
  } catch (e) {
    // Abort por timeout tem seu próprio nome de erro — sem distinguir,
    // viraria uma mensagem de "falha de rede" genérica e enganosa.
    const foiTimeout = e instanceof Error && e.name === 'AbortError'
    throw new ErroInstagram(
      foiTimeout
        ? `Tempo limite de ${timeoutMs}ms excedido ao chamar a Meta`
        : `Falha de rede: ${(e as Error).message}`,
      0,
      null
    )
  } finally {
    clearTimeout(timer)
  }

  const dados = (await resposta.json().catch(() => null)) as
    | { error?: { message?: string; code?: number } }
    | null

  if (!resposta.ok) {
    throw new ErroInstagram(
      dados?.error?.message ?? `HTTP ${resposta.status}`,
      resposta.status,
      dados?.error?.code ?? null
    )
  }

  return dados
}
```

Depois, trocar CADA função que hoje monta `?access_token=...` na URL e chama `chamar()` para passar o token no header — EXCETO `trocarPorTokenLongo`, `renovarToken` e `trocarCodigoPorTokenCurto`, que são trocas de OAuth e continuam com `access_token`/`client_secret` na query string ou no corpo (é assim que a Meta documenta a troca em si, não uma chamada autenticada por Bearer).

```typescript
export async function enviarMensagem(
  token: string,
  igUserId: string,
  destino: Destino,
  payload: SendPayload
): Promise<void> {
  const url = `${GRAPH}/${igUserId}/messages`

  try {
    await chamar(url, {
      method: 'POST',
      corpo: corpoDeEnvio(destino, payload),
      headers: { authorization: `Bearer ${token}` },
    })
  } catch (erro) {
    const rico = payload.type === 'button' || payload.type === 'quick_replies'

    if (destino.tipo === 'comment' && rico && erro instanceof ErroInstagram && erro.permanente) {
      await chamar(url, {
        method: 'POST',
        corpo: corpoDeEnvio(destino, { type: 'text', text: textoSimples(payload) }),
        headers: { authorization: `Bearer ${token}` },
      })
      return
    }

    throw erro
  }
}
```

(`corpoDeEnvio`/`textoSimples` não mudam)

```typescript
export async function responderComentario(
  token: string,
  commentId: string,
  texto: string
): Promise<void> {
  await chamar(`${GRAPH}/${commentId}/replies`, {
    method: 'POST',
    corpo: { message: texto },
    headers: { authorization: `Bearer ${token}` },
  })
}

export async function buscarPerfil(token: string) {
  return (await chamar(`${GRAPH}/me?fields=user_id,username,name,profile_picture_url`, {
    headers: { authorization: `Bearer ${token}` },
  })) as {
    user_id: string
    username: string
    name: string | null
    profile_picture_url: string | null
  }
}

export async function buscarUsername(
  token: string,
  igsid: string
): Promise<string | null> {
  try {
    const dados = (await chamar(`${GRAPH}/${igsid}?fields=name,username`, {
      headers: { authorization: `Bearer ${token}` },
    })) as { username?: string }
    return dados?.username ?? null
  } catch {
    return null
  }
}

export async function assinarWebhooks(token: string, igUserId: string): Promise<void> {
  // NUNCA incluir message_echoes: é campo separado e traria de volta as
  // mensagens que nós mesmos enviamos, fazendo o app responder a si mesmo.
  await chamar(`${GRAPH}/${igUserId}/subscribed_apps?subscribed_fields=comments,messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  })
}
```

```typescript
export async function listarMidias(
  token: string,
  igUserId: string,
  apos?: string
): Promise<{ itens: Midia[]; proximo: string | null }> {
  const campos = 'id,media_type,media_url,thumbnail_url,caption,permalink,timestamp'
  let url = `${GRAPH}/${igUserId}/media?fields=${campos}&limit=25`
  if (apos) url += `&after=${encodeURIComponent(apos)}`

  const dados = (await chamar(url, { headers: { authorization: `Bearer ${token}` } })) as {
    data?: Midia[]
    paging?: { cursors?: { after?: string }; next?: string }
  }

  return {
    itens: dados?.data ?? [],
    proximo: dados?.paging?.next ? dados.paging.cursors?.after ?? null : null,
  }
}
```

```typescript
export async function listarComentarios(
  token: string,
  mediaId: string,
  apos?: string
): Promise<{ itens: Comentario[]; proximo: string | null }> {
  let url = `${GRAPH}/${mediaId}/comments?fields=id,text,timestamp,username,from&limit=50`
  if (apos) url += `&after=${encodeURIComponent(apos)}`

  const dados = (await chamar(url, { headers: { authorization: `Bearer ${token}` } })) as {
    data?: Array<{
      id: string
      text?: string
      timestamp: string
      username?: string
      from?: { id?: string; username?: string }
    }>
    paging?: { cursors?: { after?: string }; next?: string }
  }

  return {
    itens: (dados?.data ?? []).map((c) => ({
      id: c.id,
      text: c.text ?? '',
      timestamp: c.timestamp,
      username: c.username ?? c.from?.username ?? null,
      fromId: c.from?.id ?? null,
    })),
    proximo: dados?.paging?.next ? dados.paging.cursors?.after ?? null : null,
  }
}
```

(`trocarPorTokenLongo`, `renovarToken`, `trocarCodigoPorTokenCurto` não mudam — continuam com `access_token`/`client_secret` na query string, é assim que a Meta documenta a troca)

- [ ] **Step 3: Atualizar `tests/instagram.test.ts` para o header, timeout e códigos 4/32**

`fetchFalso` precisa capturar os headers enviados (hoje só captura `url` e `body`):

```typescript
function fetchFalso(respostas: Array<{ status: number; body: unknown }>) {
  const chamadas: Array<{ url: string; body: unknown; headers: Record<string, string> }> = []
  let i = 0

  const fake = vi.fn(async (url: string, init?: RequestInit) => {
    chamadas.push({
      url,
      body: init?.body ? JSON.parse(String(init.body)) : null,
      headers: (init?.headers as Record<string, string>) ?? {},
    })
    const r = respostas[Math.min(i, respostas.length - 1)]
    i++
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: async () => r.body,
      text: async () => JSON.stringify(r.body),
    } as Response
  })

  vi.stubGlobal('fetch', fake)
  return chamadas
}
```

Adicionar um novo describe:

```typescript
describe('token via header, nunca via query string', () => {
  it('enviarMensagem manda o token no header Authorization, nao na URL', async () => {
    const chamadas = fetchFalso([{ status: 200, body: { message_id: 'm1' } }])
    await enviarMensagem('tok-secreto', '1', { tipo: 'id', igsid: '99' }, { type: 'text', text: 'oi' })
    expect(chamadas[0].url).not.toContain('tok-secreto')
    expect(chamadas[0].headers.authorization).toBe('Bearer tok-secreto')
  })

  it('assinarWebhooks tambem usa o header', async () => {
    const chamadas = fetchFalso([{ status: 200, body: {} }])
    await assinarWebhooks('tok-secreto', '1')
    expect(chamadas[0].url).not.toContain('tok-secreto')
    expect(chamadas[0].headers.authorization).toBe('Bearer tok-secreto')
  })
})

describe('ErroInstagram — codigos 4 e 32 sao temporarios mesmo sem status 429', () => {
  it('codigo 4 (limite de chamadas do app)', async () => {
    fetchFalso([{ status: 400, body: { error: { message: 'limite', code: 4 } } }])
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.permanente).toBe(false)
  })

  it('codigo 32 (limite de chamadas da pagina)', async () => {
    fetchFalso([{ status: 400, body: { error: { message: 'limite', code: 32 } } }])
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.permanente).toBe(false)
  })
})

describe('chamar — timeout', () => {
  it('abortada por timeout vira ErroInstagram temporario', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          })
        })
      })
    )
    const erro = await erroDe(
      enviarMensagem('tok', '1', { tipo: 'id', igsid: '9' }, { type: 'text', text: 'oi' })
    )
    expect(erro.permanente).toBe(false)
    expect(erro.message).toMatch(/[Tt]empo limite/)
  })
})
```

Run: `npm test tests/instagram.test.ts`
Expected: PASS — 6 testes novos, nenhum dos existentes quebrado

- [ ] **Step 4: `lib/limits.ts` — truncar e contar por code point, não por unidade UTF-16**

Editar `lib/limits.ts`:

```typescript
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
```

Adicionar a `tests/limits.test.ts`:

```typescript
describe('truncarTitulo e validarTituloBotao — code point, nao UTF-16', () => {
  it('nao corta um emoji ao meio quando ele cai exatamente no limite', () => {
    const titulo = 'a'.repeat(19) + '🎉'
    expect(truncarTitulo(titulo + 'sobra')).toBe(titulo)
  })

  it('conta emoji como 1 caractere, nao 2', () => {
    const titulo = 'a'.repeat(19) + '🎉'
    expect(validarTituloBotao(titulo)).toBeNull()
  })

  it('recusa quando passa de 20 code points mesmo com emoji', () => {
    const titulo = 'a'.repeat(20) + '🎉'
    expect(validarTituloBotao(titulo)).toMatch(/21 caracteres/)
  })
})
```

Run: `npm test tests/limits.test.ts`
Expected: PASS — 3 testes novos

- [ ] **Step 5: `lib/env.ts` — `server-only`, e URL validada com protocolo restrito**

Instalar a dependência:

```bash
npm install server-only
```

Editar `lib/env.ts`:

```typescript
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
```

`z.url({protocol: /^https?$/})` aceita `http://localhost:3000` (sem restrição de hostname, só de protocolo) e rejeita `"/"`, `"https://"` incompleto, e qualquer coisa que não seja uma URL absoluta com `http`/`https`.

- [ ] **Step 6: Testar a validação de URL em `tests/env.test.ts`**

Adicionar:

```typescript
describe('parseEnv — URL de APP_URL e SUPABASE_URL', () => {
  it('aceita http://localhost para desenvolvimento local', () => {
    expect(parseEnv({ ...completo, APP_URL: 'http://localhost:3000' }).APP_URL).toBe(
      'http://localhost:3000'
    )
  })

  it('recusa caminho relativo', () => {
    expect(() => parseEnv({ ...completo, APP_URL: '/' })).toThrow(/APP_URL/)
  })

  it('recusa URL incompleta', () => {
    expect(() => parseEnv({ ...completo, SUPABASE_URL: 'https://' })).toThrow(/SUPABASE_URL/)
  })

  it('recusa protocolo que nao seja http/https', () => {
    expect(() => parseEnv({ ...completo, APP_URL: 'ftp://exemplo.com' })).toThrow(/APP_URL/)
  })
})
```

Run: `npm test tests/env.test.ts`
Expected: PASS — 4 testes novos

- [ ] **Step 7: `lib/oauth.ts` — `redirectUriDe` defensivo contra barra final**

Editar `lib/oauth.ts` (hoje `env.APP_URL` já vem sem barra final de `getEnv()`, mas a função fica correta por conta própria em vez de depender do chamador normalizar):

```typescript
export function redirectUriDe(appUrl: string): string {
  return `${appUrl.replace(/\/+$/, '')}/api/oauth/callback`
}
```

Adicionar a `tests/oauth.test.ts`, no describe de `redirectUriDe`:

```typescript
  it('remove barra final do appUrl para nao gerar barra dupla', () => {
    expect(redirectUriDe('https://app.vercel.app/')).toBe(
      'https://app.vercel.app/api/oauth/callback'
    )
  })
```

Run: `npm test tests/oauth.test.ts`
Expected: PASS — 1 teste novo

- [ ] **Step 8: `lib/webhook-parse.ts` — timestamp tolerante a epoch numérico, sempre validado**

Editar `lib/webhook-parse.ts`. Adicionar um helper e usá-lo em vez de confiar cegamente no valor:

```typescript
/**
 * O formato exato do timestamp no webhook de comentário não tem exemplo
 * público fechado — a API REST usa ISO 8601, mas a Meta às vezes manda
 * epoch em segundos em outros webhooks. Aceita os dois formatos e SEMPRE
 * valida que produz uma data de verdade antes de usar; qualquer coisa que
 * não vire uma data válida cai no mesmo fallback de hoje (agora).
 */
function paraDataIsoValida(bruto: unknown): string {
  if (typeof bruto === 'number') {
    const data = new Date(bruto * 1000)
    if (!Number.isNaN(data.getTime())) return data.toISOString()
  }

  if (typeof bruto === 'string' && bruto) {
    const data = new Date(bruto)
    if (!Number.isNaN(data.getTime())) return data.toISOString()
  }

  return new Date().toISOString()
}
```

Trocar a assinatura do tipo local e o uso:

```typescript
      const mudanca = mudancaBruta as {
        field?: string
        value?: {
          id?: string
          text?: string
          timestamp?: string | number
          media?: { id?: string }
          from?: { id?: string; username?: string }
        }
      }

      if (mudanca.field !== 'comments') continue

      const v = mudanca.value
      if (!v?.id || !v.from?.id || !v.media?.id) continue

      eventos.push({
        tipo: 'comment',
        externalId: v.id,
        commentId: v.id,
        commentText: v.text ?? '',
        commentCreatedAt: paraDataIsoValida(v.timestamp),
        mediaId: v.media.id,
        fromIgId: v.from.id,
        fromUsername: v.from.username ?? null,
      })
```

- [ ] **Step 9: Testar em `tests/webhook-parse.test.ts`**

Adicionar:

```typescript
describe('commentCreatedAt — tolerante a epoch numerico, sempre uma data valida', () => {
  it('converte epoch em segundos para ISO', () => {
    const eventos = extrairEventos(
      comentario({ timestamp: 1712131200 }),
      'dono-1'
    )
    expect(eventos[0]).toMatchObject({ tipo: 'comment' })
    expect(new Date((eventos[0] as { commentCreatedAt: string }).commentCreatedAt).getTime()).toBe(
      1712131200 * 1000
    )
  })

  it('mantem string ISO valida como esta', () => {
    const eventos = extrairEventos(
      comentario({ timestamp: '2026-08-04T12:00:00Z' }),
      'dono-1'
    )
    expect((eventos[0] as { commentCreatedAt: string }).commentCreatedAt).toBe(
      '2026-08-04T12:00:00.000Z'
    )
  })

  it('timestamp invalido cai no fallback (agora) em vez de virar Invalid Date', () => {
    const antes = Date.now()
    const eventos = extrairEventos(comentario({ timestamp: 'nao-e-uma-data' }), 'dono-1')
    const commentCreatedAt = (eventos[0] as { commentCreatedAt: string }).commentCreatedAt
    expect(new Date(commentCreatedAt).getTime()).toBeGreaterThanOrEqual(antes)
    expect(Number.isNaN(new Date(commentCreatedAt).getTime())).toBe(false)
  })
})
```

Se o arquivo ainda não tiver um helper `comentario(overrides)` para montar o payload de webhook de comentário, criar um pequeno helper local reaproveitando o formato já usado nos outros testes de `extrairEventos` do mesmo arquivo (entry → changes → field 'comments' → value com id/media/from preenchidos, sobrescrevendo `timestamp` com o valor do parâmetro).

Run: `npm test tests/webhook-parse.test.ts`
Expected: PASS — 3 testes novos

- [ ] **Step 10: `db/schema.sql` — função de existência para o script de verificação não precisar mutar a fila**

Adicionar depois de `reclaim_stale_queue` (antes da trava de drenagem da Task 18, ou depois — ordem não importa):

```sql
-- Existe só para scripts/verificar-banco.mjs poder confirmar que as
-- funções da fila existem sem CHAMÁ-LAS de verdade — claim_queue_batch e
-- reclaim_stale_queue mutam linhas reais da fila, e um script de
-- verificação não deveria arriscar interferir com uma drenagem em
-- andamento.
create or replace function verificar_funcao_existe(p_nome text)
returns boolean
language sql
as $$
  select exists (select 1 from pg_proc where proname = p_nome);
$$;
```

- [ ] **Step 11: `scripts/verificar-banco.mjs` — checagem sem mutação, e limpeza com try/finally**

Substituir os dois blocos:

```javascript
// As funções de fila precisam existir e ser chamáveis, SEM mutar
// nenhuma linha real — claim_queue_batch e reclaim_stale_queue mudam
// estado da fila, e uma verificação não pode arriscar interferir com
// uma drenagem em andamento.
for (const nome of ['claim_queue_batch', 'reclaim_stale_queue']) {
  const { data: existe, error: erro } = await db.rpc('verificar_funcao_existe', { p_nome: nome })
  if (erro || !existe) {
    console.error(`FALHA  ${nome}: ${erro?.message ?? 'função não encontrada'}`)
    falhas++
  } else {
    console.log(`ok     ${nome} existe`)
  }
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
```

- [ ] **Step 12: Confirmar que compila e a suíte inteira passa**

Run: `npx tsc --noEmit && npm test`
Expected: sem erros; todos os testes passando

- [ ] **Step 13: Commit**

```bash
git add app/api/oauth/iniciar/route.ts lib/instagram.ts lib/limits.ts lib/env.ts lib/oauth.ts lib/webhook-parse.ts scripts/verificar-banco.mjs db/schema.sql package.json package-lock.json tests/instagram.test.ts tests/limits.test.ts tests/env.test.ts tests/oauth.test.ts tests/webhook-parse.test.ts
git commit -m "Corrige achados de seguranca e conformidade com a API real do Instagram"
```

O corpo do commit deve registrar: cookie de state do OAuth com secure condicional ao protocolo (localhost continua testável); token do Instagram passa a viajar no header Authorization: Bearer em vez da query string, conforme a documentação oficial da Meta para /messages — exceto nas trocas de OAuth (trocarPorTokenLongo, renovarToken, trocarCodigoPorTokenCurto), que continuam com o token na query/corpo por serem a própria troca; códigos de erro 4 e 32 da Meta (limite de chamadas do app/da página) agora classificados como temporários, não só o status 429; timeout configurável nas chamadas à Graph API via AbortController; truncamento e validação de título de botão por code point Unicode, não por unidade UTF-16 (emoji não quebra mais); lib/env.ts ganha o guard server-only e valida que APP_URL/SUPABASE_URL são URLs de verdade com protocolo http/https; redirectUriDe fica correto por conta própria contra barra final; timestamp do webhook de comentário aceita epoch numérico além de ISO e sempre valida antes de usar, com fallback para agora se não conseguir; script de verificação do banco não muta mais a fila para confirmar que as funções existem, e limpa o registro de teste com try/finally.

---

## Ao final do Plano 1A

O motor está completo e verificado:

- Webhook validando assinatura e descartando reentrega
- Roteador decidindo com a cascata, coberto por 31 testes de lógica pura
- Fila com trava atômica, três regras de prazo distintas, tentativas classificadas e resgate de linha travada
- Cliente da API do Instagram com degradação graciosa
- OAuth completo com assinatura de webhooks
- Basic Auth protegendo o painel sem bloquear o worker
- Renovação de token com aviso de vencimento
- Agendamentos no pg_cron

**O que ainda não existe** e vem no Plano 1B: as telas do painel (visão geral, automações, eventos), o seletor visual de posts, o processamento de comentários antigos, as páginas públicas exigidas pela Meta, a publicação na Vercel e a condução passo a passo no painel da Meta.
