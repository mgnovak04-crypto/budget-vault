// End-to-end encryption for the vault. Everything here runs in the browser with the
// built-in Web Crypto API; no key or password ever leaves this device.
//
// Key hierarchy
//   master password --PBKDF2-SHA256 (600k iterations, random salt)--> master key
//   master key  --HKDF-SHA256--> password key-encryption key (AES-256-GCM)
//   recovery key (160 random bits) --HKDF-SHA256--> recovery key-encryption key
//   vault key: 256 random bits, stored only "wrapped" (encrypted) by each KEK
//   vault data: JSON encrypted with the vault key (AES-256-GCM, fresh 96-bit IV)
//
// Every ciphertext is bound to the user's account id through AES-GCM additional
// authenticated data, so a blob can't be swapped between accounts or purposes.

const subtle = globalThis.crypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder();

export const DEFAULT_ITERATIONS = 600_000;
export const MIN_ITERATIONS = 10_000;
const ENVELOPE_VERSION = 1;
const KDF_NAME = 'PBKDF2-SHA256';

export class WrongSecretError extends Error {
  constructor(kind = 'password') {
    super(kind === 'recovery'
      ? "That recovery key doesn't match this account."
      : 'Incorrect master password.');
    this.name = 'WrongSecretError';
    this.kind = kind;
  }
}

export class CryptoFormatError extends Error {
  constructor(message = 'The encrypted data is damaged or in an unknown format.') {
    super(message);
    this.name = 'CryptoFormatError';
  }
}

// ---------- Encoding helpers ----------

export function randomBytes(length) {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function fromBase64(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
    throw new CryptoFormatError();
  }
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const aad = {
  passwordKey: (userId) => `budget-vault/v1/key/password/${userId}`,
  recoveryKey: (userId) => `budget-vault/v1/key/recovery/${userId}`,
  data: (userId) => `budget-vault/v1/data/${userId}`,
};

// ---------- Primitives ----------

async function seal(key, plaintext, additionalData) {
  const iv = randomBytes(12);
  const ciphertext = new Uint8Array(await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: te.encode(additionalData), tagLength: 128 },
    key,
    plaintext,
  ));
  const out = new Uint8Array(1 + iv.length + ciphertext.length);
  out[0] = ENVELOPE_VERSION;
  out.set(iv, 1);
  out.set(ciphertext, 1 + iv.length);
  return toBase64(out);
}

async function open(key, envelope, additionalData) {
  const bytes = fromBase64(envelope);
  if (bytes.length < 1 + 12 + 16 || bytes[0] !== ENVELOPE_VERSION) throw new CryptoFormatError();
  const iv = bytes.subarray(1, 13);
  const ciphertext = bytes.subarray(13);
  try {
    return new Uint8Array(await subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: te.encode(additionalData), tagLength: 128 },
      key,
      ciphertext,
    ));
  } catch {
    return null; // wrong key, tampered data, or wrong account binding
  }
}

async function hkdfAesKey(keyMaterial, info) {
  const base = await subtle.importKey('raw', keyMaterial, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: te.encode(info) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

function validateKdf(kdf) {
  if (!kdf || kdf.name !== KDF_NAME || !Number.isInteger(kdf.iterations)
    || kdf.iterations < MIN_ITERATIONS || kdf.iterations > 10_000_000 || typeof kdf.salt !== 'string') {
    throw new CryptoFormatError('Unsupported key settings on this account.');
  }
  const salt = fromBase64(kdf.salt);
  if (salt.length < 16) throw new CryptoFormatError('Unsupported key settings on this account.');
  return salt;
}

async function passwordKek(password, kdf) {
  const salt = validateKdf(kdf);
  const base = await subtle.importKey('raw', te.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const masterKey = new Uint8Array(await subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: kdf.iterations },
    base,
    256,
  ));
  try {
    return await hkdfAesKey(masterKey, 'budget-vault/v1/kek/password');
  } finally {
    masterKey.fill(0);
  }
}

function recoveryKek(recoveryBytes) {
  return hkdfAesKey(recoveryBytes, 'budget-vault/v1/kek/recovery');
}

function importVaultKey(raw) {
  return subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

function newKdf(iterations) {
  return { name: KDF_NAME, iterations, salt: toBase64(randomBytes(16)) };
}

// ---------- Recovery key text format (Crockford base32, 8 groups of 4) ----------

const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function encodeRecoveryKey(bytes) {
  let out = '';
  let value = 0;
  let bits = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32[(value >> bits) & 31];
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out.match(/.{1,4}/g).join('-');
}

export function decodeRecoveryKey(text) {
  const clean = String(text || '')
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
  if (!/^[0-9A-HJKMNP-TV-Z]{32}$/.test(clean)) {
    throw new WrongSecretError('recovery');
  }
  const out = [];
  let value = 0;
  let bits = 0;
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
    }
    value &= (1 << bits) - 1;
  }
  return new Uint8Array(out);
}

// ---------- Public API ----------

/**
 * Creates a brand-new vault key protected by the master password and by a newly
 * generated recovery key. Returns the values to store on the server plus the
 * unlocked vault key (kept in memory only) and the recovery key text (shown once).
 */
