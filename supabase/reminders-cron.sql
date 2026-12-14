-- Budget Vault - send due reminders every 5 minutes (run after deploying the
-- budget-vault-reminders Edge Function). Replace YOUR-PROJECT with your project's
-- reference, the part before .supabase.co in SUPABASE_URL. Safe to run again.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

select cron.unschedule(jobid) from cron.job where jobname = 'budget-vault-reminders';
select cron.schedule(
  'budget-vault-reminders',
  '*/5 * * * *',
  $$ select net.http_post(
       url := 'https://YOUR-PROJECT.supabase.co/functions/v1/budget-vault-reminders',
       headers := '{"Content-Type": "application/json"}'::jsonb,
       body := '{"action": "send"}'::jsonb
     ) $$
);
