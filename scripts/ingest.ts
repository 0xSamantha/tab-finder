/**
 * Add a user-supplied reference tab to the local dataset.
 *
 *   npx tsx scripts/ingest.ts --file data/incoming/song.txt \
 *     --id user_bass_song_artist --title "Song" --artist "Artist" \
 *     --instrument bass --tuning "E A D G" \
 *     --license user_provided_collection_rights_require_confirmation \
 *     --provenance tabs.ultimate-guitar.com --confirm-rights
 *
 * The tab body is written to data/tabs/<id>.txt; the dataset row points at that
 * path. Nothing prints the tab itself.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_DATASET } from '../src/server/reference/dataset';
import { ingestTab, type IngestOptions, type IngestReport } from '../src/server/reference/ingest';

const USAGE = `Usage: tsx scripts/ingest.ts --id <id> --title <title> [options]

Reads a tab from --file or stdin and appends one reference record.

Required:
  --id <id>                 Stable record id (also the file name)
  --title <title>
  --license <status>        Rights status for this tab
  --provenance <source>     Where the tab came from
  --confirm-rights          Confirm you may store/train on this tab

Options:
  --file <path>             Tab text file (default: stdin)
  --artist <name>
  --instrument <bass|guitar> (default: bass)
  --tuning <text>           Tuning as printed (default: standard)
  --tuning-id <id>          Explicit tuning id, e.g. bass-4-dgbe
  --difficulty <text>
  --timing-status <text>    e.g. partial_or_missing
  --audio-alignment <text>  e.g. not_provided
  --audio-input <value>     YouTube id/url, local audio path or cache id
  --training-allowed
  --redistribution-allowed
  --verified
  --dataset <path>          Dataset file (default: ${DEFAULT_DATASET})
  --tabs-dir <path>         Where tab bodies are stored (default: data/tabs)
  --report <path>           Write the ingest report as JSON
`;

function usage(): never {
  console.error(USAGE);
  process.exit(1);
}

interface CliOptions extends Omit<IngestOptions, 'tabText' | 'tabFile'> {
  file?: string;
  report?: string;
}

function parseArgs(argv: string[]): CliOptions {
  const options: Partial<CliOptions> = {
    dataset: DEFAULT_DATASET,
    instrument: 'bass',
    tuning: 'E A D G',
    trainingAllowed: false,
    redistributionAllowed: false,
    confirmRights: false,
    artist: '',
    licenseStatus: '',
    provenance: '',
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const next = (): string => {
      const value = argv[i + 1];
      if (value === undefined) usage();
      i++;
      return value;
    };
    switch (arg) {
      case '--id': options.id = next(); break;
      case '--title': options.title = next(); break;
      case '--artist': options.artist = next(); break;
      case '--instrument': options.instrument = next() === 'guitar' ? 'guitar' : 'bass'; break;
      case '--tuning': options.tuning = next(); break;
      case '--tuning-id': options.tuningId = next(); break;
      case '--license': options.licenseStatus = next(); break;
      case '--provenance': options.provenance = next(); break;
      case '--timing-status': options.timingStatus = next(); break;
      case '--audio-alignment': options.audioAlignment = next(); break;
      case '--audio-input': options.audioInput = next(); break;
      case '--difficulty': options.difficulty = next(); break;
      case '--training-allowed': options.trainingAllowed = true; break;
      case '--redistribution-allowed': options.redistributionAllowed = true; break;
      case '--verified': options.verified = true; break;
      case '--confirm-rights': options.confirmRights = true; break;
      case '--file': options.file = path.resolve(next()); break;
      case '--dataset': options.dataset = path.resolve(next()); break;
      case '--tabs-dir': options.tabsDir = path.resolve(next()); break;
      case '--report': options.report = path.resolve(next()); break;
      default: usage();
    }
  }

  if (!options.id || !options.title || !options.licenseStatus || !options.provenance) usage();
  return options as CliOptions;
}

function printReport(report: IngestReport): void {
  console.log(`ingested ${report.id}`);
  console.log(`  dataset ${report.dataset}`);
  console.log(`  tab ${report.tabPath} (${report.datasetPathValue})`);
  console.log(`  ${report.bars} bars, ${report.notes} notes, ${report.sections.length} sections`);
  for (const section of report.sections) {
    console.log(`    ${section.name.padEnd(16)} ${String(section.bars).padStart(3)} bars  ${section.notes} notes`);
  }
  if (report.warnings.length > 0) {
    console.log('  warnings:');
    for (const warning of report.warnings) console.log(`    - ${warning}`);
  }
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const tabText = options.file ? undefined : fs.readFileSync(0, 'utf8');
  const report = ingestTab({ ...options, tabFile: options.file, tabText });
  printReport(report);
  if (options.report) {
    fs.writeFileSync(options.report, JSON.stringify(report, null, 2));
    console.log(`report ${options.report}`);
  }
}

try {
  main();
} catch (error) {
  console.error(`error: ${(error as Error).message}`);
  process.exit(1);
}
