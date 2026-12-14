// Runs the test suite in a browser: start dev/server.rb, then open /tests/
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
import './vault.test.js';

const list = document.getElementById('results');
const summary = document.getElementById('summary');

const result = await run(({ name, ok, error, ms }) => {
  const item = document.createElement('li');
  item.className = 'list-item';
  item.dataset.status = ok ? 'pass' : 'fail';
  const mark = document.createElement('strong');
  mark.className = ok ? 'pos' : 'neg';
  mark.textContent = ok ? '✓' : '✗';
  const text = document.createElement('span');
  text.className = 'grow';
  text.textContent = `${name} (${ms} ms)${ok ? '' : ` — ${error?.message || error}`}`;
  item.append(mark, text);
  list.append(item);
});
summary.textContent = `${result.passed} passed, ${result.failed} failed, ${result.total} total`;
summary.className = result.failed ? 'neg strong' : 'pos strong';
document.body.dataset.done = result.failed ? 'fail' : 'pass';
