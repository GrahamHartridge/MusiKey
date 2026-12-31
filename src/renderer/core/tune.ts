// The secret that opens a key: a random tune, played from memory. Only the notes and their order
// count, not the octave or the timing. MusiKey always picks the notes, because tunes people choose
// themselves are usually ones that others know too.

export const TUNE_LENGTH = 16;     // 12^16 tunes, about 57 bits
export const RECOVERY_LENGTH = 24; // about 86 bits, for backup files that may be copied anywhere
export const PHRASE_LENGTH = 4;

export const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

export function newTune(length: number): number[] {
  const tune: number[] = [];
  while (tune.length < length) {
    const byte = crypto.getRandomValues(new Uint8Array(1))[0];
    if (byte < 252) tune.push(byte % 12); // 252 = 21 * 12, so every note is equally likely
  }
  return tune;
}

/** The text that goes into the key derivation in place of a passphrase. Changing it breaks every key. */
export function tuneSecret(tune: number[]): string {
  return `musikey-tune-1:${tune.join('-')}`;
}
