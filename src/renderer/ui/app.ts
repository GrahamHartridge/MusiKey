import {
  MusikeyConfig, MusikeyScale, MusikeyCredential, MusikeySong,
  MusikeyAnalysis, MusikeyError, DEFAULT_CONFIG, AuthLevel
} from '../core/types';
import { generateSong } from '../core/song';
import { scramble, descramble, reencrypt } from '../core/crypto';
import { analyze } from '../core/analysis';
import { calculateEntropy } from '../core/entropy';
import { MidiManager } from '../core/midi';
import { SCALE_INTERVALS } from '../core/scales';
import { MusikeyPlayer } from '../audio/player';
import { highlightNote, updatePiano, renderPiano, resetPiano } from './piano';
import { triggerNote, updateVisualizer, renderVisualizer, pulseSuccess, shakeFailure, randomize, resetVisualizer } from './visualizer';
import { computeSongFingerprint, renderFingerprint } from './fingerprint';
import { generateChallenge, verifyChallenge, MusicChallenge } from '../core/challenge';
import { totpSetupKey, verifyTOTP } from '../core/totp';
import { drawQr } from '../core/qr';
import { RECOVERY_LENGTH, TUNE_LENGTH, tuneSecret } from '../core/tune';
import { initPads, playTone, TunePad } from './tune-pad';
import { learnTune } from './learn-tune';
import { createCommitment, verifyCommitment } from '../core/zkp';
import { importSyncBundle } from '../core/sync';
import { register as webauthnRegister, authenticate as webauthnAuthenticate, verifyAssertion, generateChallenge as webauthnChallenge, reencryptPrivateKey } from '../core/fido2';
import { createAuditEntry, appendAuditEntry, getAuditSummary } from '../core/audit';
import { registerWithService, signProtocolChallenge, verifyProtocolAssertion, generateProtocolChallenge, parseProtocolUri } from '../core/protokey';
import type { ProtocolChallenge } from '../core/protokey-types';
import { createPasskey, usePasskey, PasskeyRequest } from '../core/passkey';

declare global {
  interface Window {
    musikeyStore: {
      getCredential: (userId: string) => Promise<MusikeyCredential | null>;
      saveCredential: (cred: MusikeyCredential) => Promise<void>;
      listUsers: () => Promise<string[]>;
      deleteCredential: (userId: string) => Promise<void>;
      exportCredential: (userId: string) => Promise<string | null>;
      importCredential: (json: string) => Promise<boolean>;
      getDeviceId: () => Promise<string>;
      createBackup: (secret: string) => Promise<string>;
      openBackup: (text: string, password: string) => Promise<string[] | null>;
      restoreBackup: () => Promise<number>;
      forgetBackup: () => Promise<void>;
      showSaveDialog: (defaultName: string) => Promise<string | null>;
      showOpenDialog: () => Promise<string | null>;
      writeFile: (filePath: string, data: string) => Promise<boolean>;
      cascadedKDF: (passphrase: string, saltB64: string, iterations: number) => Promise<string>;
      legacyCascadedKDF: (passphrase: string, saltB64: string, iterations: number) => Promise<string>;
      listByRpId: (rpId: string) => Promise<MusikeyCredential[]>;
      getServices: (userId: string) => Promise<any[]>;
      saveService: (userId: string, service: any) => Promise<boolean>;
      removeService: (userId: string, serviceId: string) => Promise<boolean>;
      onProtocolChallenge: (callback: (data: any) => void) => void;
      onProtocolRegister: (callback: (data: any) => void) => void;
      onPasskeyRequest: (callback: (data: { requestId: string; request: PasskeyRequest }) => void) => void;
      onPasskeyConnect: (callback: (data: { requestId: string }) => void) => void;
      onPasskeyCancel: (callback: (requestId: string) => void) => void;
      showForPasskey: () => void;
      answerPasskey: (requestId: string, outcome: object) => void;
      sendProtocolChallengeResponse: (data: any) => void;
      sendProtocolRegisterResponse: (data: any) => void;
    };
  }
}

type StatusKind = 'info' | 'busy' | 'ok' | 'warn' | 'error';

const HELP_SEEN_KEY = 'musikey_onboarding_dismissed';
const LAST_KEY = 'musikey_last_key';
const MIN_MIDI_NOTES = 32;
const MAX_SONG_MS = 65535; // song times are stored as 16-bit milliseconds

const SCALE_CHOICES: [MusikeyScale, string][] = [
  [MusikeyScale.PENTATONIC, 'Calm (pentatonic)'],
  [MusikeyScale.MAJOR, 'Bright (major)'],
  [MusikeyScale.MINOR, 'Moody (minor)'],
  [MusikeyScale.BLUES, 'Bluesy (blues)'],
  [MusikeyScale.DORIAN, 'Jazzy (Dorian)'],
  [MusikeyScale.MIXOLYDIAN, 'Folky (Mixolydian)'],
  [MusikeyScale.CHROMATIC, 'Unusual (chromatic)'],
];

const ACTIVITY_LABELS: Record<string, string> = {
  registration: 'Key created',
  authentication: 'Signed in',
  auth_failure: 'Sign-in failed',
  key_rotation: 'Lock refreshed',
  lock_changed: 'Switched from a passphrase to a tune',
  counter_mismatch: 'Warning: this key may have been copied',
  service_register: 'App or website connected',
  service_auth: 'Signed in to an app or website',
  service_remove: 'App or website removed',
};

const config: MusikeyConfig = { ...DEFAULT_CONFIG };
const player = new MusikeyPlayer();
let busy = false;
let lastSong: MusikeySong | null = null;
let lastSongHash: string | null = null; // base64 hash for the 6-digit codes
let lastTime = performance.now();
let songClearTimeout: ReturnType<typeof setTimeout> | null = null;
let cooldownInterval: ReturnType<typeof setInterval> | null = null;

type Lock = NonNullable<MusikeyCredential['lock']> | 'passphrase'; // keys made before tunes use a passphrase
let signinLock: Lock = 'tune';
let signinPad: TunePad;
let askPad: TunePad;
let passkeyPad: TunePad;

let midiManager: MidiManager | null = null;
let midiMode = false;

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing element: ${id}`);
  return found as T;
}
const input = (id: string) => el<HTMLInputElement>(id);
const button = (id: string) => el<HTMLButtonElement>(id);
const select = (id: string) => el<HTMLSelectElement>(id);
const textarea = (id: string) => el<HTMLTextAreaElement>(id);
const canvas = (id: string) => el<HTMLCanvasElement>(id);

function show(id: string, visible: boolean): void {
  el(id).hidden = !visible;
}

function selectedKey(): string {
  return select('userList').value;
}

// --- Status, busy state and tabs ---

function setStatus(message: string, kind: StatusKind = 'info'): void {
  const status = el('status');
  status.textContent = message;
  status.className = `status ${kind}`;
  status.hidden = !message;
  if (message) status.scrollIntoView({ block: 'nearest' });
}

function setBusy(value: boolean): void {
  busy = value;
  for (const id of [
    'tabSignin', 'tabCreate', 'enrollBtn', 'authBtn', 'midiBtn', 'midiRecordBtn',
    'exportBtn', 'importBtn', 'deleteBtn', 'syncExportBtn', 'auditBtn',
    'addServiceBtn', 'manualChallengeBtn', 'switchBtn', 'backupNowBtn',
  ]) button(id).disabled = value;
  select('userList').disabled = value;
  signinPad.enabled = !value;
}

function showTab(tab: 'signin' | 'create'): void {
  const signin = tab === 'signin';
  button('tabSignin').setAttribute('aria-selected', String(signin));
  button('tabCreate').setAttribute('aria-selected', String(!signin));
  show('panelSignin', signin);
  show('panelCreate', !signin);
  updateKeyTools();
}

function switchTab(tab: 'signin' | 'create'): void {
  stopCooldown();
  setStatus('');
  show('backupNowBtn', false);
  showTab(tab);
  if (tab === 'create') input('username').focus();
  else if (selectedKey()) focusSignin();
}

async function lockOf(name: string): Promise<Lock> {
  return (await window.musikeyStore.getCredential(name))?.lock ?? 'passphrase';
}

function focusSignin(): void {
  el(signinLock === 'tune' ? 'signinPad' : 'signinPass').focus();
}

/** Show the piano or the passphrase box, whichever opens the selected key. */
async function updateSigninLock(): Promise<void> {
  // Cleared before the wait below, so notes played straight away are kept
  signinPad.clear();
  input('signinPass').value = '';
  const name = selectedKey();
  const lock = name ? await lockOf(name) : 'tune';
  if (name !== selectedKey()) return; // another key was picked meanwhile
  signinLock = lock;
  show('signinTuneField', lock === 'tune');
  show('signinPassField', lock === 'passphrase');
  show('switchTool', name !== '' && lock === 'passphrase');
}

function updateKeyTools(): void {
  const hasKey = selectedKey() !== '';
  const signinOpen = !el('panelSignin').hidden;
  show('keyTools', signinOpen && hasKey);
  show('manageSection', signinOpen);
  document.querySelectorAll<HTMLElement>('[data-needs-key]').forEach(row => { row.hidden = !hasKey; });
}

async function refreshUserList(selectName?: string): Promise<string[]> {
  const list = select('userList');
  const wanted = selectName ?? list.value;
  const users = await window.musikeyStore.listUsers();
  list.innerHTML = '';
  for (const name of users) list.appendChild(new Option(name, name));
  if (users.includes(wanted)) list.value = wanted;
  show('noKeys', users.length === 0);
  show('signinForm', users.length > 0);
  updateKeyTools();
  await updateSigninLock();
  await loadServices();
  return users;
}

// --- Dialogs ---

/** Which button Escape presses in each dialog, so no dialog is left half-finished. */
const DIALOG_CANCEL: [string, string][] = [
  ['confirmDialog', 'confirmCancel'],
  ['askDialog', 'askCancel'],
  ['tuneDialog', 'tuneCancel'],
  ['learnDialog', 'learnCancel'],
  ['passkeyDialog', 'passkeyCancel'],
  ['challengeDialog', 'challengeCancel'],
  ['totpDialog', 'totpCancel'],
  ['codeSetupDialog', 'codeSetupCancel'],
  ['fingerprintDialog', 'fpDeny'],
  ['serviceChallengeDialog', 'challengeDenyBtn'],
  ['serviceRegDialog', 'serviceRegCancel'],
  ['auditDialog', 'auditClose'],
  ['helpDialog', 'helpClose'],
];

/** Open a dialog and wait for one of its buttons. `accept` may return undefined to keep it open. */
function runDialog<T>(id: string, okId: string, cancelId: string, focusId: string, accept: () => T | undefined, cancelled: T): Promise<T> {
  return new Promise(resolve => {
    const previous = document.activeElement as HTMLElement | null;
    const finish = (value: T) => {
      show(id, false);
      button(okId).onclick = null;
      button(cancelId).onclick = null;
      previous?.focus();
      resolve(value);
    };
    button(okId).onclick = () => {
      const value = accept();
      if (value !== undefined) finish(value);
    };
    button(cancelId).onclick = () => finish(cancelled);
    show(id, true);
    el(focusId).focus();
  });
}

function askConfirm(title: string, message: string, okLabel: string): Promise<boolean> {
  el('confirmTitle').textContent = title;
  el('confirmMsg').textContent = message;
  button('confirmOk').textContent = okLabel;
  return runDialog('confirmDialog', 'confirmOk', 'confirmCancel', 'confirmCancel', () => true, false);
}

async function askPassphrase(title: string, message: string): Promise<string | null> {
  const field = input('askInput');
  el('askTitle').textContent = title;
  el('askMsg').textContent = message;
  field.value = '';
  const value = await runDialog<string | null>(
    'askDialog', 'askSubmit', 'askCancel', 'askInput', () => field.value || undefined, null);
  field.value = '';
  return value;
}

/** The secret for a complete tune, or undefined after saying how many notes are missing. */
function readPad(pad: TunePad, length: number, complain: (message: string) => void): string | undefined {
  if (pad.notes.length === length) return tuneSecret(pad.notes);
  complain(`The tune has ${length} notes, and you've played ${pad.notes.length}.`);
  return undefined;
}

