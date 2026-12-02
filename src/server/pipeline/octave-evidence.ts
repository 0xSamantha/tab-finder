import type { DetectedNote } from '../../shared/types';
import type { NoteEvent } from '../tab/place';

export interface OctaveEvidenceOptions {
  /** Never move a note below this MIDI pitch. */
  minMidi: number;
  /** `octaveBelow.frame / frame` needed to move a note down. */
  frameRatio: number;
  /** Optional `octaveBelow.onset / onset` floor. */
  onsetRatio?: number;
}

export interface OctaveEvidenceResult {
  events: NoteEvent[];
  shifted: number;
}

/**
 * Measured on the reference song: a report is the second harmonic rather than
 * the note when the model keeps at least 30 % of its own frame activation an
 * octave below, and at least 40 % of its own onset activation there. On the
 * Intro and Second Chorus that corrected octave agreement without changing any
 * pitch class; lower frame ratios started moving genuine high notes.
 */
export const BASS_OCTAVE_EVIDENCE = {
  frameRatio: 0.3,
  onsetRatio: 0.4,
} as const;

const key = (midi: number, start: number): string => `${midi}:${Math.round(start * 1000)}`;

/**
 * Move notes down an octave when the model's own evidence says the reported
 * pitch is the harmonic of a lower note.
 *
 * This runs *after* cleanup on purpose. Applying the same decision to raw
 * detections changes which note survives `preferLowest`, so the pitch-class
 * sequence shifts for reasons unrelated to octave. Here the note set and its
 * order are already fixed; only pitches move, and each move is backed by the
 * model's frame/onset activation one octave below at the reported onset.
 */
export function applyOctaveEvidence(
  events: NoteEvent[],
  sources: DetectedNote[],
  options: OctaveEvidenceOptions,
): OctaveEvidenceResult {
  const byNote = new Map<string, DetectedNote>();
  for (const note of sources) {
    const id = key(note.midi, note.start);
    if (!byNote.has(id)) byNote.set(id, note);
  }

  let shifted = 0;
  const out = events.map((event) => {
    // Bass lines are monophonic; a chord has no single source to judge.
    if (event.pitches.length !== 1) return event;
    const pitch = event.pitches[0] as number;
    const down = pitch - 12;
    if (down < options.minMidi) return event;

    const source = byNote.get(key(pitch, event.start));
    if (!source || source.frame === undefined || source.octaveBelow === undefined) return event;

    const frameSupport = source.frame > 1e-6 ? source.octaveBelow.frame / source.frame : 0;
    if (frameSupport < options.frameRatio) return event;

    if (options.onsetRatio !== undefined) {
      const ownOnset = source.onset ?? 0;
      const onsetSupport = ownOnset > 1e-6 ? source.octaveBelow.onset / ownOnset : 0;
      if (onsetSupport < options.onsetRatio) return event;
    }

    shifted++;
    return { ...event, pitches: [down] };
  });

  return { events: out, shifted };
}
