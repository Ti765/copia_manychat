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

-- Endurece a TRAVA 2: o roteador sempre preenche automation_id e
-- contact_ig_id para private_reply (vem de comentário, que sempre tem
-- from.id, e a automação sempre tem id), mas o schema não obrigava isso —
-- sem a invariante, um NULL em qualquer um dos dois faz o índice único
-- acima não colidir (Postgres nunca considera dois NULL iguais).
alter table queue drop constraint if exists queue_private_reply_precisa_automacao_e_contato;
alter table queue add constraint queue_private_reply_precisa_automacao_e_contato
  check (kind <> 'private_reply' or (automation_id is not null and contact_ig_id is not null));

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
  status         text not null default 'recebido'
                   check (status in ('recebido', 'processado')),
  raw            jsonb not null,
  created_at     timestamptz not null default now()
);

-- Migration idempotente para bancos onde a tabela já existia sem a coluna.
alter table events add column if not exists status text not null default 'recebido';
alter table events drop constraint if exists events_status_check;
alter table events add constraint events_status_check check (status in ('recebido', 'processado'));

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
set search_path = public, pg_temp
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

-- Resgate de linha travada: execução cortada pela Vercel depois de travar
-- a linha e antes de confirmar o envio deixaria a mensagem com dono
-- fantasma. Depois de 5 minutos, volta para a fila.
create or replace function reclaim_stale_queue()
returns integer
language sql
set search_path = public, pg_temp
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

-- Existe só para scripts/verificar-banco.mjs poder confirmar que as
-- funções da fila existem sem CHAMÁ-LAS de verdade — claim_queue_batch e
-- reclaim_stale_queue mutam linhas reais da fila, e um script de
-- verificação não deveria arriscar interferir com uma drenagem em
-- andamento.
create or replace function verificar_funcao_existe(p_nome text)
returns boolean
language sql
set search_path = public, pg_temp
as $$
  select exists (select 1 from pg_proc where proname = p_nome);
$$;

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
set search_path = public, pg_temp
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
set search_path = public, pg_temp
as $$
  update config set drain_locked_at = null where id = true;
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