async function askTune(title: string, message: string, length: number): Promise<string | null> {
  el('tuneTitle').textContent = title;
  el('tuneMsg').textContent = message;
  setError('tuneError', '');
  askPad.setSound(false);
  askPad.setLength(length);
  const secret = await runDialog<string | null>('tuneDialog', 'tuneOk', 'tuneCancel', 'askPad',
    () => readPad(askPad, length, problem => setError('tuneError', problem)), null);
  askPad.clear();
  return secret;
}

/** Ask for whatever opens this key. */
async function askKeySecret(title: string, name: string): Promise<string | null> {
  return await lockOf(name) === 'tune'
    ? askTune(title, `Play the tune for "${name}".`, TUNE_LENGTH)
    : askPassphrase(title, `Type the passphrase for "${name}".`);
}

// Credential integrity hash
async function computeIntegrityHash(cred: MusikeyCredential): Promise<string> {
  const data = JSON.stringify({
    userId: cred.userId,
    scrambledSong: cred.scrambledSong,
    scale: cred.scale,
    rootNote: cred.rootNote,
    createdTimestamp: cred.createdTimestamp,
    version: cred.version,
  });
  const encoder = new TextEncoder();
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(data));
  const bytes = new Uint8Array(hash);
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

// Constant-time string comparison (renderer — no timingSafeEqual available)
function constantTimeCompare(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function verifyIntegrity(cred: MusikeyCredential): Promise<boolean> {
  if (!cred.integrityHash) return true; // Legacy credential
  const expected = await computeIntegrityHash(cred);
  return constantTimeCompare(cred.integrityHash, expected);
}

// --- MIDI helpers ---

/** Detect the best-matching scale from pitch classes in recorded events */
function detectScale(events: import('../core/types').MusikeyEvent[]): { scale: MusikeyScale; rootNote: number } {
  // Count pitch class frequencies
  const pcCounts = new Array(12).fill(0);
  for (const e of events) {
    pcCounts[e.note % 12]++;
  }

  // Root note = most frequent pitch class
  let rootNote = 0;
  let maxCount = 0;
  for (let i = 0; i < 12; i++) {
    if (pcCounts[i] > maxCount) {
      maxCount = pcCounts[i];
      rootNote = i;
    }
  }

  // Score each scale by how many notes fit
  let bestScale = MusikeyScale.CHROMATIC;
  let bestScore = 0;

  for (const scaleKey of [
    MusikeyScale.PENTATONIC, MusikeyScale.MAJOR, MusikeyScale.MINOR,
    MusikeyScale.BLUES, MusikeyScale.DORIAN, MusikeyScale.MIXOLYDIAN,
  ]) {
    const intervals = SCALE_INTERVALS[scaleKey];
    let matched = 0;
    let total = 0;
    for (let pc = 0; pc < 12; pc++) {
      if (pcCounts[pc] === 0) continue;
      total += pcCounts[pc];
      const relative = ((pc - rootNote) % 12 + 12) % 12;
      if (intervals.includes(relative)) {
        matched += pcCounts[pc];
      }
    }
    const score = total > 0 ? matched / total : 0;
    if (score > bestScore) {
      bestScore = score;
      bestScale = scaleKey;
    }
  }

  // Only use detected scale if >= 70% of notes fit; otherwise chromatic
  if (bestScore < 0.7) bestScale = MusikeyScale.CHROMATIC;

  return { scale: bestScale, rootNote };
}

/** Estimate tempo from median inter-note interval */
function detectTempo(events: import('../core/types').MusikeyEvent[]): number {
  if (events.length < 2) return 120;
  const intervals: number[] = [];
  for (let i = 1; i < events.length; i++) {
    const gap = events[i].timestamp - events[i - 1].timestamp;
    if (gap > 0) intervals.push(gap);
  }
  if (intervals.length === 0) return 120;
  intervals.sort((a, b) => a - b);
  const median = intervals[Math.floor(intervals.length / 2)];
  // Convert median inter-note interval (ms) to BPM
  const bpm = Math.round(60000 / median);
  return Math.max(40, Math.min(200, bpm));
}

/** Build a MusikeySong from MIDI-recorded events */
function buildSongFromMidi(events: import('../core/types').MusikeyEvent[]): MusikeySong {
  const { scale, rootNote } = detectScale(events);
  const tempo = detectTempo(events);

  // Cap individual durations to uint16 max (65535ms)
  for (const e of events) {
    if (e.duration > 65535) e.duration = 65535;
  }

  // Normalize timestamps to fit uint16 range (0-65535) if total exceeds it.
  // The crypto pipeline serializes timestamps as uint16 — overflow would silently
  // wrap, corrupting playback after decrypt.
  // Use actual max end time across all events (polyphonic notes may overlap).
  let maxEndTime = 0;
  for (const e of events) {
    const end = e.timestamp + e.duration;
    if (end > maxEndTime) maxEndTime = end;
  }

  if (maxEndTime > 65535 && events.length > 0) {
    const timeScale = 65535 / maxEndTime;
    for (const e of events) {
      e.timestamp = Math.round(e.timestamp * timeScale);
      e.duration = Math.max(10, Math.round(e.duration * timeScale));
    }
  }

  let totalDuration = 0;
  for (const e of events) {
    const end = e.timestamp + e.duration;
    if (end > totalDuration) totalDuration = end;
  }

  const song: MusikeySong = {
    events,
    eventCount: events.length,
    totalDuration,
    scale,
    rootNote,
    tempo,
    entropyBits: 0,
  };
  song.entropyBits = calculateEntropy(song);
  return song;
}

function updateMidiCount(count: number): void {
  const left = MIN_MIDI_NOTES - count;
  el('midiNoteCount').textContent = left > 0
    ? `${count} notes so far, ${left} more to go`
    : `${count} notes. Stop whenever you like.`;
}

function setMidiMode(on: boolean): void {
  midiMode = on;
  show('midiControls', on);
  show('songOptions', !on);
  show('enrollBtn', !on);
  const toggle = button('midiBtn');
  toggle.setAttribute('aria-pressed', String(on));
  toggle.textContent = on ? 'Let MusiKey write the song instead' : 'Record my own song on a MIDI keyboard';
  el('midiNoteCount').textContent = `Play at least ${MIN_MIDI_NOTES} notes`;
}

async function toggleMidiMode(): Promise<void> {
  if (busy) return;
  setStatus('');
  if (midiMode) {
    setMidiMode(false);
    return;
  }

  if (!midiManager) {
    const manager = new MidiManager();
    if (!(await manager.init())) {
      setStatus("MusiKey can't use MIDI keyboards on this computer right now.", 'error');
      return;
    }
    midiManager = manager;
  }

  const devices = midiManager.getInputs();
  if (devices.length === 0) {
    setStatus('No MIDI keyboard found. Plug one in and try again.', 'warn');
    return;
  }
  const list = select('midiDevice');
  list.innerHTML = '';
  for (const device of devices) list.appendChild(new Option(device.name, device.id));
  setMidiMode(true);
}

async function handleMidiRecord(): Promise<void> {
  if (!midiManager) return;

  if (!midiManager.isRecording) {
    // Check the form first so a good performance isn't wasted
    if (!(await readCreateForm())) return;
    if (!midiManager.selectInput(select('midiDevice').value)) {
      setStatus('That keyboard is no longer connected. Plug it in and try again.', 'error');
      return;
    }
    midiManager.onNote = (note, velocity) => {
      highlightNote(note);
      playTone(note, velocity);
      updateMidiCount(midiManager!.noteCount);
    };
    midiManager.onEventCaptured = updateMidiCount;
    midiManager.startRecording();
    setBusy(true);
    button('midiRecordBtn').disabled = false;
    button('midiRecordBtn').textContent = 'Stop and create key';
    updateMidiCount(0);
    setStatus('Recording. Play your melody.', 'busy');
    return;
  }

  const events = midiManager.stopRecording();
  button('midiRecordBtn').textContent = 'Start recording';
  setBusy(false);

  if (events.length < MIN_MIDI_NOTES) {
    setStatus(`That was ${events.length} notes. Please play at least ${MIN_MIDI_NOTES}.`, 'error');
    return;
  }
  const song = buildSongFromMidi(events);
  if (song.entropyBits < 40) {
    setStatus('That melody would be too easy to guess. Try using more different notes.', 'error');
    return;
  }
  const analysis = analyze(song, config.musicalityThreshold);
  if (!analysis.isValidMusic) {
    setStatus("MusiKey couldn't recognise that as a melody. Try smaller steps between notes and a steadier rhythm.", 'error');
    return;
  }
  const form = await readCreateForm();
  if (form) await teachAndCreate(form.name, song, analysis, 'MIDI enrollment');
}

// --- Creating a key ---

function setReveal(toggle: HTMLButtonElement, reveal: boolean): void {
  for (const id of toggle.dataset.reveal!.split(' ')) input(id).type = reveal ? 'text' : 'password';
  toggle.textContent = reveal ? 'Hide' : 'Show';
}

/** Link an authenticator app, and only continue once it shows a correct code. */
function setUpCodes(name: string, songHash: string): Promise<boolean> {
  const setupKey = totpSetupKey(songHash);
  const label = encodeURIComponent(Array.from(name).slice(0, 20).join(''));
  drawQr(canvas('codeSetupQr'), `otpauth://totp/MusiKey:${label}?secret=${setupKey}&issuer=MusiKey`);
  el('codeSetupKey').textContent = setupKey.match(/.{1,4}/g)!.join(' ');
  const field = input('codeSetupInput');
  field.value = '';
  setError('codeSetupError', '');

  return new Promise(resolve => {
    const finish = (ok: boolean) => {
      show('codeSetupDialog', false);
      button('codeSetupOk').onclick = null;
      button('codeSetupCancel').onclick = null;
      el('codeSetupKey').textContent = '';
      canvas('codeSetupQr').width = 0;
      resolve(ok);
    };
    button('codeSetupCancel').onclick = () => finish(false);
    button('codeSetupOk').onclick = async () => {
      const code = field.value.trim();
      if (/^\d{6}$/.test(code) && await verifyTOTP(songHash, code)) {
        finish(true);
        return;
      }
      setError('codeSetupError', "That code isn't right. Wait for a new one and try again. If it keeps failing, check that your phone and computer show the same time.");
      field.select();
    };
    show('codeSetupDialog', true);
    field.focus();
  });
}

/** Read and check the create form. Shows what to fix and returns null if something is wrong. */
async function readCreateForm(): Promise<{ name: string } | null> {
  const name = input('username').value.trim();
  const problem = (message: string): null => {
    setStatus(message, 'error');
    input('username').focus();
    return null;
  };
  if (!name) return problem('Give your key a name first.');
  const users = await window.musikeyStore.listUsers();
  if (users.includes(name)) return problem(`You already have a key called "${name}". Pick a different name.`);
  return { name };
}

/** Teach the user their new tune, then lock the song with it. */
async function teachAndCreate(name: string, song: MusikeySong, analysis: MusikeyAnalysis, auditNote: string): Promise<void> {
  setStatus('');
  const secret = await learnTune('sign-in');
  if (secret) await createKey(name, secret, song, analysis, auditNote);
  else setStatus('Your key was not created.', 'warn');
}

/** Write songs until one passes the musicality check and fits the stored time range. */
function composeSong(): { song: MusikeySong; analysis: MusikeyAnalysis } | null {
  config.songLength = parseInt(select('songLength').value);
  config.preferredScale = parseInt(select('scale').value) as MusikeyScale;
  for (let i = 0; i < 500; i++) {
    const song = generateSong(config);
    const analysis = analyze(song, config.musicalityThreshold);
    if (analysis.isValidMusic && song.entropyBits >= 40 && song.totalDuration <= MAX_SONG_MS) return { song, analysis };
  }
  return null;
}

async function doEnroll(): Promise<void> {
  if (busy || midiMode) return;
  const form = await readCreateForm();
  if (!form) return;
  const composed = composeSong();
  if (!composed) {
    setStatus("MusiKey couldn't write a good song in that style. Try again, or pick another style.", 'error');
    return;
  }
  await teachAndCreate(form.name, composed.song, composed.analysis, 'Initial enrollment');
}

function serializeSong(song: MusikeySong): ArrayBuffer {
  const buffer = new ArrayBuffer(song.eventCount * 6);
  const view = new DataView(buffer);
  for (let i = 0; i < song.eventCount; i++) {
    const offset = i * 6;
    view.setUint8(offset, song.events[i].note);
    view.setUint8(offset + 1, song.events[i].velocity);
    view.setUint16(offset + 2, song.events[i].duration, true);
    view.setUint16(offset + 4, song.events[i].timestamp, true);
  }
  return buffer;
}

function hashSong(song: MusikeySong): Promise<ArrayBuffer> {
  return crypto.subtle.digest('SHA-256', serializeSong(song));
}

async function createKey(name: string, secret: string, song: MusikeySong, analysis: MusikeyAnalysis, auditNote: string): Promise<void> {
  setBusy(true);
  hideSong();
  show('backupNowBtn', false);

  try {
    const wantsCode = input('mfaTotp').checked;
    if (wantsCode) {
      setStatus('');
      if (!(await setUpCodes(name, bytesToBase64(await hashSong(song))))) {
        setStatus('Your key was not created, because the phone setup was cancelled.', 'warn');
        return;
      }
    }

    setStatus('Locking your song with your tune. This takes a few seconds.', 'busy');
    await new Promise(r => setTimeout(r, 100));
    const { scrambled, error } = await scramble(song, secret, config.scrambleIterations);
    if (error !== MusikeyError.OK) {
      setStatus("Your key couldn't be created because locking the song failed. Please try again.", 'error');
      return;
    }

    const mfa: NonNullable<MusikeyCredential['mfa']> = {};
    if (input('mfaChallengeResponse').checked) mfa.challengeResponse = true;
    if (wantsCode) mfa.totp = true;

    const credential: MusikeyCredential = {
      userId: name,
      lock: 'tune',
      scrambledSong: scrambled,
      scale: song.scale,
      rootNote: song.rootNote,
      createdTimestamp: Date.now(),
      lastAuthTimestamp: 0,
      lastFailedTimestamp: 0,
      authAttempts: 0,
      failedAttempts: 0,
      locked: false,
      version: 3,
      integrityHash: '',
      keyVersion: 1,
      authLevel: parseInt(select('authLevel').value) as AuthLevel,
      mfa: Object.keys(mfa).length > 0 ? mfa : undefined,
    };
    credential.zkpCommitment = await createCommitment(await hashSong(song));

    // WebAuthn registration: ECDSA P-256 key pair
    try {
      const { webauthnCredential } = await webauthnRegister(
        {
          rp: { id: 'musikey.local', name: 'MusiKey' },
          user: { id: name, name, displayName: name },
          challenge: webauthnChallenge(),
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          attestation: 'direct',
        },
        secret,
        config.scrambleIterations
      );
      credential.webauthn = webauthnCredential;
      credential.mfa = { ...credential.mfa, webauthnSignature: true };
    } catch {
      // Continue without WebAuthn
    }

    appendAuditEntry(credential, await createAuditEntry(
      'registration',
      credential.webauthn?.rpId || 'musikey.local',
      credential.webauthn?.credentialId || name,
      name, 0, auditNote
    ));
    credential.integrityHash = await computeIntegrityHash(credential);
    await window.musikeyStore.saveCredential(credential);

    el<HTMLFormElement>('createForm').reset();
    localStorage.setItem(LAST_KEY, name);
    if (midiMode) setMidiMode(false);
    await refreshUserList(name);

    await openSong(name, song, analysis);
    pulseSuccess();
    setStatus(`Your key "${name}" is ready, and this is its song. From now on, use the Sign in tab.`, 'ok');
    show('backupNowBtn', true);
  } catch {
    setStatus("Your key couldn't be saved. Please try again.", 'error');
  } finally {
    setBusy(false);
  }
}

// --- The song card ---

function bytesToBase64(buffer: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)));
}

