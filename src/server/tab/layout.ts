import type { Instrument, PlacedNote, TabColumn, TabSheet } from '../../shared/types';
import { getTuning, midiToName, tuningsFor, type Tuning } from '../../shared/tunings';
import { placeNotes, topCandidates, type NoteEvent } from './place';
import { renderTab } from './render';

export interface LayoutOptions {
  instrument: Instrument;
  tuningId?: string;
  maxFret?: number;
}

/** A tuning that keeps more of the detected notes than the current one. */
export interface TuningSuggestion {
  tuningId: string;
  tuningLabel: string;
  /** Notes still unplayable after switching (0 when the switch fixes it). */
  dropped: number;
}

/**
 * Everything the UI needs once the notes are known. This is the cheap half of
 * the pipeline (a few milliseconds even for a long song), which is why the
 * server runs it on every request instead of caching finished tabs.
 */
export interface Layout {
  instrument: Instrument;
  tuning: Tuning;
  tuningId: string;
  /** The fret limit actually used (the tuning's default when unspecified). */
  maxFret: number;
  sheet: TabSheet;
  columns: TabColumn[];
  /** Flat list of placed notes, ordered by time (used by the fretboard preview). */
  notes: PlacedNote[];
  /** Note events with no fingering on this tuning within `maxFret`. */
  dropped: number;
  /** MIDI pitches of the dropped events, ascending (e.g. `[27]` for D#1). */
  unreachable: number[];
  /** A tuning that would keep the dropped notes, when one exists. */
  suggestion: TuningSuggestion | null;
}

/**
 * Put known notes onto a fretboard. Pure and deterministic: the same events and
 * options always produce the same tab.
 */
export function layoutTab(events: NoteEvent[], options: LayoutOptions): Layout {
  const tuning = getTuning(options.tuningId, options.instrument);
  const maxFret = options.maxFret ?? tuning.defaultMaxFret;
  const { columns, dropped, unreachable } = placeNotes(events, tuning, maxFret);
  return {
    instrument: options.instrument,
    tuning,
    tuningId: tuning.id,
    maxFret,
    sheet: renderTab(columns, tuning),
    columns,
    notes: flatten(columns),
    dropped,
    unreachable,
    suggestion: suggestTuning(events, options.instrument, tuning, maxFret, { dropped, unreachable }),
  };
}

/** Number of events that get no fingering at all on this tuning. */
function countUnplaceable(events: NoteEvent[], tuning: Tuning, maxFret: number): number {
  let dropped = 0;
  for (const event of events) {
    if (topCandidates(event.pitches, tuning, maxFret).length === 0) dropped++;
  }
  return dropped;
}

/** Cheap necessary condition: could this tuning reach all the missing pitches? */
function rangeCovers(tuning: Tuning, maxFret: number, pitches: number[]): boolean {
  const lowest = Math.min(...tuning.openStrings);
  const highest = Math.max(...tuning.openStrings) + maxFret;
  return pitches.every((pitch) => pitch >= lowest && pitch <= highest);
}

/** How many notes land on an open string (open strings are the strongest hint). */
function countOpenHits(events: NoteEvent[], tuning: Tuning): number {
  const open = new Set(tuning.openStrings);
  let hits = 0;
  for (const event of events) {
    if (event.pitches.some((pitch) => open.has(pitch))) hits++;
  }
  return hits;
}

/** Total semitones the strings would have to move, capped at the shorter tuning. */
function retuneDistance(a: Tuning, b: Tuning): number {
  const count = Math.min(a.openStrings.length, b.openStrings.length);
  let distance = Math.abs(a.openStrings.length - b.openStrings.length) * 12;
  for (let i = 0; i < count; i++) {
    distance += Math.abs((a.openStrings[i] as number) - (b.openStrings[i] as number));
  }
  return distance;
}

/**
 * The tuning of the same instrument that fits the dropped notes best, or `null`.
 *
 * Songs in Eb, drop D or D standard are common, and on a four-string in E
 * standard every note below E1 simply vanishes. Naming the tuning is far more
 * useful than a bare "19 notes were skipped", and because re-laying out is
 * instant the client can offer a one-click switch.
 *
 * Candidates are ranked by notes kept, then by open-string hits (a part that
 * uses a tuning's open strings really is written in it), then by how much
 * retuning the instrument would need.
 */
