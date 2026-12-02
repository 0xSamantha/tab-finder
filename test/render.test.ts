import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { estimateBeat, renderTab } from '../src/server/tab/render';
import { getTuning } from '../src/shared/tunings';
import type { TabColumn } from '../src/shared/types';

const bass = getTuning('bass-4', 'bass');

function column(start: number, notes: Array<[string, number]>): TabColumn {
  return {
    start,
    duration: 0.2,
    notes: notes.map(([string, fret]) => ({
      midi: 30 + string.length,
      string: Number(string),
      fret,
      start,
      duration: 0.2,
    })),
  };
}

describe('estimateBeat', () => {
  it('finds the beat behind a run of 8ths', () => {
    const eighth = 60 / 110 / 2;
    const columns = Array.from({ length: 24 }, (_, i) => column(i * eighth, [['3', 0]]));
    const beat = estimateBeat(columns);
    assert.ok(
      Math.abs(beat - 60 / 110) < 0.03,
      `expected 110 BPM, got a ${Math.round(60 / beat)} BPM beat`,
    );
  });

  it('does not mistake the 16ths inside a beat for the beat', () => {
    // Quarters at 100 BPM with a pair of 16ths before the second and fourth
    // beats — the sort of figure that makes an IOI median useless. The 16th is
    // 0.25 of a beat, so the gap it leaves (0.15 s) is the busiest interval in
    // the part even though the beat is four times that.
    const beat = 0.6;
    const pattern = [0, 0.75, 1, 1.75, 2, 2.75, 3].map((offset) => offset * beat);
    const columns: TabColumn[] = [];
    for (let bar = 0; bar < 8; bar++) {
      for (const offset of pattern) columns.push(column(bar * beat * 4 + offset, [['3', 0]]));
    }
    const found = estimateBeat(columns);
    assert.ok(
      Math.abs(found - beat) < 0.1,
      `expected a ${beat}s beat, got ${found}s (${Math.round(60 / found)} BPM)`,
    );
  });

  it('falls back when there is nothing to measure', () => {
    assert.equal(estimateBeat([]), 0.5);
    assert.equal(estimateBeat([column(0, [['3', 0]])]), 0.5);
  });
});

describe('renderTab', () => {
  it('labels each block once and never inside the raw rows', () => {
    const sheet = renderTab([column(0, [['3', 0]]), column(0.5, [['3', 3]])], bass, {
      beatSeconds: 0.5,
    });

    assert.deepEqual(sheet.labels, ['G', 'D', 'A', 'E']);
    assert.equal(sheet.rows.length, 4);

    for (const row of sheet.rows) {
      assert.equal(typeof row, 'string');
      assert.ok(!row.includes('|'), `raw row should not contain a label or separator: ${row}`);
      assert.equal(row.length, sheet.width);
    }

    assert.equal(sheet.blocks.length, 1);
    const block = sheet.blocks[0] as string[];
    assert.equal(block.length, 4);
    assert.match(block[3] as string, /^ ?E\|/);
    assert.ok((block[3] as string).endsWith('|'));
  });

  it('writes one bar line per bar of the system', () => {
    const sheet = renderTab([column(0, [['3', 0]])], bass, { beatSeconds: 0.5 });
    const line = sheet.blocks[0]?.[0] as string;
    // The opening delimiter plus one per bar: a bar of tab always closes with `|`.
    assert.equal((line.match(/\|/g) ?? []).length, 5);
    assert.ok(line.length <= 136, `a system should fit the window, got ${line.length}`);
  });

  it('spaces systems by whole bars of the given tempo', () => {
    const columns: TabColumn[] = [];
    for (let i = 0; i < 200; i++) columns.push(column(i * 0.5, [['3', i % 12]]));

    const sheet = renderTab(columns, bass, { beatSeconds: 0.5 });
    assert.ok(sheet.blocks.length > 1, 'expected the tab to be wrapped');
    assert.equal(sheet.blockTimes.length, sheet.blocks.length);
    assert.equal(sheet.blockTimes[0], 0);
    // Four bars of four 0.5s beats: the next system starts 8 seconds later.
    assert.equal((sheet.blockTimes[1] as number) - (sheet.blockTimes[0] as number), 8);
    for (const block of sheet.blocks) assert.equal(block.length, 4);
    // Systems must be interleaved, not one string at a time.
    assert.match(sheet.blocks[0]?.[0] as string, /^ ?G\|/);
    assert.match(sheet.blocks[0]?.[3] as string, /^ ?E\|/);
  });

  it('keeps a two-digit fret intact', () => {
    const sheet = renderTab([column(0, [['3', 12]])], bass);
    const e = sheet.rows[3] as string;
    assert.equal(e.slice(0, 2), '12');
  });

  it('renders an empty sheet for no columns', () => {
    const sheet = renderTab([], bass);
    assert.equal(sheet.width, 2);
    assert.deepEqual(sheet.rows, ['--', '--', '--', '--']);
    assert.deepEqual(sheet.blocks[0], [' G|--|', ' D|--|', ' A|--|', ' E|--|']);
    assert.deepEqual(sheet.marks, []);
    assert.equal(sheet.tuningLabel, bass.label);
  });
});

