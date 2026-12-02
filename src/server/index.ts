import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { TUNINGS } from '../shared/tunings';
import { CONFIG, AUDIO_DIR, TRANSCRIPTION_DIR, TMP_DIR } from './config';
import { getJob, pruneJobs, startJob } from './jobs';
import { findSourceAudio, pruneAudioCache } from './pipeline/download';
import { searchYouTube } from './pipeline/resolve';
import { pruneTranscriptions } from './pipeline/transcription-cache';
import { selectBackend, warmup } from './pipeline/transcribe';

const tabRequestSchema = z.object({
  query: z.string().trim().min(2, 'Enter a song title or a YouTube link').max(400),
  instrument: z.enum(['bass', 'guitar']),
  tuningId: z.string().max(40).optional(),
  maxFret: z.number().int().min(5).max(30).optional(),
  sensitivity: z.enum(['low', 'balanced', 'high']).optional(),
  isolate: z.boolean().optional(),
  fromSeconds: z.number().min(0).max(3600).optional(),
  toSeconds: z.number().min(1).max(3600).optional(),
});

function httpError(status: number, message: string): Error & { status: number } {
  const error = new Error(message) as Error & { status: number };
  error.status = status;
  return error;
}

/**
 * yt-dlp hands back whatever container YouTube serves (usually WebM/Opus), and
 * the built-in downloader always writes WebM, so the route has to name the type
 * itself instead of trusting express, which would guess from the extension.
 */
const AUDIO_TYPES: Record<string, string> = {
  '.webm': 'audio/webm',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.opus': 'audio/ogg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
};

export function createApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  // Tiny CORS shim so the API can also be used from other origins.
  app.use((_req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    if (_req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use(express.json({ limit: '128kb' }));

  app.get('/api/health', async (_req, res) => {
    res.json({
      ok: true,
      backend: await selectBackend(),
      maxAudioSeconds: CONFIG.maxAudioSeconds,
      sampleRate: CONFIG.sampleRate,
    });
  });

  app.get('/api/tunings', (_req, res) => {
    res.json(
      TUNINGS.map((tuning) => ({
        id: tuning.id,
        label: tuning.label,
        instrument: tuning.instrument,
        defaultMaxFret: tuning.defaultMaxFret,
        strings: tuning.openStrings.length,
      })),
    );
  });

  app.get('/api/search', async (req, res, next) => {
    try {
      const query = String(req.query.q ?? '').trim();
      if (query.length < 2) throw httpError(400, 'Provide a search query');
      const limit = Math.min(12, Math.max(1, Number(req.query.limit ?? CONFIG.searchLimit) || 8));
      res.json({ results: await searchYouTube(query, { limit }) });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/tabs', (req, res, next) => {
    try {
      const parsed = tabRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw httpError(400, parsed.error.issues[0]?.message ?? 'Invalid request');
      }
      const job = startJob(parsed.data);
      res.status(202).json({ jobId: job.id, job });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/jobs/:id', (req, res, next) => {
    try {
      const job = getJob(req.params.id);
      if (!job) throw httpError(404, 'Unknown job id');
      res.json(job);
    } catch (error) {
      next(error);
    }
  });

  /**
   * Stream the cached source audio so the tab can be played back in the
   * browser. `res.sendFile` handles `Range` requests, which the audio element
   * needs to seek — the playhead is driven by this element's clock, so seeking
   * has to work.
   */
  app.get('/api/audio/:id', (req, res, next) => {
    try {
      const file = findSourceAudio(req.params.id);
      if (!file) throw httpError(404, 'That audio is no longer cached — transcribe the song again to play along.');
      res.sendFile(
        file,
        {
          headers: {
            'Content-Type': AUDIO_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
            'Cache-Control': 'public, max-age=3600',
          },
        },
        (error) => {
          // The browser seeking away aborts the stream; the headers are already
          // on the wire by then, so there is no status left to change.
          if (!error || res.headersSent) return;
          next(error);
        },
      );
    } catch (error) {
      next(error);
    }
  });

  // Serve the built frontend when it exists (production / `npm run build`).
  const webDist = path.join(process.cwd(), 'dist', 'web');
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(path.join(webDist, 'index.html'));
    });
  }

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use((error: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    const status = error.status ?? 500;
    if (status >= 500) console.error('[tab-finder]', error);
    res.status(status).json({ error: error.message || 'Something went wrong' });
  });

  return app;
}

export function startServer(): void {
  for (const dir of [CONFIG.dataDir, AUDIO_DIR, TRANSCRIPTION_DIR, TMP_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  pruneAudioCache();
  pruneTranscriptions();
  pruneJobs();
  setInterval(() => {
    pruneJobs();
    pruneAudioCache();
    pruneTranscriptions();
  }, 30 * 60 * 1000).unref();

  const clientBuilt = fs.existsSync(path.join(process.cwd(), 'dist', 'web', 'index.html'));

  const app = createApp();
  const announce = (): void => {
    const base = `http://localhost:${CONFIG.port}`;
    console.log(`[tab-finder] listening on ${base} (bound to ${CONFIG.host ?? 'all interfaces'})`);
    for (const address of lanAddresses(CONFIG.port)) {
      console.log(`[tab-finder] also reachable at ${address}`);
    }
    if (clientBuilt) {
      console.log(`[tab-finder] serving the built client from dist/web — open ${base}`);
    } else {
      console.log(
        '[tab-finder] no client bundle in dist/web: HTML requests will 404. ' +
          'Run `npm run build`, or use `npm run dev` and open http://localhost:5173',
      );
    }
    void warmup()
      .then((info) => console.log(`[tab-finder] transcription model ready (${info.backend} backend, ${info.loadMs}ms)`))
      .catch((error) => console.error('[tab-finder] model warmup failed:', error));
  };

  const server = CONFIG.host
    ? app.listen(CONFIG.port, CONFIG.host, announce)
    : app.listen(CONFIG.port, announce);
  // Without this, a second copy of the server dies with a raw stack trace and
  // the port conflict — the one thing the user can actually fix — is buried.
  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      console.error(
        `[tab-finder] port ${CONFIG.port} is already in use. Stop the other process, or start with PORT=8788.`,
      );
      process.exit(1);
    }
    throw error;
  });
}

/** Non-loopback IPv4 URLs others on the LAN can open directly. */
function lanAddresses(port: number): string[] {
  const urls: string[] = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) urls.push(`http://${entry.address}:${port}`);
    }
  }
  return urls;
}

if (require.main === module) {
  startServer();
}
