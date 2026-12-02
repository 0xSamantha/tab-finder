/**
 * Load `tab-training-dataset.jsonl` — the reference tabs we score against.
 *
 * Each line is one song: metadata, the tab as printed, and a `record_type` that
 * separates the two kinds of record the set holds. `reference_tab_target` rows
 * carry a real tab and can be scored against; anything else is a stub and must
 * not be treated as ground truth, however tempting it is to have one more test.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Instrument } from '../../shared/types';

export interface ReferenceRecord {
  id: string;
  title: string;
  artist: string;
  instrument: Instrument;
  /** Tuning as the source printed it (may disagree with the staff). */
  tuning: string;
  /** Optional explicit tuning id, used when the printed text is ambiguous. */
  tuningId?: string;
  difficulty?: string;
  /** The source's own quality flag; false does not make the tab wrong. */
  verified: boolean;
  /** `reference_tab_target` for real targets. */
  recordType: string;
  /** True when the tab sets timing (`1 & 2 &` counts); usually false. */
  timed: boolean;
  /** The source's timing completeness flag, e.g. `partial_or_missing`. */
  timingStatus: string;
  /** How the printed bars line up with the recording, as the dataset states it. */
  audioAlignment: string;
  /** Where the dataset file came from, to keep provenance with the scores. */
  rawReferenceTab: string;
  /** Rights/provenance metadata. Absent on older records. */
  licenseStatus: string;
  provenance: string;
  trainingAllowed: boolean;
  redistributionAllowed: boolean;
  /** Set when the tab body lives beside the dataset instead of inline. */
  referenceTabPath?: string;
  /** Audio anchor: a YouTube id/url, local path or cached transcription id. */
  audioInput?: string;
  timingQuality: string;
  spacingQuality: string;
  playability: string;
  /** True only for rows that carry a real tab and may be scored. */
  scoringCapable: boolean;
}

/** The dataset sits at the project root, next to `package.json`. */
export const DEFAULT_DATASET = path.join(process.cwd(), 'tab-training-dataset.jsonl');

interface RawRecord {
  id?: unknown;
  record_id?: unknown;
  title?: unknown;
  song_title?: unknown;
  artist?: unknown;
  artist_normalized?: unknown;
  artist_as_requested?: unknown;
  instrument?: unknown;
  tuning_as_provided?: unknown;
  header_tuning_declared?: unknown;
  tuning_id?: unknown;
  difficulty?: unknown;
  difficulty_declared?: unknown;
  verified?: unknown;
  record_type?: unknown;
  timing_status?: unknown;
  timing_quality?: unknown;
  spacing_quality?: unknown;
  playability?: unknown;
  audio_alignment?: unknown;
  audio_input?: unknown;
  source_site?: unknown;
  provenance?: unknown;
  license_status?: unknown;
  training_allowed?: unknown;
  training_use_status?: unknown;
  redistribution_allowed?: unknown;
  raw_reference_tab?: unknown;
  raw_reference_tab_path?: unknown;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const firstText = (...values: unknown[]): string => values.map(text).find((value) => value.length > 0) ?? '';

/**
 * Resolve a tab path written in the dataset.
 *
 * The path is normally relative to the dataset file, so a dataset moved with
 * its `data/tabs` directory still works; the working directory is a fallback
 * for paths authored by hand from the repo root.
 */
function resolveTabPath(file: string, value: string): string | undefined {
  const candidates = path.isAbsolute(value)
    ? [value]
    : [path.resolve(path.dirname(file), value), path.resolve(process.cwd(), value)];
  return candidates.find((candidate) => fs.existsSync(candidate));
}

export function readDataset(file: string = DEFAULT_DATASET): ReferenceRecord[] {
  const contents = fs.readFileSync(file, 'utf8');
  const records: ReferenceRecord[] = [];

  contents.split('\n').forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let parsed: RawRecord;
    try {
      parsed = JSON.parse(trimmed) as RawRecord;
    } catch (error) {
      throw new Error(`${file}:${index + 1} is not valid JSON (${(error as Error).message})`);
    }

    const id = firstText(parsed.id, parsed.record_id);
    if (!id) throw new Error(`${file}:${index + 1} has no id`);

    const recordType = text(parsed.record_type);
    let referenceTabPath: string | undefined;
    let rawReferenceTab = text(parsed.raw_reference_tab);

    if (!rawReferenceTab && typeof parsed.raw_reference_tab_path === 'string' && parsed.raw_reference_tab_path) {
      referenceTabPath = resolveTabPath(file, parsed.raw_reference_tab_path);
      if (referenceTabPath) rawReferenceTab = fs.readFileSync(referenceTabPath, 'utf8');
    }

    // Metadata-only rows are useful for audits but are not scoring targets.
    // Skip them rather than failing the whole dataset load; a scoring target
    // with no tab is a real error worth reporting once and then treating as a
    // stub instead of pretending it has notes.
    if (!rawReferenceTab) {
      if (recordType === 'reference_tab_target') {
        console.warn(`${file}:${index + 1} (${id}) has no raw_reference_tab or readable raw_reference_tab_path; skipped`);
      }
      return;
    }

    const timingStatus = firstText(parsed.timing_status, parsed.timing_quality);
    const trainingAllowed =
      parsed.training_allowed === true ||
      (parsed.training_allowed === undefined && parsed.training_use_status === undefined);

    records.push({
      id,
      title: firstText(parsed.title, parsed.song_title) || id,
      artist: firstText(parsed.artist, parsed.artist_normalized, parsed.artist_as_requested),
      instrument: parsed.instrument === 'guitar' ? 'guitar' : 'bass',
      tuning: firstText(parsed.tuning_as_provided, parsed.header_tuning_declared),
      tuningId: text(parsed.tuning_id) || undefined,
      difficulty: firstText(parsed.difficulty, parsed.difficulty_declared) || undefined,
      verified: parsed.verified === true,
      recordType,
      timed: /complete|exact/.test(timingStatus),
      timingStatus,
      audioAlignment: text(parsed.audio_alignment),
      rawReferenceTab,
      licenseStatus: text(parsed.license_status),
      provenance: firstText(parsed.provenance, parsed.source_site),
      trainingAllowed,
      redistributionAllowed: parsed.redistribution_allowed === true,
      referenceTabPath,
      audioInput: text(parsed.audio_input) || undefined,
      timingQuality: text(parsed.timing_quality),
      spacingQuality: text(parsed.spacing_quality),
      playability: text(parsed.playability),
      scoringCapable: recordType === 'reference_tab_target',
    });
  });

  return records;
}

const normalise = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Find a record by id, title or artist.
 *
 * An exact id wins, then a prefix, then anything that mentions every word of the
 * query — so `skiptracing` finds `skiptracing_bass_mild_high_club` without
 * needing the artist, and `mild high club` finds both of that artist's songs.
 */
export function findRecord(records: ReferenceRecord[], query: string): ReferenceRecord | undefined {
  const key = normalise(query);
  if (!key) return undefined;

  const exact = records.find((record) => record.id === query);
  if (exact) return exact;

  const byId = records.find((record) => normalise(record.id).startsWith(key));
  if (byId) return byId;

  const words = key.split(' ');
  return records.find((record) => {
    const haystack = normalise(`${record.id} ${record.title} ${record.artist}`);
    return words.every((word) => haystack.includes(word));
  });
}
