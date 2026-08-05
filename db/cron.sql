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
