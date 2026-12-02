/**
 * Audit user-provided tabs before they become training targets.
 *
 * Reads data/user-provided-tabs-metadata.jsonl and its CSV twin, then writes a
 * CSV that separates training-safe rows from alignment candidates that are only
 * waiting on rights. Metadata-only rows are never promoted; this script does not
 * read or print a tab body.
 *
 *   npx tsx scripts/dataset-audit.ts
 */
import fs from 'node:fs';
import path from 'node:path';

interface MetadataRow {
  record_id?: unknown;
  song_title?: unknown;
  artist_normalized?: unknown;
  instrument?: unknown;
  record_type?: unknown;
  raw_tab_body_included?: unknown;
  training_use_status?: unknown;
  license_status?: unknown;
  timing_quality?: unknown;
  sections_observed?: unknown;
  timing_markings_observed?: unknown;
  audio_input?: unknown;
  next_action?: unknown;
  notes?: unknown;
  string_mapping_risk?: unknown;
}

interface AuditRow {
  record_id: string;
  title: string;
  artist: string;
  instrument: string;
  license_status: string;
  training_use_status: string;
  training_safe: boolean;
  alignment_safe: boolean;
  blocked: boolean;
  status: string;
  reasons: string;
  next_action: string;
  notes: string;
  string_mapping_risk: string;
}

const DEFAULT_JSONL = path.join(process.cwd(), 'data', 'user-provided-tabs-metadata.jsonl');
const DEFAULT_CSV = path.join(process.cwd(), 'data', 'user-provided-tabs-metadata.csv');
const DEFAULT_OUT = path.join(process.cwd(), 'data', 'datasets', 'user-provided-tabs.audit.csv');

function parseArgs(argv: string[]): { jsonl: string; csv: string; out: string } {
  const options = { jsonl: DEFAULT_JSONL, csv: DEFAULT_CSV, out: DEFAULT_OUT };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const next = (): string => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`missing value for ${arg}`);
      i++;
      return path.resolve(value);
    };
    if (arg === '--jsonl') options.jsonl = next();
    else if (arg === '--csv') options.csv = next();
    else if (arg === '--out') options.out = next();
    else throw new Error(`unknown option ${arg}`);
  }
  return options;
}

/** Minimal RFC4180 reader: quoted fields, doubled quotes, CRLF. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (char !== '\r') {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function csvObjects(text: string): Record<string, string>[] {
  const rows = parseCsv(text).filter((row) => row.length > 1);
  const header = rows.shift();
  if (!header) return [];
  return rows.map((row) => {
    const record: Record<string, string> = {};
    header.forEach((key, index) => {
      record[key] = row[index] ?? '';
    });
    return record;
  });
}

const asArray = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);

function classify(row: MetadataRow): Omit<AuditRow, 'record_id' | 'title' | 'artist' | 'instrument'> {
  const license = String(row.license_status ?? '');
  const trainingUse = String(row.training_use_status ?? '');
  const metadataOnly =
    row.record_type === 'user_provided_metadata_only' || row.raw_tab_body_included === false;
  const rightsCleared = !/require_confirmation|unknown|restricted|not[_ ]confirmed/i.test(license);
  const trainingSafe =
    rightsCleared && !metadataOnly && trainingUse !== 'metadata_only_not_model_target';

  const timing = String(row.timing_quality ?? '').toLowerCase();
  const sections = asArray(row.sections_observed);
  const markings = asArray(row.timing_markings_observed);
  const alignmentSafe =
    Boolean(row.audio_input) ||
    /timestamp|aligned|exact|medium/.test(timing) ||
    sections.some((section) => /\d+:\d+/.test(section)) ||
    markings.some((marking) => /timestamp/i.test(marking));

  const reasons: string[] = [];
  if (!rightsCleared) reasons.push('rights not confirmed');
  if (metadataOnly) reasons.push('metadata only, no tab body');
  if (!trainingSafe && !metadataOnly && rightsCleared) reasons.push('training not permitted');
  if (alignmentSafe) reasons.push('has timestamp/audio anchor');
  else reasons.push('needs audio alignment');

  let status = 'blocked';
  if (trainingSafe) status = 'training_safe';
  else if (alignmentSafe) status = 'alignment_candidate_blocked';
  else if (metadataOnly) status = 'metadata_only_blocked';

  return {
    license_status: license,
    training_use_status: trainingUse,
    training_safe: trainingSafe,
    alignment_safe: alignmentSafe,
    blocked: !trainingSafe,
    status,
    reasons: reasons.join('; '),
    next_action: String(row.next_action ?? ''),
    notes: String(row.notes ?? ''),
    string_mapping_risk: String(row.string_mapping_risk ?? ''),
  };
}

function csvEscape(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function writeAudit(rows: AuditRow[], out: string): void {
  const header = [
    'record_id',
    'title',
    'artist',
    'instrument',
    'license_status',
    'training_use_status',
    'training_safe',
    'alignment_safe',
    'blocked',
    'status',
    'reasons',
    'next_action',
    'notes',
    'string_mapping_risk',
  ];
  const lines = [header.join(',')];
  for (const row of rows) {
    lines.push(
      [
        row.record_id,
        row.title,
        row.artist,
        row.instrument,
        row.license_status,
        row.training_use_status,
        String(row.training_safe),
        String(row.alignment_safe),
        String(row.blocked),
        row.status,
        row.reasons,
        row.next_action,
        row.notes,
        row.string_mapping_risk,
      ]
        .map((value) => csvEscape(value))
        .join(','),
    );
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${lines.join('\n')}\n`);
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const jsonlRows = fs
    .readFileSync(options.jsonl, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line, index) => {
      try {
        return JSON.parse(line) as MetadataRow;
      } catch (error) {
        throw new Error(`${options.jsonl}:${index + 1} is not valid JSON (${(error as Error).message})`);
      }
    });
  const csvRows = csvObjects(fs.readFileSync(options.csv, 'utf8'));

  const csvIds = new Set(csvRows.map((row) => row.record_id ?? '').filter(Boolean));
  const jsonIds = new Set(jsonlRows.map((row) => String(row.record_id ?? '')).filter(Boolean));
  for (const id of jsonIds) if (!csvIds.has(id)) console.warn(`jsonl-only record: ${id}`);
  for (const id of csvIds) if (!jsonIds.has(id)) console.warn(`csv-only record: ${id}`);

  const rows: AuditRow[] = jsonlRows.map((row) => {
    const recordId = String(row.record_id ?? '');
    const audit = classify(row);
    return {
      record_id: recordId,
      title: String(row.song_title ?? ''),
      artist: String(row.artist_normalized ?? ''),
      instrument: String(row.instrument ?? ''),
      ...audit,
    };
  });

  writeAudit(rows, options.out);

  console.log(`audited ${rows.length} user-provided records`);
  console.log(`jsonl ${options.jsonl}`);
  console.log(`csv ${options.csv}`);
  console.log(`report ${options.out}`);
  const counts = rows.reduce<Record<string, number>>((acc, row) => {
    acc[row.status] = (acc[row.status] ?? 0) + 1;
    return acc;
  }, {});
  for (const [status, count] of Object.entries(counts)) console.log(`  ${status}: ${count}`);
  for (const row of rows) {
    const flags = [row.training_safe ? 'training' : '', row.alignment_safe ? 'alignment' : '']
      .filter(Boolean)
      .join('+') || 'blocked';
    console.log(`  ${row.record_id.padEnd(40)} ${flags}`);
  }
}

try {
  main();
} catch (error) {
  console.error(`error: ${(error as Error).message}`);
  process.exit(1);
}
