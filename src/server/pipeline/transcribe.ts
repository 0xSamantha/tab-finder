import * as tf from '@tensorflow/tfjs';
import {
  addPitchBendsToNoteEvents,
  noteFramesToTime,
  outputToNotesPoly,
  type NoteEventTime,
} from '@spotify/basic-pitch';
import path from 'node:path';
import type { DetectedNote, Sensitivity } from '../../shared/types';
import { CONFIG } from '../config';
import { loadBasicPitchModel } from '../ml/model';
import { peakActivation } from './activation';
import type { IsolationProfile } from './audio';
import { correctOctaves } from './octave';

export interface SensitivityPreset {
  onsetThreshold: number;
  frameThreshold: number;
  /** Minimum note length in model frames (11.6 ms each). */
  minNoteFrames: number;
  /** Post-hoc amplitude cutoff applied later by the simplifier. */
  minVelocity: number;
}

export const SENSITIVITY: Record<Sensitivity, SensitivityPreset> = {
  low: { onsetThreshold: 0.38, frameThreshold: 0.24, minNoteFrames: 3, minVelocity: 0.15 },
  balanced: { onsetThreshold: 0.5, frameThreshold: 0.3, minNoteFrames: 3, minVelocity: 0.25 },
  high: { onsetThreshold: 0.62, frameThreshold: 0.4, minNoteFrames: 4, minVelocity: 0.38 },
};

/**
 * Model geometry, mirroring `@spotify/basic-pitch`'s inference loop so the
 * output stays comparable to the reference implementation. We drive the model
 * ourselves rather than calling `BasicPitch.evaluateModel` because that path
 * uses `tf.signal.frame`, whose fill kernel is broken on the tfjs WASM backend
 * (`Unknown dtype undefined`). Driving it manually also lets us dispose every
 * tensor per window instead of leaking them for the length of the song.
 */
export const AUDIO_SAMPLE_RATE = 22050;
const FFT_HOP = 256;
const ANNOTATIONS_FPS = Math.floor(AUDIO_SAMPLE_RATE / FFT_HOP);
const AUDIO_N_SAMPLES = AUDIO_SAMPLE_RATE * 2 - FFT_HOP;
const N_OVERLAPPING_FRAMES = 30;
const N_OVERLAP_OVER_2 = Math.floor(N_OVERLAPPING_FRAMES / 2);
const OVERLAP_LENGTH_FRAMES = N_OVERLAPPING_FRAMES * FFT_HOP;
const HOP_SIZE = AUDIO_N_SAMPLES - OVERLAP_LENGTH_FRAMES;

/** Output node order requested from the graph: frames, onsets, contours. */
const OUTPUT_TENSOR_NAMES = ['Identity_1', 'Identity_2', 'Identity'];

/** Note extraction runs on segments this long, to bound memory. */
const SEGMENT_SECONDS = 60;

let modelPromise: Promise<tf.GraphModel> | null = null;
let backendPromise: Promise<string> | null = null;


/**
 * Pick the fastest available tfjs backend.
 *
 * `@tensorflow/tfjs-node` is much faster but needs a native build that often
 * fails on new Node versions, so it is optional. We try the WebAssembly backend
 * (if the package is installed), then fall back to pure-JS CPU.
 */
export async function selectBackend(): Promise<string> {
  if (backendPromise) return backendPromise;

  backendPromise = (async () => {
    const preference = CONFIG.tfBackend;
    const candidates = preference ? [preference] : ['wasm', 'cpu'];

    for (const name of candidates) {
      try {
        if (name === 'wasm') {
          const wasm = require('@tensorflow/tfjs-backend-wasm') as {
            setWasmPaths: (prefix: string | Record<string, string>) => void;
          };
          const distDir = path.join(
            path.dirname(require.resolve('@tensorflow/tfjs-backend-wasm/package.json')),
            'dist',
            path.sep,
          );
          wasm.setWasmPaths(distDir);
        }
        if (!(await tf.setBackend(name))) continue;
        await tf.ready();
        // Prove the backend really works before committing to it.
        const probe = tf.tidy(() => tf.matMul(tf.ones([2, 2]), tf.ones([2, 2])).sum().dataSync()[0]);
        if (probe !== 8) continue;
        return name;
      } catch {
        /* try the next backend */
      }
    }
    await tf.setBackend('cpu');
    await tf.ready();
    return 'cpu';
  })();

  return backendPromise;
}

