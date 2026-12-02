/**
 * Report which tfjs backend is selected and how fast it multiplies matrices.
 * Handy for deciding whether to bother installing tfjs-node.
 *
 *   npx tsx scripts/backend-report.ts
 *   TABFINDER_TF_BACKEND=cpu npx tsx scripts/backend-report.ts
 */
import * as tf from '@tensorflow/tfjs';
import { selectBackend } from '../src/server/pipeline/transcribe';

async function measure(size: number, iterations: number): Promise<number> {
  const a = tf.randomNormal([size, size]);
  const b = tf.randomNormal([size, size]);
  const started = Date.now();
  for (let i = 0; i < iterations; i++) {
    await tf.matMul(a, b).data();
  }
  const elapsed = Date.now() - started;
  a.dispose();
  b.dispose();
  return elapsed / iterations;
}

async function main(): Promise<void> {
  const backend = await selectBackend();
  console.log(`backend: ${backend}`);
  console.log(`tf version: ${tf.version.tfjs}`);

  await measure(64, 1); // warm up JIT / wasm module
  console.log(`256x256 matmul: ${(await measure(256, 5)).toFixed(1)} ms`);
  console.log(`512x512 matmul: ${(await measure(512, 3)).toFixed(1)} ms`);
}

void main();
