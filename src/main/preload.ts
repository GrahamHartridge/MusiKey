const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('musikeyStore', {
  getCredential: (userId: string) => ipcRenderer.invoke('store:getCredential', userId),
  saveCredential: (cred: any) => ipcRenderer.invoke('store:saveCredential', cred),
  listUsers: () => ipcRenderer.invoke('store:listUsers'),
  deleteCredential: (userId: string) => ipcRenderer.invoke('store:deleteCredential', userId),
  listByRpId: (rpId: string) => ipcRenderer.invoke('store:listByRpId', rpId),
  exportCredential: (userId: string) => ipcRenderer.invoke('store:exportCredential', userId),
  importCredential: (json: string) => ipcRenderer.invoke('store:importCredential', json),
  getDeviceId: () => ipcRenderer.invoke('store:getDeviceId'),
  createBackup: (password: string) => ipcRenderer.invoke('backup:create', password),
  openBackup: (text: string, password: string) => ipcRenderer.invoke('backup:open', text, password),
  restoreBackup: () => ipcRenderer.invoke('backup:restore'),
  forgetBackup: () => ipcRenderer.invoke('backup:forget'),
  showSaveDialog: (defaultName: string) => ipcRenderer.invoke('dialog:showSave', defaultName),
  showOpenDialog: () => ipcRenderer.invoke('dialog:showOpen'),
  writeFile: (filePath: string, data: string) => ipcRenderer.invoke('fs:writeFile', filePath, data),
  cascadedKDF: (passphrase: string, saltB64: string, iterations: number) =>
    ipcRenderer.invoke('crypto:cascadedKDF', passphrase, saltB64, iterations),
  legacyCascadedKDF: (passphrase: string, saltB64: string, iterations: number) =>
    ipcRenderer.invoke('crypto:legacyCascadedKDF', passphrase, saltB64, iterations),
  getServices: (userId: string) => ipcRenderer.invoke('store:getServices', userId),
  saveService: (userId: string, service: any) => ipcRenderer.invoke('store:saveService', userId, service),
  removeService: (userId: string, serviceId: string) => ipcRenderer.invoke('store:removeService', userId, serviceId),
  // Protocol server events — removeAllListeners before adding to prevent listener leak
  onProtocolChallenge: (callback: (data: any) => void) => {
    ipcRenderer.removeAllListeners('protocol:challenge-received');
    ipcRenderer.on('protocol:challenge-received', (_e: any, data: any) => callback(data));
  },
  onProtocolRegister: (callback: (data: any) => void) => {
    ipcRenderer.removeAllListeners('protocol:register-request');
    ipcRenderer.on('protocol:register-request', (_e: any, data: any) => callback(data));
  },
  onPasskeyRequest: (callback: (data: any) => void) => {
    ipcRenderer.removeAllListeners('passkey:request');
    ipcRenderer.on('passkey:request', (_e: any, data: any) => callback(data));
  },
  onPasskeyConnect: (callback: (data: any) => void) => {
    ipcRenderer.removeAllListeners('passkey:connect');
    ipcRenderer.on('passkey:connect', (_e: any, data: any) => callback(data));
  },
  onPasskeyCancel: (callback: (requestId: string) => void) => {
    ipcRenderer.removeAllListeners('passkey:cancel');
    ipcRenderer.on('passkey:cancel', (_e: any, requestId: string) => callback(requestId));
  },
  showForPasskey: () => ipcRenderer.send('passkey:show'),
  answerPasskey: (requestId: string, outcome: any) => ipcRenderer.send('passkey:answer', requestId, outcome),
  sendProtocolChallengeResponse: (data: any) => ipcRenderer.send('protocol:challenge-response', data),
  sendProtocolRegisterResponse: (data: any) => ipcRenderer.send('protocol:register-response', data),
});
