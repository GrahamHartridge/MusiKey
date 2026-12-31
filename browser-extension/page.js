// Runs inside the web page: offers MusiKey when a site asks the browser for a passkey.
// Nothing here is trusted. The app checks the real page address and asks the user.
(() => {
  if (!window.PublicKeyCredential || !window.CredentialsContainer || window.top !== window) return;
  const container = CredentialsContainer.prototype;
  const browserCreate = container.create;
  const browserGet = container.get;
  const browserAvailable = PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable;

  const toBytes = source => (ArrayBuffer.isView(source)
    ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
    : new Uint8Array(source));
  const encode = source => btoa(String.fromCharCode(...toBytes(source)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const decode = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)).buffer;

  function ask(request, signal) {
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const stop = () => {
        window.removeEventListener('message', onAnswer);
        signal?.removeEventListener('abort', onAbort);
      };
      const onAnswer = event => {
        if (event.source !== window || event.data?.musikey !== 'answer' || event.data.id !== id) return;
        stop();
        resolve(event.data.answer);
      };
      const onAbort = () => {
        stop();
        window.postMessage({ musikey: 'cancel', id }, window.origin);
        reject(signal.reason);
      };
      window.addEventListener('message', onAnswer);
      signal?.addEventListener('abort', onAbort);
      window.postMessage({ musikey: 'request', id, request }, window.origin);
    });
  }

  function checkOutcome(answer) {
    if (answer.outcome === 'ok') return;
    if (answer.outcome === 'exists') throw new DOMException('This account already has a passkey here.', 'InvalidStateError');
    if (answer.outcome === 'wrong-site') throw new DOMException('This site may not use that passkey.', 'SecurityError');
    throw new DOMException('The request was not allowed.', 'NotAllowedError');
  }

  // Results look like the browser's own, so sites can use them the usual way
  function build(prototype, values) {
    const object = Object.create(prototype);
    for (const [name, value] of Object.entries(values)) Object.defineProperty(object, name, { value, enumerable: true });
    return object;
  }

  function buildCredential(data, response, responseJson, extensions) {
    return build(PublicKeyCredential.prototype, {
      id: data.id,
      rawId: decode(data.id),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      response,
      getClientExtensionResults: () => ({ ...extensions }),
      toJSON: () => ({
        id: data.id,
        rawId: data.id,
        type: 'public-key',
        authenticatorAttachment: 'platform',
        clientExtensionResults: { ...extensions },
        response: responseJson,
      }),
    });
  }

  async function create(options) {
    const wanted = options?.publicKey;
    const attachment = wanted?.authenticatorSelection?.authenticatorAttachment;
    if (!wanted || options.mediation === 'conditional' || attachment === 'cross-platform') return browserCreate.call(this, options);
    options.signal?.throwIfAborted();

    const algorithms = (wanted.pubKeyCredParams ?? []).filter(p => p.type === 'public-key').map(p => p.alg);
    const answer = await ask({
      type: 'create',
      rpId: wanted.rp.id,
      siteName: String(wanted.rp.name ?? ''),
      userHandle: encode(wanted.user.id),
      userName: String(wanted.user.name ?? ''),
      challenge: encode(wanted.challenge),
      algorithms: algorithms.length ? algorithms : [-7],
      exclude: (wanted.excludeCredentials ?? []).map(c => encode(c.id)),
    }, options.signal);
    if (answer.outcome === 'native') return browserCreate.call(this, options);
    checkOutcome(answer);

    const data = answer.credential;
    const transports = ['internal'];
    const response = build(AuthenticatorAttestationResponse.prototype, {
      clientDataJSON: decode(data.clientDataJSON),
      attestationObject: decode(data.attestationObject),
      getAuthenticatorData: () => decode(data.authenticatorData),
      getPublicKey: () => decode(data.publicKey),
      getPublicKeyAlgorithm: () => -7,
      getTransports: () => [...transports],
    });
    return buildCredential(data, response, {
      clientDataJSON: data.clientDataJSON,
      attestationObject: data.attestationObject,
      authenticatorData: data.authenticatorData,
      publicKey: data.publicKey,
      publicKeyAlgorithm: -7,
      transports,
    }, wanted.extensions?.credProps ? { credProps: { rk: true } } : {});
  }

  async function get(options) {
    const wanted = options?.publicKey;
    // "conditional" is the browser's autofill list, which must never pop anything up
    if (!wanted || options.mediation === 'conditional') return browserGet.call(this, options);
    options.signal?.throwIfAborted();

    const answer = await ask({
      type: 'get',
      rpId: wanted.rpId,
      challenge: encode(wanted.challenge),
      allow: (wanted.allowCredentials ?? []).map(c => encode(c.id)),
    }, options.signal);
    if (answer.outcome === 'native') return browserGet.call(this, options);
    checkOutcome(answer);

    const data = answer.credential;
    const response = build(AuthenticatorAssertionResponse.prototype, {
      clientDataJSON: decode(data.clientDataJSON),
      authenticatorData: decode(data.authenticatorData),
      signature: decode(data.signature),
      userHandle: decode(data.userHandle),
    });
    return buildCredential(data, response, {
      clientDataJSON: data.clientDataJSON,
      authenticatorData: data.authenticatorData,
      signature: data.signature,
      userHandle: data.userHandle,
    }, {});
  }

  container.create = create;
  container.get = get;
  PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = async function () {
    if (await browserAvailable.call(PublicKeyCredential)) return true;
    return (await ask({ type: 'available' })).outcome === 'ready';
  };
})();
