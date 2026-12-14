// Runs the test suite in Node (used by GitHub Actions): node tests/run-node.mjs
import { run } from './harness.js';
import './store.test.js';
import './finance.test.js';
import './csv.test.js';
import './bankimport.test.js';
import './calendar.test.js';
import './crypto.test.js';
import './supabase.test.js';
import './merge.test.js';
import './device.test.js';
import './reminders.test.js';
import './webpush.test.js';
import './vault.test.js';

const result = await run(({ name, ok, error, ms }) => {
  console.log(`${ok ? '✓' : '✗'} ${name} (${ms} ms)`);
  if (!ok) console.log(`    ${error?.stack || error}`);
});
console.log(`\n${result.passed} passed, ${result.failed} failed, ${result.total} total`);
process.exit(result.failed ? 1 : 0);
