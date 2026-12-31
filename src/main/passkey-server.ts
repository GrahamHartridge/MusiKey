// Passkey requests from the MusiKey browser extension.
//
// Web pages can reach local ports too, so nothing here trusts the page. Only a browser extension
// that the user connected in the app may ask, and it reports the page address given by the browser.
import * as fs from 'fs';
import * as http from 'http';
import * as nodeCrypto from 'crypto';
import * as path from 'path';
import { app, ipcMain } from 'electron';
import { mayUseSite, passkeyHost } from './site-check';

const MAX_BODY = 64 * 1024;
const ANSWER_TIMEOUT = 3 * 60 * 1000;
const PROMPTS_PER_MINUTE = 10;
const EXTENSION_ORIGIN = /^(moz|chrome)-extension:\/\/[a-z0-9-]+$/;
const ES256 = -7;

type Outcome = { outcome: string; [key: string]: unknown };

let getWindow: () => any = () => null;
let current: { id: string; finish: (outcome: Outcome) => void } | null = null;
let promptTimes: number[] = [];

// --- Connected browsers ---

function browsersPath(): string {
  return path.join(app.getPath('userData'), 'browsers.json');
}

function readBrowsers(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(browsersPath(), 'utf8'));
  } catch {
    return {};
  }
}

function hashToken(token: string): string {
  return nodeCrypto.createHash('sha256').update(token).digest('hex');
}

function connectBrowser(origin: string): string {
  const token = nodeCrypto.randomBytes(32).toString('base64url');
  fs.writeFileSync(browsersPath(), JSON.stringify({ ...readBrowsers(), [origin]: hashToken(token) }), { mode: 0o600 });
  return token;
}

function isConnected(origin: string, authorization: string | undefined): boolean {
  const browsers = readBrowsers();
  const token = /^Bearer ([\w-]{20,100})$/.exec(authorization || '')?.[1];
  if (!token || !Object.hasOwn(browsers, origin)) return false;
  const expected = Buffer.from(browsers[origin], 'hex');
  const actual = Buffer.from(hashToken(token), 'hex');
  return expected.length === actual.length && nodeCrypto.timingSafeEqual(expected, actual);
}

// --- Reading requests ---

function readBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max) throw new Error('Invalid text');
  return value;
}

function base64url(value: unknown, max = 2048): string {
  if (typeof value !== 'string' || value.length > max || !/^[\w-]+$/.test(value)) throw new Error('Invalid data');
  return value;
}

function idList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 200) throw new Error('Invalid list');
  return value.map(id => base64url(id));
}

/** Copies only the fields we use, so nothing unexpected reaches the app window. */
function parseRequest(body: any): any {
  const origin = text(body.origin, 300);
  const host = passkeyHost(origin);
  if (!host) return null;
  const rpId = body.rpId === undefined ? host : text(body.rpId, 253);
  if (!mayUseSite(origin, rpId)) return null;
  const common = { origin, host, rpId, challenge: base64url(body.challenge) };
  if (body.type === 'get') return { ...common, type: 'get', allow: idList(body.allow) };
  if (body.type !== 'create' || !Array.isArray(body.algorithms)) throw new Error('Invalid type');
  return {
    ...common,
    type: 'create',
    supported: body.algorithms.includes(ES256),
    exclude: idList(body.exclude),
    siteName: text(body.siteName, 200),
    userHandle: base64url(body.userHandle, 88),
    userName: text(body.userName, 200),
  };
}

// --- Asking the user ---

function askWindow(channel: string, payload: object, res: http.ServerResponse): Promise<Outcome> {
  const window = getWindow();
  promptTimes = promptTimes.filter(time => Date.now() - time < 60000);
  if (!window || current || promptTimes.length >= PROMPTS_PER_MINUTE) return Promise.resolve({ outcome: 'native' });

  return new Promise(resolve => {
    const id = nodeCrypto.randomBytes(16).toString('hex');
    const finish = (outcome: Outcome) => {
      if (current?.id !== id) return;
      current = null;
      clearTimeout(timer);
      resolve(outcome);
    };
    const stop = () => {
      if (current?.id !== id) return;
      if (!window.isDestroyed()) window.webContents.send('passkey:cancel', id);
      finish({ outcome: 'denied' });
    };
    const timer = setTimeout(stop, ANSWER_TIMEOUT);
    current = { id, finish };
    res.on('close', stop); // the page gave up or was closed
    window.webContents.send(channel, { requestId: id, ...payload });
  });
}

/** The window tells us when it really shows a prompt; looking up unknown sites stays invisible. */
function showWindow(): void {
  const window = getWindow();
  if (!window) return;
  promptTimes.push(Date.now());
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  window.flashFrame(true);
}

export async function handlePasskey(req: http.IncomingMessage, res: http.ServerResponse, urlPath: string): Promise<void> {
  const send = (status: number, data: object) => {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  const origin = req.headers.origin || '';
  // The Host check stops a website that points its own name at 127.0.0.1
  if (req.method !== 'POST' || !/^127\.0\.0\.1:\d+$/.test(req.headers.host || '') || !EXTENSION_ORIGIN.test(origin)) {
    return send(403, { error: 'Not allowed' });
  }

  try {
    if (urlPath === '/passkey/connect') {
      const answer = await askWindow('passkey:connect', {}, res);
      return send(200, answer.outcome === 'ok' ? { outcome: 'ok', token: connectBrowser(origin) } : { outcome: 'denied' });
    }
    if (!isConnected(origin, req.headers.authorization)) return send(401, { error: 'Not connected' });
    if (urlPath === '/passkey/status') return send(200, { outcome: 'ok' });
    if (urlPath !== '/passkey/request') return send(404, { error: 'Not found' });

    const request = parseRequest(await readBody(req));
    if (!request) return send(200, { outcome: 'wrong-site' });
    if (request.type === 'create' && !request.supported) return send(200, { outcome: 'native' });
    send(200, await askWindow('passkey:request', { request }, res));
  } catch {
    send(400, { error: 'Bad request' });
  }
}

export function setUpPasskeys(windowGetter: () => any): void {
  getWindow = windowGetter;
  ipcMain.on('passkey:show', () => showWindow());
  ipcMain.on('passkey:answer', (_event, id: unknown, outcome: any) => {
    if (current && current.id === id && typeof outcome?.outcome === 'string') current.finish(outcome);
  });
}
