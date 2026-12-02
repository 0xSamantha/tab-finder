import { spawn } from 'node:child_process';
import { CONFIG } from '../config';

export interface RunResult {
  stdout: Buffer;
  stderr: string;
}

/**
 * Pull the useful line out of a tool's stderr.
 *
 * Python-based tools (yt-dlp installed via pip) print interpreter-setup noise
 * on this machine's Python 3.9 first — `NotOpenSSLWarning`, deprecation notices
 * — and only then the actual failure. The `ERROR:` line is the one worth
 * showing; ffmpeg and friends fall back to the last couple of lines.
 */
export function summariseToolError(stderr: string): string {
  const lines = stderr
    .split('\n')
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !/NotOpenSSLWarning|warnings\.warn|urllib3 v2 only supports|Deprecated Feature/i.test(line),
    );

  const error = [...lines].reverse().find((line) => /^ERROR:/i.test(line));
  if (error) return error.replace(/^ERROR:\s*/i, '');
  return lines.slice(-2).join(' ').slice(-300);
}

/** Run a binary, collecting stdout. Rejects with the tail of stderr on failure. */
export function run(
  command: string,
  args: string[],
  options: { maxStdoutBytes?: number; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], env: options.env });
    const chunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderr = '';

    const timeoutMs = options.timeoutMs ?? 5 * 60 * 1000;
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${command} timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (options.maxStdoutBytes && stdoutBytes > options.maxStdoutBytes) {
        child.kill('SIGKILL');
        reject(new Error(`${command} produced too much output`));
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 20000) stderr = stderr.slice(-20000);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? new Error(`${command} is not installed or not on PATH`)
          : error,
      );
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout: Buffer.concat(chunks), stderr });
      else reject(new Error(`${command} exited with code ${code}: ${summariseToolError(stderr)}`));
    });
  });
}

function encodePcm(buffer: Buffer): Float32Array {
  const floats = Math.floor(buffer.byteLength / 4);
  const out = new Float32Array(floats);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  for (let i = 0; i < floats; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

export interface ExtractOptions {
  /** Start offset in seconds. */
  fromSeconds?: number;
  /** End offset in seconds. */
  toSeconds?: number;
  /** Extra ffmpeg audio filters, e.g. "lowpass=f=420". */
  filter?: string;
  sampleRate?: number;
}

/**
 * Decode any audio file to the mono float32 PCM that the model expects.
 *
 * All the instrument isolation happens here, in ffmpeg, before the model ever
 * sees the audio: filtering out everything outside the instrument's range is
 * by far the biggest quality win for transcription of a full mix.
 */
export async function extractPcm(
  sourcePath: string,
  options: ExtractOptions = {},
): Promise<{ samples: Float32Array; seconds: number }> {
  const sampleRate = options.sampleRate ?? CONFIG.sampleRate;
  const args = ['-nostdin', '-hide_banner', '-loglevel', 'error'];

  if (options.fromSeconds && options.fromSeconds > 0) {
    args.push('-ss', String(options.fromSeconds));
  }
  args.push('-i', sourcePath);
  if (options.toSeconds !== undefined && options.toSeconds > (options.fromSeconds ?? 0)) {
    args.push('-t', String(options.toSeconds - (options.fromSeconds ?? 0)));
  }
  args.push('-vn', '-ac', '1', '-ar', String(sampleRate));
  if (options.filter) args.push('-af', options.filter);
  args.push('-f', 'f32le', '-acodec', 'pcm_f32le', '-');

  const { stdout } = await run('ffmpeg', args, {
    maxStdoutBytes: sampleRate * 4 * CONFIG.maxAudioSeconds + 1_000_000,
    timeoutMs: 3 * 60 * 1000,
  });

  const samples = encodePcm(stdout);
  return { samples, seconds: samples.length / sampleRate };
}

/** Duration of any audio/video file in seconds (ffprobe). */
export async function probeDuration(sourcePath: string): Promise<number | undefined> {
  try {
    const { stdout } = await run('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      sourcePath,
    ]);
    const value = Number(stdout.toString().trim());
    return Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export interface IsolationProfile {
  filter: string;
  minMidi: number;
  maxMidi: number;
  /** Frequency window handed to the model (Hz). */
  minHz: number;
  maxHz: number;
}

/**
 * Lowest note a standard-tuned instrument can play (Hz): E1 on a 4-string bass,
 * E2 on a guitar. Octave-error correction never moves a note below this, so
 * sub-bass rumble cannot invent pitches the player cannot reach.
 */
export const LOWEST_PLAYABLE_HZ: Record<'bass' | 'guitar', number> = {
  bass: 41,
  guitar: 82,
};

/** The same floor as MIDI note numbers: E1 on bass, E2 on guitar. */
export const LOWEST_PLAYABLE_MIDI: Record<'bass' | 'guitar', number> = {
  bass: 28,
  guitar: 40,
};

/**
 * Frequency windows per instrument. Three independent filters are applied:
 * the ffmpeg band-pass, the model's own min/max frequency, and a MIDI range
 * check afterwards.
 */
export const ISOLATION: Record<'bass' | 'guitar' | 'none', IsolationProfile> = {
  bass: {
    /**
     * The low-pass is deliberately tight: 200 Hz keeps the fundamental of every
     * note a 4-string plays up to G3 (196 Hz) and the first harmonic of anything
     * under A2. Leaving the door open to 420 Hz let the keys and the guitar's
     * lower register through, and the model — which cannot tell instruments
     * apart — reported them as extra bass columns: on the reference song, 214 of
     * 396 raw detections sat above B2 and the median note was B2 instead of F#2.
     * At 200 Hz the same 40 s yields 127 columns, a median of F#2, and the
     * written line comes out intact.
     */
    filter: 'highpass=f=32:poles=2,lowpass=f=200:poles=2',
    minMidi: 23, // B0
    maxMidi: 60, // C4
    minHz: 30,
    maxHz: 262, // C4 — the top of a 4-string neck is A3, so anything higher is not the bass
  },
  guitar: {
    filter: 'highpass=f=140:poles=2,lowpass=f=5000:poles=2',
    minMidi: 36, // C2
    maxMidi: 88, // E6
    minHz: 75,
    maxHz: 1320,
  },
  none: {
    filter: '',
    minMidi: 21,
    maxMidi: 108,
    minHz: 27,
    maxHz: 4200,
  },
};
