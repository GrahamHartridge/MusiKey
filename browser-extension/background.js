// Carries passkey requests from web pages to the MusiKey app on this computer.
const APP = 'http://127.0.0.1:9817/passkey';
const NATIVE = { outcome: 'native' }; // let the browser handle it as if MusiKey weren't here

async function callApp(path, body, signal) {
  const { token } = await chrome.storage.local.get('token');
  const response = await fetch(`${APP}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw Object.assign(new Error('MusiKey refused'), { status: response.status });
  return response.json();
}

/** "ready", "not-connected" or "not-running" */
async function appState() {
  try {
    await callApp('status', {}, AbortSignal.timeout(3000));
    return 'ready';
  } catch (err) {
    return err.status === 401 ? 'not-connected' : 'not-running';
  }
}

// Web pages: one port per request, so closing the page cancels the request
chrome.runtime.onConnect.addListener(port => {
  const sender = port.sender;
  if (port.name !== 'passkey' || sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0) {
    port.disconnect();
    return;
  }
  const origin = new URL(sender.url).origin; // from the browser, not from the page
  const abort = new AbortController();
  port.onDisconnect.addListener(() => abort.abort());
  port.onMessage.addListener(async request => {
    let answer = NATIVE;
    try {
      answer = request.type === 'available'
        ? { outcome: await appState() }
        : await callApp('request', { ...request, origin }, abort.signal);
    } catch {
      // Not running, not connected or not understood: fall back to the browser
    }
    if (!abort.signal.aborted) port.postMessage(answer);
  });
});

// The extension's own popup
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  // Only the extension's own pages, never its scripts inside websites
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
  if (message === 'state') {
    appState().then(reply);
    return true;
  }
  if (message === 'connect') {
    callApp('connect', {}).then(async answer => {
      if (answer.outcome === 'ok') await chrome.storage.local.set({ token: answer.token });
      reply(await appState());
    }, () => reply('not-running'));
    return true;
  }
  return false;
});
