import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Instrument, Sensitivity, VideoInfo } from '../../shared/types';
import { TRANSCRIPTION_DIR } from '../config';
import type { NoteEvent } from '../tab/place';

/**
 * Bumped whenever the transcription or cleanup output changes shape or
 * meaning, so stale entries are not served from the on-disk cache.
 *
 * 4: downloader warnings are no longer baked into the transcription, so old
 *    entries that carry the raw yt-dlp stderr must not be reused.
 * 5: octave-error correction changed the pitches the model reports for bass,
 *    and octave doubles are now collapsed, so old note lists are wrong.
 * 6: the bass isolation filter is tighter (200 Hz low-pass, C4 pitch ceiling),
 *    which removes columns that were never the bass.
 * 9: bass octave correction also uses the model's frame/onset evidence after
 *    cleanup, so v8 note lists keep their harmonic pitches.
 */
export const TRANSCRIPTION_VERSION = 9;

/** Everything that changes *what the model hears*. */
export interface TranscriptionOptions {
  instrument: Instrument;
  sensitivity?: Sensitivity;
  isolate?: boolean;
  fromSeconds?: number;
  toSeconds?: number;
}

/**
 * The expensive half of the pipeline: cleaned note events in absolute time,
 * independent of the fretboard they will eventually be laid out on.
 */
export interface Transcription {
  version: number;
  video: VideoInfo;
  /** Notes after filtering/merging, ready to place on any tuning. */
  events: NoteEvent[];
  /** Notes reported by the model before filtering. */
  detected: number;
  /** Note events that survived cleanup (`events.length`). */
  kept: number;
  audioSeconds: number;
  /** Present when only a time window was transcribed, not the whole recording. */
  window?: { fromSeconds: number; toSeconds?: number };
  transcriptionMs: number;
  /** Warnings raised while producing this transcription. */
  warnings: string[];
  createdAt: string;
}

/**
 * Deliberately excludes `tuningId` and `maxFret`: those only affect the cheap
 * layout pass, so the same transcription can be re-laid out onto another
 * tuning (or fret limit) without running the model again.
 */
export function transcriptionKey(options: TranscriptionOptions, videoId: string): string {
  const parts = [
    `t${TRANSCRIPTION_VERSION}`,
    videoId,
    options.instrument,
    options.sensitivity ?? 'balanced',
    String(options.isolate ?? true),
    String(options.fromSeconds ?? 0),
    String(options.toSeconds ?? 'end'),
  ];
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 20);
}

export function readTranscription(key: string, dir: string = TRANSCRIPTION_DIR): Transcription | null {
  const file = path.join(dir, `${key}.json`);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Transcription;
    if (parsed.version !== TRANSCRIPTION_VERSION || !Array.isArray(parsed.events)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeTranscription(
  key: string,
  transcription: Transcription,
  dir: string = TRANSCRIPTION_DIR,
): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify(transcription));
  } catch {
    /* caching is best-effort */
  }
}

/** Remove cached transcriptions older than `days`. */
export function pruneTranscriptions(days = 30, dir: string = TRANSCRIPTION_DIR): void {
  if (!fs.existsSync(dir)) return;
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    try {
      if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full);
    } catch {
      /* ignore */
    }
  }
}
