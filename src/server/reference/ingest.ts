/**
 * Ingest a reference tab into the local dataset without printing its body.
 *
 * A tab is written to `data/tabs/<id>.txt` and the dataset row points at it
 * with `raw_reference_tab_path`. That keeps potentially copyrighted tab bodies
 * out of the JSONL while still giving the scorer a real file to parse. The
 * returned report lists what the parser understood and which markers it treated
 * as annotations, so a bad paste is visible before it becomes ground truth.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Instrument } from '../../shared/types';
import { tuningLabels } from '../../shared/tunings';
import { parseReferenceTab } from './parse';
import { parseReferenceRecord } from './schema';
import { resolveTuning } from './tuning';

export interface IngestOptions {
  dataset: string;
  id: string;
  title: string;
  artist: string;
  instrument: Instrument;
  tuning: string;
  tuningId?: string;
  licenseStatus: string;
  provenance: string;
  timingStatus?: string;
  audioAlignment?: string;
  audioInput?: string;
  difficulty?: string;
  trainingAllowed: boolean;
  redistributionAllowed: boolean;
  confirmRights: boolean;
  verified?: boolean;
  tabText?: string;
  tabFile?: string;
  tabsDir?: string;
}

export interface IngestReport {
  written: boolean;
  id: string;
  dataset: string;
  tabPath?: string;
  datasetPathValue?: string;
  bars: number;
  sections: Array<{ name: string; bars: number; notes: number }>;
  notes: number;
  warnings: string[];
}

const STRING_LINE = /^\s*([A-Ga-g])\s*\|/;
const REPEAT_MARKER = /\b(?:x\d+|\(\s*x\d+\s*\))\b/gi;
const PAREN_MARKER = /\(([^)]*)\)/g;

function readTab(options: IngestOptions): string {
  if (typeof options.tabText === 'string' && options.tabText.trim().length > 0) {
    return options.tabText;
  }
  if (options.tabFile) return fs.readFileSync(options.tabFile, 'utf8');
  throw new Error('No tab body supplied. Pass --file <tab.txt> or pipe it on stdin.');
}

function ensureNoDuplicate(dataset: string, id: string): void {
  if (!fs.existsSync(dataset)) return;
  const lines = fs.readFileSync(dataset, 'utf8').split('\n');
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    let record: { id?: unknown; record_id?: unknown };
    try {
      record = JSON.parse(line) as { id?: unknown; record_id?: unknown };
    } catch {
      continue;
    }
    if (record.id === id || record.record_id === id) {
      throw new Error(`${dataset}:${index + 1} already has record "${id}"`);
    }
  }
}

function scanAnnotations(raw: string, tuningLabels: string[]): string[] {
  const warnings = new Set<string>();
  for (const line of raw.split('\n')) {
    const label = STRING_LINE.exec(line)?.[1]?.toUpperCase();
    if (label && !tuningLabels.includes(label)) {
      warnings.add(`string line "${label}" is not in the resolved tuning; its notes are skipped`);
    }
  }

  const repeats = [...raw.matchAll(REPEAT_MARKER)].map((match) => match[0]);
  if (repeats.length > 0) {
    warnings.add(`repeat markers treated as annotations, not expanded: ${[...new Set(repeats)].join(', ')}`);
  }

  const annotations = [...raw.matchAll(PAREN_MARKER)]
    .map((match) => (match[1] ?? '').trim())
    .filter((inner) => inner.length > 0 && !/^\d+$/.test(inner));
  if (annotations.length > 0) {
    warnings.add(`parenthetical annotations ignored: ${[...new Set(annotations)].slice(0, 6).join('; ')}`);
  }

  if (/\|\s*[12]\s*\./.test(raw)) {
    warnings.add('alternate endings are parsed sequentially; the dataset has no repeat structure');
  }
  return [...warnings];
}

export function ingestTab(options: IngestOptions): IngestReport {
  if (!options.confirmRights) {
    throw new Error(
      'Rights confirmation is required before a tab is written. Re-run with --confirm-rights once you have the rights to store and train on it.',
    );
  }

  const raw = readTab(options);
  const tuning = resolveTuning({
    tuning: options.tuning,
    instrument: options.instrument,
    tuningId: options.tuningId,
  });
  const parsed = parseReferenceTab(raw, tuning);
  if (parsed.notes.length === 0) {
    throw new Error('The tab parsed to zero notes; refusing to add an empty training target.');
  }

  ensureNoDuplicate(options.dataset, options.id);

  const tabsDir = options.tabsDir ?? path.join(process.cwd(), 'data', 'tabs');
  fs.mkdirSync(tabsDir, { recursive: true });
  const safeId = options.id.replace(/[^A-Za-z0-9_-]+/g, '_');
  const tabPath = path.join(tabsDir, `${safeId}.txt`);
  fs.writeFileSync(tabPath, raw.endsWith('\n') ? raw : `${raw}\n`);

  const datasetDir = path.dirname(path.resolve(options.dataset));
  const datasetPathValue = path.relative(datasetDir, tabPath).split(path.sep).join('/');

  const record = parseReferenceRecord({
    id: options.id,
    title: options.title,
    artist: options.artist,
    instrument: options.instrument,
    tuning_as_provided: options.tuning,
    tuning_id: tuning.id,
    difficulty: options.difficulty,
    verified: options.verified === true,
    record_type: 'reference_tab_target',
    timing_status: options.timingStatus ?? 'partial_or_missing',
    audio_alignment: options.audioAlignment ?? 'not_provided',
    audio_input: options.audioInput,
    license_status: options.licenseStatus,
    provenance: options.provenance,
    training_allowed: options.trainingAllowed,
    redistribution_allowed: options.redistributionAllowed,
    raw_reference_tab_path: datasetPathValue,
  });

  fs.mkdirSync(datasetDir, { recursive: true });
  const existing = fs.existsSync(options.dataset) ? fs.readFileSync(options.dataset, 'utf8') : '';
  const separator = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  fs.appendFileSync(options.dataset, `${separator}${JSON.stringify(record)}\n`);

  const warnings = scanAnnotations(raw, tuningLabels(tuning));

  return {
    written: true,
    id: options.id,
    dataset: options.dataset,
    tabPath,
    datasetPathValue,
    bars: parsed.bars,
    sections: parsed.sections.map((section) => ({
      name: section.name,
      bars: section.barCount,
      notes: section.notes.length,
    })),
    notes: parsed.notes.length,
    warnings,
  };
}
