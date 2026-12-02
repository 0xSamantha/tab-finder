/**
 * Synthetic-audio check for the transcription model: two plucked bass notes
 * should come back at roughly the right pitch and time, on whichever backend
 * is available.
 *
 *   npx tsx scripts/model-check.ts
 *   TABFINDER_TF_BACKEND=cpu npx tsx scripts/model-check.ts
 */
import * as tf from '@tensorflow/tfjs';
import { CONFIG } from '../src/server/config';
import { ISOLATION } from '../src/server/pipeline/audio';
import { selectBackend, transcribe } from '../src/server/pipeline/transcribe';

/** A decaying harmonic tone, roughly like a plucked string. */
function pluck(freq: number, seconds: number, sampleRate: number): Float32Array {
  const out = new Float32Array(Math.floor(seconds * sampleRate));
  for (let i = 0; i < out.length; i++) {
    const t = i / sampleRate;
    out[i] =
      Math.exp(-2.5 * t) *
      (0.6 * Math.sin(2 * Math.PI * freq * t) +
        0.25 * Math.sin(4 * Math.PI * freq * t) +
        0.12 * Math.sin(6 * Math.PI * freq * t));
  }
  return out;
}

function sequence(notes: Array<{ freq: number; seconds: number }>, sampleRate: number): Float32Array {
  const parts = notes.map((note) => pluck(note.freq, note.seconds, sampleRate));
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function main(): Promise<void> {
  console.log('backend:', await selectBackend());

  // E2 (82.41 Hz), A2 (110 Hz), D3 (146.83 Hz) — 1 s each.
  const samples = sequence(
    [
      { freq: 82.41, seconds: 1 },
      { freq: 110, seconds: 1 },
      { freq: 146.83, seconds: 1 },
    ],
    CONFIG.sampleRate,
  );

  const started = Date.now();
  const notes = await transcribe(samples, CONFIG.sampleRate, {
    profile: ISOLATION.bass,
    sensitivity: 'balanced',
  });
  const elapsed = Date.now() - started;

  console.log(
    `audio: ${(samples.length / CONFIG.sampleRate).toFixed(1)}s, transcribed in ${elapsed}ms ` +
      `(${(elapsed / 1000 / (samples.length / CONFIG.sampleRate)).toFixed(2)}x realtime)`,
  );
  for (const note of notes) {
    console.log(`  midi ${note.midi} (${(440 * 2 ** ((note.midi - 69) / 12)).toFixed(1)} Hz) ` +
      `at ${note.start.toFixed(2)}s for ${note.duration.toFixed(2)}s`);
  }
  const tensors = tf.memory();
  console.log(`tensors alive: ${tensors.numTensors}, bytes: ${tensors.numBytes}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

