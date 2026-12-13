// A tiny test harness that runs unchanged in the browser (tests/index.html) and
// in Node (tests/run-node.mjs, used by GitHub Actions).

const registry = [];

export function test(name, fn) {
  registry.push({ name, fn });
}

function show(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
}

export const assert = {
  ok(value, message = 'expected a truthy value') {
    if (!value) throw new Error(message);
  },
  equal(actual, expected, message = '') {
    if (!Object.is(actual, expected)) throw new Error(`${message ? `${message}: ` : ''}expected ${show(expected)}, got ${show(actual)}`);
  },
  deepEqual(actual, expected, message = '') {
    if (!deepEqual(actual, expected)) throw new Error(`${message ? `${message}: ` : ''}expected ${show(expected)}, got ${show(actual)}`);
  },
  throws(fn, ErrorType, message = 'expected an error') {
    try {
      fn();
    } catch (err) {
      if (ErrorType && !(err instanceof ErrorType)) throw new Error(`expected ${ErrorType.name}, got ${err?.name}: ${err?.message}`);
      return;
    }
    throw new Error(message);
  },
  async rejects(fn, ErrorType, message = 'expected a rejection') {
    try {
      await fn();
    } catch (err) {
      if (ErrorType && !(err instanceof ErrorType)) throw new Error(`expected ${ErrorType.name}, got ${err?.name}: ${err?.message}`);
      return;
    }
    throw new Error(message);
  },
};

export async function run(onResult = () => {}) {
  let passed = 0;
  let failed = 0;
  for (const t of registry) {
    const started = Date.now();
    try {
      await t.fn();
      passed += 1;
      onResult({ name: t.name, ok: true, ms: Date.now() - started });
    } catch (error) {
      failed += 1;
      onResult({ name: t.name, ok: false, error, ms: Date.now() - started });
    }
  }
  return { passed, failed, total: registry.length };
}
