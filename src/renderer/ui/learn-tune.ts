// Gives the user a new tune and makes sure they have it before anything is locked with it.
import { newTune, tuneSecret, PHRASE_LENGTH, RECOVERY_LENGTH, TUNE_LENGTH } from '../core/tune';
import { drawNotes, TunePad } from './tune-pad';

const el = (id: string) => document.getElementById(id)!;
const button = (id: string) => el(id) as HTMLButtonElement;

/** One thing to play: the notes from `from` to `to`, looking or from memory. */
interface Step { from: number; to: number; look: boolean }

const WORDING = {
  'sign-in': {
    title: 'Your secret tune',
    intro: 'These 16 notes open your key, so make sure nobody is watching or listening. You\'ll learn them 4 at a time. Until you know them, keep a copy on paper, away from this computer.',
    recall: 'Now play it from memory.',
  },
  recovery: {
    title: 'Your recovery tune',
    intro: 'These 24 notes open this backup. You don\'t need to learn them. Print them or write them down, and keep them somewhere safe, apart from the backup file.',
    recall: 'Play the notes from your paper copy, to check it\'s right.',
  },
};

let pad: TunePad | null = null;

function stepsFor(length: number, learning: boolean): Step[] {
  if (!learning) return [{ from: 0, to: length, look: false }];
  const steps: Step[] = [];
  for (let end = PHRASE_LENGTH; end <= length; end += PHRASE_LENGTH) {
    steps.push({ from: end - PHRASE_LENGTH, to: end, look: true }, { from: 0, to: end, look: false });
  }
  return steps;
}

function printTune(tune: number[]): void {
  drawNotes(el('printNotes'), tune);
  el('printDate').textContent = `Made on ${new Date().toLocaleDateString()}`;
  window.print();
}

/** Resolves to the secret for the new tune, or null if the user cancelled. */
export function learnTune(kind: 'sign-in' | 'recovery'): Promise<string | null> {
  const learning = kind === 'sign-in';
  const words = WORDING[kind];
  const length = learning ? TUNE_LENGTH : RECOVERY_LENGTH;
  const steps = stepsFor(length, learning);
  let tune = newTune(length);
  let step = -1; // -1 is the introduction
  let peeking = false;
  let timers: ReturnType<typeof setTimeout>[] = [];

  return new Promise(resolve => {
    const previous = document.activeElement as HTMLElement | null;
    const say = (message: string, bad = false) => {
      el('learnFeedback').textContent = message;
      el('learnFeedback').className = bad ? 'error-text' : 'good-text';
    };
    const stop = () => { timers.forEach(clearTimeout); timers = []; };
    const part = () => step < 0 ? tune : tune.slice(steps[step].from, steps[step].to);

    const draw = () => {
      const intro = step < 0;
      const looking = intro || steps[step].look || peeking;
      drawNotes(el('learnNotes'), part(), !looking);
      el('learnTitle').textContent = words.title;
      el('learnMsg').textContent = intro ? words.intro
        : steps[step].look ? 'Play these notes.'
        : peeking ? 'Play it with the notes showing, then try again without them.'
        : words.recall;
      el('learnStep').textContent = intro || !learning ? '' : `Step ${step + 1} of ${steps.length}`;
      el('learnNew').hidden = !intro;
      el('learnPrint').hidden = learning || !intro;
      el('learnSkip').hidden = intro || step === steps.length - 1;
      el('learnShow').hidden = intro || looking;
      el('learnPlay').hidden = !looking;
      el('learnNext').hidden = !intro;
      pad!.enabled = true;
      pad!.setLength(intro ? 0 : part().length);
    };

    const go = (next: number) => {
      stop();
      step = next;
      peeking = false;
      draw();
      pad!.host.focus();
    };

    const finish = (secret: string | null) => {
      stop();
      el('learnDialog').hidden = true;
      for (const id of ['learnNotes', 'printNotes']) el(id).innerHTML = '';
      pad!.setLength(0);
      tune = [];
      previous?.focus();
      resolve(secret);
    };

    const onNote = (note: number) => {
      const wanted = part();
      if (note !== wanted[pad!.notes.length - 1]) {
        say('Not quite. Start this part again.', true);
        pad!.clear();
        return;
      }
      say('');
      if (!pad!.full) return;
      pad!.enabled = false; // a short pause, so the last note is heard and seen
      timers.push(setTimeout(() => {
        if (peeking) {
          say('Good. Now without looking.');
          go(step);
        } else if (step === steps.length - 1) {
          finish(tuneSecret(tune));
        } else {
          say('Well done.');
          go(step + 1);
        }
      }, 400));
    };

    pad ??= new TunePad(el('learnPad'), { length: 0, sound: true, light: true, onNote: note => currentOnNote(note) });
    currentOnNote = onNote;
    say('');

    button('learnNew').onclick = () => { stop(); tune = newTune(length); draw(); };
    button('learnPrint').onclick = () => printTune(tune);
    button('learnPlay').onclick = () => {
      stop();
      part().forEach((note, i) => timers.push(setTimeout(() => pad!.demonstrate(note), i * 450)));
    };
    button('learnShow').onclick = () => { peeking = true; say(''); draw(); };
    button('learnSkip').onclick = () => { say(''); go(steps.length - 1); };
    button('learnNext').onclick = () => go(0);
    button('learnCancel').onclick = () => finish(null);
    el('learnDialog').hidden = false;
    draw();
    button('learnNext').focus();
  });
}

let currentOnNote: (note: number) => void = () => {};
