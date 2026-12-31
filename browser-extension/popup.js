const MESSAGES = {
  ready: 'Connected. When a website offers a passkey, MusiKey will ask you.',
  'not-connected': 'Connect this browser to the MusiKey app to use passkeys.',
  'not-running': "The MusiKey app isn't open. Open it, then come back here.",
};
const message = document.getElementById('message');
const connect = document.getElementById('connect');

function show(state) {
  message.textContent = MESSAGES[state];
  connect.hidden = state !== 'not-connected';
}

connect.onclick = async () => {
  connect.hidden = true;
  message.textContent = 'Now switch to the MusiKey app and choose Connect.';
  show(await chrome.runtime.sendMessage('connect'));
};
chrome.runtime.sendMessage('state').then(show);
