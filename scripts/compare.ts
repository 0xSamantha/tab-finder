/**
 * Score a transcription against the reference tab in `tab-training-dataset.jsonl`.
 *
 *   npx tsx scripts/compare.ts --song skiptracing --section Intro
 *   npx tsx scripts/compare.ts --song skiptracing --list
 *   npx tsx scripts/compare.ts --song homage --section Intro --bpm 96 --offset 1.2
 *
 * `scripts/print.ts` judges a transcription on symptoms, because without a
 * reference there is nothing else to judge it on. This judges it on the music:
 * the reference tab tells us which notes belong there, in which order, and the
 * score says how many of them we found.
 *
 * Everything the reference *cannot* say is deliberately not scored. It has no
 * tempo, no bar lengths and no fingering, so the comparison is on the ordered
 * sequence of pitch classes: a correct tab that puts the same riff on another
 * string, or at another tempo, still scores 1.0. What is left — a missing note,
 * a wrong note, a note in the wrong place — is what makes a tab wrong.
 *
 * Octave and fingering differences are printed as buckets but do not affect the
 * pass/fail score, so a pitch problem is never hidden inside a placement
 * problem. The dataset also carries no audio alignment and an unverified tab, so
 * the report names the recording, states that confidence, and warns when the
 * searched timestamp is not unique; pin it with `--offset`/`--from` instead.
 *
 * Exits non-zero when the score is under the thresholds, so it can gate a change
 * to the transcription the same way `print.ts` gates its numbers.
 */
import path from 'node:path';
import { TRANSCRIPTION_VERSION } from '../src/server/pipeline/transcription-cache';
import { bestWindow, transcriptionSequence } from '../src/server/reference/align';
import { resolveTranscription } from '../src/server/reference/cache';
import {
  findRecord,
  readDataset,
  DEFAULT_DATASET,
  type ReferenceRecord,
} from '../src/server/reference/dataset';
import { findSection, parseReferenceTab, type ReferenceNote } from '../src/server/reference/parse';
import { scorePitches, type ScorePair, type ScoreReport } from '../src/server/reference/score';
import { resolveTuning } from '../src/server/reference/tuning';
import { layoutTab } from '../src/server/tab/layout';
import { midiToName } from '../src/shared/tunings';

interface Options {
  dataset: string;
  song?: string;
  section?: string;
  file?: string;
  bpm: number;
  beatsPerBar: number;
  from?: number;
  to?: number;
  offset?: number;
  minRecall: number;
  minHarmony: number;
  list: boolean;
}

const DEFAULTS: Options = {
  dataset: DEFAULT_DATASET,
  bpm: 110,
  beatsPerBar: 4,
  minRecall: 0.75,
  minHarmony: 0.6,
  list: false,
};

const USAGE = `Usage: tsx scripts/compare.ts --song <id|title> [options]

Scores the cached transcription of a song against its reference tab.

Options:
  --song <query>       Dataset record: id, title, artist (e.g. skiptracing)
  --section <name>     Section to score (default: the first with notes)
  --tab <path>         Dataset file (default: ${path.basename(DEFAULT_DATASET)})
  --file <path>        Transcription JSON (default: the newest in the cache)
  --bpm <n>            Tempo used to cut the window into bars (default: 110)
  --beats <n>          Beats per bar (default: 4)
  --from <seconds>     Start of the window (default: the best offset)
  --to <seconds>       End of the window (default: start + section length)
  --offset <seconds>   Pin where bar 1 starts instead of searching for it
  --min-recall <0-1>   Fail under this recall (default: 0.75)
  --min-harmony <0-1>  Fail under this harmony (default: 0.6)
  --list               Show the records and sections in the dataset
`;

function usage(): never {
  console.error(USAGE);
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
      case '--song':
        options.song = next();
        break;
      case '--section':
        options.section = next();
        break;
      case '--tab':
        options.dataset = path.resolve(next());
        break;
      case '--file':
        options.file = path.resolve(next());
        break;
      case '--bpm':
        options.bpm = Number(next());
        break;
      case '--beats':
        options.beatsPerBar = Number(next());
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
      case '--min-recall':
        options.minRecall = Number(next());
        break;
      case '--min-harmony':
        options.minHarmony = Number(next());
        break;
      case '--list':
        options.list = true;
        break;
      default:
        usage();
    }
  }
  if (!Number.isFinite(options.bpm) || options.bpm < 30 || options.bpm > 300) usage();
  if (!Number.isFinite(options.minRecall) || !Number.isFinite(options.minHarmony)) usage();
  return options;
}