async function drawPicture(song: MusikeySong, target: HTMLCanvasElement): Promise<string> {
  const hash = await hashSong(song);
  lastSongHash = bytesToBase64(hash);
  renderFingerprint(target.getContext('2d')!, await computeSongFingerprint(hash), target.width, target.height);
  return Array.from(new Uint8Array(hash).slice(0, 4)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function openSong(name: string, song: MusikeySong, analysis: MusikeyAnalysis): Promise<void> {
  lastSong = song;
  const code = await drawPicture(song, canvas('fingerprint'));
  el('songTitle').textContent = `${name}'s song`;

  const rows: [string, string][] = [
    ['Song randomness', `${song.entropyBits} bits`],
    ['Harmony', analysis.harmonicScore.toFixed(2)],
    ['Melody', analysis.melodyScore.toFixed(2)],
    ['Rhythm', analysis.rhythmScore.toFixed(2)],
    ['Notes in scale', analysis.scaleAdherence.toFixed(2)],
    ['Overall musicality (0.70 to pass)', analysis.overallMusicality.toFixed(2)],
    ['Picture code', code],
    ['Protection', 'PBKDF2, Argon2id, AES-256-GCM, ECDSA P-256'],
  ];
  const tech = el('techDetails');
  tech.innerHTML = '';
  for (const [label, value] of rows) {
    const row = document.createElement('div');
    for (const text of [label, value]) {
      const span = document.createElement('span');
      span.textContent = text;
      row.appendChild(span);
    }
    tech.appendChild(row);
  }

  show('songCard', true);
  startPlayback();

  // Don't keep the unlocked song in memory for long
  if (songClearTimeout) clearTimeout(songClearTimeout);
  songClearTimeout = setTimeout(() => {
    hideSong();
    if (!busy) setStatus('Your song has been put away. Sign in to hear it again.');
  }, 60000);
}

function hideSong(): void {
  if (songClearTimeout) clearTimeout(songClearTimeout);
  songClearTimeout = null;
  stopPlayback();
  lastSong = null;
  lastSongHash = null;
  show('songCard', false);
}

function startPlayback(): void {
  if (!lastSong) return;
  button('playBtn').textContent = 'Stop';
  player.onNote = (_idx, event) => {
    highlightNote(event.note);
    triggerNote(event.note, event.velocity);
  };
  player.onComplete = () => { button('playBtn').textContent = 'Play'; };
  player.play(lastSong);
}

function stopPlayback(): void {
  player.stop();
  resetPiano();
  resetVisualizer();
  button('playBtn').textContent = 'Play';
}

// --- Signing in ---

/** Seconds left before another try is allowed (doubles with each wrong try). */
function getCooldownRemaining(credential: MusikeyCredential): number {
  if (!credential.lastFailedTimestamp || credential.failedAttempts === 0) return 0;
  const backoffSeconds = Math.pow(2, Math.min(credential.failedAttempts, 5));
  const elapsed = (Date.now() - credential.lastFailedTimestamp) / 1000;
  return Math.max(0, backoffSeconds - elapsed);
}

function stopCooldown(): void {
  if (cooldownInterval) clearInterval(cooldownInterval);
  cooldownInterval = null;
  if (!busy) button('authBtn').disabled = false;
}

function startCooldown(seconds: number, reason: string, triesLeft: number): void {
  stopCooldown();
  let remaining = Math.ceil(seconds);
  const tries = triesLeft === 1 ? '1 try left before this key locks.' : `${triesLeft} tries left before this key locks.`;
  const tick = () => {
    if (remaining <= 0) {
      stopCooldown();
      setStatus(`${reason} ${tries} You can try again now.`, 'warn');
      focusSignin();
      return;
    }
    button('authBtn').disabled = true;
    setStatus(`${reason} ${tries} You can try again in ${remaining}s.`, 'error');
    remaining--;
  };
  tick();
  cooldownInterval = setInterval(tick, 1000);
}

function lockedMessage(name: string): string {
  return `"${name}" is locked after ${config.maxFailedAttempts} wrong tries and can't be opened any more.`;
}

/** Count a wrong try, then lock the key or start the waiting time. */
async function recordFailure(credential: MusikeyCredential, reason: string): Promise<SignInResult> {
  credential.failedAttempts++;
  credential.lastFailedTimestamp = Date.now();
  shakeFailure();
  if (credential.failedAttempts >= config.maxFailedAttempts) {
    credential.locked = true;
    (credential as any)._selfDestruct = true;
    await window.musikeyStore.saveCredential(credential);
    await refreshUserList();
    return { ok: false, show: () => setStatus(lockedMessage(credential.userId), 'error') };
  }
  await window.musikeyStore.saveCredential(credential);
  const wait = getCooldownRemaining(credential);
  return { ok: false, show: () => startCooldown(wait, reason, config.maxFailedAttempts - credential.failedAttempts) };
}

function askSongQuestion(challenge: MusicChallenge): Promise<boolean> {
  return new Promise(resolve => {
    const options = el('challengeOptions');
    const finish = (ok: boolean) => {
      show('challengeDialog', false);
      button('challengeCancel').onclick = null;
      resolve(ok);
    };
    el('challengeQuestion').textContent = challenge.question;
    options.innerHTML = '';
    for (const option of challenge.options) {
      const choice = document.createElement('button');
      choice.className = 'btn btn-accent';
      choice.textContent = option;
      choice.onclick = () => finish(verifyChallenge(challenge, option));
      options.appendChild(choice);
    }
    button('challengeCancel').onclick = () => finish(false);
    show('challengeDialog', true);
    (options.firstElementChild as HTMLElement).focus();
  });
}

async function askCode(): Promise<boolean> {
  const field = input('totpInput');
  field.value = '';
  const code = await runDialog<string | null>('totpDialog', 'totpSubmit', 'totpCancel', 'totpInput',
    () => /^\d{6}$/.test(field.value.trim()) ? field.value.trim() : undefined, null);
  return code !== null && lastSongHash !== null && verifyTOTP(lastSongHash, code);
}

/** Extra steps chosen when the key was made. Returns what went wrong, or null if all passed. */
async function runExtraSteps(credential: MusikeyCredential, song: MusikeySong): Promise<string | null> {
  if (credential.mfa?.challengeResponse) {
    const challenge = generateChallenge(song);
    if (challenge) {
      const start = challenge.fragment[0].timestamp;
      const events = challenge.fragment.map(e => ({ ...e, timestamp: e.timestamp - start }));
      const last = events[events.length - 1];
      const fragmentPlayer = new MusikeyPlayer();
      fragmentPlayer.play({ ...song, events, eventCount: events.length, totalDuration: last.timestamp + last.duration });
      const ok = await askSongQuestion(challenge);
      fragmentPlayer.stop();
      if (!ok) return "That wasn't the right answer about your song, so you're not signed in.";
    }
  }
  if (credential.mfa?.totp && !(await askCode())) {
    return "That code wasn't right, so you're not signed in.";
  }
  return null;
}

async function doAuthenticate(): Promise<void> {
  if (busy || cooldownInterval) return;
  const name = selectedKey();
  if (!name) return;
  let secret: string | undefined;
  if (signinLock === 'tune') {
    secret = readPad(signinPad, TUNE_LENGTH, message => setStatus(message, 'error'));
  } else {
    secret = input('signinPass').value || undefined;
    if (!secret) setStatus('Type your passphrase first.', 'error');
  }
  if (!secret) {
    focusSignin();
    return;
  }

  setBusy(true);
  hideSong();
  signinPad.clear();
  const result = await tryAuthenticate(name, secret);
  input('signinPass').value = '';
  setBusy(false);
  result.show();
}

interface SignInResult {
  ok: boolean;
  show: () => void; // tells the user, once the form is usable again
}

async function tryAuthenticate(name: string, secret: string): Promise<SignInResult> {
  try {
    return await authenticate(name, secret);
  } catch {
    return { ok: false, show: () => setStatus('Something went wrong while signing in. Please try again.', 'error') };
  }
}

/** Runs every sign-in check in order. */
async function authenticate(name: string, secret: string): Promise<SignInResult> {
  const fail = (message: string): SignInResult => {
    shakeFailure();
    return { ok: false, show: () => setStatus(message, 'error') };
  };

  const credential = await window.musikeyStore.getCredential(name);
  if (!credential) return fail(`MusiKey couldn't find the key "${name}".`);
  if (credential.locked) return fail(lockedMessage(name));

  const cooldown = getCooldownRemaining(credential);
  if (cooldown > 0) {
    return { ok: false, show: () => startCooldown(cooldown, `Too soon after a wrong ${credential.lock ?? 'passphrase'}.`, config.maxFailedAttempts - credential.failedAttempts) };
  }
  if (!(await verifyIntegrity(credential))) {
    return fail('This key has been changed or damaged, so MusiKey won\'t open it. If you have a backup, restore it.');
  }

  setStatus('Unlocking your song. This takes a few seconds.', 'busy');
  randomize();
  await new Promise(r => setTimeout(r, 100));

  credential.authAttempts++;
  const { song, error } = await descramble(credential.scrambledSong, secret);
  if (error !== MusikeyError.OK || !song) return recordFailure(credential, `That ${credential.lock ?? 'passphrase'} isn't right.`);

  // Restore song metadata from credential
  song.scale = credential.scale;
  song.rootNote = credential.rootNote;
  song.entropyBits = calculateEntropy(song);

  // Basic level skips the musicality check
  const authLevel = credential.authLevel || AuthLevel.STANDARD;
  const analysis = analyze(song, config.musicalityThreshold);
  if (authLevel >= AuthLevel.STANDARD && !analysis.isValidMusic) {
    return recordFailure(credential, "The song in this key didn't pass its check.");
  }

  // Key rotation: re-encrypt with fresh salt + Argon2id for forward secrecy
  credential.failedAttempts = 0;
  credential.lastAuthTimestamp = Date.now();
  const needsMigration = !credential.scrambledSong.kdfType || credential.scrambledSong.kdfType === 'pbkdf2-scrypt';
  const { scrambled: rotated, error: rotateError } = await reencrypt(song, secret, config.scrambleIterations);
  if (rotateError === MusikeyError.OK) {
    credential.scrambledSong = rotated;
    credential.keyVersion = (credential.keyVersion || 0) + 1;
    if (needsMigration) credential.version = 3;
    credential.integrityHash = await computeIntegrityHash(credential);
  }

  // High level: the user confirms the picture
  await drawPicture(song, canvas('fingerprintDialogCanvas'));
  if (authLevel >= AuthLevel.HIGH) {
    const matches = await runDialog('fingerprintDialog', 'fpConfirm', 'fpDeny', 'fpDeny', () => true, false);
    if (!matches) return fail("You said the picture didn't match, so you're not signed in.");
  }

  const extraProblem = await runExtraSteps(credential, song);
  if (extraProblem) return fail(extraProblem);

  // ZKP verification
  if (credential.zkpCommitment && !(await verifyCommitment(await hashSong(song), credential.zkpCommitment))) {
    return fail("The song doesn't match this key, so you're not signed in.");
  }

  // WebAuthn assertion: ECDSA signature verification
  let cloneWarning = false;
  if (credential.webauthn) {
    const signatureProblem = "This key's signature check failed, so you're not signed in.";
    try {
      const challenge = webauthnChallenge();
      const { response } = await webauthnAuthenticate(
        { rpId: credential.webauthn.rpId, challenge },
        credential.webauthn, secret, config.scrambleIterations
      );
      const result = await verifyAssertion(
        response, credential.webauthn.publicKeyJwk, challenge,
        credential.webauthn.rpId, credential.webauthn.signCount
      );

      if (!result.verified) {
        appendAuditEntry(credential, await createAuditEntry(
          'auth_failure', credential.webauthn.rpId, credential.webauthn.credentialId,
          name, credential.webauthn.signCount, 'ECDSA signature verification failed',
          credential.auditLog
        ));
        credential.integrityHash = await computeIntegrityHash(credential);
        await window.musikeyStore.saveCredential(credential);
        return fail(signatureProblem);
      }

      cloneWarning = result.cloneWarning;
      credential.webauthn.signCount = result.newSignCount;
      try {
        credential.webauthn = await reencryptPrivateKey(credential.webauthn, secret, config.scrambleIterations);
      } catch {
        // Private key re-encryption failed — keep existing encryption
      }
      if (cloneWarning) {
        appendAuditEntry(credential, await createAuditEntry(
          'counter_mismatch', credential.webauthn.rpId, credential.webauthn.credentialId,
          name, result.newSignCount, 'Possible credential clone detected', credential.auditLog
        ));
      }
    } catch {
      return fail(signatureProblem);
    }
  }

  for (const [action, detail] of [
    ['authentication', `Key rotation v${credential.keyVersion}`],
    ['key_rotation', `Rotated to keyVersion ${credential.keyVersion}`],
  ] as const) {
    appendAuditEntry(credential, await createAuditEntry(
      action,
      credential.webauthn?.rpId || 'musikey.local',
      credential.webauthn?.credentialId || name,
      name, credential.webauthn?.signCount, detail, credential.auditLog
    ));
  }
  credential.integrityHash = await computeIntegrityHash(credential);
  await window.musikeyStore.saveCredential(credential);

  await openSong(name, song, analysis);
  localStorage.setItem(LAST_KEY, name);
  pulseSuccess();
  return {
    ok: true,
    show: () => cloneWarning
      ? setStatus(`You're signed in as "${name}", but this key may have been copied and used somewhere else.`, 'warn')
      : setStatus(`You're signed in as "${name}".`, 'ok'),
  };
}

// --- Backups and key settings ---

async function saveFile(suggestedName: string, data: string, done: string): Promise<void> {
  const filePath = await window.musikeyStore.showSaveDialog(suggestedName);
  if (!filePath) {
    setStatus('Backup cancelled.');
    return;
  }
  const ok = await window.musikeyStore.writeFile(filePath, data);
  if (ok) {
    show('backupNowBtn', false);
    setStatus(done, 'ok');
  }
  else setStatus("The backup couldn't be saved there. Try a different folder.", 'error');
}

async function doExport(): Promise<void> {
  const name = selectedKey();
  const json = await window.musikeyStore.exportCredential(name);
  if (!json) {
    setStatus(`MusiKey couldn't find the key "${name}".`, 'error');
    return;
  }
  await saveFile(`${name}-quick-copy.musikey`, json, `"${name}" is copied. This copy only opens on this computer.`);
}

async function doBackupAll(): Promise<void> {
  setStatus('');
  const secret = await learnTune('recovery');
  if (!secret) {
    setStatus('Backup cancelled.');
    return;
  }
  setStatus('Preparing your backup.', 'busy');
  const count = (await window.musikeyStore.listUsers()).length;
  const text = await window.musikeyStore.createBackup(secret);
  await saveFile('musikey-backup.musikey', text,
    `Backed up ${count} ${count === 1 ? 'key' : 'keys'}. You can restore this file on any computer with MusiKey, using its recovery tune.`);
}

/** Replace the passphrase on an older key with a tune, including on everything connected to it. */
async function doSwitchToTune(): Promise<void> {
  if (busy || cooldownInterval) return;
  const name = selectedKey();
  const passphrase = await askPassphrase('Switch to a tune', `Type the passphrase for "${name}" one last time.`);
  if (!passphrase) return;

  setBusy(true);
  hideSong();
  let done = () => setStatus(`"${name}" couldn't be switched. It still opens with its passphrase.`, 'error');
  try {
    const result = await tryAuthenticate(name, passphrase);
    if (!result.ok) {
      done = result.show;
      return;
    }
    hideSong();
    setStatus('');
    const secret = await learnTune('sign-in');
    if (!secret) {
      done = () => setStatus(`"${name}" still opens with its passphrase.`, 'warn');
      return;
    }
    setStatus('Changing the lock. This takes a few seconds.', 'busy');
    // Everything is locked again first and saved in one go, so a problem part-way changes nothing
    const credential = (await window.musikeyStore.getCredential(name))!;
    const { song } = await descramble(credential.scrambledSong, passphrase);
    const { scrambled, error } = await reencrypt(song!, secret, config.scrambleIterations);
    if (error !== MusikeyError.OK) throw new Error('Locking failed');
    credential.scrambledSong = scrambled;
    if (credential.webauthn) {
      credential.webauthn = await reencryptPrivateKey(credential.webauthn, passphrase, config.scrambleIterations, secret);
    }
    const services = [];
    for (const service of credential.services ?? []) {
      services.push(await reencryptPrivateKey(service, passphrase, config.scrambleIterations, secret));
    }
    if (credential.services) credential.services = services;
    credential.lock = 'tune';
    appendAuditEntry(credential, await createAuditEntry('lock_changed', credential.webauthn?.rpId || 'musikey.local',
      credential.webauthn?.credentialId || name, name, credential.webauthn?.signCount, 'Passphrase replaced by a tune', credential.auditLog));
    credential.integrityHash = await computeIntegrityHash(credential);
    await window.musikeyStore.saveCredential(credential);
    await refreshUserList(name);
    done = () => {
      setStatus(`"${name}" now opens with your tune. Make a new backup, because older ones still use the passphrase.`, 'ok');
      show('backupNowBtn', true);
    };
  } catch {
    // The saved key hasn't been touched
  } finally {
    setBusy(false);
    done();
  }
}

/** Ask before a restore replaces keys that are already here. */
async function confirmReplacing(names: string[]): Promise<boolean> {
  const existing = await window.musikeyStore.listUsers();
  const replacing = names.filter(name => existing.includes(name));
  if (replacing.length === 0) return true;
  const ok = await askConfirm(
    'Replace existing keys?',
    `You already have: ${replacing.join(', ')}. Restoring replaces them with the versions in the backup.`,
    'Replace');
  if (!ok) setStatus('Nothing was restored.');
  return ok;
}

async function finishRestore(restored: number, total: number, firstName?: string): Promise<void> {
  hideSong();
  await refreshUserList(firstName);
  if (restored === total) setStatus(`Restored ${restored} ${restored === 1 ? 'key' : 'keys'}. Sign in the same way as before.`, 'ok');
  else setStatus(`Restored ${restored} of ${total} keys. The others were damaged.`, 'warn');
}

/** Restore a full backup, a quick copy of one key, or a full backup from an older version. */
async function doRestore(): Promise<void> {
  const text = await window.musikeyStore.showOpenDialog();
  if (!text) return;

  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  if (parsed?.format === 'musikey-backup') {
    const byTune = parsed.lock === 'tune';
    const secret = byTune
      ? await askTune('Play the recovery tune', "It's on the paper you kept when you made this backup.", RECOVERY_LENGTH)
      : await askPassphrase('Enter the backup password', "It's the one you chose when you made this backup.");
    if (!secret) return;
    setStatus('Opening your backup.', 'busy');
    const names = await window.musikeyStore.openBackup(text, secret);
    if (!names) {
      setStatus(`The backup couldn't be opened. Check the ${byTune ? 'recovery tune' : 'password'} and try again.`, 'error');
      return;
    }
    if (!(await confirmReplacing(names))) {
      await window.musikeyStore.forgetBackup();
      return;
    }
    await finishRestore(await window.musikeyStore.restoreBackup(), names.length, names[0]);
    return;
  }

  let credentials: any[];
  if (typeof parsed?.data === 'string' && typeof parsed?.integrityHash === 'string') {
    const password = await askPassphrase('Enter the backup password', "It's the one you chose when you made this backup.");
    if (!password) return;
    setStatus('Opening your backup.', 'busy');
    const result = await importSyncBundle(text, password);
    if (!result.credentials) {
      setStatus("The backup couldn't be opened. Check the password and try again.", 'error');
      return;
    }
    credentials = result.credentials;
  } else if (typeof parsed?.userId === 'string') {
    if (parsed.madeOn && parsed.madeOn !== await window.musikeyStore.getDeviceId()) {
      setStatus('This quick copy only opens on the computer where it was made. On that computer, use "Back up all" to make a file that opens here.', 'error');
      return;
    }
    credentials = [parsed];
  } else {
    setStatus("That file isn't a MusiKey backup.", 'error');
    return;
  }

  if (!(await confirmReplacing(credentials.map(credential => credential?.userId)))) return;
  let restored = 0;
  for (const credential of credentials) {
    if (await window.musikeyStore.importCredential(JSON.stringify(credential))) restored++;
  }
  await finishRestore(restored, credentials.length, credentials[0]?.userId);
}

async function doDelete(): Promise<void> {
  const name = selectedKey();
  const ok = await askConfirm(
    `Delete "${name}"?`,
    "This removes the key and its connected apps and websites from this computer. Without a backup, you can't get it back.",
    'Delete key');
  if (!ok) return;
  await window.musikeyStore.deleteCredential(name);
  hideSong();
  await refreshUserList();
  setStatus(`"${name}" was deleted.`);
}

async function showActivity(): Promise<void> {
  const name = selectedKey();
  const credential = await window.musikeyStore.getCredential(name);
  const log = credential?.auditLog || [];
  const summary = await getAuditSummary(log);
  const content = el('auditContent');
  content.innerHTML = '';
  el('auditTitle').textContent = `Activity for ${name}`;

  const addRow = (text: string, time: string, bad: boolean) => {
    const row = document.createElement('div');
    row.className = bad ? 'audit-row bad' : 'audit-row';
    const label = document.createElement('span');
    label.textContent = text;
    const when = document.createElement('time');
    when.textContent = time;
    row.append(label, when);
    content.appendChild(row);
  };
  if (!summary.chainValid) addRow('Warning: this history has been changed or damaged', '', true);
  // key_rotation happens on every sign-in, so it would only repeat the row above it
  const entries = log.filter(entry => entry.action !== 'key_rotation').slice(-20).reverse();
  for (const entry of entries) {
    const service = entry.action.startsWith('service_') ? `: ${entry.rpId}` : '';
    addRow((ACTIVITY_LABELS[entry.action] || entry.action) + service,
      new Date(entry.timestamp).toLocaleString(),
      entry.action === 'auth_failure' || entry.action === 'counter_mismatch');
  }
  if (entries.length === 0) addRow('Nothing recorded yet', '', false);
  await runDialog('auditDialog', 'auditClose', 'auditClose', 'auditClose', () => true, true);
}

// --- Connected apps and websites ---

async function loadServices(): Promise<void> {
  const name = selectedKey();
  const services = name ? await window.musikeyStore.getServices(name) : [];
  const list = el('serviceList');
  list.innerHTML = '';
  el('serviceBadge').textContent = String(services.length);
  if (services.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = 'Nothing connected yet. Apps and websites that support MusiKey can use this key to sign you in.';
    list.appendChild(empty);
  }

  for (const service of services) {
    const card = document.createElement('div');
    card.className = 'service-card';
    const info = document.createElement('div');
    info.className = 'service-card-info';
    const title = document.createElement('strong');
    title.textContent = service.serviceName;
    const detail = document.createElement('div');
    detail.className = 'hint';
    const last = service.lastAuthAt ? `last used ${new Date(service.lastAuthAt).toLocaleDateString()}` : 'not used yet';
    detail.textContent = service.kind === 'passkey' ? `Passkey for ${service.userId}, ${last}` : `${service.rpId}, ${last}`;
    info.append(title, detail);

    const test = document.createElement('button');
    test.className = 'btn btn-quiet';
    test.textContent = 'Test';
    test.onclick = () => testService(service);
    const remove = document.createElement('button');
    remove.className = 'btn btn-danger';
    remove.textContent = 'Remove';
    remove.onclick = () => removeService(service);
    // Passkeys are tested by the website itself
    test.hidden = service.kind === 'passkey';
    card.append(info, test, remove);
    list.appendChild(card);
  }
}

async function logServiceEvent(name: string, action: 'service_auth' | 'service_register' | 'service_remove', rpId: string, id: string, signCount: number | undefined, detail: string): Promise<void> {
  const credential = await window.musikeyStore.getCredential(name);
  if (!credential) return;
  appendAuditEntry(credential, await createAuditEntry(action, rpId, id, name, signCount, detail, credential.auditLog));
  credential.integrityHash = await computeIntegrityHash(credential);
  await window.musikeyStore.saveCredential(credential);
}

async function testService(service: any): Promise<void> {
  if (busy) return;
  const name = selectedKey();
  const passphrase = await askKeySecret(`Test ${service.serviceName}`, name);
  if (!passphrase) return;

  setBusy(true);
  setStatus(`Testing ${service.serviceName}.`, 'busy');
  try {
    // Create, sign and verify a challenge locally, as the service would
    const challenge = generateProtocolChallenge(service.rpId);
    const { assertion, newSignCount } = await signProtocolChallenge(challenge, service, passphrase, config.scrambleIterations);
    const result = await verifyProtocolAssertion(
      assertion, service.publicKeyJwk, challenge.challenge, service.rpId,
      service.signCount, challenge.nonce, challenge.timestamp
    );
    service.signCount = newSignCount;
    service.lastAuthAt = Date.now();
    await window.musikeyStore.saveService(name, service);
    await logServiceEvent(name, 'service_auth', service.rpId, service.credentialId, newSignCount,
      `Test auth: ${service.serviceName} — ${result.verified ? 'PASS' : 'FAIL'}`);
    await loadServices();
    if (result.verified) setStatus(`Your key for ${service.serviceName} works. This test didn't contact ${service.rpId}.`, 'ok');
    else setStatus(`The test for ${service.serviceName} failed. Try removing it and connecting it again.`, 'error');
  } catch {
    setStatus(`The test for ${service.serviceName} didn't work. Check your tune or passphrase and try again.`, 'error');
  } finally {
    setBusy(false);
  }
}

async function removeService(service: any): Promise<void> {
  if (busy) return;
  const name = selectedKey();
  const ok = await askConfirm(`Remove ${service.serviceName}?`,
    "You won't be able to use this key to sign in there unless you connect it again.", 'Remove');
  if (!ok) return;
  await window.musikeyStore.removeService(name, service.serviceId);
  await logServiceEvent(name, 'service_remove', service.rpId, service.serviceId, undefined, `Removed service: ${service.serviceName}`);
  await loadServices();
  setStatus(`${service.serviceName} was removed.`);
}

function setError(id: string, message: string): void {
  el(id).textContent = message;
  show(id, message !== '');
}

/** Open the connect dialog. When an app asked for it, `requestId` is answered with the outcome. */
function openServiceDialog(request: any = {}, requestId: string | null = null): void {
  const name = selectedKey();
  if (requestId && !name) {
    window.musikeyStore.sendProtocolRegisterResponse({ requestId, error: 'No key available' });
    setStatus('An app asked to connect, but you need to create a key first.', 'warn');
    return;
  }
  input('serviceRegName').value = request.serviceName || '';
  input('serviceRegRpId').value = request.rpId || '';
  input('serviceRegUserId').value = request.userId || '';
  input('serviceRegEndpoint').value = request.endpoint || '';
  textarea('serviceRegUri').value = '';
  setError('serviceRegError', '');
  el('regTitle').textContent = requestId
    ? `${request.serviceName} wants to connect to "${name}"`
    : 'Connect an app or website';

  button('serviceRegCancel').onclick = () => {
    show('serviceRegDialog', false);
    if (requestId) window.musikeyStore.sendProtocolRegisterResponse({ requestId, error: 'denied' });
  };
  button('serviceRegSubmit').onclick = () => submitService(name, requestId);
  show('serviceRegDialog', true);
  input('serviceRegName').focus();
}

async function submitService(name: string, requestId: string | null): Promise<void> {
  if (busy) return;
  const link = textarea('serviceRegUri').value.trim();
  let rpId = input('serviceRegRpId').value.trim();
  let serviceName = input('serviceRegName').value.trim();
  let serviceUser = input('serviceRegUserId').value.trim() || name;
  let endpoint = input('serviceRegEndpoint').value.trim() || undefined;
  if (link) {
    const parsed = parseProtocolUri(link);
    if (!parsed || parsed.type !== 'register' || !parsed.rpId) {
      setError('serviceRegError', "That link isn't a MusiKey connect link.");
      return;
    }
    rpId = parsed.rpId;
    serviceName = parsed.serviceName || rpId;
    serviceUser = parsed.userId || name;
    endpoint = parsed.endpoint;
  }
  if (!rpId || !serviceName) {
    setError('serviceRegError', 'Fill in the name and web address.');
    return;
  }
  setError('serviceRegError', '');
  const passphrase = await askKeySecret(`Connect ${serviceName}`, name);
  if (!passphrase) return;

  show('serviceRegDialog', false);
  setBusy(true);
  setStatus(`Connecting ${serviceName}.`, 'busy');
  try {
    const { registration } = await registerWithService(rpId, serviceName, serviceUser, passphrase, config.scrambleIterations, endpoint);
    await window.musikeyStore.saveService(name, registration);
    await logServiceEvent(name, 'service_register', rpId, registration.credentialId, 0, `Registered: ${serviceName}`);
    if (requestId) {
      window.musikeyStore.sendProtocolRegisterResponse({
        requestId,
        registration: {
          protocol: 'musikey-v1',
          type: 'registration',
          rpId: registration.rpId,
          userId: registration.userId,
          publicKeyJwk: registration.publicKeyJwk,
          credentialId: registration.credentialId,
        },
      });
    }
    await loadServices();
    setStatus(`${serviceName} is connected. Use Test to check it works.`, 'ok');
  } catch {
    if (requestId) window.musikeyStore.sendProtocolRegisterResponse({ requestId, error: 'Registration failed' });
    setStatus(`${serviceName} couldn't be connected. Please try again.`, 'error');
  } finally {
    setBusy(false);
  }
}

/** Sign-in request: pasted by hand when `challenge` is null, otherwise sent by an app on this computer. */
function openChallengeDialog(challenge: ProtocolChallenge | null, requestId: string | null): void {
  const name = selectedKey();
  if (requestId && !name) {
    window.musikeyStore.sendProtocolChallengeResponse({ requestId, error: 'No key available' });
    setStatus('An app asked you to sign in, but you need to create a key first.', 'warn');
    return;
  }
  const approve = button('challengeApproveBtn');
  const deny = button('challengeDenyBtn');
  const link = textarea('manualChallengeUri');
  link.value = '';
  link.hidden = challenge !== null;
  approve.hidden = false;
  deny.textContent = challenge ? 'Deny' : 'Cancel';
  setError('challengeError', '');
  show('challengeResponseOutput', false);
  el('challengeApprovalMsg').textContent = challenge ? `Sign in to ${challenge.rpId}?` : 'Answer a sign-in request';

  const details = el('challengeDetails');
  details.innerHTML = '';
  const about = document.createElement('p');
  about.textContent = challenge
    ? `An app on this computer asked at ${new Date(challenge.timestamp * 1000).toLocaleTimeString()}. Only approve if you just tried to sign in. Your key "${name}" will be used.`
    : `Your key "${name}" will be used.`;
  details.appendChild(about);

  let answered = false;
  deny.onclick = () => {
    show('serviceChallengeDialog', false);
    if (requestId && !answered) window.musikeyStore.sendProtocolChallengeResponse({ requestId, error: 'denied' });
  };
  approve.onclick = async () => {
    let request = challenge;
    if (!request) {
      const parsed = parseProtocolUri(link.value.trim());
      if (!parsed || parsed.type !== 'auth') {
        setError('challengeError', "That isn't a MusiKey sign-in link.");
        return;
      }
      request = {
        protocol: 'musikey-v1',
        type: 'challenge',
        rpId: parsed.rpId,
        challenge: parsed.challenge || '',
        nonce: parsed.nonce || '',
        timestamp: Math.floor(Date.now() / 1000),
        callback: parsed.callback,
      };
    }
    approve.disabled = true;
    try {
      const assertion = await signRequest(name, request);
      if (!assertion) return;
      answered = true;
      if (requestId) window.musikeyStore.sendProtocolChallengeResponse({ requestId, assertion });
      setStatus(`Sign-in approved for ${request.rpId}.`, 'ok');
      if (requestId) {
        show('serviceChallengeDialog', false);
      } else {
        textarea('challengeResponseText').value = JSON.stringify(assertion, null, 2);
        show('challengeResponseOutput', true);
        approve.hidden = true;
        deny.textContent = 'Close';
      }
    } finally {
      approve.disabled = false;
    }
  };
  show('serviceChallengeDialog', true);
  (challenge ? deny : link).focus();
}

async function signRequest(name: string, request: ProtocolChallenge): Promise<any | null> {
  setError('challengeError', '');
  const services = await window.musikeyStore.getServices(name);
  const service = services.find((s: any) => s.rpId === request.rpId && s.kind !== 'passkey');
  if (!service) {
    setError('challengeError', `"${name}" isn't connected to ${request.rpId}. Connect it first.`);
    return null;
  }
  const passphrase = await askKeySecret(`Sign in to ${service.serviceName}`, name);
  if (!passphrase) return null;
  try {
    const { assertion, newSignCount } = await signProtocolChallenge(request, service, passphrase, config.scrambleIterations);
    service.signCount = newSignCount;
    service.lastAuthAt = Date.now();
    await window.musikeyStore.saveService(name, service);
    await logServiceEvent(name, 'service_auth', request.rpId, service.credentialId, newSignCount, `Auth: ${service.serviceName}`);
    await loadServices();
    return assertion;
  } catch {
    setError('challengeError', "That didn't work. Check your tune or passphrase and try again.");
    return null;
  }
}

// --- Passkeys for websites, asked for by the browser extension ---

let passkeyRequestId: string | null = null;

function answerPasskey(requestId: string, outcome: object): void {
  if (passkeyRequestId !== requestId) return;
  passkeyRequestId = null;
  window.musikeyStore.answerPasskey(requestId, outcome);
}

function anyDialogOpen(): boolean {
  return DIALOG_CANCEL.some(([id]) => !el(id).hidden);
}

async function onBrowserConnect(requestId: string): Promise<void> {
  if (busy || anyDialogOpen()) {
    window.musikeyStore.answerPasskey(requestId, { outcome: 'denied' });
    return;
  }
  passkeyRequestId = requestId;
  window.musikeyStore.showForPasskey();
  const ok = await askConfirm('Connect your browser?',
    'This lets the MusiKey browser extension ask for your passkeys. Only connect if you just clicked Connect in the extension.', 'Connect');
  answerPasskey(requestId, { outcome: ok ? 'ok' : 'denied' });
  if (ok) setStatus('Your browser is connected. Websites can now offer to use MusiKey as a passkey.', 'ok');
}

interface PasskeyChoice {
  name: string;
  service: any | null; // null when making a new passkey
}

async function findPasskeys(match: (service: any) => boolean): Promise<PasskeyChoice[]> {
  const found: PasskeyChoice[] = [];
  for (const name of await window.musikeyStore.listUsers()) {
    for (const service of await window.musikeyStore.getServices(name)) {
      if (service.kind === 'passkey' && match(service)) found.push({ name, service });
    }
  }
  return found;
}

async function onPasskeyRequest(requestId: string, request: PasskeyRequest): Promise<void> {
  const creating = request.type === 'create';
  // "native" hands the request back to the browser without bothering the user
  const native = () => window.musikeyStore.answerPasskey(requestId, { outcome: 'native' });
  if (busy || anyDialogOpen()) return native();

  const choices: PasskeyChoice[] = creating
    ? (await window.musikeyStore.listUsers()).map(name => ({ name, service: null }))
    : await findPasskeys(service => service.rpId === request.rpId
      && (request.allow.length === 0 || request.allow.includes(service.credentialId)));
  if (choices.length === 0 || busy || anyDialogOpen()) return native();

  passkeyRequestId = requestId;
  el('passkeyTitle').textContent = creating ? `Create a passkey for ${request.host}?` : `Sign in to ${request.host}?`;
  el('passkeyMsg').textContent = creating
    ? `You'll be able to sign in there as "${request.userName}" with MusiKey.`
    : 'Only continue if you just asked to sign in there.';
  el('passkeyKeyLabel').textContent = creating ? 'Save it in' : 'Sign in as';
  const list = select('passkeyKey');
  list.innerHTML = '';
  choices.forEach((choice, i) => list.appendChild(
    new Option(choice.service ? `${choice.service.userId} (key: ${choice.name})` : choice.name, String(i))));
  const preferred = choices.findIndex(choice => choice.name === selectedKey());
  if (preferred >= 0) list.value = String(preferred);
  button('passkeyOk').textContent = creating ? 'Create passkey' : 'Sign in';
  const pass = input('passkeyPass');
  let lock: Lock = 'tune';
  const showLock = async () => {
    const { name } = choices[parseInt(list.value)];
    const found = await lockOf(name);
    if (name !== choices[parseInt(list.value)].name) return;
    lock = found;
    pass.value = '';
    passkeyPad.clear();
    setError('passkeyError', '');
    show('passkeyTuneField', lock === 'tune');
    show('passkeyPassField', lock === 'passphrase');
  };
  await showLock();
  if (passkeyRequestId !== requestId) return; // the website stopped waiting
  passkeyPad.setSound(false);
  list.onchange = showLock;
  button('passkeyOther').onclick = () => {
    answerPasskey(requestId, { outcome: 'native' });
    button('passkeyCancel').click();
  };

  window.musikeyStore.showForPasskey();
  const secret = await runDialog<string | null>('passkeyDialog', 'passkeyOk', 'passkeyCancel', lock === 'tune' ? 'passkeyPad' : 'passkeyPass',
    () => lock === 'tune'
      ? readPad(passkeyPad, TUNE_LENGTH, message => setError('passkeyError', message))
      : pass.value || undefined, null);
  pass.value = '';
  passkeyPad.clear();
  if (!secret) return answerPasskey(requestId, { outcome: 'denied' });

  const { name, service } = choices[parseInt(list.value)];
  stopCooldown();
  showTab('signin');
  select('userList').value = name;
  await updateSigninLock();
  setBusy(true);
  hideSong();
  // The full sign-in, so wrong tries count, the key can lock, and any extra steps are asked for
  const result = await tryAuthenticate(name, secret);
  let done = result.show;
  try {
    if (!result.ok) {
      answerPasskey(requestId, { outcome: 'denied' });
    } else if (passkeyRequestId !== requestId) {
      done = () => setStatus(`${request.host} stopped waiting, so nothing was sent to it.`, 'warn');
    } else if (creating) {
      done = await finishCreatingPasskey(requestId, request, name, secret);
    } else {
      const credential = await usePasskey(request, service, secret, config.scrambleIterations);
      service.lastAuthAt = Date.now();
      await window.musikeyStore.saveService(name, service);
      await logServiceEvent(name, 'service_auth', request.rpId, service.credentialId, undefined, 'Passkey sign-in');
      answerPasskey(requestId, { outcome: 'ok', credential });
      done = () => setStatus(`Approved. ${request.host} is signing you in as "${service.userId}".`, 'ok');
    }
  } catch {
    answerPasskey(requestId, { outcome: 'denied' });
    done = () => setStatus(`The passkey for ${request.host} couldn't be used. Please try again.`, 'error');
  }
  setBusy(false);
  await loadServices();
  updateKeyTools();
  done();
}

async function finishCreatingPasskey(requestId: string, request: PasskeyRequest, name: string, secret: string): Promise<() => void> {
  const existing = await findPasskeys(service => service.rpId === request.rpId && request.exclude.includes(service.credentialId));
  if (existing.length > 0) {
    answerPasskey(requestId, { outcome: 'exists' });
    return () => setStatus(`You already have a passkey for this account at ${request.host}, in "${existing[0].name}".`, 'warn');
  }
  // One passkey per account and key: a new one replaces the old
  const previous = (await window.musikeyStore.getServices(name)).find((service: any) =>
    service.kind === 'passkey' && service.rpId === request.rpId && service.userHandle === request.userHandle);
  const { service, credential } = await createPasskey(request, secret, config.scrambleIterations, previous?.serviceId);
  await window.musikeyStore.saveService(name, service);
  await logServiceEvent(name, 'service_register', request.rpId, service.credentialId, undefined, 'Passkey created');
  answerPasskey(requestId, { outcome: 'ok', credential });
  return () => setStatus(`Your passkey for ${request.host} is saved in "${name}". Make a new backup so it's included.`, 'ok');
}

function onPasskeyCancelled(requestId: string): void {
  if (passkeyRequestId !== requestId) return;
  passkeyRequestId = null;
  if (!el('passkeyDialog').hidden) button('passkeyCancel').click();
  else if (!el('confirmDialog').hidden) button('confirmCancel').click();
}

// --- Start-up ---

function openHelp(): void {
  localStorage.setItem(HELP_SEEN_KEY, '1');
  runDialog('helpDialog', 'helpClose', 'helpClose', 'helpClose', () => true, true);
}

function animate(): void {
  const now = performance.now();
  const delta = now - lastTime;
  lastTime = now;
  updatePiano(delta);
  updateVisualizer(delta);
  if (!el('songCard').hidden) {
    const piano = canvas('piano');
    const bars = canvas('visualizer');
    renderPiano(piano.getContext('2d')!, piano.width, piano.height);
    renderVisualizer(bars.getContext('2d')!, bars.width, bars.height);
  }
  requestAnimationFrame(animate);
}

function onEnter(fieldId: string, buttonId: string): void {
  input(fieldId).addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      button(buttonId).click();
    }
  });
}

