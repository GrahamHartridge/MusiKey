// Standard WebAuthn passkeys (ES256), in the byte formats that websites check.
import {
  generateKeyPair, exportPublicKeyJwk, encryptPrivateKey, decryptPrivateKey, signChallenge,
  buildAuthenticatorData, buildAttestedCredentialData, publicKeyToCose, encodeNoneAttestation,
  arrayBufferToBase64, base64ToArrayBuffer, toBase64Url, fromBase64Url,
} from './webauthn-crypto';
import { FLAGS } from './webauthn-types';
import type { ServiceRegistration } from './protokey-types';

export interface PasskeyRequest {
  type: 'create' | 'get';
  origin: string;
  host: string;
  rpId: string;
  challenge: string;
  allow: string[];
  exclude: string[];
  siteName: string;
  userHandle: string;
  userName: string;
}

// User present and verified, and the passkey can be (and is) backed up to other computers
const BASE_FLAGS = FLAGS.UP | FLAGS.UV | 0x08 | 0x10;
// Always 0, as the standard asks for passkeys that can exist on more than one computer
const SIGN_COUNT = 0;

function encode(bytes: Uint8Array): string {
  return toBase64Url(arrayBufferToBase64(bytes.slice().buffer as ArrayBuffer));
}

function decode(value: string): Uint8Array {
  return new Uint8Array(base64ToArrayBuffer(fromBase64Url(value)));
}

function randomId(): string {
  return encode(crypto.getRandomValues(new Uint8Array(32)));
}

function clientData(type: string, request: PasskeyRequest): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({
    type, challenge: request.challenge, origin: request.origin, crossOrigin: false,
  }));
}

/** Web Crypto gives r and s side by side; WebAuthn wants them as an ASN.1 DER sequence. */
export function signatureToDer(raw: Uint8Array): Uint8Array {
  const integer = (part: Uint8Array): number[] => {
    let start = 0;
    while (start < part.length - 1 && part[start] === 0) start++;
    const bytes = Array.from(part.slice(start));
    if (bytes[0] & 0x80) bytes.unshift(0);
    return [0x02, bytes.length, ...bytes];
  };
  const body = [...integer(raw.slice(0, 32)), ...integer(raw.slice(32))];
  return new Uint8Array([0x30, body.length, ...body]);
}

export async function createPasskey(request: PasskeyRequest, passphrase: string, iterations: number, replaceId?: string): Promise<{ service: ServiceRegistration; credential: object }> {
  const keyPair = await generateKeyPair();
  const publicKeyJwk = await exportPublicKeyJwk(keyPair.publicKey);
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const locked = await encryptPrivateKey(keyPair.privateKey, passphrase, salt, iterations);
  const credentialId = randomId();

  const attested = await buildAttestedCredentialData(decode(credentialId), publicKeyToCose(publicKeyJwk));
  const authData = await buildAuthenticatorData(request.rpId, BASE_FLAGS | FLAGS.AT, SIGN_COUNT, attested);
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey));

  return {
    service: {
      kind: 'passkey',
      serviceId: replaceId ?? randomId(),
      serviceName: request.host,
      rpId: request.rpId,
      userId: request.userName,
      userHandle: request.userHandle,
      credentialId,
      publicKeyJwk,
      encryptedPrivateKey: locked.encryptedKey,
      privateKeyIv: locked.iv,
      privateKeyAuthTag: locked.authTag,
      privateKeySalt: locked.salt,
      signCount: SIGN_COUNT,
      registeredAt: Date.now(),
      lastAuthAt: null,
    },
    credential: {
      id: credentialId,
      clientDataJSON: encode(clientData('webauthn.create', request)),
      attestationObject: encode(encodeNoneAttestation(authData)),
      authenticatorData: encode(authData),
      publicKey: encode(spki),
    },
  };
}

export async function usePasskey(request: PasskeyRequest, service: ServiceRegistration, passphrase: string, iterations: number): Promise<object> {
  if (service.rpId !== request.rpId) throw new Error('Passkey belongs to a different site');
  const privateKey = await decryptPrivateKey({
    encryptedKey: service.encryptedPrivateKey,
    iv: service.privateKeyIv,
    authTag: service.privateKeyAuthTag,
    salt: service.privateKeySalt,
  }, passphrase, iterations);

  const authData = await buildAuthenticatorData(request.rpId, BASE_FLAGS, SIGN_COUNT);
  const client = clientData('webauthn.get', request);
  const clientHash = new Uint8Array(await crypto.subtle.digest('SHA-256', client as BufferSource));
  const signed = new Uint8Array([...authData, ...clientHash]);
  const signature = signatureToDer(new Uint8Array(await signChallenge(privateKey, signed.buffer as ArrayBuffer)));
  return {
    id: service.credentialId,
    clientDataJSON: encode(client),
    authenticatorData: encode(authData),
    signature: encode(signature),
    userHandle: service.userHandle,
  };
}