export async function createVaultKeys(password, userId, { iterations = DEFAULT_ITERATIONS } = {}) {
  const kdf = newKdf(iterations);
  const raw = randomBytes(32);
  const recovery = randomBytes(20);
  try {
    const [kek, rkek] = await Promise.all([passwordKek(password, kdf), recoveryKek(recovery)]);
    const [wrappedKey, recoveryWrappedKey, vaultKey] = await Promise.all([
      seal(kek, raw, aad.passwordKey(userId)),
      seal(rkek, raw, aad.recoveryKey(userId)),
      importVaultKey(raw),
    ]);
    return { kdf, wrappedKey, recoveryWrappedKey, recoveryKey: encodeRecoveryKey(recovery), vaultKey };
  } finally {
    raw.fill(0);
    recovery.fill(0);
  }
}

async function rawKeyFromPassword(row, password, userId) {
  const kek = await passwordKek(password, row.kdf);
  const raw = await open(kek, row.wrapped_key, aad.passwordKey(userId));
  if (!raw) throw new WrongSecretError('password');
  return raw;
}

async function rawKeyFromRecovery(row, recoveryText, userId) {
  const recovery = decodeRecoveryKey(recoveryText);
  try {
    const rkek = await recoveryKek(recovery);
    const raw = await open(rkek, row.recovery_wrapped_key, aad.recoveryKey(userId));
    if (!raw) throw new WrongSecretError('recovery');
    return raw;
  } finally {
    recovery.fill(0);
  }
}

/** Unlocks the vault key with the master password (throws WrongSecretError). */
export async function unlockWithPassword(row, password, userId) {
  const raw = await rawKeyFromPassword(row, password, userId);
  try {
    return await importVaultKey(raw);
  } finally {
    raw.fill(0);
  }
}

/** Checks a password without keeping anything. */
export async function verifyPassword(row, password, userId) {
  const raw = await rawKeyFromPassword(row, password, userId);
  raw.fill(0);
  return true;
}

/**
 * Re-protects the same vault key with a new master password, after proving
 * knowledge of either the current password or the recovery key.
 * Returns { kdf, wrappedKey, vaultKey }.
 */
export async function rewrapWithNewPassword(row, userId, { currentPassword, recoveryKey }, newPassword,
  { iterations = DEFAULT_ITERATIONS } = {}) {
  const raw = recoveryKey !== undefined
    ? await rawKeyFromRecovery(row, recoveryKey, userId)
    : await rawKeyFromPassword(row, currentPassword, userId);
  try {
    const kdf = newKdf(iterations);
    const kek = await passwordKek(newPassword, kdf);
    const [wrappedKey, vaultKey] = await Promise.all([
      seal(kek, raw, aad.passwordKey(userId)),
      importVaultKey(raw),
    ]);
    return { kdf, wrappedKey, vaultKey };
  } finally {
    raw.fill(0);
  }
}

/** Replaces the recovery key (requires the master password). */
export async function newRecoveryKey(row, userId, password) {
  const raw = await rawKeyFromPassword(row, password, userId);
  const recovery = randomBytes(20);
  try {
    const rkek = await recoveryKek(recovery);
    const recoveryWrappedKey = await seal(rkek, raw, aad.recoveryKey(userId));
    return { recoveryWrappedKey, recoveryKey: encodeRecoveryKey(recovery) };
  } finally {
    raw.fill(0);
    recovery.fill(0);
  }
}

export async function encryptData(vaultKey, data, userId) {
  return seal(vaultKey, te.encode(JSON.stringify(data)), aad.data(userId));
}

export async function decryptData(vaultKey, ciphertext, userId) {
  const plaintext = await open(vaultKey, ciphertext, aad.data(userId));
  if (!plaintext) throw new CryptoFormatError("Your data couldn't be decrypted. It may have been damaged.");
  return JSON.parse(td.decode(plaintext));
}

// ---------- Password strength ----------

const COMMON = [
  'password', 'passw0rd', '123456', '12345678', 'qwerty', 'letmein', 'welcome', 'iloveyou',
  'admin', 'monkey', 'dragon', 'football', 'baseball', 'abc123', '111111', 'sunshine',
  'princess', 'master', 'shadow', 'superman', 'trustno1', 'budget', 'money', 'vault',
];

export function passwordStrength(password) {
  const pw = String(password || '');
  const tips = [];
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/\d/.test(pw)) pool += 10;
  if (/[^A-Za-z0-9]/.test(pw)) pool += 33;
  let bits = pw.length * Math.log2(Math.max(pool, 1));
  const lower = pw.toLowerCase();
  if (pw.length < 12) tips.push('Use at least 12 characters.');
  if (COMMON.some((word) => lower.includes(word))) {
    bits -= 24;
    tips.push('Avoid common words like "password".');
  }
  if (/(.)\1{2,}/.test(pw)) {
    bits -= 12;
    tips.push('Avoid repeating the same character.');
  }
  if (/(0123|1234|2345|3456|4567|5678|6789|abcd|bcde|qwer|asdf|zxcv)/i.test(pw)) {
    bits -= 12;
    tips.push('Avoid sequences like "1234" or "qwer".');
  }
  if (pw.length && new Set(pw).size < pw.length / 3) bits -= 10;
  bits = Math.max(0, Math.round(bits));
  const score = bits < 40 ? 0 : bits < 55 ? 1 : bits < 70 ? 2 : bits < 90 ? 3 : 4;
  if (score < 3 && pw.length >= 12) tips.push('A few random words make a strong, memorable password.');
  return {
    score,
    bits,
    label: ['Very weak', 'Weak', 'Okay', 'Strong', 'Very strong'][score],
    tips,
    acceptable: pw.length >= 12 && score >= 2,
  };
}
