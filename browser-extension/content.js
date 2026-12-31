// Passes messages between page.js (which the page can see) and the extension.
window.addEventListener('message', event => {
  const message = event.data;
  if (event.source !== window || message?.musikey !== 'request' || typeof message.id !== 'string') return;
  let port;
  // Browsers stop an extension's background script after about 30 quiet seconds, which would cancel
  // the request while the user is still playing their tune
  const keepAwake = setInterval(() => chrome.runtime.sendMessage('keep-awake').catch(() => {}), 10000);
  const answer = data => window.postMessage({ musikey: 'answer', id: message.id, answer: data }, window.origin);
  const onCancel = cancel => {
    if (cancel.source === window && cancel.data?.musikey === 'cancel' && cancel.data.id === message.id) finish(null);
  };
  const finish = data => {
    clearInterval(keepAwake);
    window.removeEventListener('message', onCancel);
    port?.disconnect();
    if (data) answer(data);
  };
  try {
    port = chrome.runtime.connect({ name: 'passkey' });
  } catch {
    clearInterval(keepAwake);
    return answer({ outcome: 'native' }); // the extension was updated or removed
  }
  port.onMessage.addListener(finish);
  port.onDisconnect.addListener(() => finish({ outcome: 'native' }));
  window.addEventListener('message', onCancel);
  port.postMessage(message.request);
});
