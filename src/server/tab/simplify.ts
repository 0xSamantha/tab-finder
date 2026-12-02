import type { DetectedNote } from '../../shared/types';
import type { NoteEvent } from './place';

export interface SimplifyOptions {
  minMidi: number;
  maxMidi: number;
  /** Drop notes softer than this (model amplitude, 0..1). */
  minVelocity: number;
  /** Drop notes shorter than this many seconds. */
  minDuration: number;
  /** Notes starting within this window are treated as one chord. */
  clusterSeconds: number;
  /** Fragments of the same pitch closer than this are joined. */
  mergeGapSeconds: number;
  /**
   * Two detections this close together are one attack.
   *
   * Measured on the reference song: every detection pair closer than 120 ms is
   * one pluck reported twice (the model fires two onset peaks a few frames
   * apart), while the fastest real repeat — a 16th at 110 BPM — is 136 ms. So
   * the window sits between them rather than at an arbitrary few frames.
   */
  attackSeconds: number;
  /**
   * Detections this long after an attack may still belong to it — but only when
   * the model heard no new pluck. Measured on the reference song: one pluck
   * often produces a second detection 150–300 ms later, and 80 % of those carry
   * no onset of their own.
   */
  reattackSeconds: number;
  /** Onset strength (0..1) that counts as a real pluck. */
  freshOnset: number;
  /** Maximum simultaneous notes to keep in a chord. */
  maxPolyphony: number;
  /**
   * Bass lines are (almost) monophonic, and the transcription model likes to
   * report octave harmonics. For bass we keep the lowest convincing note.
   */
  preferLowest: boolean;
}

export const DEFAULT_SIMPLIFY: SimplifyOptions = {
  minMidi: 0,
  maxMidi: 127,
  minVelocity: 0.25,
  minDuration: 0.05,
  clusterSeconds: 0.06,
  mergeGapSeconds: 0.07,
  attackSeconds: 0.13,
  reattackSeconds: 0.3,
  freshOnset: 0.4,
  maxPolyphony: 4,
  preferLowest: false,
};

/**
 * Did the model hear a fresh pluck at this detection?
 *
 * Two detections inside the attack window are normally one note reported twice,
 * and the duplicate is the one *without* an onset of its own: `outputToNotesPoly`
 * starts a note wherever the frame activation merely rises, so a ringing string
 * can spawn a second column for free. A real re-strike trips the onset head every
 * time, which is what lets `6 6 6` survive as three notes. When the caller has no
 * onset data the note is treated as a pluck — better a duplicate column than a
 * dropped note.
 */
function hearsNewPluck(note: DetectedNote, since: number, opts: SimplifyOptions): boolean {
  if (since <= opts.attackSeconds) return false;
  return (note.onset ?? 1) >= opts.freshOnset;
}

/**
 * Turn raw model output into a clean, playable sequence of note events.
 *
 * The model emits noisy output on full-band music: fragmented sustain, octave
 * harmonics, and overlapping detections. Tabs need one clean column per
 * musical event, so this collapses all of that before fret assignment.
 */
