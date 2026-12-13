// Writes app/config.js and fills in the Content-Security-Policy from two
// environment variables (set as GitHub repository variables, see docs/SETUP.md):
//   SUPABASE_URL              e.g. https://abcdefghijklmnop.supabase.co
//   SUPABASE_PUBLISHABLE_KEY  the publishable (or legacy "anon") key - never the secret key
// If they are missing the app still deploys and shows a "not connected yet" page.

import { readFile, writeFile } from 'node:fs/promises';

let url = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
let key = (process.env.SUPABASE_PUBLISHABLE_KEY || '').trim();

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

if (url && !/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/i.test(url)) {
  fail('SUPABASE_URL must look like https://your-project.supabase.co (no path).');
}
if (key) {
  if (!/^[A-Za-z0-9._-]+$/.test(key)) fail('SUPABASE_PUBLISHABLE_KEY contains unexpected characters.');
  if (key.startsWith('sb_secret_')) fail('That is a SECRET key. Use the publishable key - secret keys must never be put in a website.');
  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      if (payload.role === 'service_role') fail('That is the service_role key. Use the anon/publishable key instead.');
    } catch {
      // Not a JWT - fine.
    }
  }
}
if (Boolean(url) !== Boolean(key)) {
  // Half-configured: deploy the setup page rather than failing the whole run.
  console.log(`::warning::Only ${url ? 'SUPABASE_URL' : 'SUPABASE_PUBLISHABLE_KEY'} is set. Add the other repository variable, then run this workflow again.`);
  url = '';
  key = '';
}

await writeFile(new URL('../app/config.js', import.meta.url), `// Generated at deploy time by scripts/configure.mjs.
export default Object.freeze(${JSON.stringify({ supabaseUrl: url, supabasePublishableKey: key }, null, 2)});
`);

const indexUrl = new URL('../app/index.html', import.meta.url);
const html = await readFile(indexUrl, 'utf8');
if (!html.includes('__SUPABASE_ORIGIN__')) fail('The CSP placeholder is missing from app/index.html.');
await writeFile(indexUrl, html.replaceAll('__SUPABASE_ORIGIN__', url));

console.log(url ? `Configured for ${url}` : 'No Supabase settings yet - the site will show its setup page.');