interface ScoredNote {
  midi: number;
  string: number;
}

/** Reference notes in printed order: by bar, then by column, then by string. */
function referenceSequence(notes: ReferenceNote[]): ScoredNote[] {
  return [...notes]
    .sort((a, b) => a.bar - b.bar || a.column - b.column || a.string - b.string)
    .map((note) => ({ midi: note.midi, string: note.string }));
}

/** A pitch class without an octave, e.g. `F#`. */
const pitchClassName = (pc: number): string => midiToName(pc + 60).replace(/-?\d+$/, '');

function formatPitchClasses(counts: Array<{ pc: number; count: number }>): string {
  if (counts.length === 0) return '—';
  return counts.map((entry) => `${pitchClassName(entry.pc)}×${entry.count}`).join(' ');
}

/** A handful of matched pairs as `ref sN→trans sM`, for the error buckets. */
function formatPairs(
  pairs: ScorePair[],
  reference: ScoredNote[],
  transcription: ScoredNote[],
  limit = 6,
): string {
  if (pairs.length === 0) return '—';
  return pairs
    .slice(0, limit)
    .map((pair) => {
      const left = reference[pair.referenceIndex];
      const right = transcription[pair.transcriptionIndex];
      const from = `${midiToName(pair.reference)}${left ? ` s${left.string}` : ''}`;
      const to = `${midiToName(pair.transcription)}${right ? ` s${right.string}` : ''}`;
      return `${from}→${to}`;
    })
    .join(', ');
}

function barRange(section: { firstBar: number; barCount: number }): string {
  if (section.barCount <= 0) return 'no bars';
  const first = section.firstBar + 1;
  const last = section.firstBar + section.barCount;
  return first === last ? `bar ${first}` : `bars ${first}–${last}`;
}

