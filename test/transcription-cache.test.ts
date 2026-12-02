import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import {
  pruneTranscriptions,
  readTranscription,
  TRANSCRIPTION_VERSION,
  transcriptionKey,
  writeTranscription,
  type Transcription,
  type TranscriptionOptions,
} from '../src/server/pipeline/transcription-cache';

const video = {
  id: 'dQw4w9WgXcQ',
  url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  title: 'Example',
  channel: 'Channel',
  thumbnail: '',
};

function sample(overrides: Partial<Transcription> = {}): Transcription {
  return {
    version: TRANSCRIPTION_VERSION,
    video,
    events: [{ pitches: [40], start: 0, duration: 0.5, velocity: 0.9 }],
    detected: 4,
    kept: 1,
    audioSeconds: 12.5,
    transcriptionMs: 1234,
    warnings: ['Only the first 15 minutes were transcribed.'],
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function tempDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabfinder-transcriptions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe('transcriptionKey', () => {
  const base: TranscriptionOptions = { instrument: 'bass' };

  it('ignores the tuning and fret limit', () => {
    // The whole point of the split: re-laying out on another tuning must reuse
    // the cached transcription, so these options must not change the key.
    const withLayoutOptions: TranscriptionOptions = {
      instrument: 'bass',
      // Layout-only options, which the key must ignore.
      ...({ tuningId: 'bass-5', maxFret: 12 } as Record<string, unknown>),
    };
    assert.equal(transcriptionKey(withLayoutOptions, video.id), transcriptionKey(base, video.id));
  });

  it('changes with everything that changes what the model hears', () => {
    const key = transcriptionKey(base, video.id);
    assert.notEqual(transcriptionKey({ instrument: 'guitar' }, video.id), key);
    assert.notEqual(transcriptionKey({ ...base, sensitivity: 'high' }, video.id), key);
    assert.notEqual(transcriptionKey({ ...base, isolate: false }, video.id), key);
    assert.notEqual(transcriptionKey({ ...base, fromSeconds: 30 }, video.id), key);
    assert.notEqual(transcriptionKey({ ...base, toSeconds: 60 }, video.id), key);
    assert.notEqual(transcriptionKey(base, 'another-video'), key);
  });

  it('treats the defaults explicitly written out as the same request', () => {
    assert.equal(
      transcriptionKey({ instrument: 'bass', sensitivity: 'balanced', isolate: true }, video.id),
      transcriptionKey({ instrument: 'bass' }, video.id),
    );
  });

  it('is a short, path-safe hash', () => {
    const key = transcriptionKey(base, video.id);
    assert.match(key, /^[0-9a-f]{20}$/);
  });
});

describe('transcription cache', () => {
  it('round-trips a transcription through disk', (t) => {
    const dir = tempDir(t);
    const key = transcriptionKey({ instrument: 'bass' }, video.id);
    const entry = sample();

    writeTranscription(key, entry, dir);
    const loaded = readTranscription(key, dir);

    assert.ok(loaded);
    assert.equal(loaded.detected, 4);
    assert.equal(loaded.kept, 1);
    assert.deepEqual(loaded.events, entry.events);
    assert.deepEqual(loaded.warnings, entry.warnings);
  });

  it('returns null for unknown keys and missing files', (t) => {
    const dir = tempDir(t);
    assert.equal(readTranscription('does-not-exist', dir), null);
    assert.equal(readTranscription('does-not-exist', path.join(dir, 'nope')), null);
  });

  it('refuses entries from an older pipeline version', (t) => {
    const dir = tempDir(t);
    const key = 'stale';
    writeTranscription(key, sample({ version: TRANSCRIPTION_VERSION - 1 }), dir);
    assert.equal(readTranscription(key, dir), null);
  });

  it('survives a corrupt file', (t) => {
    const dir = tempDir(t);
    fs.writeFileSync(path.join(dir, 'broken.json'), '{ not json');
    assert.equal(readTranscription('broken', dir), null);
  });

  it('rejects entries with no events array', (t) => {
    const dir = tempDir(t);
    fs.writeFileSync(
      path.join(dir, 'wrong-shape.json'),
      JSON.stringify({ version: TRANSCRIPTION_VERSION, events: 'nope' }),
    );
    assert.equal(readTranscription('wrong-shape', dir), null);
  });

  it('prunes old entries and keeps fresh ones', (t) => {
    const dir = tempDir(t);
    writeTranscription('fresh', sample(), dir);
    writeTranscription('old', sample(), dir);

    const longAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    fs.utimesSync(path.join(dir, 'old.json'), longAgo, longAgo);

    pruneTranscriptions(30, dir);

    assert.ok(readTranscription('fresh', dir));
    assert.equal(readTranscription('old', dir), null);
  });
});
