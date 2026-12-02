/**
 * Turn cleared reference tabs into normalized note-event training rows.
 *
 *   npx tsx scripts/dataset-align.ts
 *   npx tsx scripts/dataset-align.ts --song skiptracing --bpm 110
 *
 * Each row is one reference section with its note targets (bar, column, string,
 * fret, MIDI) and the audio window that best matches it, so a future trainer or
 * evaluator can load the same segment without re-deriving the alignment. Rows
 * are written to data/datasets/tab-training-dataset.normalized.jsonl.
 */
import fs from 'node:fs';
import path from 'node:path';
import { findSourceAudio } from '../src/server/pipeline/download';
import { bestWindow } from '../src/server/reference/align';
import { resolveTranscription } from '../src/server/reference/cache';
import {
  DEFAULT_DATASET,
  findRecord,
  readDataset,
  type ReferenceRecord,
} from '../src/server/reference/dataset';
import { parseReferenceTab, type ReferenceSection } from '../src/server/reference/parse';
import { resolveTuning } from '../src/server/reference/tuning';
import { layoutTab } from '../src/server/tab/layout';
import { midiToName } from '../src/shared/tunings';

interface Options {
  dataset: string;
  out: string;
  bpm: number;
  beatsPerBar: number;
  song?: string;
  section?: string;
  file?: string;
  includeUncleared: boolean;
}

const DEFAULTS: Options = {
  dataset: DEFAULT_DATASET,
  out: path.join(process.cwd(), 'data', 'datasets', 'tab-training-dataset.normalized.jsonl'),
  bpm: 110,
  beatsPerBar: 4,
  includeUncleared: false,
};

const USAGE = `Usage: tsx scripts/dataset-align.ts [options]

Options:
  --dataset <path>       Reference dataset (default: tab-training-dataset.jsonl)
  --out <path>           Output JSONL (default: data/datasets/...normalized.jsonl)
  --bpm <n>              Tempo used to cut sections into bars (default: 110)
  --beats <n>            Beats per bar (default: 4)
  --song <query>         Only this record (id/title/artist)
  --section <name>       Only this section
  --file <path>          Use this transcription for every record
  --include-uncleared    Include records without training permission
`;

function parseArgs(argv: string[]): Options {
  const options = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const next = (): string => {
      const value = argv[i + 1];
      if (value === undefined) {
        console.error(USAGE);
        process.exit(1);
      }
      i++;
      return value;
    };
    switch (arg) {
      case '--dataset': options.dataset = path.resolve(next()); break;
      case '--out': options.out = path.resolve(next()); break;
      case '--bpm': options.bpm = Number(next()); break;
      case '--beats': options.beatsPerBar = Number(next()); break;
      case '--song': options.song = next(); break;
      case '--section': options.section = next(); break;
      case '--file': options.file = path.resolve(next()); break;
      case '--include-uncleared': options.includeUncleared = true; break;
      default:
        console.error(USAGE);
        process.exit(1);
    }
  }
  if (!Number.isFinite(options.bpm) || options.bpm < 30 || options.bpm > 300) {
    console.error('error: --bpm must be between 30 and 300');
    process.exit(1);
  }
  return options;
}

function relativePath(file: string): string {
  const relative = path.relative(process.cwd(), file);
  return (relative.startsWith('..') ? file : relative).split(path.sep).join('/');
}

