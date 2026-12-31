const { app, BrowserWindow, ipcMain, dialog, screen, session } = require('electron');
import * as path from 'path';
import * as fs from 'fs';
import * as nodeCrypto from 'crypto';
import * as argon2 from 'argon2';
import * as store from './store';
import * as backup from './backup';
import { setUpPasskeys } from './passkey-server';
import { startProtocolServer, stopProtocolServer } from './protocol-server';

let mainWindow: any = null;
let approvedSavePath: string | null = null; // the last file the user picked in the save dialog

// Mix the lock's pepper into the passphrase: HMAC-SHA256(pepper, passphrase) → input for KDF
function pepperPassphrase(passphrase: string, saltB64: string): Buffer {
  const pepper = store.pepperForSalt(saltB64);
  return nodeCrypto.createHmac('sha256', pepper).update(passphrase).digest();
}

function createWindow(): void {
  const { height: screenHeight } = screen.getPrimaryDisplay().workAreaSize;
  const winHeight = Math.min(1050, screenHeight - 40);

  mainWindow = new BrowserWindow({
    width: 700,
    height: winHeight,
    minWidth: 600,
    minHeight: 600,
    title: 'MusiKey',
    backgroundColor: '#1a1a2e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      navigateOnDragDrop: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.setMenuBarVisibility(false);

  // Block navigation away from the app (prevents renderer hijack)
  mainWindow.webContents.on('will-navigate', (event: any) => {
    event.preventDefault();
  });

  // Block new window creation
  mainWindow.webContents.setWindowOpenHandler(() => {
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Opening MusiKey twice shows the window that's already open, so two copies never edit the same keys
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.whenReady().then(() => {
  // Grant MIDI device access permission (required with sandbox: true)
  session.defaultSession.setPermissionRequestHandler(
    (_webContents: any, permission: string, callback: (granted: boolean) => void) => {
      // Chromium asks for "midiSysex" even when a page only wants plain notes
      callback(permission === 'midi' || permission === 'midiSysex');
    }
  );

  createWindow();
  setUpPasskeys(() => mainWindow);
  if (mainWindow) startProtocolServer(mainWindow);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
      if (mainWindow) startProtocolServer(mainWindow);
    }
  });
});

app.on('window-all-closed', () => {
  stopProtocolServer();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// IPC input validation helpers
function assertString(val: unknown, name: string): string {
  if (typeof val !== 'string' || val.length === 0 || val.length > 1024) {
    throw new Error(`Invalid ${name}`);
  }
  return val;
}

function assertObject(val: unknown, name: string): any {
  if (typeof val !== 'object' || val === null || Array.isArray(val)) {
    throw new Error(`Invalid ${name}`);
  }
  return val;
}

// IPC handlers (all inputs validated)
ipcMain.handle('store:getCredential', (_e: any, userId: unknown) => store.getCredential(assertString(userId, 'userId')));
ipcMain.handle('store:saveCredential', (_e: any, cred: unknown) => store.saveCredential(assertObject(cred, 'credential')));
ipcMain.handle('store:listUsers', () => store.listUsers());
ipcMain.handle('store:deleteCredential', (_e: any, userId: unknown) => store.deleteCredential(assertString(userId, 'userId')));
ipcMain.handle('store:listByRpId', (_e: any, rpId: unknown) => store.listCredentialsByRpId(assertString(rpId, 'rpId')));
ipcMain.handle('store:exportCredential', (_e: any, userId: unknown) => store.exportCredential(assertString(userId, 'userId')));
// Credential files are longer than assertString allows; importCredential enforces its own 1 MB limit
ipcMain.handle('store:importCredential', (_e: any, json: unknown) => {
  if (typeof json !== 'string' || json.length === 0) throw new Error('Invalid json');
  return store.importCredential(json);
});
ipcMain.handle('store:getDeviceId', () => store.getDeviceId());
ipcMain.handle('backup:create', (_e: any, password: unknown) => backup.createBackup(assertString(password, 'password')));
ipcMain.handle('backup:open', (_e: any, text: unknown, password: unknown) => {
  if (typeof text !== 'string') throw new Error('Invalid backup');
  return backup.openBackup(text, assertString(password, 'password'));
});
ipcMain.handle('backup:restore', () => backup.restoreOpened());
ipcMain.handle('backup:forget', () => backup.forgetOpened());
ipcMain.handle('store:getServices', (_e: any, userId: unknown) => store.getServicesByUserId(assertString(userId, 'userId')));
ipcMain.handle('store:saveService', (_e: any, userId: unknown, service: unknown) => store.saveServiceRegistration(assertString(userId, 'userId'), assertObject(service, 'service')));
ipcMain.handle('store:removeService', (_e: any, userId: unknown, serviceId: unknown) => store.removeServiceRegistration(assertString(userId, 'userId'), assertString(serviceId, 'serviceId')));

// Cascaded KDF: PBKDF2 (600k) → Argon2id (128MB, t=3) → 32-byte key
// Argon2id is memory-hard + GPU/ASIC resistant (winner of Password Hashing Competition)
ipcMain.handle('crypto:cascadedKDF', async (_e: any, passphrase: unknown, saltB64: unknown, pbkdf2Iterations: unknown) => {
  if (typeof passphrase !== 'string' || passphrase.length === 0 || passphrase.length > 4096) {
    throw new Error('Invalid passphrase');
  }
  if (typeof saltB64 !== 'string' || saltB64.length === 0 || saltB64.length > 256) {
    throw new Error('Invalid salt');
  }
  if (typeof pbkdf2Iterations !== 'number' || !Number.isInteger(pbkdf2Iterations) || pbkdf2Iterations < 100000 || pbkdf2Iterations > 2000000) {
    throw new Error('Invalid iterations');
  }
  const salt = Buffer.from(saltB64, 'base64');
  const peppered = pepperPassphrase(passphrase, saltB64);

  // Stage 1: PBKDF2-SHA256 (CPU-hard, 600k iterations) with peppered passphrase
  const pbkdf2Key = nodeCrypto.pbkdf2Sync(peppered, salt, pbkdf2Iterations, 32, 'sha256');
  peppered.fill(0);

  // Stage 2: Argon2id (memory-hard, 128MB, 3 iterations, 1 thread)
  const argon2Salt = nodeCrypto.createHash('sha256').update(salt).update('argon2-stage').digest();
  const finalKey = await argon2.hash(pbkdf2Key, {
    type: argon2.argon2id,
    memoryCost: 131072, // 128MB
    timeCost: 3,
    parallelism: 1,
    hashLength: 32,
    salt: argon2Salt,
    raw: true,
  });

  // Zero intermediate key
  pbkdf2Key.fill(0);

  return Buffer.from(finalKey).toString('base64');
});

// Legacy cascaded KDF: PBKDF2 → scrypt (for v2 credential migration)
ipcMain.handle('crypto:legacyCascadedKDF', async (_e: any, passphrase: unknown, saltB64: unknown, pbkdf2Iterations: unknown) => {
  if (typeof passphrase !== 'string' || passphrase.length === 0 || passphrase.length > 4096) {
    throw new Error('Invalid passphrase');
  }
  if (typeof saltB64 !== 'string' || saltB64.length === 0 || saltB64.length > 256) {
    throw new Error('Invalid salt');
  }
  if (typeof pbkdf2Iterations !== 'number' || !Number.isInteger(pbkdf2Iterations) || pbkdf2Iterations < 100000 || pbkdf2Iterations > 2000000) {
    throw new Error('Invalid iterations');
  }
  const salt = Buffer.from(saltB64, 'base64');

  // Stage 1: PBKDF2-SHA256 (NO pepper — must match original v2 encryption)
  const pbkdf2Key = nodeCrypto.pbkdf2Sync(passphrase, salt, pbkdf2Iterations, 32, 'sha256');

  // Stage 2: scrypt (legacy)
  const scryptSalt = nodeCrypto.createHash('sha256').update(salt).update('scrypt-stage').digest();
  const finalKey = nodeCrypto.scryptSync(pbkdf2Key, scryptSalt, 32, {
    N: 131072,
    r: 8,
    p: 1,
    maxmem: 256 * 1024 * 1024,
  });

  pbkdf2Key.fill(0);

  return finalKey.toString('base64');
});

ipcMain.handle('dialog:showSave', async (_e: any, defaultName: string) => {
  if (!mainWindow) return null;
  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath: defaultName,
    filters: [{ name: 'MusiKey Credential', extensions: ['musikey'] }],
  });
  if (result.canceled || !result.filePath) return null;
  approvedSavePath = path.resolve(result.filePath);
  return result.filePath;
});

ipcMain.handle('fs:writeFile', async (_e: any, filePath: string, data: string) => {
  try {
    if (typeof filePath !== 'string' || typeof data !== 'string') return false;
    // Only write to the exact file the user just picked, and only once
    const resolved = path.resolve(filePath);
    if (resolved !== approvedSavePath) return false;
    approvedSavePath = null;
    // Block writes inside the app installation directory
    if (resolved.startsWith(app.getAppPath() + path.sep)) return false;
    fs.writeFileSync(resolved, data, 'utf-8');
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('dialog:showOpen', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    filters: [{ name: 'MusiKey Credential', extensions: ['musikey'] }],
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  try {
    return fs.readFileSync(result.filePaths[0], 'utf-8');
  } catch {
    return null;
  }
});
