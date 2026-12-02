import type { TabColumn, TabNoteMark, TabSheet } from '../../shared/types';
import { tuningLabels, type Tuning } from '../../shared/tunings';

export interface RenderOptions {
  /** Maximum characters per visual line before the tab is wrapped. */
  wrapWidth?: number;
  /** Seconds per beat. Detected from the notes when omitted. */
  beatSeconds?: number;
}

/**
 * Width of one screen of tab, in characters.
 *
 * Sized for a ~1280px window at 14px monospace (a monospace cell is about 8.4px
 * wide), which is roughly four bars of 8th notes: wide enough that a system can
 * be read without scrolling, short enough that notes are not cramped.
 */
const DEFAULT_WRAP_WIDTH = 136;

/** Bars a system aims for. Printed tab is laid out in fours; so is this. */
const BARS_PER_SYSTEM = 4;

/** Beats in a bar. Four is what every tab book of a pop song uses. */
const BEATS_PER_BAR = 4;

/** A bar narrower than this cannot hold a two-digit number and its air. */
const MIN_BAR_WIDTH = 16;

/** Used when there are too few notes to measure a tempo. */
const DEFAULT_BEAT = 0.5;

/** A beat outside this window is not something a person taps or counts in. */
const MIN_BEAT = 0.4;
const MAX_BEAT = 0.85;

/** Two characters of `G|` sit before the first bar of a system. */
const LABEL_WIDTH = 2;

/**
 * Guess the beat from the notes, in seconds.
 *
 * The old guess was the median inter-onset interval, which is not a beat: in a
 * part with 16ths it lands on the 16th, so a system holds nine seconds of music
 * and the tempo readout says "136 BPM" for a 110 BPM song. Beats are periodic
 * and 16ths are not, so we look for the pulse the part *articulates*: the
 * busiest gap between onsets, measured in 10 ms bins. A pulse cannot land
 * between two notes, so unlike a fit it cannot invent a tempo nothing is played
 * at.
 *
 * That pulse is a subdivision (a 16th in a busy bar, an 8th in a sparse one), so
 * it is then doubled until it sits in a tempo a person would tap and count in.
 * The bin is only 10 ms wide, though, and a 4 % error on a 16th becomes a 16 %
 * error on the quarter — enough to drift half a bar over a song — so the pulse is
 * re-measured as the median of the gaps that actually fell in the winning bin's
 * neighbourhood.
 *
 * Bars are then anchored to the first note rather than to a detected downbeat —
 * without beat tracking, the first note is the only honest anchor, and it is
 * what a tab book does too.
 */
export function estimateBeat(columns: TabColumn[]): number {
  const onsets = columns.map((column) => column.start).sort((a, b) => a - b);
  if (onsets.length < 8) return DEFAULT_BEAT;

  // Histogram of every gap up to half a second. The busiest gap is the finest
  // pulse the part actually articulates.
  const BIN = 0.01;
  const MAX_GAP = 0.5;
  const histogram = new Float64Array(Math.round(MAX_GAP / BIN) + 1);
  const gaps: number[] = [];
  for (let i = 0; i < onsets.length; i++) {
    for (let j = i + 1; j < onsets.length; j++) {
      const gap = (onsets[j] as number) - (onsets[i] as number);
      if (gap > MAX_GAP) break;
      if (gap < 0.08) continue;
      const bin = Math.round(gap / BIN);
      histogram[bin] = (histogram[bin] as number) + 1;
      gaps.push(gap);
    }
  }

  // Smooth by a bin each way: a human's 137 ms and 143 ms are the same pulse.
  let bestBin = 0;
  let bestHits = 0;
  for (let bin = 8; bin < histogram.length; bin++) {
    const hits =
      (histogram[bin - 1] as number) + (histogram[bin] as number) + (histogram[bin + 1] as number);
    if (hits > bestHits) {
      bestHits = hits;
      bestBin = bin;
    }
  }
  if (bestHits === 0) return DEFAULT_BEAT;

  // Re-measure the pulse on the gaps themselves rather than on the bin centre.
  const centre = bestBin * BIN;
  const near = gaps
    .filter((gap) => Math.abs(gap - centre) <= 0.02)
    .sort((a, b) => a - b);
  const pulse = near.length > 0 ? (near[Math.floor(near.length / 2)] as number) : centre;

  // Doubling a 16th gives the 8th, then the quarter; halving only matters for a
  // part that plays nothing but whole notes.
  let beat = pulse;
  while (beat < MIN_BEAT) beat *= 2;
  while (beat > MAX_BEAT) beat /= 2;
  return Number(beat.toFixed(3));
}

