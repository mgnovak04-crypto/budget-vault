import { test, assert } from './harness.js';
import {
  createVaultKeys, unlockWithPassword, rewrapWithNewPassword, newRecoveryKey, verifyPassword, encryptData,
  decryptData, encodeRecoveryKey, decodeRecoveryKey, toBase64, fromBase64, randomBytes, passwordStrength,
  WrongSecretError, CryptoFormatError, DEFAULT_ITERATIONS,
} from '../app/js/crypto.js';

// Tests use a low iteration count for speed; one test checks the real default.
const FAST = { iterations: 10_000 };
const USER = '7f1c9c1e-2b44-4a8e-9a55-0c1d2e3f4a5b';
const OTHER_USER = '11111111-2222-4333-8444-555555555555';

function rowFrom(keys, ciphertext) {
  return { kdf: keys.kdf, wrapped_key: keys.wrappedKey, recovery_wrapped_key: keys.recoveryWrappedKey, ciphertext, version: 1 };
}

test('base64 round-trips binary data', () => {
  const bytes = randomBytes(1000);
  assert.deepEqual(Array.from(fromBase64(toBase64(bytes))), Array.from(bytes));
  assert.throws(() => fromBase64('not base64!'), CryptoFormatError);
});

test('recovery keys are 32 characters in 8 groups and decode leniently', () => {
  const bytes = randomBytes(20);
  const text = encodeRecoveryKey(bytes);
  assert.ok(/^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/.test(text), text);
  assert.deepEqual(Array.from(decodeRecoveryKey(text)), Array.from(bytes));
  const sloppy = ` ${text.toLowerCase().replace(/-/g, ' ')} `.replace(/1/g, 'l').replace(/0/g, 'o');
  assert.deepEqual(Array.from(decodeRecoveryKey(sloppy)), Array.from(bytes));
  assert.throws(() => decodeRecoveryKey('too-short'), WrongSecretError);
});

test('a new vault can be unlocked with the master password and decrypted', async () => {
  const keys = await createVaultKeys('correct horse battery staple', USER, FAST);
  assert.equal(keys.kdf.name, 'PBKDF2-SHA256');
  assert.equal(keys.kdf.iterations, 10_000);
  const data = { hello: 'world', amounts: [1, 2, 3], nested: { ok: true } };
  const ciphertext = await encryptData(keys.vaultKey, data, USER);
  assert.ok(!ciphertext.includes('world'));
  const row = rowFrom(keys, ciphertext);
  const key = await unlockWithPassword(row, 'correct horse battery staple', USER);
  assert.deepEqual(await decryptData(key, row.ciphertext, USER), data);
});

test('the vault key is not extractable from memory', async () => {
  const keys = await createVaultKeys('correct horse battery staple', USER, FAST);
  assert.equal(keys.vaultKey.extractable, false);
  await assert.rejects(() => globalThis.crypto.subtle.exportKey('raw', keys.vaultKey));
});

test('a wrong master password is rejected', async () => {
  const keys = await createVaultKeys('correct horse battery staple', USER, FAST);
  const row = rowFrom(keys, await encryptData(keys.vaultKey, {}, USER));
  await assert.rejects(() => unlockWithPassword(row, 'correct horse battery stapl', USER), WrongSecretError);
  await assert.rejects(() => verifyPassword(row, 'nope', USER), WrongSecretError);
});

test('ciphertext is bound to the account and tamper-evident', async () => {
  const keys = await createVaultKeys('correct horse battery staple', USER, FAST);
  const ciphertext = await encryptData(keys.vaultKey, { secret: 42 }, USER);
  await assert.rejects(() => decryptData(keys.vaultKey, ciphertext, OTHER_USER), CryptoFormatError);
  const bytes = fromBase64(ciphertext);
  bytes[bytes.length - 5] ^= 1;
  await assert.rejects(() => decryptData(keys.vaultKey, toBase64(bytes), USER), CryptoFormatError);
  // The wrapped key is bound to the account too.
  await assert.rejects(() => unlockWithPassword(rowFrom(keys, ciphertext), 'correct horse battery staple', OTHER_USER), WrongSecretError);
});

test('every save uses a fresh IV', async () => {
  const keys = await createVaultKeys('correct horse battery staple', USER, FAST);
  const a = await encryptData(keys.vaultKey, { same: true }, USER);
  const b = await encryptData(keys.vaultKey, { same: true }, USER);
  assert.ok(a !== b);
});

