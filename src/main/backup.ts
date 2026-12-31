// Backups locked with a recovery tune (or, before tunes, a password), that open on any computer.
//
// Each key's locks mix in a pepper from the computer that made them (see deriveDeviceKey). A backup
// carries those peppers, matched to each lock's salt, but never the device secret itself. With the
// file and its secret, someone can start guessing the tunes of the keys inside, so the secret must be strong.
import * as nodeCrypto from 'crypto';
import * as argon2 from 'argon2';
import * as store from './store';

const FORMAT = 'musikey-backup';
const VERSION = 2;
const MAX_TEXT = 64 * 1024 * 1024;

let opened: store.PortableKeys | null = null; // decrypted backup, waiting for the user to confirm

async function backupKey(password: string, salt: Buffer): Promise<Buffer> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 131072, // 128MB
    timeCost: 4,
    parallelism: 1,
    hashLength: 32,
    salt,
    raw: true,
  });
}

export async function createBackup(password: string): Promise<string> {
  const salt = nodeCrypto.randomBytes(32);
  const iv = nodeCrypto.randomBytes(12);
  const key = await backupKey(password, salt);
  const cipher = nodeCrypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`${FORMAT}:${VERSION}`));
  const data = Buffer.concat([cipher.update(JSON.stringify(store.exportPortable()), 'utf8'), cipher.final()]);
  key.fill(0);
  return JSON.stringify({
    format: FORMAT,
    version: VERSION,
    lock: 'tune', // tells the restore screen what to ask for; older files have a password instead
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  }, null, 2);
}

/** Returns the names of the keys inside, or null if the password is wrong or the file is damaged. */
export async function openBackup(text: string, password: string): Promise<string[] | null> {
  opened = null;
  try {
    if (text.length > MAX_TEXT) return null;
    const file = JSON.parse(text);
    if (file.format !== FORMAT || file.version !== VERSION) return null;
    const key = await backupKey(password, Buffer.from(file.salt, 'base64'));
    const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', key, Buffer.from(file.iv, 'base64'), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(`${FORMAT}:${VERSION}`));
    decipher.setAuthTag(Buffer.from(file.authTag, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(file.data, 'base64')), decipher.final()]);
    key.fill(0);
    const contents = JSON.parse(plain.toString('utf8'));
    if (!Array.isArray(contents.credentials) || typeof contents.peppers !== 'object' || !contents.peppers) return null;
    opened = contents;
    return contents.credentials.map((credential: any) => String(credential?.userId));
  } catch {
    return null;
  }
}

/** Save the keys from the backup that was just opened. Returns how many were restored. */
export function restoreOpened(): number {
  const contents = opened;
  opened = null;
  return contents ? store.importPortable(contents) : 0;
}

export function forgetOpened(): void {
  opened = null;
}