export function renderTab(
  columns: TabColumn[],
  tuning: Tuning,
  options: RenderOptions = {},
): TabSheet {
  const wrapWidth = options.wrapWidth ?? DEFAULT_WRAP_WIDTH;
  const labels = tuningLabels(tuning);
  const lineCount = tuning.openStrings.length;

  const emptySheet = (): TabSheet => ({
    instrument: tuning.instrument,
    tuningId: tuning.id,
    tuningLabel: tuning.label,
    labels,
    rows: labels.map(() => '--'),
    blocks: [labels.map((label) => `${label.padStart(2, ' ')}|--|`)],
    blockTimes: [0],
    marks: [],
    stepSeconds: DEFAULT_BEAT,
    width: 2,
  });

  if (columns.length === 0) return emptySheet();

  const beat = options.beatSeconds ?? estimateBeat(columns);
  const barSeconds = beat * BEATS_PER_BAR;

  // A system holds whole bars, so four of them unless the window is too narrow.
  const barsPerSystem = Math.max(
    1,
    Math.min(BARS_PER_SYSTEM, Math.floor((wrapWidth - LABEL_WIDTH - 1) / MIN_BAR_WIDTH)),
  );
  // Every bar costs its own characters plus the `|` that ends it.
  const barWidth = Math.max(
    MIN_BAR_WIDTH,
    Math.floor((wrapWidth - LABEL_WIDTH - 1) / barsPerSystem) - 1,
  );

  const t0 = (columns[0] as TabColumn).start;
  const last = (columns[columns.length - 1] as TabColumn).start;
  const barCount = Math.floor((last - t0) / barSeconds) + 1;
  const width = barCount * barWidth;

  // One row per string for the whole song; the systems are cut from it below.
  const grid: string[][] = Array.from(
    { length: lineCount },
    () => new Array<string>(width).fill('-'),
  );
  /** Last used character inside each bar, so numbers never overlap. */
  const cursors = new Int32Array(barCount);
  const placed: { bar: number; string: number; pos: number; length: number; start: number; duration: number }[] = [];

  for (const column of columns) {
    const offset = column.start - t0;
    const bar = Math.min(barCount - 1, Math.max(0, Math.floor(offset / barSeconds)));
    const inBar = offset - bar * barSeconds;
    const desired = Math.round((inBar / barSeconds) * (barWidth - 1));

    for (const note of column.notes) {
      const row = grid[note.string];
      if (!row) continue;
      const text = String(note.fret);
      // Inside a bar the number keeps its metrical position, but it may not
      // cross the bar line or land on top of the number before it: a bar line is
      // a musical anchor, so the later of the two gives way.
      const pos = Math.min(
        barWidth - text.length,
        Math.max(desired, cursors[bar] as number),
      );
      for (let i = 0; i < text.length; i++) row[bar * barWidth + pos + i] = text[i] as string;
      placed.push({
        bar,
        string: note.string,
        pos,
        length: text.length,
        start: note.start,
        duration: note.duration,
      });
      cursors[bar] = Math.max(cursors[bar] as number, pos + text.length + 1);
    }
  }

  // One padded line of tab per string, without labels or separators.
  const rows = grid.map((cells) => cells.join(''));

  // Interleave the systems so a block reads G/D/A/E top to bottom. A system
  // always ends with `|`, so a bar line is where the reader expects one.
  const systemCount = Math.ceil(barCount / barsPerSystem);
  const blocks: string[][] = [];
  for (let system = 0; system < systemCount; system++) {
    blocks.push(
      rows.map((row, string) => {
        const label = (labels[string] ?? '').padStart(LABEL_WIDTH, ' ');
        let line = `${label}|`;
        for (let index = 0; index < barsPerSystem; index++) {
          const from = (system * barsPerSystem + index) * barWidth;
          const bar = row.slice(from, from + barWidth);
          line += `${bar.length < barWidth ? bar + '-'.repeat(barWidth - bar.length) : bar}|`;
        }
        return line;
      }),
    );
  }

  // A system holds whole bars, so its start time is exact: bar length × bars.
  const blockTimes = blocks.map((_, system) =>
    Number((t0 + system * barsPerSystem * barSeconds).toFixed(2)),
  );

  // Translate grid positions into sheet coordinates: which system the number
  // was wrapped into, and where it sits inside that printed line (the line
  // carries a two-character label plus `|`, then a `|` after every bar).
  const systemWidth = barsPerSystem * barWidth;
  const marks: TabNoteMark[] = placed.map((note) => {
    const column = note.bar * barWidth + note.pos;
    const system = Math.min(Math.floor(column / systemWidth), blocks.length - 1);
    const inSystem = column - system * systemWidth;
    const barInSystem = Math.floor(inSystem / barWidth);
    return {
      block: system,
      string: note.string,
      column: LABEL_WIDTH + 1 + barInSystem + inSystem,
      length: note.length,
      start: Number(note.start.toFixed(3)),
      duration: Number(note.duration.toFixed(3)),
    };
  });
  marks.sort((a, b) => a.start - b.start || a.string - b.string);

  return {
    instrument: tuning.instrument,
    tuningId: tuning.id,
    tuningLabel: tuning.label,
    labels,
    rows,
    blocks,
    blockTimes,
    marks,
    stepSeconds: beat,
    width,
  };
}
