// A one-octave piano for playing a tune by mouse, touch, computer keyboard or MIDI keyboard.
import { NOTE_NAMES, PHRASE_LENGTH } from '../core/tune';

const LETTERS = ['A', 'W', 'S', 'E', 'D', 'F', 'T', 'G', 'Y', 'H', 'U', 'J'];
const BLACK = [1, 3, 6, 8, 10];
const WHITE_COUNT = 7;

let audio: AudioContext | null = null;

/** Play a short, soft tone. */
export function playTone(note: number, velocity = 90): void {
  if (!audio) audio = new AudioContext();
  if (audio.state === 'suspended') audio.resume();
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  const now = audio.currentTime;
  osc.type = 'sine';
  osc.frequency.value = 440 * Math.pow(2, (note - 69) / 12);
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime((velocity / 127) * 0.2, now + 0.01);
  gain.gain.linearRampToValueAtTime(0, now + 0.3);
  osc.connect(gain).connect(audio.destination);
  osc.start(now);
  osc.stop(now + 0.3);
}

/** Write notes in groups of four, the way they are taught. */
export function drawNotes(target: HTMLElement, tune: number[], hidden = false): void {
  target.innerHTML = '';
  for (let start = 0; start < tune.length; start += PHRASE_LENGTH) {
    const group = document.createElement('span');
    group.className = 'phrase';
    for (const note of tune.slice(start, start + PHRASE_LENGTH)) {
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.textContent = hidden ? '?' : NOTE_NAMES[note];
      group.appendChild(chip);
    }
    target.appendChild(group);
  }
}

interface PadOptions {
  length: number;
  sound: boolean;
  /** Light up keys as they are played. Off when signing in, so a glance at the screen shows less. */
  light?: boolean;
  onNote?: (note: number) => void;
  onSubmit?: () => void;
}

const pads: TunePad[] = [];
let topDialog: () => HTMLElement | null = () => null;

export class TunePad {
  notes: number[] = [];
  enabled = true;
  private keys: HTMLButtonElement[] = [];
  private dots = document.createElement('div');
  private soundButton: HTMLButtonElement;

  constructor(readonly host: HTMLElement, private options: PadOptions) {
    host.classList.add('pad');
    host.tabIndex = -1;
    host.setAttribute('role', 'group');
    this.dots.className = 'pad-dots';
    this.dots.setAttribute('role', 'img');

    const board = document.createElement('div');
    board.className = 'pad-keys';
    let whites = 0;
    NOTE_NAMES.forEach((name, note) => {
      const key = document.createElement('button');
      const black = BLACK.includes(note);
      key.type = 'button';
      key.tabIndex = -1; // the letters do the same job without 12 extra Tab stops
      key.className = black ? 'pad-key black' : 'pad-key';
      key.dataset.note = String(note);
      key.setAttribute('aria-label', `${name.replace('♯', ' sharp')}, letter ${LETTERS[note]}`);
      if (black) key.style.left = `${(whites / WHITE_COUNT) * 100}%`;
      else whites++;
      const letter = document.createElement('small');
      letter.textContent = LETTERS[note];
      key.append(name, letter);
      key.onclick = () => this.play(note);
      this.keys.push(key);
      board.appendChild(key);
    });

    const small = (text: string, action: () => void) => {
      const made = document.createElement('button');
      made.type = 'button';
      made.className = 'btn btn-quiet';
      made.textContent = text;
      made.onclick = action;
      return made;
    };
    this.soundButton = small('', () => this.setSound(!this.options.sound));
    const tools = document.createElement('div');
    tools.className = 'row';
    tools.append(
      small('Undo', () => this.undo()),
      small('Clear', () => this.clear()),
      this.soundButton,
    );
    host.append(this.dots, board, tools);
    this.setSound(options.sound);
    this.drawDots();
    pads.push(this);
  }

  /** How many notes to collect. With 0, the piano can be tried out but nothing is collected. */
  setLength(length: number): void {
    this.options.length = length;
    this.clear();
  }

  get full(): boolean {
    return this.notes.length === this.options.length;
  }

  undo(): void {
    this.notes.pop();
    this.drawDots();
  }

  clear(): void {
    this.notes = [];
    this.drawDots();
  }

  setSound(on: boolean): void {
    this.options.sound = on;
    this.soundButton.textContent = on ? 'Sound: on' : 'Sound: off';
    this.soundButton.setAttribute('aria-pressed', String(on));
  }

  /** Let the user see and hear a note without playing it for them. */
  demonstrate(note: number): void {
    if (this.options.sound) playTone(60 + note);
    const key = this.keys[note];
    key.classList.add('lit');
    setTimeout(() => key.classList.remove('lit'), 280);
  }

  play(note: number): void {
    if (!this.enabled) return;
    if (this.options.light) this.demonstrate(note);
    else if (this.options.sound) playTone(60 + note);
    if (this.notes.length >= this.options.length) return;
    this.notes.push(note);
    this.drawDots();
    this.options.onNote?.(note);
  }

  submit(): void {
    this.options.onSubmit?.();
  }

  private drawDots(): void {
    const { length } = this.options;
    this.dots.hidden = length === 0;
    this.dots.setAttribute('aria-label', `${this.notes.length} of ${length} notes played`);
    this.dots.innerHTML = '';
    for (let i = 0; i < length; i++) {
      const dot = document.createElement('span');
      dot.className = i < this.notes.length ? 'dot on' : 'dot';
      this.dots.appendChild(dot);
    }
  }
}

function activePad(): TunePad | undefined {
  const dialog = topDialog();
  return pads.find(pad => pad.enabled && pad.host.offsetParent !== null && (!dialog || dialog.contains(pad.host)));
}

function onKey(e: KeyboardEvent): void {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const target = e.target as HTMLElement;
  if (target.matches?.('input, textarea, select')) return;
  const pad = activePad();
  if (!pad) return;
  const note = LETTERS.indexOf(e.key.toUpperCase());
  if (note >= 0) {
    e.preventDefault();
    if (!e.repeat) pad.play(note);
  } else if (e.key === 'Backspace') {
    e.preventDefault();
    pad.undo();
  } else if (e.key === 'Enter' && (target === pad.host || target === document.body || target.dataset.note !== undefined)) {
    e.preventDefault();
    pad.submit();
  }
}

/** Notes from any MIDI keyboard go to the piano on screen, whatever the octave. */
async function listenToMidi(): Promise<void> {
  try {
    const access = await navigator.requestMIDIAccess();
    const onMessage = (message: MIDIMessageEvent) => {
      const [status, note, velocity] = message.data ?? [];
      if ((status & 0xf0) === 0x90 && velocity > 0) activePad()?.play(note % 12);
    };
    const attach = () => access.inputs.forEach(port => port.addEventListener('midimessage', onMessage as EventListener));
    attach();
    access.addEventListener('statechange', attach);
  } catch {
    // No MIDI here. The other ways to play still work.
  }
}

export function initPads(getTopDialog: () => HTMLElement | null): void {
  topDialog = getTopDialog;
  document.addEventListener('keydown', onKey);
  listenToMidi();
}
