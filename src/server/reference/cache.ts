/**
 * Find the cached transcription that belongs to a dataset record.
 *
 * The dataset names a song, not a video, so the cache is searched by title
 * rather than by id. When several versions of the same recording are cached the
 * newest one wins, and a stale version is still used (with a warning) so an old
 * cache can be scored without re-transcribing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { TRANSCRIPTION_DIR } from '../config';
import { parseVideoId } from '../pipeline/resolve';
import type { Transcription } from '../pipeline/transcription-cache';
import type { ReferenceRecord } from './dataset';

export interface LoadedTranscription {
  file: string;
  transcription: Transcription;
}

const normalise = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function readTranscriptionFile(file: string): LoadedTranscription {
  const transcription = JSON.parse(fs.readFileSync(file, 'utf8')) as Transcription;
  if (!Array.isArray(transcription.events)) {
    throw new Error(`${file} is not a transcription (no events array).`);
  }
  return { file, transcription };
}

export function resolveTranscription(
  record: Pick<ReferenceRecord, 'title' | 'audioInput'>,
  file?: string,
): LoadedTranscription {
  if (file) return readTranscriptionFile(file);

  // A record may point at a cached transcription file directly.
  if (record.audioInput && /\.json$/i.test(record.audioInput) && fs.existsSync(record.audioInput)) {
    return readTranscriptionFile(record.audioInput);
  }

  // A video id/url pins the recording. Without it, a live version can be newer
  // than the studio take and win by timestamp alone.
  const audioVideoId = record.audioInput ? parseVideoId(record.audioInput) : null;
  const words = normalise(record.title).split(' ').filter(Boolean);
  let names: string[] = [];
  try {
    names = fs.readdirSync(TRANSCRIPTION_DIR).filter((name) => name.endsWith('.json'));
  } catch {
    names = [];
  }

  const candidates: Array<LoadedTranscription & { at: number }> = [];
  for (const name of names) {
    const full = path.join(TRANSCRIPTION_DIR, name);
    let loaded: LoadedTranscription;
    try {
      loaded = readTranscriptionFile(full);
    } catch {
      continue;
    }
    const title = normalise(loaded.transcription.video?.title ?? '');
    if (!title || !words.every((word) => title.includes(word))) continue;
    if (audioVideoId && loaded.transcription.video?.id !== audioVideoId) continue;
    candidates.push({ ...loaded, at: fs.statSync(full).mtimeMs });
  }

  if (candidates.length === 0) {
    const hint = names.length === 0 ? ' (the cache is empty — run scripts/cli.ts first)' : '';
    const pinned = audioVideoId ? ` for audio_input ${audioVideoId}` : '';
    throw new Error(`No cached transcription matches "${record.title}"${pinned}${hint}. Pass --file <path>.`);
  }

  // Prefer a whole-song transcription over a cropped window, then the newest
  // pipeline version, then the newest file. A short window is still usable when
  // it is the only cache, but it is not the right default for scoring.
  candidates.sort(
    (a, b) =>
      Number(a.transcription.window !== undefined) - Number(b.transcription.window !== undefined) ||
      b.transcription.version - a.transcription.version ||
      b.at - a.at ||
      b.file.localeCompare(a.file),
  );
  return candidates[0] as LoadedTranscription;
}