async function getModel(): Promise<tf.GraphModel> {
  await selectBackend();
  if (!modelPromise) modelPromise = loadBasicPitchModel();
  return modelPromise;
}

/** Load the model up front so the first request is not paying for it. */
export async function warmup(): Promise<{ backend: string; loadMs: number }> {
  const started = Date.now();
  await getModel();
  return { backend: await selectBackend(), loadMs: Date.now() - started };
}

export interface TranscribeOptions {
  profile: IsolationProfile;
  sensitivity: Sensitivity;
  /**
   * Re-read notes that came back as a harmonic of themselves.
   *
   * On for the bass: a low-passed bass line is nearly monophonic and its second
   * partial is usually louder than its fundamental, so the model reports the
   * octave. Guitars are left alone — a guitar note genuinely can sit an octave
   * Guitars are left alone — a guitar note genuinely can sit an octave
   * above a bass that is playing the same pitch class.
   */
  correctOctaveErrors?: boolean;
  /**
   * The part is one note at a time.
   *
   * `outputToNotesPoly` can also harvest leftover frame energy into notes that
   * have no onset of their own (its "melodia trick"). On polyphonic audio that
   * finds real chord tones; on a bass it invents a column for every harmonic the
   * model already accounted for, which doubles the note count and writes a
   * column an octave (or a semitone) off the played note. A bass line really is
   * monophonic, so for bass the extras are noise.
   */
  monophonic?: boolean;
  /**
   * Lowest pitch the instrument can play (Hz). Octave correction never goes
   * below it; defaults to the profile's own floor.
   */
  octaveMinHz?: number;
  onProgress?: (fraction: number) => void;
}

type FrameBatch = { frames: number[][]; onsets: number[][]; contours: number[][] };

function emptyBatch(): FrameBatch {
  return { frames: [], onsets: [], contours: [] };
}

/** Copy one window of audio into a fresh buffer, zero-padding the tail. */
function windowAt(padded: Float32Array, offset: number): Float32Array {
  const window = new Float32Array(AUDIO_N_SAMPLES);
  const available = Math.max(0, Math.min(AUDIO_N_SAMPLES, padded.length - offset));
  if (available > 0) window.set(padded.subarray(offset, offset + available));
  return window;
}

/**
 * Run one window through the graph and return its frames, onsets and contours.
 *
 * Everything is wrapped in `tf.tidy` and explicitly disposed, so memory stays
 * flat regardless of song length.
 */
async function runWindow(model: tf.GraphModel, audio: Float32Array): Promise<FrameBatch> {
  const outputs = tf.tidy(() => {
    const input = tf.tensor3d(audio, [1, AUDIO_N_SAMPLES, 1]);
    const results = model.execute(input, OUTPUT_TENSOR_NAMES);
    const list = Array.isArray(results) ? results : [results];
    return list.map((result) => {
      const frames = (result.shape[1] as number) - 2 * N_OVERLAP_OVER_2;
      const trimmed = tf.slice(result, [0, N_OVERLAP_OVER_2, 0], [1, frames, -1]);
      const shape = trimmed.shape as [number, number, number];
      return tf.reshape(trimmed, [shape[1], shape[2]]);
    });
  });

  try {
    const [frames, onsets, contours] = outputs as tf.Tensor2D[];
    return {
      frames: await frames!.array(),
      onsets: await onsets!.array(),
      contours: await contours!.array(),
    };
  } finally {
    for (const tensor of outputs) tensor.dispose();
  }
}

function toDetected(
  notes: NoteEventTime[],
  frameNotes: Array<{ startFrame: number }>,
  strengths?: number[],
  frames?: number[][],
  onsets?: number[][],
): DetectedNote[] {
  return notes
    .map((note, index) => {
      const midi = Math.round(note.pitchMidi);
      const startFrame = frameNotes[index]?.startFrame ?? 0;
      const detected: DetectedNote = {
        midi,
        start: Math.max(0, note.startTimeSeconds),
        duration: Math.max(0, note.durationSeconds),
        velocity: note.amplitude,
        ...(strengths ? { onset: strengths[index] ?? 0 } : {}),
      };
      if (frames) detected.frame = peakActivation(frames, startFrame, midi);
      if (frames && onsets) {
        detected.octaveBelow = {
          frame: peakActivation(frames, startFrame, midi - 12),
          onset: peakActivation(onsets, startFrame, midi - 12),
        };
        detected.octaveAbove = {
          frame: peakActivation(frames, startFrame, midi + 12),
          onset: peakActivation(onsets, startFrame, midi + 12),
        };
      }
      return detected;
    })
    .filter((note) => Number.isFinite(note.midi) && note.midi >= 0 && note.midi <= 127);
}

