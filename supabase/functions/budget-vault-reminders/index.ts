// Supabase Edge Function entry point; the logic is in reminders.js (see there).
import { handle } from './reminders.js';

const env: Record<string, string> = {};
for (const name of ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_SECRET_KEYS', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'BUDGET_VAULT_SITE']) {
  env[name] = Deno.env.get(name) || '';
}
Deno.serve((req: Request) => handle(req, env));