describe('renderTab marks', () => {
  it('points every mark at the printed fret number and its time', () => {
    const columns = [column(0, [['3', 0]]), column(0.5, [['0', 5]]), column(1, [['2', 12]])];
    const sheet = renderTab(columns, bass, { beatSeconds: 0.5 });

    assert.deepEqual(
      sheet.marks.map((mark) => [mark.block, mark.string, mark.length]),
      [
        [0, 3, 1],
        [0, 0, 1],
        [0, 2, 2],
      ],
    );
    assert.deepEqual(
      sheet.marks.map((mark) => mark.start),
      [0, 0.5, 1],
    );

    for (const mark of sheet.marks) {
      const line = sheet.blocks[mark.block]?.[mark.string] as string;
      assert.match(line.slice(mark.column, mark.column + mark.length), /^\d+$/);
    }
  });

  it('keeps every number inside its own bar', () => {
    // One note per beat at 120 BPM: the fifth note opens the second bar.
    const columns = Array.from({ length: 9 }, (_, i) => column(i * 0.5, [['3', i % 10]]));
    const sheet = renderTab(columns, bass, { beatSeconds: 0.5 });
    // A system is a label, an opening `|`, four bars and a `|` after each.
    const barWidth = ((sheet.blocks[0]?.[3] as string).length - 3) / 4 - 1;
    assert.ok(barWidth > 8, `expected a real bar width, got ${barWidth}`);

    for (const mark of sheet.marks) {
      assert.ok(mark.block >= 0 && mark.block < sheet.blocks.length);
      const line = sheet.blocks[mark.block]?.[mark.string] as string;
      assert.match(
        line.slice(mark.column, mark.column + mark.length),
        /^\d+$/,
        `mark ${JSON.stringify(mark)} should point at a fret number`,
      );
      // Walk back to the bar line this number sits after: the label, the opening
      // `|` and one `|` per bar before it.
      const barInSystem = Math.floor((mark.column - 3) / (barWidth + 1));
      const barStart = 3 + barInSystem * (barWidth + 1);
      assert.equal(line[barStart - 1], '|');
      assert.ok(mark.column >= barStart);
      assert.ok(mark.column + mark.length - barStart <= barWidth);
    }
  });

  it('never splits a number across a bar line', () => {
    // Dense 16ths at a slow tempo: numbers have to be squeezed inside bars.
    const columns: TabColumn[] = [];
    for (let i = 0; i < 40; i++) columns.push(column(i * 0.125, [['3', i === 39 ? 12 : 1]]));

    const sheet = renderTab(columns, bass, { beatSeconds: 0.5 });
    for (const mark of sheet.marks) {
      const line = sheet.blocks[mark.block]?.[mark.string] as string;
      assert.match(line.slice(mark.column, mark.column + mark.length), /^\d+$/);
    }
    for (const block of sheet.blocks) assert.ok((block[0] as string).endsWith('|'));
  });

  it('marks the onset of the note, not the position in the grid', () => {
    const columns = [column(4, [['3', 0]]), column(4.5, [['3', 7]])];
    const sheet = renderTab(columns, bass, { beatSeconds: 0.5 });

    assert.deepEqual(
      sheet.marks.map((mark) => mark.start),
      [4, 4.5],
    );
    // One beat apart at 120 BPM is a quarter of a bar.
    assert.ok((sheet.marks[1]?.column ?? 0) > (sheet.marks[0]?.column ?? 0));
  });
});

