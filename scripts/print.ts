/**
 * Print a cached transcription as *bar-aligned* tab, with the numbers that say
 * whether it matches what a bassist would actually play.
 *
 * The app's renderer spaces notes by the estimated tactus and wraps at a fixed
 * character count. That is right for a scrolling view but useless for comparing
 * against printed tab: a note's position on screen depends on how busy the
 * neighbouring bars are, so nothing lines up with the record's bars even when
 * the pitches are right. This dumps the same placed notes on a real bar grid at
 * a given tempo, so one bar here is the same two-and-a-bit seconds as one bar in
 * the book, and a bar number here means the same bar number there.
 *
 *   npx tsx scripts/print.ts --bpm 110 --from 0 --to 60
 *   npx tsx scripts/print.ts data/cache/transcriptions/<key>.json --offset 1.4
 *
 * The summary block at the end is the acceptance gate used to judge changes to
 * the transcription: a real bass line sits near 1.5 notes a second and repeats
 * notes (`6 6 6`), while harmonic bleed shows up as octave doubles and pairs of
 * onsets a few tens of milliseconds apart.
 */
import fs from 'node:fs';
import path from 'node:path';
import { TRANSCRIPTION_DIR } from '../src/server/config';
import type { Transcription } from '../src/server/pipeline/transcription-cache';
import { layoutTab } from '../src/server/tab/layout';
import { midiToName } from '../src/shared/tunings';
import type { Instrument, TabColumn } from '../src/shared/types';

interface Options {
  file?: string;
  bpm: number;
  beatsPerBar: number;
  barsPerSystem: number;
  barWidth: number;
  from: number;
  to: number;
  /** Seconds to add to every onset, to line our bars up with the printed tab. */
  offset: number;
  instrument: Instrument;
  tuningId?: string;
  maxFret?: number;
}

const DEFAULTS: Options = {
  bpm: 110,
  beatsPerBar: 4,
  barsPerSystem: 4,
  barWidth: 36,
  from: 0,
  to: 60,
  offset: 0,
  instrument: 'bass',
};

/** Width of the string label at the left edge (`G|`, `D|`, ...). */
const LABEL_WIDTH = 2;

function usage(): never {
  console.error(`Usage: tsx scripts/print.ts [transcription.json] [options]

Prints a cached transcription as bar-aligned tab. Without a path, the most
recent transcription in ${TRANSCRIPTION_DIR} is used.

Options:
  --bpm <n>            Tempo for the bar grid (default: 110)
  --beats <n>          Beats per bar (default: 4)
  --bars <n>           Bars per system (default: 4)
  --bar-width <n>      Characters per bar (default: 36)
  --from <seconds>     Start of the range (default: 0)
  --to <seconds>       End of the range (default: 60)
  --offset <seconds>   Shift the grid to match the printed tab (default: 0)
  --instrument <name>  bass or guitar (default: bass)
  --tuning <id>        Tuning id (see: tsx scripts/cli.ts --list-tunings)
  --max-fret <n>       Highest fret allowed
`);
  process.exit(1);
}

function parseArgs(argv: string[]): Options {
  const options: Options = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const next = (): string => {
      const value = argv[i + 1];
      if (value === undefined) usage();
      i++;
      return value;
    };
    switch (arg) {
      case '--bpm':
        options.bpm = Number(next());
        break;
      case '--beats':
        options.beatsPerBar = Number(next());
        break;
      case '--bars':
        options.barsPerSystem = Number(next());
        break;
      case '--bar-width':
        options.barWidth = Number(next());
        break;
      case '--from':
        options.from = Number(next());
        break;
      case '--to':
        options.to = Number(next());
        break;
      case '--offset':
        options.offset = Number(next());
        break;
      case '--instrument':
        options.instrument = next() === 'guitar' ? 'guitar' : 'bass';
        break;
      case '--tuning':
        options.tuningId = next();
        break;
      case '--max-fret':
        options.maxFret = Number(next());
        break;
      default:
        if (arg.startsWith('--')) usage();
        options.file = arg;
    }
  }
  if (!Number.isFinite(options.bpm) || options.bpm < 30 || options.bpm > 300) usage();
  return options;
}

/** The newest transcription in the cache directory, or throw. */
function latestTranscription(): string {
  let names: string[] = [];
  try {
    names = fs.readdirSync(TRANSCRIPTION_DIR).filter((name) => name.endsWith('.json'));
  } catch {
    names = [];
  }
  if (names.length === 0) {
    throw new Error(`No transcriptions in ${TRANSCRIPTION_DIR} yet — run scripts/cli.ts first.`);
  }
  const newest = names
    .map((name) => {
      const file = path.join(TRANSCRIPTION_DIR, name);
      return { file, at: fs.statSync(file).mtimeMs };
    })
    .sort((a, b) => b.at - a.at)[0] as { file: string; at: number };
  return newest.file;
}

function readTranscription(file: string): Transcription {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Transcription;
}

/**
 * Lay the columns out on a bar grid.
 *
 * Within a bar, a note's character position is proportional to when it sounds,
 * which is how printed tab spaces notes too: two 8ths land half a bar apart
 * whatever the tempo, and a 16th pair lands a couple of characters apart. A
 * monotonic cursor keeps two numbers from being written into the same cell when
 * the model reports near-simultaneous onsets.
 */