export function suggestTuning(
  events: NoteEvent[],
  instrument: Instrument,
  current: Tuning,
  maxFret: number,
  known?: { dropped: number; unreachable: number[] },
): TuningSuggestion | null {
  if (events.length === 0) return null;

  const currentDropped = known?.dropped ?? countUnplaceable(events, current, maxFret);
  if (currentDropped === 0) return null;

  const unreachable = known?.unreachable ?? collectUnreachable(events, current, maxFret);
  if (unreachable.length === 0) return null;

  // Only notes *below* the lowest string are a tuning problem (Eb, drop D, a
  // five-string song). Notes missing because of the fret limit are fixed by
  // raising the limit, not by picking a different tuning.
  const lowestOpen = Math.min(...current.openStrings);
  if (!unreachable.some((pitch) => pitch < lowestOpen)) return null;

  const candidates: { tuning: Tuning; dropped: number; openHits: number; distance: number }[] = [];
  for (const tuning of tuningsFor(instrument)) {
    if (tuning.id === current.id) continue;
    if (!rangeCovers(tuning, maxFret, unreachable)) continue;
    const dropped = countUnplaceable(events, tuning, maxFret);
    if (dropped >= currentDropped) continue;
    candidates.push({
      tuning,
      dropped,
      openHits: countOpenHits(events, tuning),
      distance: retuneDistance(current, tuning),
    });
  }
  if (candidates.length === 0) return null;

  candidates.sort(
    (a, b) =>
      a.dropped - b.dropped ||
      b.openHits - a.openHits ||
      a.distance - b.distance ||
      a.tuning.id.localeCompare(b.tuning.id),
  );
  const best = candidates[0] as (typeof candidates)[number];
  return { tuningId: best.tuning.id, tuningLabel: best.tuning.label, dropped: best.dropped };
}

function collectUnreachable(events: NoteEvent[], tuning: Tuning, maxFret: number): number[] {
  const pitches = new Set<number>();
  for (const event of events) {
    if (topCandidates(event.pitches, tuning, maxFret).length > 0) continue;
    for (const pitch of event.pitches) pitches.add(pitch);
  }
  return [...pitches].sort((a, b) => a - b);
}

/**
 * Warning text for notes the chosen tuning cannot reach, or `null`.
 *
 * Names the offending pitches and, when one exists, the tuning that keeps them.
 */
export function droppedWarning(
  layout: Pick<Layout, 'dropped' | 'maxFret' | 'instrument' | 'tuning' | 'unreachable' | 'suggestion'>,
): string | null {
  if (layout.dropped <= 0) return null;

  const one = layout.dropped === 1;
  const notes = `${layout.dropped} detected note${one ? '' : 's'}`;
  if (layout.unreachable.length === 0) {
    return `${notes} did not fit on this tuning within ${layout.maxFret} frets and ${
      one ? 'was' : 'were'
    } skipped.`;
  }

  const names = layout.unreachable.slice(0, 3).map((midi) => midiToName(midi));
  const pitchList = `${names.join(', ')}${layout.unreachable.length > names.length ? '…' : ''}`;
  const head = `${notes} (${pitchList}) ${one ? 'falls' : 'fall'} outside ${layout.tuning.label}, so ${
    one ? 'it was' : 'they were'
  } skipped.`;
  const them = one ? 'it' : 'them';

  if (layout.suggestion) {
    const label = layout.suggestion.tuningLabel;
    return `${head} ${one ? 'It fits' : 'They fit'} on "${label}" — switch the tuning to keep ${them}.`;
  }
  return `${head} No other ${layout.instrument} tuning in the list reaches ${them}.`;
}

function flatten(columns: TabColumn[]): PlacedNote[] {
  return columns
    .flatMap((column) => column.notes)
    .sort((a, b) => a.start - b.start || a.midi - b.midi);
}
