/**
 * Align an untimed reference section with a cached transcription.
 *
 * The dataset has no audio alignment, so where a section starts in the
 * recording is unknown. A section-length window is slid over the song and the
 * placement that matches the reference best is kept. Ranked by matches first,
 * then harmony, then coverage, so an early, tidy window wins a tie over a busy
 * one.
 */
import type { TabColumn } from '../../shared/types';
import { scorePitches, type ScoreReport } from './score';

export interface TranscribedNote {
  midi: number;
  string: number;
}

/** Every note that sounds inside `[from, to)`, as the tab would print it. */
export function transcriptionSequence(
  columns: TabColumn[],
  from: number,
  to: number,
): TranscribedNote[] {
  const notes: TranscribedNote[] = [];
  for (const column of columns) {
    if (column.start < from || column.start >= to) continue;
    for (const note of column.notes) notes.push({ midi: note.midi, string: note.string });
  }
  return notes;
}

export function transcriptionPitches(columns: TabColumn[], from: number, to: number): number[] {
  return transcriptionSequence(columns, from, to).map((note) => note.midi);
}

export const SEARCH_STEP = 0.05;

export interface Window {
  start: number;
  end: number;
  report: ScoreReport;
  /** Separated passages whose best score equals the chosen one (1 = unique). */
  alternatives: number;
}

export function bestWindow(
  reference: number[],
  columns: TabColumn[],
  audioSeconds: number,
  lengthSeconds: number,
): Window {
  const last = Math.max(0, audioSeconds - lengthSeconds);
  const steps = Math.max(1, Math.floor(last / SEARCH_STEP + 1e-9) + 1);
  const matchedAt: number[] = [];
  let best: { start: number; report: ScoreReport } | null = null;

  for (let step = 0; step < steps; step++) {
    const start = step * SEARCH_STEP;
    const report = scorePitches(reference, transcriptionPitches(columns, start, start + lengthSeconds));
    matchedAt.push(report.matched);
    if (
      !best ||
      report.matched > best.report.matched ||
      (report.matched === best.report.matched && report.harmony > best.report.harmony) ||
      (report.matched === best.report.matched &&
        report.harmony === best.report.harmony &&
        report.coverage > best.report.coverage)
    ) {
      best = { start, report };
    }
  }

  if (!best) {
    return {
      start: 0,
      end: lengthSeconds,
      report: scorePitches(reference, []),
      alternatives: 0,
    };
  }

  // Count passages that reach the chosen score. Starts closer than a second
  // are the same passage (a one-step dip must not look like a second one);
  // more than one passage means the timestamp is not unique.
  let alternatives = 0;
  let lastBestStep = Number.NEGATIVE_INFINITY;
  for (let step = 0; step < steps; step++) {
    if (matchedAt[step] !== best.report.matched) continue;
    if ((step - lastBestStep) * SEARCH_STEP > 1) alternatives++;
    lastBestStep = step;
  }

  return {
    start: best.start,
    end: best.start + lengthSeconds,
    report: best.report,
    alternatives,
  };
}
