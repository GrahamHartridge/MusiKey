import * as fs from 'fs';
import * as path from 'path';
import * as nodeCrypto from 'crypto';
import { app } from 'electron';

const SECRET_BYTES = 32;
let deviceSecret: Buffer | null = null;

function getStorePath(): string {
  return path.join(app.getPath('userData'), 'credentials.enc');
}

function getSecretPath(): string {
  return path.join(app.getPath('userData'), 'device-secret');
}

function isMissing(err: any): boolean {
  return err?.code === 'ENOENT';
}

/**
 * Random secret created once per installation. Keys are tied to this file rather than to
 * hardware or OS details, which change with kernel updates and new network adapters.
 */
function getDeviceSecret(): Buffer {
  if (deviceSecret) return deviceSecret;
  let secret: Buffer;
  try {
    secret = fs.readFileSync(getSecretPath());
  } catch (err) {
    // Only a missing file may be created. Replacing one we failed to read would lose every key.
    if (!isMissing(err)) throw err;
    secret = nodeCrypto.randomBytes(SECRET_BYTES);
    fs.mkdirSync(path.dirname(getSecretPath()), { recursive: true });
    fs.writeFileSync(getSecretPath(), secret, { mode: 0o600, flag: 'wx', flush: true });
  }
  if (secret.length !== SECRET_BYTES) throw new Error('Device secret is damaged');
  deviceSecret = secret;
  return secret;
}

/** Separate 32-byte key for each purpose, all derived from the device secret. */
export function deriveDeviceKey(purpose: 'store' | 'passphrase-pepper' | 'device-id'): Buffer {
  return nodeCrypto.createHmac('sha256', getDeviceSecret()).update(`musikey:${purpose}`).digest();
}

/** Marks quick copies with the computer they open on. Reveals nothing about the secret. */
export function getDeviceId(): string {
  return deriveDeviceKey('device-id').toString('hex').slice(0, 32);
}

function getMachineKey(): Buffer {
  return deriveDeviceKey('store');
}

function encryptStore(plaintext: string): Buffer {
  const key = getMachineKey();
  const iv = nodeCrypto.randomBytes(12);
  const cipher = nodeCrypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  // Format: [iv 12 bytes][tag 16 bytes][ciphertext]
  return Buffer.concat([iv, tag, encrypted]);
}

function decryptStore(data: Buffer): string {
  const key = getMachineKey();
  const iv = data.subarray(0, 12);
  const tag = data.subarray(12, 28);
  const ciphertext = data.subarray(28);
  const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

// Constant-time string comparison (prevents timing side-channel)
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return nodeCrypto.timingSafeEqual(bufA, bufB);
}

// HMAC for tamper-resistant lockout fields
function computeHmac(credential: any): string {
  const key = getMachineKey();
  const data = `${credential.userId}:${credential.failedAttempts}:${credential.locked}:${credential.authAttempts}:${credential.version || 0}`;
  return nodeCrypto.createHmac('sha256', key).update(data).digest('hex');
}

interface CredentialStore {
  version: number;
  credentials: Record<string, any>;
  /** Peppers for locks made on another computer, by salt. New locks always use this computer's. */
  saltPeppers?: Record<string, string>;
}

export interface PortableKeys {
  credentials: any[];
  peppers: Record<string, string>;
}

function readStore(): CredentialStore {
  let raw: Buffer;
  try {
    raw = fs.readFileSync(getStorePath());
  } catch (err) {
    if (!isMissing(err)) throw err;
    return readLegacyStore();
  }

  const key = getMachineKey(); // fails here, before the file is touched, if the secret is unusable
  key.fill(0);
  try {
    return JSON.parse(decryptStore(raw));
  } catch {
    // Keep a file we can't open, so saving a new key never overwrites it
    const kept = `${getStorePath()}.unreadable-${Date.now()}`;
    fs.renameSync(getStorePath(), kept);
    console.warn(`Saved keys could not be opened. The file was kept at ${kept}`);
    return { version: 3, credentials: {} };
  }
}

