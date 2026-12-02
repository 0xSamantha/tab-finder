import type { Instrument } from './types';

export interface Tuning {
  id: string;
  label: string;
  instrument: Instrument;
  /**
   * Open-string MIDI notes in *display order*: index 0 is the top tab line
   * (highest-pitched string), the last index is the bottom line (lowest string).
   */
  openStrings: number[];
  /** A sensible default highest fret for this instrument. */
  defaultMaxFret: number;
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** MIDI note -> scientific pitch name, e.g. 40 -> "E2". */
export function midiToName(midi: number): string {
  const pc = ((midi % 12) + 12) % 12;
  return `${NAMES[pc]}${Math.floor(midi / 12) - 1}`;
}

export const TUNINGS: Tuning[] = [
  {
    id: 'bass-4',
    label: 'Bass · 4-string (E A D G)',
    instrument: 'bass',
    openStrings: [43, 38, 33, 28], // G2 D2 A1 E1
    defaultMaxFret: 21,
  },
  {
    id: 'bass-4-drop-d',
    label: 'Bass · 4-string drop D (D A D G)',
    instrument: 'bass',
    openStrings: [43, 38, 33, 26], // G2 D2 A1 D1
    defaultMaxFret: 21,
  },
  {
    id: 'bass-4-eb',
    label: 'Bass · 4-string Eb standard (½ step down)',
    instrument: 'bass',
    openStrings: [42, 37, 32, 27], // G#2 D#2 A#1 D#1
    defaultMaxFret: 21,
  },
  {
    id: 'bass-4-dgbe',
    label: 'Bass · 4-string DGBE (D G B E)',
    instrument: 'bass',
    openStrings: [40, 35, 31, 26], // E2 B1 G1 D1
    defaultMaxFret: 21,
  },
  {
    id: 'bass-4-d-standard',
    label: 'Bass · 4-string D standard (D G C F)',
    instrument: 'bass',
    openStrings: [41, 36, 31, 26], // F2 C2 G1 D1
    defaultMaxFret: 21,
  },
  {
    id: 'bass-4-drop-c',
    label: 'Bass · 4-string drop C (C G C F)',
    instrument: 'bass',
    openStrings: [41, 36, 31, 24], // F2 C2 G1 C1
    defaultMaxFret: 21,
  },
  {
    id: 'bass-5',
    label: 'Bass · 5-string (B E A D G)',
    instrument: 'bass',
    openStrings: [43, 38, 33, 28, 23], // G2 D2 A1 E1 B0
    defaultMaxFret: 21,
  },
  {
    id: 'bass-6',
    label: 'Bass · 6-string (B E A D G C)',
    instrument: 'bass',
    openStrings: [48, 43, 38, 33, 28, 23], // C3 G2 D2 A1 E1 B0
    defaultMaxFret: 21,
  },
  {
    id: 'guitar-6',
    label: 'Guitar · 6-string standard (E A D G B E)',
    instrument: 'guitar',
    openStrings: [64, 59, 55, 50, 45, 40], // E4 B3 G3 D3 A2 E2
    defaultMaxFret: 21,
  },
  {
    id: 'guitar-6-drop-d',
    label: 'Guitar · 6-string drop D (D A D G B E)',
    instrument: 'guitar',
    openStrings: [64, 59, 55, 50, 45, 38],
    defaultMaxFret: 21,
  },
  {
    id: 'guitar-6-eb',
    label: 'Guitar · 6-string Eb standard (½ step down)',
    instrument: 'guitar',
    openStrings: [63, 58, 54, 49, 44, 39],
    defaultMaxFret: 21,
  },
  {
    id: 'guitar-7',
    label: 'Guitar · 7-string (B E A D G B E)',
    instrument: 'guitar',
    openStrings: [64, 59, 55, 50, 45, 40, 35], // adds low B1
    defaultMaxFret: 21,
  },
];

export function getTuning(id: string | undefined, instrument: Instrument): Tuning {
  const match = TUNINGS.find((t) => t.id === id);
  if (match && match.instrument === instrument) return match;
  const fallback = TUNINGS.find((t) => t.instrument === instrument);
  if (!fallback) throw new Error(`No tuning defined for instrument "${instrument}"`);
  return fallback;
}

export function tuningsFor(instrument: Instrument): Tuning[] {
  return TUNINGS.filter((t) => t.instrument === instrument);
}

/** Human-readable string labels, top line first. */
export function tuningLabels(tuning: Tuning): string[] {
  return tuning.openStrings.map((midi) => midiToName(midi).replace(/-?\d+$/, ''));
}
