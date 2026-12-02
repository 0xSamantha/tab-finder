import type { TabNoteMark } from '../../../src/shared/types';

/** The count-in is three beats — the "1, 2, 3" the brief asks for. */
export const COUNT_IN_BEATS = 3;

/** A note stays lit at least this long, so short notes are still visible. */
const MIN_LIT_SECONDS = 0.2;

/** …and at most this long, so a long sustain does not follow you down the page. */
const MAX_LIT_SECONDS = 2;

/** Tolerances for comparing times that went through JSON (millisecond rounding). */
const EPSILON = 1e-3;

/** A beat is folded into this window, so the count-in is at a human tempo. */
const MIN_BEAT_SECONDS = 60 / 180;
const MAX_BEAT_SECONDS = 60 / 70;

/**
 * Seconds per beat of the transcribed timeline at a given playback speed.
 *
 * The sheet's `stepSeconds` is the beat the renderer detected, which is already
 * a musical tempo; folding it by octaves into a window a person would actually
 * tap is a safety net for the cases where it is not (a drum-and-bass line read
 * at double speed, or a ballad read at half). Slowing playback then stretches
 * the beat, so the count-in stretches with it.
 */
export function beatSecondsFor(stepSeconds: number, rate = 1): number {
  const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
  const step = Number.isFinite(stepSeconds) && stepSeconds > 0 ? stepSeconds : 0.25;
  let beat = step;
  while (beat < MIN_BEAT_SECONDS) beat *= 2;
  while (beat > MAX_BEAT_SECONDS) beat /= 2;
  return beat / safeRate;
}

/** Real seconds between pressing Play and the song starting. */
export function countInSeconds(stepSeconds: number, options: { countIn: boolean; rate?: number }): number {
  if (!options.countIn) return 0;
  return COUNT_IN_BEATS * beatSecondsFor(stepSeconds, options.rate ?? 1);
}

/** The tempo the player shows, which follows the playback speed. */
export function tempoBpm(stepSeconds: number, rate = 1): number {
  return Math.round(60 / beatSecondsFor(stepSeconds, rate));
}

/** `m:ss`, for system headers and the transport readout. */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * Indices of the notes that are sounding at `time`.
 *
 * Tab is a grid, so "the current note" means the most recent column: every note
 * that shares the last onset at or before `time`, kept lit for its own duration
 * (clamped) so that a rest actually goes dark instead of holding the previous
 * chord forever.
 */
export function activeMarkIndices(marks: TabNoteMark[], time: number): number[] {
  if (marks.length === 0 || !Number.isFinite(time)) return [];

  let onset = Number.NEGATIVE_INFINITY;
  for (const mark of marks) {
    if (mark.start <= time + EPSILON && mark.start > onset) onset = mark.start;
  }
  if (onset === Number.NEGATIVE_INFINITY) return [];

  const active: number[] = [];
  for (let i = 0; i < marks.length; i++) {
    const mark = marks[i] as TabNoteMark;
    if (Math.abs(mark.start - onset) > EPSILON) continue;
    const lit = Math.min(MAX_LIT_SECONDS, Math.max(MIN_LIT_SECONDS, mark.duration));
    if (time - mark.start <= lit) active.push(i);
  }
  return active;
}

/** Index of the system on screen at `time` (the last one that has started). */
export function blockAt(blockTimes: number[], time: number): number {
  let index = 0;
  for (let i = 0; i < blockTimes.length; i++) {
    if ((blockTimes[i] as number) <= time + EPSILON) index = i;
  }
  return index;
}

/** Stable key for a set of marks, so React can skip untouched systems. */
export function markKey(marks: TabNoteMark[], indices: number[], block: number): string {
  const parts: string[] = [];
  for (const index of indices) {
    const mark = marks[index];
    if (!mark || mark.block !== block) continue;
    parts.push(`${mark.string}:${mark.column}:${mark.length}`);
  }
  return parts.join('|');
}