// Legacy unencrypted store
function readLegacyStore(): CredentialStore {
  try {
    const legacyPath = path.join(app.getPath('userData'), 'credentials.json');
    const store = JSON.parse(fs.readFileSync(legacyPath, 'utf-8'));
    writeStore(store);
    fs.unlinkSync(legacyPath);
    return store;
  } catch {
    return { version: 3, credentials: {} };
  }
}

function writeStore(store: CredentialStore): void {
  fs.mkdirSync(path.dirname(getStorePath()), { recursive: true });
  store.version = 3;
  // Write a complete copy first, so a crash part-way can't damage the saved keys
  const temporary = `${getStorePath()}.tmp`;
  fs.writeFileSync(temporary, encryptStore(JSON.stringify(store)), { mode: 0o600, flush: true });
  fs.renameSync(temporary, getStorePath());
}

// Secure wipe: overwrite credential data with random bytes before deleting
function secureWipeCredential(store: CredentialStore, userId: string): void {
  const cred = store.credentials[userId];
  if (cred && cred.scrambledSong) {
    const randomData = nodeCrypto.randomBytes(256).toString('base64');
    cred.scrambledSong.scrambledData = randomData;
    cred.scrambledSong.salt = randomData.substring(0, 24);
    cred.scrambledSong.iv = randomData.substring(0, 16);
    cred.scrambledSong.authTag = randomData.substring(0, 24);
    cred.scrambledSong.verificationHash = randomData.substring(0, 44);
    cred.userId = 'DESTROYED';
    cred.integrityHash = 'DESTROYED';
  }
  delete store.credentials[userId];
}

export function getCredential(userId: string): any | null {
  const store = readStore();
  const cred = store.credentials[userId] || null;
  if (!cred) return null;

  // Verify HMAC — if tampered, force lock
  if (cred._hmac) {
    const expected = computeHmac(cred);
    if (!constantTimeEqual(cred._hmac, expected)) {
      cred.locked = true;
      cred.failedAttempts = 999;
      cred._hmac = computeHmac(cred);
      store.credentials[userId] = cred;
      writeStore(store);
    }
  }

  return cred;
}

export function saveCredential(credential: any): void {
  if (typeof credential.userId !== 'string' || credential.userId.length === 0 || credential.userId.length > 256) {
    throw new Error('Invalid credential userId');
  }
  const store = readStore();

  // Self-destruct: only allow if the credential already existed in the store with a locked state
  // This prevents a compromised renderer from injecting _selfDestruct to wipe arbitrary credentials
  if (credential.failedAttempts >= 5 && credential.locked && credential._selfDestruct) {
    const existing = store.credentials[credential.userId];
    if (existing && existing.locked && existing.failedAttempts >= 5) {
      secureWipeCredential(store, credential.userId);
      writeStore(store);
      return;
    }
    // Reject self-destruct if existing credential isn't actually locked
    delete credential._selfDestruct;
  }

  // Sanitize security-critical fields: clamp failedAttempts to prevent injection
  if (typeof credential.failedAttempts !== 'number' || credential.failedAttempts < 0) {
    credential.failedAttempts = 0;
  }
  credential.failedAttempts = Math.min(credential.failedAttempts, 10);

  credential._hmac = computeHmac(credential);
  store.credentials[credential.userId] = credential;
  writeStore(store);
}

export function listUsers(): string[] {
  const store = readStore();
  return Object.keys(store.credentials);
}

export function deleteCredential(userId: string): void {
  const store = readStore();
  secureWipeCredential(store, userId);
  writeStore(store);
}

export function listCredentialsByRpId(rpId: string): any[] {
  const store = readStore();
  return Object.values(store.credentials)
    .filter((cred: any) => cred.webauthn?.rpId === rpId);
}

export function exportCredential(userId: string): string | null {
  const cred = getCredential(userId);
  if (!cred) return null;
  const exportCred = { ...cred };
  delete exportCred._hmac;
  delete exportCred._selfDestruct;
  exportCred.madeOn = getDeviceId();
  return JSON.stringify(exportCred, null, 2);
}

