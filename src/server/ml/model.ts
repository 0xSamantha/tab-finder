import fs from 'node:fs';
import path from 'node:path';
import * as tf from '@tensorflow/tfjs';

/**
 * tfjs (the pure-JS build) has no `file://` IO handler in Node, so
 * `tf.loadGraphModel('file://.../model.json')` fails. Instead we read the model
 * weights ourselves and hand tfjs an in-memory artifacts object.
 *
 * The model ships inside `@spotify/basic-pitch` (~900 KB) so this works fully
 * offline with no CDN or `@tensorflow/tfjs-node` native build.
 */
export async function loadBasicPitchModel(): Promise<tf.GraphModel> {
  const modelDir = path.dirname(require.resolve('@spotify/basic-pitch/model/model.json'));
  const modelJson = JSON.parse(
    fs.readFileSync(path.join(modelDir, 'model.json'), 'utf8'),
  ) as {
    modelTopology: tf.io.ModelArtifacts['modelTopology'];
    weightsManifest: Array<{
      paths: string[];
      weights: tf.io.WeightsManifestEntry[];
    }>;
  };

  const weightSpecs = modelJson.weightsManifest.flatMap((group) => group.weights);
  const shards = modelJson.weightsManifest.flatMap((group) =>
    group.paths.map((p) => fs.readFileSync(path.join(modelDir, p))),
  );

  const byteLength = shards.reduce((sum, buf) => sum + buf.byteLength, 0);
  const merged = new Uint8Array(byteLength);
  let offset = 0;
  for (const shard of shards) {
    merged.set(new Uint8Array(shard.buffer, shard.byteOffset, shard.byteLength), offset);
    offset += shard.byteLength;
  }

  return tf.loadGraphModel(
    tf.io.fromMemory({
      modelTopology: modelJson.modelTopology,
      weightSpecs,
      weightData: merged.buffer as ArrayBuffer,
    }),
  );
}
