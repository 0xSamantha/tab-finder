/** Probe individual tfjs ops on the wasm backend to find unsupported ones. */
import * as tf from '@tensorflow/tfjs';
import { selectBackend } from '../src/server/pipeline/transcribe';

const probes: Array<[string, () => unknown]> = [
  ['zeros', () => tf.zeros([1024], 'float32')],
  ['tensor(Float32Array)', () => tf.tensor(new Float32Array(1024))],
  ['concat1d', () => tf.concat1d([tf.zeros([128], 'float32'), tf.tensor(new Float32Array(512))])],
  ['expandDims', () => tf.expandDims(tf.zeros([4, 4]), -1)],
  ['pad(const)', () => tf.pad(tf.zeros([10]), [[2, 3]])],
  ['pad(padValue)', () => tf.pad(tf.zeros([10]), [[2, 3]], 0.5)],
  ['signal.frame', () => tf.signal.frame(tf.zeros([4096]), 2048, 1024, true, 0)],
  ['slice', () => tf.slice(tf.zeros([4, 8, 2]), 1, 1)],
  ['mirrorPad', () => tf.mirrorPad(tf.zeros([4, 4]), [[1, 1], [1, 1]], 'reflect')],
  ['stridedSlice', () => tf.stridedSlice(tf.zeros([8, 4]), [0, 0], [4, 4], [1, 1])],
  ['topk', () => tf.topk(tf.tensor1d([1, 5, 3]), 2)],
];

async function main(): Promise<void> {
  console.log('backend:', await selectBackend());
  for (const [name, run] of probes) {
    try {
      const out = run();
      if (out instanceof tf.Tensor) await out.data();
      else if (Array.isArray(out)) await Promise.all(out.map((t) => (t instanceof tf.Tensor ? t.data() : null)));
      console.log(`ok   ${name}`);
    } catch (error) {
      console.log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

void main();
