import type { Instrument, Sensitivity, TabResult, VideoInfo } from '../../src/shared/types';

export interface JobSnapshot {
  id: string;
  status: 'queued' | 'running' | 'done' | 'error';
  stage: string;
  progress: number;
  message: string;
  error?: string;
  result?: TabResult;
}

export interface TuningSummary {
  id: string;
  label: string;
  instrument: Instrument;
  defaultMaxFret: number;
  strings: number;
}

export interface TabRequestBody {
  query: string;
  instrument: Instrument;
  tuningId?: string;
  maxFret?: number;
  sensitivity?: Sensitivity;
  isolate?: boolean;
  fromSeconds?: number;
  toSeconds?: number;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    });
  } catch (error) {
    // A bare `TypeError: Failed to fetch` means the browser never got a reply,
    // which almost always means the API half of `npm run dev` is not running.
    if (error instanceof TypeError) {
      throw new Error(
        'Could not reach the tab-finder server. Is it running? Start it with "npm run dev" ' +
          '(or "npm start" for the built client) and reload.',
      );
    }
    throw error;
  }
  const text = await response.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`Unexpected response from the server (${response.status})`);
  }
  if (!response.ok) {
    const message = (body as { error?: string }).error ?? `Request failed (${response.status})`;
    throw new Error(message);
  }
  return body as T;
}

export const api = {
  health: () => request<{ ok: boolean; backend: string }>('/api/health'),
  tunings: () => request<{ results: TuningSummary[] } | TuningSummary[]>('/api/tunings').then(normaliseTunings),
  search: (query: string) =>
    request<{ results: VideoInfo[] }>(`/api/search?q=${encodeURIComponent(query)}`).then((r) => r.results),
  startTab: (body: TabRequestBody) =>
    request<{ jobId: string }>('/api/tabs', { method: 'POST', body: JSON.stringify(body) }),
  job: (id: string) => request<JobSnapshot>(`/api/jobs/${encodeURIComponent(id)}`),
};

function normaliseTunings(payload: { results: TuningSummary[] } | TuningSummary[]): TuningSummary[] {
  return Array.isArray(payload) ? payload : payload.results;
}

/** Poll a job until it finishes. */
export async function waitForJob(id: string, onUpdate: (job: JobSnapshot) => void): Promise<TabResult> {
  for (;;) {
    const job = await api.job(id);
    onUpdate(job);
    if (job.status === 'done') {
      if (!job.result) throw new Error('The server reported success but sent no tab');
      return job.result;
    }
    if (job.status === 'error') throw new Error(job.error ?? 'Transcription failed');
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
}