/** Keep Tab inside the open dialog, and make Escape press its cancel button. */
function onDialogKeys(e: KeyboardEvent): void {
  if (e.key !== 'Escape' && e.key !== 'Tab') return;
  const open = DIALOG_CANCEL.find(([id]) => !el(id).hidden);
  if (!open) return;
  if (e.key === 'Escape') {
    button(open[1]).click();
    return;
  }
  const items = Array.from(el(open[0]).querySelectorAll<HTMLElement>('button, input, select, textarea, summary'))
    .filter(item => item.offsetParent !== null && item.tabIndex >= 0 && !(item as HTMLButtonElement).disabled);
  if (items.length === 0) return;
  const index = items.indexOf(document.activeElement as HTMLElement);
  if (e.shiftKey && index <= 0) {
    e.preventDefault();
    items[items.length - 1].focus();
  } else if (!e.shiftKey && (index === -1 || index === items.length - 1)) {
    e.preventDefault();
    items[0].focus();
  }
}

export async function initApp(): Promise<void> {
  const makePad = (id: string, submitId: string) =>
    new TunePad(el(id), { length: TUNE_LENGTH, sound: false, onSubmit: () => button(submitId).click() });
  signinPad = makePad('signinPad', 'authBtn');
  askPad = makePad('askPad', 'tuneOk');
  passkeyPad = makePad('passkeyPad', 'passkeyOk');
  initPads(() => {
    const open = DIALOG_CANCEL.find(([id]) => !el(id).hidden);
    return open ? el(open[0]) : null;
  });

  for (const [value, label] of SCALE_CHOICES) {
    const isDefault = value === DEFAULT_CONFIG.preferredScale;
    select('scale').appendChild(new Option(label, String(value), isDefault, isDefault));
  }

  button('tabSignin').onclick = () => switchTab('signin');
  button('tabCreate').onclick = () => switchTab('create');
  button('goCreateBtn').onclick = () => switchTab('create');
  button('helpBtn').onclick = openHelp;

  el('signinForm').addEventListener('submit', e => { e.preventDefault(); doAuthenticate(); });
  el('createForm').addEventListener('submit', e => { e.preventDefault(); doEnroll(); });
  document.querySelectorAll<HTMLButtonElement>('[data-reveal]').forEach(toggle => {
    toggle.onclick = () => setReveal(toggle, toggle.textContent === 'Show');
  });

  select('userList').onchange = async () => {
    stopCooldown();
    setStatus('');
    hideSong();
    await updateSigninLock();
    focusSignin();
    await loadServices();
  };
  button('playBtn').onclick = () => { if (player.isPlaying) stopPlayback(); else startPlayback(); };
  button('midiBtn').onclick = toggleMidiMode;
  button('midiRecordBtn').onclick = handleMidiRecord;

  for (const type of ['keydown', 'keyup'] as const) {
    input('signinPass').addEventListener(type, e => show('capsHint', e.getModifierState('CapsLock')));
  }
  input('signinPass').addEventListener('blur', () => show('capsHint', false));

  button('backupNowBtn').onclick = doBackupAll;
  button('exportBtn').onclick = doExport;
  button('syncExportBtn').onclick = doBackupAll;
  button('importBtn').onclick = doRestore;
  button('auditBtn').onclick = showActivity;
  button('switchBtn').onclick = doSwitchToTune;
  button('deleteBtn').onclick = doDelete;
  button('addServiceBtn').onclick = () => openServiceDialog();
  button('manualChallengeBtn').onclick = () => openChallengeDialog(null, null);
  button('challengeResponseCopy').onclick = () => {
    // The app only grants MIDI permission, so navigator.clipboard is blocked here
    textarea('challengeResponseText').select();
    button('challengeResponseCopy').textContent = document.execCommand('copy') ? 'Copied' : 'Press Ctrl+C';
    setTimeout(() => { button('challengeResponseCopy').textContent = 'Copy'; }, 2000);
  };

  // Requests from apps on this computer, via the local protocol server
  window.musikeyStore.onProtocolChallenge(({ requestId, challenge }) => openChallengeDialog(challenge, requestId));
  window.musikeyStore.onProtocolRegister(({ requestId, request }) => openServiceDialog(request, requestId));

  window.musikeyStore.onPasskeyConnect(({ requestId }) => onBrowserConnect(requestId));
  window.musikeyStore.onPasskeyRequest(({ requestId, request }) => onPasskeyRequest(requestId, request));
  window.musikeyStore.onPasskeyCancel(onPasskeyCancelled);

  onEnter('passkeyPass', 'passkeyOk');
  onEnter('totpInput', 'totpSubmit');
  onEnter('codeSetupInput', 'codeSetupOk');
  onEnter('askInput', 'askSubmit');
  document.addEventListener('keydown', onDialogKeys);

  const users = await refreshUserList(localStorage.getItem(LAST_KEY) ?? undefined);
  showTab(users.length > 0 ? 'signin' : 'create');
  if (users.length > 0) focusSignin();
  else input('username').focus();
  if (localStorage.getItem(HELP_SEEN_KEY) !== '1') openHelp();
  animate();
}
