import type { VideoInfo } from '../../shared/types';
import { CONFIG } from '../config';

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const VIDEO_ID_PATTERNS = [
  /(?:youtube\.com|music\.youtube\.com)\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/|v\/)([A-Za-z0-9_-]{11})/,
  /youtu\.be\/([A-Za-z0-9_-]{11})/,
  /^([A-Za-z0-9_-]{11})$/,
];

/** Pull a video id out of a URL (or a bare id); returns null for plain text queries. */
export function parseVideoId(input: string): string | null {
  const trimmed = input.trim();
  for (const pattern of VIDEO_ID_PATTERNS) {
    const match = trimmed.match(pattern);
    if (match?.[1]) return match[1];
  }
  return null;
}

export function watchUrl(id: string): string {
  return `https://www.youtube.com/watch?v=${id}`;
}

function thumbFor(id: string): string {
  return `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
}

/** Parse "3:45" / "1:02:11" into seconds. */
export function parseDuration(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const parts = text.split(':').map((p) => Number(p.trim()));
  if (parts.some((p) => !Number.isFinite(p))) return undefined;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

/**
 * Balanced-brace JSON extraction, e.g. `extractJsonAfter(html, 'ytInitialData')`.
 * Used because YouTube inlines large JSON blobs in the search results page.
 */
export function extractJsonAfter(html: string, marker: string): unknown {
  const at = html.indexOf(marker);
  if (at === -1) return null;
  const start = html.indexOf('{', at);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

interface UnknownRecord {
  [key: string]: unknown;
}

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function textOf(value: unknown): string | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  if (typeof record.simpleText === 'string') return record.simpleText;
  const runs = asArray(record.runs)
    .map((run) => asRecord(run)?.text)
    .filter((t): t is string => typeof t === 'string');
  return runs.length ? runs.join('') : undefined;
}

/** Collect every `videoRenderer` object in a parsed ytInitialData blob. */
function collectVideoRenderers(node: unknown, out: UnknownRecord[], depth = 0): void {
  if (depth > 24 || node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) collectVideoRenderers(child, out, depth + 1);
    return;
  }
  const record = node as UnknownRecord;
  if (asRecord(record.videoRenderer)) out.push(record.videoRenderer as UnknownRecord);
  for (const key of Object.keys(record)) {
    if (key === 'videoRenderer') continue;
    collectVideoRenderers(record[key], out, depth + 1);
  }
}


export interface SearchOptions {
  limit?: number;
  signal?: AbortSignal;
}

/** Search YouTube the way the website does: scrape the results page. */
export async function searchYouTube(
  query: string,
  options: SearchOptions = {},
): Promise<VideoInfo[]> {
  const limit = options.limit ?? CONFIG.searchLimit;
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
  const response = await fetch(url, {
    headers: {
      'user-agent': USER_AGENT,
      'accept-language': 'en-US,en;q=0.9',
      cookie: 'CONSENT=YES+1; SOCS=CAI',
    },
    signal: options.signal,
  });
  if (!response.ok) throw new Error(`YouTube search failed (HTTP ${response.status})`);

  const html = await response.text();
  const data = extractJsonAfter(html, 'ytInitialData');
  const renderers: UnknownRecord[] = [];
  collectVideoRenderers(data, renderers);

  const results: VideoInfo[] = [];
  const seen = new Set<string>();
  for (const renderer of renderers) {
    const id = renderer.videoId;
    if (typeof id !== 'string' || seen.has(id)) continue;
    seen.add(id);

    const title = textOf(renderer.title);
    if (!title) continue;

    // Live streams and premieres cannot be downloaded as a file.
    const badges = JSON.stringify(renderer.badges ?? '');
    if (badges.includes('LIVE') || badges.includes('UPCOMING')) continue;

    const durationSeconds = parseDuration(textOf(renderer.lengthText));
    if (durationSeconds !== undefined && durationSeconds > CONFIG.maxAudioSeconds) continue;

    results.push({
      id,
      url: watchUrl(id),
      title,
      channel: textOf(renderer.ownerText) ?? textOf(renderer.longBylineText) ?? 'Unknown channel',
      thumbnail: thumbFor(id),
      durationSeconds,
    });
    if (results.length >= limit) break;
  }

  if (results.length === 0) throw new Error(`No YouTube results found for "${query}"`);
  return results;
}

/** Title/channel/thumbnail for a known video id via the public oEmbed endpoint. */
export async function fetchVideoInfo(id: string, signal?: AbortSignal): Promise<VideoInfo> {
  const fallback: VideoInfo = {
    id,
    url: watchUrl(id),
    title: `YouTube video ${id}`,
    channel: 'Unknown channel',
    thumbnail: thumbFor(id),
  };
  try {
    const response = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl(id))}&format=json`,
      { signal, headers: { 'user-agent': USER_AGENT } },
    );
    if (!response.ok) return fallback;
    const data = (await response.json()) as {
      title?: string;
      author_name?: string;
      thumbnail_url?: string;
    };
    return {
      id,
      url: watchUrl(id),
      title: data.title ?? fallback.title,
      channel: data.author_name ?? fallback.channel,
      thumbnail: data.thumbnail_url ?? fallback.thumbnail,
    };
  } catch {
    return fallback;
  }
}

/** Resolve free text or a URL to a concrete video. */
export async function resolveQuery(
  query: string,
  signal?: AbortSignal,
): Promise<{ video: VideoInfo; candidates: VideoInfo[] }> {
  const directId = parseVideoId(query);
  if (directId) return { video: await fetchVideoInfo(directId, signal), candidates: [] };

  const candidates = await searchYouTube(query, { signal });
  const best = candidates[0];
  if (!best) throw new Error(`No YouTube results found for "${query}"`);
  return { video: best, candidates };
}
