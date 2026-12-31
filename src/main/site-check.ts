// Decides whether a web page may use a passkey for a given site name (WebAuthn "RP ID").
import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';
import { domainToASCII } from 'url';

let suffixRules: Set<string> | null = null;

function rules(): Set<string> {
  if (!suffixRules) {
    const file = path.join(__dirname, '..', '..', 'assets', 'public_suffix_list.dat');
    suffixRules = new Set();
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const rule = line.trim().split(/\s/)[0];
      if (!rule || rule.startsWith('//')) continue;
      const [, mark, name] = /^(!|\*\.)?(.*)$/.exec(rule)!;
      suffixRules.add((mark ?? '') + domainToASCII(name));
    }
  }
  return suffixRules;
}

/** True for names nobody owns as one site, such as "com", "co.uk" or "github.io". */
export function isPublicSuffix(domain: string): boolean {
  if (!domain.includes('.')) return true;
  const list = rules();
  if (list.has(`!${domain}`)) return false;
  return list.has(domain) || list.has(`*.${domain.slice(domain.indexOf('.') + 1)}`);
}

/** The host of a page that may use passkeys: https anywhere, or plain http on this computer only. */
export function passkeyHost(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (url.origin !== origin) return null;
    const local = url.hostname === 'localhost' || url.hostname.endsWith('.localhost');
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
    if (net.isIP(url.hostname.replace(/^\[|\]$/g, ''))) return null;
    return url.hostname;
  } catch {
    return null;
  }
}

/** A page may use its own host name, or a parent domain that isn't shared by unrelated sites. */
export function mayUseSite(origin: string, rpId: string): boolean {
  const host = passkeyHost(origin);
  if (!host) return false;
  if (rpId === host) return true;
  return host.endsWith(`.${rpId}`) && domainToASCII(rpId) === rpId && !isPublicSuffix(rpId);
}