test('changing the master password keeps data readable and the recovery key valid', async () => {
  const keys = await createVaultKeys('first password here', USER, FAST);
  const ciphertext = await encryptData(keys.vaultKey, { n: 1 }, USER);
  const row = rowFrom(keys, ciphertext);
  const changed = await rewrapWithNewPassword(row, USER, { currentPassword: 'first password here' }, 'second password here', FAST);
  const updated = { ...row, kdf: changed.kdf, wrapped_key: changed.wrappedKey };
  assert.ok(changed.kdf.salt !== row.kdf.salt, 'a new salt is used');
  const key = await unlockWithPassword(updated, 'second password here', USER);
  assert.deepEqual(await decryptData(key, ciphertext, USER), { n: 1 });
  await assert.rejects(() => unlockWithPassword(updated, 'first password here', USER), WrongSecretError);
  await assert.rejects(() => rewrapWithNewPassword(row, USER, { currentPassword: 'wrong' }, 'x', FAST), WrongSecretError);
  // Recovery still works after the password change.
  const recovered = await rewrapWithNewPassword(updated, USER, { recoveryKey: keys.recoveryKey }, 'third password here', FAST);
  assert.deepEqual(await decryptData(recovered.vaultKey, ciphertext, USER), { n: 1 });
});

test('a forgotten password can be reset with the recovery key only', async () => {
  const keys = await createVaultKeys('forgotten password', USER, FAST);
  const ciphertext = await encryptData(keys.vaultKey, { kept: 'yes' }, USER);
  const row = rowFrom(keys, ciphertext);
  await assert.rejects(() => rewrapWithNewPassword(row, USER, { recoveryKey: encodeRecoveryKey(randomBytes(20)) }, 'x', FAST), WrongSecretError);
  const reset = await rewrapWithNewPassword(row, USER, { recoveryKey: keys.recoveryKey.toLowerCase() }, 'brand new password', FAST);
  const key = await unlockWithPassword({ ...row, kdf: reset.kdf, wrapped_key: reset.wrappedKey }, 'brand new password', USER);
  assert.deepEqual(await decryptData(key, ciphertext, USER), { kept: 'yes' });
});

test('replacing the recovery key invalidates the old one', async () => {
  const keys = await createVaultKeys('my master password', USER, FAST);
  const ciphertext = await encryptData(keys.vaultKey, { v: 2 }, USER);
  const row = rowFrom(keys, ciphertext);
  const fresh = await newRecoveryKey(row, USER, 'my master password');
  const updated = { ...row, recovery_wrapped_key: fresh.recoveryWrappedKey };
  await assert.rejects(() => rewrapWithNewPassword(updated, USER, { recoveryKey: keys.recoveryKey }, 'x', FAST), WrongSecretError);
  const ok = await rewrapWithNewPassword(updated, USER, { recoveryKey: fresh.recoveryKey }, 'another password', FAST);
  assert.deepEqual(await decryptData(ok.vaultKey, ciphertext, USER), { v: 2 });
  await assert.rejects(() => newRecoveryKey(row, USER, 'wrong password'), WrongSecretError);
});

test('real key settings use 600,000 PBKDF2 iterations', async () => {
  assert.equal(DEFAULT_ITERATIONS, 600_000);
  const keys = await createVaultKeys('correct horse battery staple', USER);
  assert.equal(keys.kdf.iterations, 600_000);
  assert.equal(fromBase64(keys.kdf.salt).length, 16);
  const row = rowFrom(keys, await encryptData(keys.vaultKey, { real: true }, USER));
  const key = await unlockWithPassword(row, 'correct horse battery staple', USER);
  assert.deepEqual(await decryptData(key, row.ciphertext, USER), { real: true });
});

test('weak or tampered key settings are refused', async () => {
  const keys = await createVaultKeys('correct horse battery staple', USER, FAST);
  const row = rowFrom(keys, 'AA==');
  await assert.rejects(() => unlockWithPassword({ ...row, kdf: { ...row.kdf, iterations: 1 } }, 'correct horse battery staple', USER), CryptoFormatError);
  await assert.rejects(() => unlockWithPassword({ ...row, kdf: { ...row.kdf, name: 'MD5' } }, 'correct horse battery staple', USER), CryptoFormatError);
});

test('password strength rules', () => {
  assert.ok(!passwordStrength('password123').acceptable);
  assert.ok(!passwordStrength('Abc!1').acceptable);
  assert.ok(!passwordStrength('aaaaaaaaaaaaaaaa').acceptable);
  assert.ok(passwordStrength('mvtkpqhrsdwy').acceptable);
  assert.ok(passwordStrength('correct horse battery staple').acceptable);
  assert.ok(passwordStrength('correct horse battery staple').score >= 3);
});