export function toNoteEvents(
  notes: DetectedNote[],
  options: Partial<SimplifyOptions> = {},
): { events: NoteEvent[]; detected: number; kept: number; filtered: number } {
  const opts: SimplifyOptions = { ...DEFAULT_SIMPLIFY, ...options };
  const detected = notes.length;

  const filtered = notes.filter(
    (n) =>
      n.midi >= opts.minMidi &&
      n.midi <= opts.maxMidi &&
      n.velocity >= opts.minVelocity &&
      n.duration >= opts.minDuration,
  );

  const sorted = [...filtered].sort((a, b) => a.start - b.start || a.midi - b.midi);

  // 1. Group detections into attacks.
  //
  // A chord's notes land within a strum's width of each other, so a guitar
  // cluster is narrow. A monophonic line has no second attack anywhere near that
  // fast, so for bass the whole attack window is one cluster — which is what
  // stops the model's duplicate onset peaks from becoming their own columns. Out
  // to `reattackSeconds` a detection only joins the attack if it has no onset of
  // its own; a real re-strike trips the onset head and keeps its own column.
  const attackWindow = opts.preferLowest
    ? Math.max(opts.clusterSeconds, opts.reattackSeconds)
    : opts.clusterSeconds;
  const clusters: DetectedNote[][] = [];
  let current: DetectedNote[] = [];
  let clusterStart = -Infinity;
  for (const note of sorted) {
    const since = note.start - clusterStart;
    const joinsCluster =
      current.length === 0 || (since <= attackWindow && !hearsNewPluck(note, since, opts));
    if (joinsCluster) {
      if (current.length === 0) clusterStart = note.start;
      current.push(note);
    } else {
      clusters.push(current);
      current = [note];
      clusterStart = note.start;
    }
  }
  if (current.length > 0) clusters.push(current);

  // 2. Reduce each cluster to the notes worth printing.
  const events: NoteEvent[] = [];
  for (const cluster of clusters) {
    const byPitch = new Map<number, DetectedNote>();
    for (const note of cluster) {
      const existing = byPitch.get(note.midi);
      if (!existing) {
        byPitch.set(note.midi, { ...note });
        continue;
      }
      // The attack is the first frame the pitch sounds, so the earliest report
      // carries the timing; a later duplicate of the same pluck is still often
      // the louder one, so keep the peak amplitude and the longer ring-out.
      byPitch.set(note.midi, {
        ...existing,
        duration: Math.max(existing.duration, note.start + note.duration - existing.start),
        velocity: Math.max(existing.velocity, note.velocity),
      });
    }
    const notes = [...byPitch.values()];
    if (notes.length === 0) continue;

    let chosen: DetectedNote[];
    if (opts.preferLowest) {
      const loudest = Math.max(...notes.map((n) => n.velocity));
      const byPitchAsc = [...notes].sort((a, b) => a.midi - b.midi);
      const lowestConvincing =
        byPitchAsc.find((n) => n.velocity >= loudest * 0.6) ?? (byPitchAsc[0] as DetectedNote);
      chosen = [lowestConvincing];
    } else {
      chosen = [...notes]
        .sort((a, b) => b.velocity - a.velocity)
        .slice(0, opts.maxPolyphony)
        .sort((a, b) => a.midi - b.midi);
    }

    events.push({
      pitches: chosen.map((n) => n.midi),
      start: Math.min(...chosen.map((n) => n.start)),
      duration: Math.max(...chosen.map((n) => n.duration)),
      velocity: Math.max(...chosen.map((n) => n.velocity)),
    });
  }

  // 3. Join fragmented sustain — but never a re-strike.
  //
  // The model sometimes reports one held note as two fragments with a short gap
  // in the middle (a quiet moment inside the sustain), and those belong on the
  // page as a single note. A re-struck note looks the opposite way round: its
  // onset arrives while the previous note is still sounding, so the two events
  // *overlap* instead of leaving a gap. Gluing those together is exactly what
  // turns a bar of `6 6 6` into one long `6`, so only gapped fragments merge.
  const merged: NoteEvent[] = [];
  for (const event of events) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.pitches.length === 1 &&
      event.pitches.length === 1 &&
      prev.pitches[0] === event.pitches[0]
    ) {
      const sameAttack = event.start - prev.start <= opts.attackSeconds;
      const gap = event.start - (prev.start + prev.duration);
      const gappedFragment = gap > 0 && gap <= opts.mergeGapSeconds * 1.5;
      if (sameAttack || gappedFragment) {
        prev.duration = Math.max(prev.duration, event.start + event.duration - prev.start);
        prev.velocity = Math.max(prev.velocity, event.velocity);
        continue;
      }
    }
    merged.push({ ...event });
  }

  return { events: merged, detected, kept: merged.length, filtered: filtered.length };
}