function renderBars(columns: TabColumn[], labels: string[], options: Options): string[] {
  const barSeconds = (60 / options.bpm) * options.beatsPerBar;
  const firstBar = Math.floor((options.from + options.offset) / barSeconds);
  const lastBar = Math.max(firstBar, Math.ceil((options.to + options.offset) / barSeconds) - 1);

  const byBar = new Map<number, TabColumn[]>();
  for (const column of columns) {
    const index = Math.floor((column.start + options.offset) / barSeconds);
    const list = byBar.get(index);
    if (list) list.push(column);
    else byBar.set(index, [column]);
  }

  const lines: string[] = [];
  for (let start = firstBar; start <= lastBar; start += options.barsPerSystem) {
    const bars: number[] = [];
    for (let bar = start; bar < start + options.barsPerSystem && bar <= lastBar; bar++) {
      bars.push(bar);
    }

    let header = ' '.repeat(LABEL_WIDTH + 1);
    const rows: string[] = labels.map((label) => `${label.padStart(LABEL_WIDTH)}|`);

    for (const bar of bars) {
      const barStart = bar * barSeconds;
      const cells: string[][] = labels.map(() => new Array<string>(options.barWidth).fill('-'));
      let cursor = 0;

      for (const column of byBar.get(bar) ?? []) {
        const digits = column.notes.map((note) => String(note.fret));
        const width = Math.max(3, ...digits.map((digit) => digit.length + 2));
        const desired = Math.round(
          ((column.start + options.offset - barStart) / barSeconds) * options.barWidth,
        );
        const pos = Math.min(options.barWidth - 1, Math.max(desired, cursor));

        for (const note of column.notes) {
          const row = cells[note.string];
          if (!row) continue;
          const text = String(note.fret);
          for (let i = 0; i < text.length && pos + i < options.barWidth; i++) {
            row[pos + i] = text[i] as string;
          }
        }
        cursor = pos + width;
      }

      for (let i = 0; i < rows.length; i++) {
        rows[i] = `${rows[i]}${(cells[i] as string[]).join('')}|`;
      }
      // Printed tab numbers its bars, so ours must too: that is the only way to
      // say "bar 18 is wrong" and have it mean the same bar on both sides.
      header += ` ${String(bar + 1)}`.padEnd(options.barWidth + 1, ' ');
    }

    lines.push(header.trimEnd());
    lines.push(...rows);
    lines.push('');
  }

  return lines;
}

/** Columns whose onset falls inside the printed range. */
function withinRange(columns: TabColumn[], options: Options): TabColumn[] {
  return columns.filter((column) => column.start >= options.from && column.start < options.to);
}

/**
 * The numbers that judge a transcription without a reference score.
 *
 * Every one of them is a symptom of a known failure mode rather than a taste
 * call: harmonic bleed re-reports a note an octave up (octave doubles) or twice
 * in a few tens of milliseconds (micro-pairs), and a frame-merged sustain
 * cannot re-articulate the same pitch (run length), which a repeated pedal note
 * needs.
 */
function summarise(columns: TabColumn[], options: Options): string[] {
  const inRange = withinRange(columns, options);
  const span = Math.max(0.001, options.to - options.from);
  const out: string[] = [];

  out.push(
    `notes: ${inRange.length} in ${span.toFixed(0)}s  →  ${(inRange.length / span).toFixed(2)}/s` +
      '  (printed bass lines sit near 1.5/s)',
  );

  let run = 0;
  let best = 0;
  let bestAt = 0;
  for (let i = 0; i < inRange.length; i++) {
    const previous = inRange[i - 1];
    if (previous && previous.notes[0]?.midi === (inRange[i] as TabColumn).notes[0]?.midi) run++;
    else run = 1;
    if (run > best) {
      best = run;
      bestAt = (inRange[i] as TabColumn).start;
    }
  }
  out.push(`longest run of one pitch: ${best}${best > 1 ? ` (at ${bestAt.toFixed(2)}s)` : ''}`);

  let octaves = 0;
  let micro = 0;
  for (let i = 0; i < inRange.length; i++) {
    const note = (inRange[i] as TabColumn).notes[0];
    const previous = inRange[i - 1];
    if (previous && (inRange[i] as TabColumn).start - previous.start < 0.12) micro++;
    if (!note) continue;
    for (let j = i + 1; j < inRange.length; j++) {
      const other = (inRange[j] as TabColumn).notes[0];
      if ((inRange[j] as TabColumn).start - (inRange[i] as TabColumn).start > 0.3) break;
      if (other && Math.abs(other.midi - note.midi) === 12) {
        octaves++;
        break;
      }
    }
  }
  out.push(`octave doubles within 300 ms: ${octaves}`);
  out.push(`onsets closer than 120 ms: ${micro}`);

  const counts = new Map<number, number>();
  for (const column of inRange) {
    for (const note of column.notes) counts.set(note.midi, (counts.get(note.midi) ?? 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  out.push(`pitches: ${top.map(([midi, count]) => `${midiToName(midi)}:${count}`).join(' ')}`);

  return out;
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const file = options.file ?? latestTranscription();
  const transcription = readTranscription(file);

  // Placed through the same code as the app, so what is printed here is what the
  // sheet shows: a difference is a difference in the transcription, not the dump.
  const layout = layoutTab(transcription.events, {
    instrument: options.instrument,
    tuningId: options.tuningId,
    maxFret: options.maxFret,
  });

  const barSeconds = (60 / options.bpm) * options.beatsPerBar;
  console.log(`${transcription.video.title} — ${path.basename(file)}`);
  console.log(
    `${layout.tuning.label}, ${options.bpm} BPM, ${options.beatsPerBar}/4, ` +
      `bar 1 = ${options.offset.toFixed(2)}s, showing bars ` +
      `${Math.floor((options.from + options.offset) / barSeconds) + 1}–` +
      `${Math.ceil((options.to + options.offset) / barSeconds)}`,
  );
  console.log('');
  for (const line of renderBars(layout.columns, layout.sheet.labels, options)) console.log(line);
  for (const line of summarise(layout.columns, options)) console.log(line);
}

main();
