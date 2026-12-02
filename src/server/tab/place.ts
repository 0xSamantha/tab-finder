import type { PlacedNote, TabColumn } from '../../shared/types';
import type { Tuning } from '../../shared/tunings';

/** A group of pitches sounding together (a single note is a group of one). */
export interface NoteEvent {
  /** MIDI pitches, ascending. */
  pitches: number[];
  start: number;
  duration: number;
  velocity: number;
}

export interface Placement {
  /** Index into the tuning's openStrings (0 = top line / highest string). */
  string: number;
  fret: number;
  midi: number;
}

/** Fret-hand span considered comfortable without shifting. */
const COMFORTABLE_SPAN = 4;
/** How many candidate fingerings we keep per event before the DP runs. */
const MAX_CANDIDATES = 32;

export function placementsFor(midi: number, tuning: Tuning, maxFret: number): Placement[] {
  const out: Placement[] = [];
  for (let s = 0; s < tuning.openStrings.length; s++) {
    const fret = midi - (tuning.openStrings[s] as number);
    if (fret >= 0 && fret <= maxFret) out.push({ string: s, fret, midi });
  }
  return out;
}

/**
 * The fret the fretting hand has to reach for, or `null` when a fingering only
 * uses open strings. Open strings need no hand position at all, which is why
 * they are excluded here: it makes open-string notes free to reach.
 */
function handPosition(ps: Placement[]): number | null {
  let min = Infinity;
  for (const p of ps) if (p.fret > 0 && p.fret < min) min = p.fret;
  return min === Infinity ? null : min;
}

/** How far the fretting hand has to move between two fingerings, in frets. */
function handMove(prev: Placement[], cur: Placement[]): number {
  const a = handPosition(prev);
  const b = handPosition(cur);
  if (a === null || b === null) return 0;
  return Math.abs(a - b);
}

function fretSpan(ps: Placement[]): number {
  let min = Infinity;
  let max = -Infinity;
  for (const p of ps) {
    if (p.fret <= 0) continue;
    if (p.fret < min) min = p.fret;
    if (p.fret > max) max = p.fret;
  }
  return max >= min ? max - min : 0;
}

/** Static cost of a fingering: low positions and small spans are preferable. */
function fingeringCost(ps: Placement[]): number {
  const hand = handPosition(ps) ?? 0;
  return (
    ps.reduce((sum, p) => sum + p.fret * 0.05, 0) +
    hand * 0.05 +
    Math.max(0, fretSpan(ps) - COMFORTABLE_SPAN) * 2.5
  );
}

/**
 * All playable fingerings for one event, best-first.
 *
 * Chords are assigned in ascending pitch to strictly descending string index
 * (the low note sits on a lower string), which is how chords are actually
 * fingered and keeps the search space small.
 */
export function topCandidates(
  pitches: number[],
  tuning: Tuning,
  maxFret: number,
): Placement[][] {
  const sorted = [...new Set(pitches)].sort((a, b) => a - b);
  if (sorted.length === 0) return [];

  const found: Placement[][] = [];
  const chosen: Placement[] = [];

  const walk = (i: number, prevString: number): void => {
    if (found.length > MAX_CANDIDATES * 8) return;
    if (i === sorted.length) {
      found.push(chosen.map((p) => ({ ...p })));
      return;
    }
    for (const option of placementsFor(sorted[i] as number, tuning, maxFret)) {
      if (option.string >= prevString) continue;
      chosen.push(option);
      walk(i + 1, option.string);
      chosen.pop();
    }
  };
  walk(0, tuning.openStrings.length);

  return found.sort((a, b) => fingeringCost(a) - fingeringCost(b)).slice(0, MAX_CANDIDATES);
}

