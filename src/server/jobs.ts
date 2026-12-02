import crypto from 'node:crypto';
import type { TabResult } from '../shared/types';
import type { GenerateOptions, Stage, StageUpdate } from './pipeline/generate';
import { generateTab } from './pipeline/generate';

export type JobStatus = 'queued' | 'running' | 'done' | 'error';

export interface JobSnapshot {
  id: string;
  status: JobStatus;
  stage: Stage | 'queued';
  progress: number;
  message: string;
  createdAt: number;
  result?: TabResult;
  error?: string;
}

interface Job extends JobSnapshot {
  options: GenerateOptions;
}

/** Transcription is CPU-bound, so limit how many run at once. */
const MAX_CONCURRENT = 2;
const jobs = new Map<string, Job>();
const queue: string[] = [];
let active = 0;

function remember(job: Job): void {
  jobs.set(job.id, job);
}

function toSnapshot(job: Job): JobSnapshot {
  return {
    id: job.id,
    status: job.status,
    stage: job.stage,
    progress: job.progress,
    message: job.message,
    createdAt: job.createdAt,
    result: job.result,
    error: job.error,
  };
}

export function getJob(id: string): JobSnapshot | null {
  const job = jobs.get(id);
  return job ? toSnapshot(job) : null;
}

function pump(): void {
  while (active < MAX_CONCURRENT && queue.length > 0) {
    const id = queue.shift();
    if (!id) return;
    const job = jobs.get(id);
    if (!job || job.status !== 'queued') continue;
    active++;
    void run(job).finally(() => {
      active--;
      pump();
    });
  }
}

async function run(job: Job): Promise<void> {
  job.status = 'running';
  const onStage = (update: StageUpdate): void => {
    job.stage = update.stage;
    job.progress = update.progress;
    job.message = update.message;
  };
  try {
    job.result = await generateTab(job.options, onStage);
    job.status = 'done';
    job.stage = 'done';
    job.progress = 1;
    job.message = 'Done.';
  } catch (error) {
    job.status = 'error';
    job.error = error instanceof Error ? error.message : String(error);
    job.message = job.error;
  }
}

export function startJob(options: GenerateOptions): JobSnapshot {
  const job: Job = {
    id: crypto.randomUUID(),
    status: 'queued',
    stage: 'queued',
    progress: 0,
    message: active < MAX_CONCURRENT ? 'Starting…' : 'Queued behind other requests…',
    createdAt: Date.now(),
    options,
  };
  remember(job);
  queue.push(job.id);
  pump();
  return toSnapshot(job);
}

/** Drop finished jobs older than `maxAgeMs` so memory does not grow forever. */
export function pruneJobs(maxAgeMs = 60 * 60 * 1000): void {
  const cutoff = Date.now() - maxAgeMs;
  for (const [id, job] of jobs) {
    if (job.status !== 'running' && job.createdAt < cutoff) jobs.delete(id);
  }
}
