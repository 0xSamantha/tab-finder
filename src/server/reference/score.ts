/**
 * Score a transcription against a reference tab.
 *
 * The reference tells us the notes and their order; it does not tell us tempo,
 * bar lengths at our grid, or which string the player used, and two of those
 * three are things a correct transcription is allowed to disagree with. So the
 * score compares *pitch-class sequences in order* — the longest common
 * subsequence — which forgives a wrong tempo, a shifted bar line and a different
 * fingering, and punishes only what actually makes a tab wrong: a note that is
 * missing, wrong, or in the wrong place in the line.
 *
 * Two numbers fall out of that and they measure different failures:
 *
 * - `recall` — how much of the reference we found. Missing notes.
 * - `harmony` — how much of what we printed belongs to the reference's harmony
 *   at all. Extra notes. It is a set test rather than a subsequence test on
 *   purpose: a correct tab may repeat a note the printed excerpt notates once
 *   with `(x2)`, so repetition must not count as an error.
 */

/** A matched pair: the reference note and the transcription note that took it. */
export interface ScorePair {
  reference: number;
  transcription: number;
  /** Position of `reference` in the array passed to the scorer. */
  referenceIndex: number;
  /** Position of `transcription` in the array passed to the scorer. */
  transcriptionIndex: number;
}

export interface ScoreReport {
  /** Notes in the reference section. */
  reference: number;
  /** Notes the transcription has in the same window. */
  transcription: number;
  /** Length of the longest common subsequence of pitch classes. */
  matched: number;
  /** `matched / reference` — how much of the reference we found. */
  recall: number;
  /** `matched / transcription` — how much of our output is in the right place. */
  coverage: number;
  /** Share of our notes whose pitch class appears in the reference section. */
  harmony: number;
  /** Share of matched pairs that agree on octave as well as pitch class. */
  octave: number;
  f1: number;
  /** Reference notes with no partner in the common subsequence. */
  unmatchedReference: number;
  /** Transcription notes with no partner in the common subsequence. */
  unmatchedTranscription: number;
  /** Reference pitch classes we never played, most frequent first. */
  missing: Array<{ pc: number; count: number }>;
  /** Our pitch classes that are not in the reference, most frequent first. */
  extra: Array<{ pc: number; count: number }>;
  pairs: ScorePair[];
}

const pitchClass = (midi: number): number => ((midi % 12) + 12) % 12;

function count(values: number[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function ranked(counts: Map<number, number>): Array<{ pc: number; count: number }> {
  return [...counts.entries()]
    .map(([pc, hits]) => ({ pc, count: hits }))
    .sort((a, b) => b.count - a.count || a.pc - b.pc);
}

/**
 * Longest common subsequence over pitch classes, keeping the pairs.
 *
 * Dynamic programming over `|reference| × |transcription|`, which is a few tens
 * of thousands of cells for a section — far cheaper than the transcription it
 * judges, and exact, so the score never depends on a greedy walk picking the
 * wrong of two equal pitches.
 */
export function longestCommonSubsequence(reference: number[], transcription: number[]): ScorePair[] {
  const left = reference.map(pitchClass);
  const right = transcription.map(pitchClass);
  const rows = left.length + 1;
  const columns = right.length + 1;
  const table = new Uint16Array(rows * columns);

  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < columns; j++) {
      const diagonal = table[(i - 1) * columns + (j - 1)] as number;
      table[i * columns + j] = (
        left[i - 1] === right[j - 1]
          ? diagonal + 1
          : Math.max(table[(i - 1) * columns + j] as number, table[i * columns + (j - 1)] as number)
      ) as number;
    }
  }

  const pairs: ScorePair[] = [];
  let i = left.length;
  let j = right.length;
  while (i > 0 && j > 0) {
    if (left[i - 1] === right[j - 1]) {
      pairs.push({
        reference: reference[i - 1] as number,
        transcription: transcription[j - 1] as number,
        referenceIndex: i - 1,
        transcriptionIndex: j - 1,
      });
      i--;
      j--;
    } else if ((table[(i - 1) * columns + j] as number) >= (table[i * columns + (j - 1)] as number)) {
      i--;
    } else {
      j--;
    }
  }

  return pairs.reverse();
}

export function scorePitches(reference: number[], transcription: number[]): ScoreReport {
  const pairs = longestCommonSubsequence(reference, transcription);
  const matched = pairs.length;

  const referenceClasses = count(reference.map(pitchClass));
  const transcriptionClasses = count(transcription.map(pitchClass));

  const inHarmony = transcription.filter((midi) => referenceClasses.has(pitchClass(midi))).length;
  const sameOctave = pairs.filter((pair) => pair.reference === pair.transcription).length;

  const recall = reference.length > 0 ? matched / reference.length : 0;
  const coverage = transcription.length > 0 ? matched / transcription.length : 0;

  return {
    reference: reference.length,
    transcription: transcription.length,
    matched,
    recall,
    coverage,
    harmony: transcription.length > 0 ? inHarmony / transcription.length : 0,
    octave: matched > 0 ? sameOctave / matched : 0,
    f1: recall + coverage > 0 ? (2 * recall * coverage) / (recall + coverage) : 0,
    unmatchedReference: reference.length - matched,
    unmatchedTranscription: transcription.length - matched,
    missing: ranked(new Map([...referenceClasses].filter(([pc]) => !transcriptionClasses.has(pc)))),
    extra: ranked(new Map([...transcriptionClasses].filter(([pc]) => !referenceClasses.has(pc)))),
    pairs,
  };
}