function transitionCost(prev: Placement[], cur: Placement[]): number {
  const n = Math.max(1, Math.min(prev.length, cur.length));
  let stringMove = 0;
  for (let i = 0; i < n; i++) {
    stringMove += Math.abs((prev[i] as Placement).string - (cur[i] as Placement).string);
  }
  stringMove /= n;
  const spanPenalty = Math.max(0, fretSpan(cur) - COMFORTABLE_SPAN) * 1.5;
  return handMove(prev, cur) + stringMove * 0.35 + spanPenalty;
}

/**
 * Assign every event a string/fret position, minimising hand movement.
 *
 * This is a shortest path over a small DAG: a state is the fingering chosen for
 * the previous event, so the whole song is considered at once instead of
 * greedily picking each note in isolation (which produces jumping, unplayable
 * tabs).
 */
export function placeNotes(
  events: NoteEvent[],
  tuning: Tuning,
  maxFret: number,
): { columns: TabColumn[]; dropped: number; unreachable: number[] } {
  const usable: { event: NoteEvent; options: Placement[][] }[] = [];
  const unreachable = new Set<number>();

  for (const event of events) {
    const options = topCandidates(event.pitches, tuning, maxFret);
    if (options.length > 0) {
      usable.push({ event, options });
      continue;
    }
    // Remember the pitches themselves: "D#1 x19" is actionable, "19 notes
    // were skipped" is not.
    for (const pitch of event.pitches) unreachable.add(pitch);
  }

  const dropped = events.length - usable.length;
  if (usable.length === 0) {
    return { columns: [], dropped, unreachable: [...unreachable].sort((a, b) => a - b) };
  }


  const costs: number[][] = [];
  const parents: number[][] = [];

  for (let i = 0; i < usable.length; i++) {
    const { options } = usable[i] as { event: NoteEvent; options: Placement[][] };
    const prev = i > 0 ? (usable[i - 1] as { options: Placement[][] }).options : undefined;

    const rowCost: number[] = [];
    const rowParent: number[] = [];

    for (const cur of options) {
      if (!prev || costs[i - 1] === undefined) {
        rowCost.push(fingeringCost(cur));
        rowParent.push(-1);
        continue;
      }
      let best = Infinity;
      let bestParent = 0;
      for (let p = 0; p < prev.length; p++) {
        const total = (costs[i - 1]?.[p] ?? Infinity) + transitionCost(prev[p] as Placement[], cur);
        if (total < best) {
          best = total;
          bestParent = p;
        }
      }
      // The static cost belongs to the state, not just to the first column:
      // without it the cheapest path is "stay on the high strings where the
      // hand never has to move", and the tab reads 12–18 instead of 0–9.
      rowCost.push(best + fingeringCost(cur));
      rowParent.push(bestParent);
    }

    costs.push(rowCost);
    parents.push(rowParent);
  }

  // Backtrack from the cheapest fingering of the final event.
  const lastRow = costs[costs.length - 1] as number[];
  let pick = 0;
  let bestFinal = Infinity;
  for (let i = 0; i < lastRow.length; i++) {
    if ((lastRow[i] as number) < bestFinal) {
      bestFinal = lastRow[i] as number;
      pick = i;
    }
  }

  const chain: number[] = [];
  for (let i = usable.length - 1; i >= 0; i--) {
    chain.push(pick);
    pick = (parents[i] as number[])[pick] ?? -1;
    if (pick < 0) pick = 0;
  }
  chain.reverse();

  const columns: TabColumn[] = [];
  for (let i = 0; i < usable.length; i++) {
    const entry = usable[i] as { event: NoteEvent; options: Placement[][] };
    const fingering = entry.options[chain[i] as number] ?? entry.options[0];
    if (!fingering) continue;
    columns.push({
      start: entry.event.start,
      duration: entry.event.duration,
      notes: fingering.map<PlacedNote>((p) => ({
        midi: p.midi,
        string: p.string,
        fret: p.fret,
        start: entry.event.start,
        duration: entry.event.duration,
      })),
    });
  }

  return { columns, dropped, unreachable: [...unreachable].sort((a, b) => a - b) };
}
