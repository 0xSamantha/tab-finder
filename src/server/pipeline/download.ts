import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { VideoInfo } from '../../shared/types';
import { AUDIO_DIR, CONFIG } from '../config';
import { probeDuration, run } from './audio';

const MIN_BYTES = 20 * 1024;

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * Places pip/brew put yt-dlp without adding it to PATH, most common first.
 * `pip install --user` on macOS lands in ~/Library/Python/<version>/bin.
 */
function knownYtDlpPaths(): string[] {
  const home = os.homedir();
  const candidates = [
    '/opt/homebrew/bin/yt-dlp',
    '/usr/local/bin/yt-dlp',
    path.join(home, '.local', 'bin', 'yt-dlp'),
    path.join(home, 'bin', 'yt-dlp'),
  ];
  const pythonRoot = path.join(home, 'Library', 'Python');
  if (fs.existsSync(pythonRoot)) {
    for (const version of fs.readdirSync(pythonRoot)) {
      candidates.push(path.join(pythonRoot, version, 'bin', 'yt-dlp'));
    }
  }
  return candidates;
}

let ytdlpResolved: string | null | undefined;

/**
 * yt-dlp installed with pip runs on the system Python, and on macOS that Python
 * is linked against LibreSSL, which makes urllib3 print a `NotOpenSSLWarning`
 * on every single run. It is setup noise rather than a failure — `--version`
 * exits 0 while printing it — so keep the interpreter quiet instead of letting
 * it bury the real error (or leak into the UI).
 */
const YTDLP_ENV: NodeJS.ProcessEnv = { ...process.env, PYTHONWARNINGS: 'ignore' };

/** Find a working yt-dlp binary, or null when none is installed. */
export async function resolveYtDlp(): Promise<string | null> {
  if (ytdlpResolved !== undefined) return ytdlpResolved;

  const candidates = [CONFIG.ytdlpPath, ...knownYtDlpPaths()];
  for (const candidate of candidates) {
    if (candidate !== CONFIG.ytdlpPath && !fs.existsSync(candidate)) continue;
    try {
      await run(candidate, ['--version'], { timeoutMs: 20_000, env: YTDLP_ENV });
      ytdlpResolved = candidate;
      return candidate;
    } catch {
      /* try the next location */
    }
  }
  ytdlpResolved = null;
  return null;
}

/**
 * The cached source audio for a video, or `null` when it was never downloaded
 * (or has since been pruned). Used both by the pipeline and by the audio route
 * that lets the browser play the song back.
 */
export function findSourceAudio(videoId: string): string | null {
  if (!/^[\w-]{6,20}$/.test(videoId)) return null;
  if (!fs.existsSync(AUDIO_DIR)) return null;
  for (const entry of fs.readdirSync(AUDIO_DIR)) {
    if (!entry.startsWith(`${videoId}.`)) continue;
    if (entry.endsWith('.part') || entry.endsWith('.json')) continue;
    const full = path.join(AUDIO_DIR, entry);
    const stat = fs.statSync(full);
    if (stat.size >= MIN_BYTES) return full;
  }
  return null;
}

async function downloadWithYtDlp(video: VideoInfo, binary: string): Promise<string> {
  const template = path.join(AUDIO_DIR, `${video.id}.%(ext)s`);
  await run(
    binary,
    [
      '--no-playlist',
      '--no-progress',
      '--no-warnings',
      '--no-continue',
      '-f',
      'bestaudio/best',
      '-o',
      template,
      video.url,
    ],
    { timeoutMs: 5 * 60 * 1000, env: YTDLP_ENV },
  );
  const produced = findSourceAudio(video.id);
  if (!produced) throw new Error('yt-dlp finished but produced no audio file');
  return produced;
}

async function downloadWithYtdlCore(video: VideoInfo): Promise<string> {
  // Loaded lazily so a missing/broken ytdl-core never breaks startup.
  const { Ytdl } = require('@distube/ytdl-core') as typeof import('@distube/ytdl-core');
  const client = new Ytdl();
  const stream = client.download(video.url, {
    filter: { hasAudio: true, hasVideo: false },
    quality: 'highestaudio',
  });
  const dest = path.join(AUDIO_DIR, `${video.id}.webm`);
  await pipeline(stream, fs.createWriteStream(dest));
  const stat = fs.statSync(dest);
  if (stat.size < MIN_BYTES) throw new Error('downloaded audio file looks empty');
  return dest;
}

/**
 * Make sure we have local audio for a video, downloading it once and caching it.
 *
 * yt-dlp is preferred because it tracks YouTube's changes far better than the
 * JS libraries; `@distube/ytdl-core` is the fallback so the app still works
 * without extra system packages.
 *
 * A yt-dlp failure is not worth a warning in the tab: the built-in downloader
 * usually picks up the slack, and the user cannot act on the downloader's
 * internals. The reason goes to the server log, and only surfaces to the user
 * when both downloaders fail.
 */
export async function ensureSourceAudio(video: VideoInfo): Promise<{
  filePath: string;
  provider: 'cache' | 'yt-dlp' | 'ytdl-core';
  warnings: string[];
}> {
  ensureDir(AUDIO_DIR);

  const cached = findSourceAudio(video.id);
  if (cached) return { filePath: cached, provider: 'cache', warnings: [] };

  const warnings: string[] = [];
  let filePath: string | undefined;
  let provider: 'yt-dlp' | 'ytdl-core' = 'yt-dlp';
  let ytdlpReason: string | null = null;

  const ytdlp = await resolveYtDlp();
  if (!ytdlp) {
    console.info('[tab-finder] yt-dlp is not installed; using the built-in downloader.');
  } else {
    try {
      filePath = await downloadWithYtDlp(video, ytdlp);
    } catch (error) {
      ytdlpReason = error instanceof Error ? error.message : String(error);
      console.warn(`[tab-finder] yt-dlp could not download ${video.id}: ${ytdlpReason}`);
    }
  }

  if (!filePath) {
    provider = 'ytdl-core';
    try {
      filePath = await downloadWithYtdlCore(video);
      if (ytdlpReason) {
        console.info(`[tab-finder] fell back to the built-in downloader for ${video.id}.`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const hint = ytdlpReason
        ? `yt-dlp said: ${ytdlpReason.slice(0, 200)}.`
        : 'Installing yt-dlp ("brew install yt-dlp") usually fixes this.';
      throw new Error(`Could not download audio for "${video.title}". ${hint} ${message.slice(0, 300)}`.trim());
    }
  }

  const duration = await probeDuration(filePath);
  if (duration !== undefined && duration > CONFIG.maxAudioSeconds) {
    throw new Error(
      `That video is ${Math.round(duration / 60)} minutes long; the limit is ${Math.round(
        CONFIG.maxAudioSeconds / 60,
      )} minutes. Try a shorter video or a time window.`,
    );
  }

  return { filePath, provider, warnings };
}

/** Remove cached downloads older than `days`. */
export function pruneAudioCache(days = 14): void {
  if (!fs.existsSync(AUDIO_DIR)) return;
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  for (const entry of fs.readdirSync(AUDIO_DIR)) {
    const full = path.join(AUDIO_DIR, entry);
    try {
      if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full);
    } catch {
      /* ignore */
    }
  }
}