function sectionRows(
  record: ReferenceRecord,
  section: ReferenceSection,
  row: {
    tuningId: string;
    tuningLabel: string;
    transcriptionFile: string;
    videoId?: string;
    videoTitle?: string;
    videoUrl?: string;
    audioFile: string | null;
    window: ReturnType<typeof bestWindow>;
    bpm: number;
    beatsPerBar: number;
    transcriptionWindow?: { fromSeconds: number; toSeconds?: number };
    audioSeconds: number;
  },
): Record<string, unknown> {
  const notes = [...section.notes]
    .sort((a, b) => a.bar - b.bar || a.column - b.column || a.string - b.string)
    .map((note) => ({
      bar: note.bar + 1,
      bar_index: note.bar,
      column: note.column,
      string: note.string,
      fret: note.fret,
      midi: note.midi,
      pitch: midiToName(note.midi),
      ghost: note.ghost,
    }));

  return {
    schema_version: 1,
    kind: 'reference_tab_training_row',
    record_id: record.id,
    title: record.title,
    artist: record.artist,
    instrument: record.instrument,
    tuning_id: row.tuningId,
    tuning_label: row.tuningLabel,
    section: section.name,
    bars: { first: section.firstBar + 1, count: section.barCount },
    targets: notes,
    alignment: {
      bpm: row.bpm,
      beats_per_bar: row.beatsPerBar,
      window_start: Number(row.window.start.toFixed(3)),
      window_end: Number(row.window.end.toFixed(3)),
      alternatives: row.window.alternatives,
      recall: Number(row.window.report.recall.toFixed(3)),
      harmony: Number(row.window.report.harmony.toFixed(3)),
      coverage: Number(row.window.report.coverage.toFixed(3)),
      octave: Number(row.window.report.octave.toFixed(3)),
    },
    audio: {
      video_id: row.videoId,
      video_title: row.videoTitle,
      video_url: row.videoUrl,
      cached_audio: row.audioFile ? relativePath(row.audioFile) : null,
      cached_transcription: relativePath(row.transcriptionFile),
      transcription_window: row.transcriptionWindow ?? null,
      audio_seconds: Number(row.audioSeconds.toFixed(3)),
    },
    rights: {
      license_status: record.licenseStatus,
      provenance: record.provenance,
      training_allowed: record.trainingAllowed,
      redistribution_allowed: record.redistributionAllowed,
    },
  };
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const dataset = readDataset(options.dataset);
  const records = options.song
    ? [findRecord(dataset, options.song)].filter((record): record is ReferenceRecord => Boolean(record))
    : dataset;
  if (options.song && records.length === 0) {
    throw new Error(`No dataset record matches "${options.song}".`);
  }

  const barSeconds = (60 / options.bpm) * options.beatsPerBar;
  const rows: Record<string, unknown>[] = [];
  const skipped: string[] = [];

  for (const record of records) {
    if (!record.scoringCapable) {
      skipped.push(`${record.id}: not a reference_tab_target`);
      continue;
    }
    if (!record.trainingAllowed && !options.includeUncleared) {
      skipped.push(`${record.id}: training not permitted (pass --include-uncleared to override)`);
      continue;
    }

    const tuning = resolveTuning(record);
    let tab;
    try {
      tab = parseReferenceTab(record.rawReferenceTab, tuning);
    } catch (error) {
      skipped.push(`${record.id}: ${(error as Error).message}`);
      continue;
    }

    let loaded;
    try {
      loaded = resolveTranscription(record, options.file);
    } catch (error) {
      skipped.push(`${record.id}: ${(error as Error).message}`);
      continue;
    }

    const layout = layoutTab(loaded.transcription.events, {
      instrument: record.instrument,
      tuningId: tuning.id,
    });
    const derivedAudio = layout.columns.reduce(
      (end, column) => Math.max(end, column.start + column.duration),
      0,
    );
    const audioSeconds = loaded.transcription.audioSeconds > 0
      ? loaded.transcription.audioSeconds
      : derivedAudio;
    const audioFile = loaded.transcription.video?.id
      ? findSourceAudio(loaded.transcription.video.id)
      : null;

    const sections = options.section
      ? tab.sections.filter((section) =>
          section.name.toLowerCase().includes(options.section!.toLowerCase()),
        )
      : tab.sections;

    let added = 0;
    for (const section of sections) {
      if (section.notes.length === 0 || section.barCount <= 0) continue;
      const reference = [...section.notes]
        .sort((a, b) => a.bar - b.bar || a.column - b.column || a.string - b.string)
        .map((note) => note.midi);
      const lengthSeconds = Math.max(barSeconds, section.barCount * barSeconds);
      const window = bestWindow(reference, layout.columns, audioSeconds, lengthSeconds);
      rows.push(
        sectionRows(record, section, {
          tuningId: tuning.id,
          tuningLabel: tuning.label,
          transcriptionFile: loaded.file,
          videoId: loaded.transcription.video?.id,
          videoTitle: loaded.transcription.video?.title,
          videoUrl: loaded.transcription.video?.url,
          audioFile,
          window,
          bpm: options.bpm,
          beatsPerBar: options.beatsPerBar,
          transcriptionWindow: loaded.transcription.window,
          audioSeconds,
        }),
      );
      added++;
    }

    if (added === 0) skipped.push(`${record.id}: no sections with notes`);
    else console.log(`${record.id}: ${added} training rows`);
  }

  fs.mkdirSync(path.dirname(options.out), { recursive: true });
  fs.writeFileSync(options.out, rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''));

  console.log(`wrote ${rows.length} rows to ${options.out}`);
  if (skipped.length > 0) {
    console.log(`skipped ${skipped.length}:`);
    for (const reason of skipped) console.log(`  - ${reason}`);
  }
}

try {
  main();
} catch (error) {
  console.error(`error: ${(error as Error).message}`);
  process.exit(1);
}
