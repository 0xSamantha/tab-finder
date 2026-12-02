import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { findRecord, readDataset } from '../src/server/reference/dataset';
import { resolveTuning } from '../src/server/reference/tuning';
import { parseReferenceTab } from '../src/server/reference/parse';
import { getTuning } from '../src/shared/tunings';

const bass = getTuning('bass-4', 'bass');
const guitar = getTuning('guitar-6', 'guitar');

describe('parseReferenceTab', () => {
  it('keeps two adjacent printed systems in separate bars', () => {
    // Two 2-bar systems, printed back to back with no blank line between them.
    // Treating the whole run as one system would put the second line's notes
    // into the first system's bars.
    const tab = parseReferenceTab(
      [
        '[Intro]',
        'G|-----|-----|',
        'D|-----|-----|',
        'A|-5---|-7---|',
        'E|-----|-----|',
        'G|-----|-----|',
        'D|-----|-----|',
        'A|-9---|-10--|',
        'E|-----|-----|',
      ].join('\n'),
      bass,
    );

    const section = tab.sections[0];
    assert.ok(section);
    assert.equal(section.barCount, 4);
    assert.deepEqual(
      section.notes.map((note) => ({ bar: note.bar, string: note.string, fret: note.fret })),
      [
        { bar: 0, string: 2, fret: 5 },
        { bar: 1, string: 2, fret: 7 },
        { bar: 2, string: 2, fret: 9 },
        { bar: 3, string: 2, fret: 10 },
      ],
    );
  });

  it("puts a guitar's second E line on the low E string", () => {
    // Standard guitar prints the high E first and the low E last. Matching the
    // label by `indexOf` would send both lines to the high E.
    const tab = parseReferenceTab(
      [
        '[Intro]',
        'E|-----|',
        'B|-----|',
        'G|-----|',
        'D|-----|',
        'A|-----|',
        'E|-3---|',
      ].join('\n'),
      guitar,
    );

    const note = tab.sections[0]?.notes[0];
    assert.ok(note);
    assert.equal(note.string, 5);
    assert.equal(note.midi, 40 + 3);
  });
});

describe('dataset reference: One Of These Nights', () => {
  const tabFile = path.join(process.cwd(), 'data', 'tabs', 'one_of_these_nights_eagles.txt');

  it('parses the corrected printed tab, including both endings and the full chorus', (t) => {
    // The tab body is intentionally not in the public repo; it lives in the
    // gitignored data/tabs directory beside the path-based dataset row.
    if (!fs.existsSync(tabFile)) {
      t.skip('local reference tab not present');
      return;
    }

    const record = findRecord(readDataset(), 'one_of_these_nights');
    assert.ok(record, 'record missing from the dataset');
    assert.equal(record.verified, true);
    assert.equal(record.referenceTabPath, tabFile);

    const tab = parseReferenceTab(record.rawReferenceTab, bass);
    assert.equal(tab.bars, 30);
    assert.deepEqual(
      tab.sections.map((section) => [section.name, section.barCount, section.notes.length]),
      [
        ['Intro', 9, 45],
        ['Verses/Solo', 9, 43],
        ['Chorus', 8, 40],
        ['Outro', 4, 19],
      ],
    );
  });
});

describe('parseReferenceTab annotations', () => {
  it('does not read repeat markers as frets', () => {
    const tab = parseReferenceTab(
      [
        '[Intro]',
        'G|--(x8)--7--x4--5--|',
        'D|------------------|',
        'A|------------------|',
        'E|------------------|',
      ].join('\n'),
      bass,
    );

    assert.deepEqual(
      tab.sections[0]?.notes.map((note) => note.fret),
      [7, 5],
    );
  });

  it('keeps a bare parenthetical fret as a ghost note', () => {
    const tab = parseReferenceTab(
      ['[Intro]', 'G|--(7)--3--|', 'D|----------|', 'A|----------|', 'E|----------|'].join('\n'),
      bass,
    );

    assert.deepEqual(
      tab.sections[0]?.notes.map((note) => ({ fret: note.fret, ghost: note.ghost })),
      [
        { fret: 7, ghost: true },
        { fret: 3, ghost: false },
      ],
    );
  });

  it('ignores performance annotations in parentheses', () => {
    const tab = parseReferenceTab(
      [
        '[Intro]',
        'G|--(An octave lower and half speed)--5--|',
        'D|---------------------------------------|',
        'A|---------------------------------------|',
        'E|---------------------------------------|',
      ].join('\n'),
      bass,
    );

    assert.deepEqual(tab.sections[0]?.notes.map((note) => note.fret), [5]);
  });
});

describe('readDataset path-backed records', () => {
  it('loads raw_reference_tab_path and skips metadata-only rows', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tab-finder-dataset-'));
    try {
      fs.mkdirSync(path.join(dir, 'tabs'));
      fs.writeFileSync(
        path.join(dir, 'tabs', 'song.txt'),
        ['[Intro]', 'G|--5--|', 'D|-----|', 'A|-----|', 'E|-----|'].join('\n'),
      );
      const file = path.join(dir, 'dataset.jsonl');
      fs.writeFileSync(
        file,
        [
          JSON.stringify({
            id: 'path_backed',
            title: 'Path Backed',
            artist: 'Test',
            instrument: 'bass',
            record_type: 'reference_tab_target',
            raw_reference_tab_path: 'tabs/song.txt',
            training_allowed: true,
          }),
          JSON.stringify({
            record_id: 'metadata_only',
            song_title: 'Metadata Only',
            record_type: 'user_provided_metadata_only',
            raw_tab_body_included: false,
          }),
        ].join('\n'),
      );

      const records = readDataset(file);
      assert.equal(records.length, 1);
      const record = records[0];
      assert.ok(record);
      assert.equal(record.id, 'path_backed');
      assert.equal(record.scoringCapable, true);
      assert.equal(record.trainingAllowed, true);
      assert.match(record.rawReferenceTab, /--5--/);
      assert.ok(record.referenceTabPath?.endsWith('tabs/song.txt'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('resolveTuning', () => {
  it('honours compact DGBE and an explicit tuning id', () => {
    assert.equal(resolveTuning({ tuning: 'DGBE', instrument: 'bass' }).id, 'bass-4-dgbe');
    assert.equal(
      resolveTuning({ tuning: 'D G B E', instrument: 'bass', tuningId: 'bass-4' }).id,
      'bass-4',
    );
  });
});