const onsetStrength = (onsets: number[][], frame: number, midi: number): number =>
  peakActivation(onsets, frame, midi);

/**
 * Transcribe PCM audio to notes.
 *
 * Audio is fed to the model in overlapping ~2 s windows (the model's native
 * receptive field). Detected frames are converted to note events every minute
 * so memory does not grow with song length.
 */
export async function transcribe(
  samples: Float32Array,
  sampleRate: number,
  options: TranscribeOptions,
): Promise<DetectedNote[]> {
  if (sampleRate !== AUDIO_SAMPLE_RATE) {
    throw new Error(`The model expects ${AUDIO_SAMPLE_RATE} Hz audio, got ${sampleRate} Hz`);
  }

  const preset = SENSITIVITY[options.sensitivity];
  const model = await getModel();

  // The model is trained on audio that starts with a half-overlap of silence.
  const padded = new Float32Array(OVERLAP_LENGTH_FRAMES / 2 + samples.length);
  padded.set(samples, OVERLAP_LENGTH_FRAMES / 2);

  const totalFrames = Math.floor(samples.length * (ANNOTATIONS_FPS / AUDIO_SAMPLE_RATE));
  const windowCount = Math.max(
    1,
    Math.ceil((padded.length - AUDIO_N_SAMPLES) / HOP_SIZE) + 1,
  );

  const segmentFrames = Math.max(1024, Math.floor(SEGMENT_SECONDS * ANNOTATIONS_FPS));
  const collected: DetectedNote[] = [];
  let batch = emptyBatch();
  let batchStartFrame = 0;
  let emittedFrames = 0;

  const flush = (): void => {
    if (batch.frames.length === 0) return;
    const raw = outputToNotesPoly(
      batch.frames,
      batch.onsets,
      preset.onsetThreshold,
      preset.frameThreshold,
      preset.minNoteFrames,
      true,
      options.profile.maxHz,
      options.profile.minHz,
      !options.monophonic,
      11,
    );
    const timed = noteFramesToTime(addPitchBendsToNoteEvents(batch.contours, raw));
    // Onset strength has to be read while the frames are still around: the note
    // times do not carry the frame index, and the onset tensor is the only
    // evidence of whether a pluck actually happened.
    const strengths = raw.map((note) => onsetStrength(batch.onsets, note.startFrame, note.pitchMidi));
    const offsetSeconds = (batchStartFrame * FFT_HOP) / AUDIO_SAMPLE_RATE;
    for (const note of toDetected(timed, raw, strengths, batch.frames, batch.onsets)) {
      if (note.start >= totalFrames / ANNOTATIONS_FPS) continue;
      collected.push({ ...note, start: note.start + offsetSeconds });
    }
    batch = emptyBatch();
  };

  for (let index = 0; index < windowCount && emittedFrames < totalFrames; index++) {
    const window = windowAt(padded, index * HOP_SIZE);
    const output = await runWindow(model, window);

    const remaining = totalFrames - emittedFrames;
    const take = Math.min(remaining, output.frames.length);
    batch.frames.push(...output.frames.slice(0, take));
    batch.onsets.push(...output.onsets.slice(0, take));
    batch.contours.push(...output.contours.slice(0, take));
    emittedFrames += take;

    if (batch.frames.length >= segmentFrames) {
      flush();
      batchStartFrame = emittedFrames;
    }
    options.onProgress?.(Math.min(0.999, emittedFrames / Math.max(1, totalFrames)));
  }

  flush();
  options.onProgress?.(1);
  collected.sort((a, b) => a.start - b.start || a.midi - b.midi);

  // The model has a piano's ear: on a low-passed bass it happily reports the
  // second harmonic as the note itself, which prints a tab an octave too high.
  // One pass over the spectrum settles which partial is the fundamental.
  if (!options.correctOctaveErrors) return collected;

  const corrected = correctOctaves(
    collected,
    padded.subarray(OVERLAP_LENGTH_FRAMES / 2),
    AUDIO_SAMPLE_RATE,
    { minHz: options.octaveMinHz ?? options.profile.minHz },
  );

  return corrected.notes;
}

/** Release cached model state (used by tests and shutdown). */
export function disposeModel(): void {
  modelPromise = null;
  tf.disposeVariables();
}

