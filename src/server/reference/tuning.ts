/**
 * Decide which fretboard a reference tab is written on.
 *
 * `tuning_as_provided` is free text and sometimes contradicts the staff (`D G
 * B E` on a four-line bass tab). Only unambiguous retunes and an explicit
 * `tuning_id` are honoured; everything else falls back to the instrument's
 * standard tuning, which is what the staff itself is drawn in.
 */
import type { Instrument } from '../../shared/types';
import { getTuning, type Tuning } from '../../shared/tunings';

export interface TuningSource {
  tuning: string;
  instrument: Instrument;
  tuningId?: string;
}

export function resolveTuning(record: TuningSource): Tuning {
  if (record.tuningId) {
    const explicit = getTuning(record.tuningId, record.instrument);
    if (explicit.id === record.tuningId) return explicit;
  }

  const text = record.tuning.toLowerCase();
  const guitar = record.instrument === 'guitar';
  if (/\bdrop\s*d\b/.test(text)) {
    return getTuning(guitar ? 'guitar-6-drop-d' : 'bass-4-drop-d', record.instrument);
  }
  if (/\bdrop\s*c\b/.test(text)) return getTuning('bass-4-drop-c', record.instrument);
  if (/\beb\b|half[ -]?step|½|semitone/.test(text)) {
    return getTuning(guitar ? 'guitar-6-eb' : 'bass-4-eb', record.instrument);
  }
  if (/\bd\s+standard\b/.test(text)) return getTuning('bass-4-d-standard', record.instrument);
  // Compact `DGBE` is an explicit request; spaced `D G B E` is too often UG's
  // guitar header pasted above an EADG bass staff, so it stays ambiguous.
  if (!guitar && /\bdgbe\b/.test(text)) return getTuning('bass-4-dgbe', record.instrument);
  if (!guitar && /\b6[- ]?string\b/.test(text)) return getTuning('bass-6', record.instrument);
  if (!guitar && /\b5[- ]?string\b/.test(text)) return getTuning('bass-5', record.instrument);
  if (guitar && /\b7[- ]?string\b/.test(text)) return getTuning('guitar-7', record.instrument);
  return getTuning(undefined, record.instrument);
}
