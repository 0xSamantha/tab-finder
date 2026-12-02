import path from 'node:path';

const num = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const CONFIG = {
  port: num(process.env.PORT, 8787),
  /**
   * Interface to bind. Unset means "all interfaces", which is what Live Share,
   * LAN devices and tunnels need; set `HOST=127.0.0.1` to keep it private.
   */
  host: process.env.HOST || undefined,
  /** Where cached audio, results and temp files live. */
  dataDir: process.env.TABFINDER_DATA ?? path.join(process.cwd(), 'data'),
  /** The transcription model only accepts 22050 Hz. */
  sampleRate: 22050,
  /** Refuse to download absurdly long videos (seconds). */
  maxAudioSeconds: num(process.env.TABFINDER_MAX_SECONDS, 15 * 60),
  /** Optional path override for the yt-dlp binary. */
  ytdlpPath: process.env.YTDLP_PATH ?? 'yt-dlp',
  /** How many search results the /api/search endpoint returns. */
  searchLimit: 8,
  /** tfjs backend preference; falls back to 'cpu' if unavailable. */
  tfBackend: process.env.TABFINDER_TF_BACKEND,
} as const;

export const AUDIO_DIR = path.join(CONFIG.dataDir, 'cache', 'audio');
/**
 * Cleaned note events, keyed without the tuning: they let a different tuning or
 * fret limit be laid out instantly instead of transcribing the song again.
 */
export const TRANSCRIPTION_DIR = path.join(CONFIG.dataDir, 'cache', 'transcriptions');
export const TMP_DIR = path.join(CONFIG.dataDir, 'tmp');