export function importCredential(jsonString: string): boolean {
  try {
    // Reject oversized imports (max 1MB — a credential should never be this large)
    if (jsonString.length > 1024 * 1024) return false;

    const cred = JSON.parse(jsonString);
    // Schema validation: require essential fields and correct types
    if (typeof cred.userId !== 'string' || cred.userId.length === 0 || cred.userId.length > 256) return false;
    if (!cred.scrambledSong || typeof cred.scrambledSong !== 'object') return false;
    if (typeof cred.scrambledSong.scrambledData !== 'string') return false;
    if (typeof cred.scrambledSong.salt !== 'string') return false;
    if (typeof cred.scrambledSong.iv !== 'string') return false;
    if (typeof cred.scrambledSong.authTag !== 'string') return false;
    // Size limits on encrypted blob fields (base64 of reasonable crypto payloads)
    if (cred.scrambledSong.scrambledData.length > 65536) return false;
    if (cred.scrambledSong.salt.length > 256) return false;
    if (cred.scrambledSong.iv.length > 256) return false;
    if (cred.scrambledSong.authTag.length > 256) return false;
    // Strip dangerous internal fields
    cred.failedAttempts = 0;
    cred.locked = false;
    delete cred._selfDestruct;
    delete cred._hmac;
    delete cred.madeOn;
    saveCredential(cred);
    return true;
  } catch {
    return false;
  }
}

// --- Moving keys between computers ---

/** Every salt in a credential that was used with the passphrase pepper. */
function saltsOf(credential: any): string[] {
  const services = Array.isArray(credential.services) ? credential.services : [];
  return [
    credential.scrambledSong?.salt,
    credential.webauthn?.privateKeySalt,
    ...services.map((service: any) => service?.privateKeySalt),
  ].filter(salt => typeof salt === 'string');
}

/** The pepper a lock was made with: another computer's if it was restored from there, else our own. */
export function pepperForSalt(salt: string): Buffer {
  const foreign = readStore().saltPeppers;
  if (foreign && Object.hasOwn(foreign, salt)) return Buffer.from(foreign[salt], 'base64');
  return deriveDeviceKey('passphrase-pepper');
}

export function exportPortable(): PortableKeys {
  const credentials = listUsers().map(name => JSON.parse(exportCredential(name)!));
  const peppers: Record<string, string> = {};
  for (const salt of credentials.flatMap(saltsOf)) peppers[salt] = pepperForSalt(salt).toString('base64');
  return { credentials, peppers };
}

export function importPortable({ credentials, peppers }: PortableKeys): number {
  const own = deriveDeviceKey('passphrase-pepper').toString('base64');
  let restored = 0;
  for (const credential of credentials) {
    if (!importCredential(JSON.stringify(credential))) continue;
    restored++;
    // Kept even if the key is deleted later, so a quick copy made here can still be opened here
    const store = readStore();
    const foreign = store.saltPeppers ?? {};
    for (const salt of saltsOf(credential)) {
      const pepper = Object.hasOwn(peppers, salt) ? peppers[salt] : undefined;
      if (typeof pepper !== 'string' || Buffer.from(pepper, 'base64').length !== 32) continue;
      if (pepper === own) delete foreign[salt];
      else foreign[salt] = pepper;
    }
    store.saltPeppers = foreign;
    writeStore(store);
  }
  return restored;
}

// --- MusiKey Protocol Service Operations ---

export function getServicesByUserId(userId: string): any[] {
  const cred = getCredential(userId);
  if (!cred) return [];
  return cred.services || [];
}

export function saveServiceRegistration(userId: string, service: any): boolean {
  const store = readStore();
  const cred = store.credentials[userId];
  if (!cred) return false;
  if (!cred.services) cred.services = [];
  // Replace existing service with same serviceId, or append
  const idx = cred.services.findIndex((s: any) => s.serviceId === service.serviceId);
  if (idx >= 0) {
    cred.services[idx] = service;
  } else {
    cred.services.push(service);
  }
  cred._hmac = computeHmac(cred);
  store.credentials[userId] = cred;
  writeStore(store);
  return true;
}

export function removeServiceRegistration(userId: string, serviceId: string): boolean {
  const store = readStore();
  const cred = store.credentials[userId];
  if (!cred || !cred.services) return false;
  const before = cred.services.length;
  cred.services = cred.services.filter((s: any) => s.serviceId !== serviceId);
  if (cred.services.length === before) return false;
  cred._hmac = computeHmac(cred);
  store.credentials[userId] = cred;
  writeStore(store);
  return true;
}