function printList(records: ReferenceRecord[]): void {
  for (const record of records) {
    const tuning = resolveTuning(record);
    const tab = parseReferenceTab(record.rawReferenceTab, tuning);
    const meta = [record.instrument, record.recordType || 'untyped', record.timed ? 'timed' : 'untimed'];
    console.log(`\n${record.id}`);
    console.log(`  ${record.title}${record.artist ? ` — ${record.artist}` : ''}  (${meta.join(', ')})`);
    console.log(`  ${tuning.id}; ${tab.bars} bars, ${tab.notes.length} notes`);
    for (const section of tab.sections) {
      console.log(`    ${section.name.padEnd(16)} ${barRange(section).padEnd(14)} ${section.notes.length} notes`);
    }
  }
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const records = readDataset(options.dataset);

  if (options.list) {
    printList(records);
    return;
  }
  if (!options.song) usage();

  const record = findRecord(records, options.song);
  if (!record) {
    throw new Error(`No dataset record matches "${options.song}". Try --list.`);
  }
  if (record.recordType && record.recordType !== 'reference_tab_target') {
    throw new Error(`${record.id} is a ${record.recordType}, not a reference_tab_target.`);
  }

  const tuning = resolveTuning(record);
  const tab = parseReferenceTab(record.rawReferenceTab, tuning);
  const section = options.section
    ? findSection(tab, options.section)
    : tab.sections.find((candidate) => candidate.notes.length > 0);
  if (!section || section.notes.length === 0) {
    const named = options.section ? ` "${options.section}"` : '';
    throw new Error(`No section${named} with notes in ${record.id}. Try --list.`);
  }
  const referenceNotes = referenceSequence(section.notes);
  const reference = referenceNotes.map((note) => note.midi);

  const loaded = resolveTranscription(record, options.file);
  const layout = layoutTab(loaded.transcription.events, {
    instrument: record.instrument,
    tuningId: tuning.id,
  });

  const barSeconds = (60 / options.bpm) * options.beatsPerBar;
  const lengthSeconds = Math.max(barSeconds, section.barCount * barSeconds);
  const derivedAudio = layout.columns.reduce(
    (end, column) => Math.max(end, column.start + column.duration),
    0,
  );
  const audioSeconds = loaded.transcription.audioSeconds > 0
    ? loaded.transcription.audioSeconds
    : derivedAudio;

  let start: number;
  let anchor: string;
  let alternatives = 0;
  if (options.from !== undefined) {
    start = options.from;
    anchor = '--from';
  } else if (options.offset !== undefined) {
    start = options.offset + section.firstBar * barSeconds;
    anchor = '--offset';
  } else if (options.to !== undefined) {
    start = Math.max(0, options.to - lengthSeconds);
    anchor = '--to';
  } else {
    const found = bestWindow(reference, layout.columns, audioSeconds, lengthSeconds);
    start = found.start;
    anchor = 'best offset';
    alternatives = found.alternatives;
  }

  const end = options.to ?? start + lengthSeconds;
  const transcriptionNotes = transcriptionSequence(layout.columns, start, end);
  const report = scorePitches(reference, transcriptionNotes.map((note) => note.midi));
  const offset = start - section.firstBar * barSeconds;

  const stale = loaded.transcription.version !== TRANSCRIPTION_VERSION
    ? ` (stale; current v${TRANSCRIPTION_VERSION})`
    : '';
  console.log(
    `${record.title}${record.artist ? ` — ${record.artist}` : ''}  (${record.instrument})`,
  );
  console.log(`section ${section.name}, ${barRange(section)}, ${section.notes.length} reference notes`);
  console.log(`tuning ${tuning.label}`);
  console.log(
    `grid ${options.bpm} BPM, ${options.beatsPerBar}/4 → ${lengthSeconds.toFixed(2)}s a section`,
  );
  console.log(
    `window ${start.toFixed(2)}s–${end.toFixed(2)}s (${anchor}); bar 1 = ${offset.toFixed(2)}s`,
  );
  console.log(
    `transcription ${path.basename(loaded.file)} (v${loaded.transcription.version})${stale}`,
  );
  const video = loaded.transcription.video;
  if (video) {
    console.log(`audio ${video.id} — ${video.title}${video.channel ? ` (${video.channel})` : ''}`);
    if (video.url) console.log(`source ${video.url}`);
  }
  const confidence: string[] = [];
  if (!record.verified) confidence.push('reference unverified (verified=false)');
  if (record.audioAlignment) confidence.push(`alignment ${record.audioAlignment}`);
  if (record.timingStatus) confidence.push(`timing ${record.timingStatus}`);
  if (confidence.length > 0) console.log(`confidence ${confidence.join('; ')}`);
  if (anchor === 'best offset' && alternatives > 1) {
    console.log(
      `warning ${alternatives} separate passages score equally; the timestamp is not unique without an alignment.`,
    );
  }
  console.log('');
  console.log(
    `reference ${report.reference}  transcription ${report.transcription}  matched ${report.matched}`,
  );
  console.log(
    `recall ${report.recall.toFixed(2)}  coverage ${report.coverage.toFixed(2)}  ` +
      `harmony ${report.harmony.toFixed(2)}  octave ${report.octave.toFixed(2)}  f1 ${report.f1.toFixed(2)}`,
  );

  const octaveErrors = report.pairs.filter((pair) => pair.reference !== pair.transcription);
  const fingeringErrors = report.pairs.filter((pair) => {
    if (pair.reference !== pair.transcription) return false;
    const left = referenceNotes[pair.referenceIndex];
    const right = transcriptionNotes[pair.transcriptionIndex];
    return left !== undefined && right !== undefined && left.string !== right.string;
  });
  console.log(`missing pcs ${formatPitchClasses(report.missing)}`);
  console.log(`extra pcs   ${formatPitchClasses(report.extra)}`);
  console.log(
    `unmatched reference ${report.unmatchedReference}  unmatched transcription ${report.unmatchedTranscription}`,
  );
  console.log(
    `octave errors ${octaveErrors.length}  fingering differences ${fingeringErrors.length}`,
  );
  if (octaveErrors.length > 0) {
    console.log(`  octave ${formatPairs(octaveErrors, referenceNotes, transcriptionNotes)}`);
  }
  if (fingeringErrors.length > 0) {
    console.log(`  fingering ${formatPairs(fingeringErrors, referenceNotes, transcriptionNotes)}`);
  }

  const pass = report.recall >= options.minRecall && report.harmony >= options.minHarmony;
  console.log('');
  console.log(
    `${pass ? 'PASS' : 'FAIL'}  (recall ≥ ${options.minRecall}, harmony ≥ ${options.minHarmony})`,
  );
  if (!pass) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(`error: ${(error as Error).message}`);
  process.exit(1);
}
