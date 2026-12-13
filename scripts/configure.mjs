// Writes app/config.js and fills in the Content-Security-Policy from two
// environment variables (set as GitHub repository variables, see docs/SETUP.md):
//   SUPABASE_URL              e.g. https://abcdefghijklmnop.supabase.co
//   SUPABASE_PUBLISHABLE_KEY  the publishable (or legacy "anon") key - never the secret key
// If they are missing the app still deploys and shows a "not connected yet" page.
// It also gives the scripts and stylesheet versioned URLs (see below).

import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';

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

// GitHub Pages lets browsers reuse files for up to 10 minutes. Without versioned
// URLs a page loaded just after a deploy can mix old and new files, or keep running
// an old copy (an emailed sign-in link once opened the old "not connected" page
// this way). The version is a hash of the deployed files, so it changes exactly
// when something does, including the settings written above.
const appRoot = new URL('../app/', import.meta.url);
const hash = createHash('sha256');
for (const name of (await readdir(appRoot, { recursive: true })).sort()) {
  if (name === 'index.html') continue;
  let content;
  try {
    content = await readFile(new URL(name, appRoot));
  } catch {
    continue; // a directory
  }
  hash.update(`${name}\0`).update(content).update('\0');
}
const version = hash.digest('hex').slice(0, 12);

// Every relative import gets ?v=..., so a new page never loads a cached module.
const jsRoot = new URL('js/', appRoot);
const relativeImport = /(\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.\.?\/[^'"?]+?\.js)\2/g;
const anyRelativeImport = /(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.\.?\/[^'"]*)\1/g;
for (const name of await readdir(jsRoot, { recursive: true })) {
  if (!name.endsWith('.js')) continue;
  const fileUrl = new URL(name, jsRoot);
  const source = await readFile(fileUrl, 'utf8');
  const versioned = source.replace(relativeImport, `$1$2$3?v=${version}$2`);
  for (const [, , specifier] of versioned.matchAll(anyRelativeImport)) {
    if (!specifier.endsWith(`.js?v=${version}`)) fail(`app/js/${name}: could not version the import "${specifier}".`);
  }
  await writeFile(fileUrl, versioned);
}

const indexUrl = new URL('index.html', appRoot);
let html = await readFile(indexUrl, 'utf8');
if (!html.includes('__SUPABASE_ORIGIN__')) fail('The CSP placeholder is missing from app/index.html.');
html = html.replaceAll('__SUPABASE_ORIGIN__', url);
for (const asset of ['src="js/main.js"', 'href="css/styles.css"']) {
  if (!html.includes(asset)) fail(`app/index.html no longer contains ${asset}.`);
  html = html.replace(asset, asset.replace(/"$/, `?v=${version}"`));
}
await writeFile(indexUrl, html);

console.log(url ? `Configured for ${url}` : 'No Supabase settings yet - the site will show its setup page.');
console.log(`Asset version ${version}`);
