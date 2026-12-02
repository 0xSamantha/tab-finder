/** MIDI 21 (A0) is bin 0 in Basic Pitch's 88-key output. */
const MIDI_OFFSET = 21;

/**
 * Peak activation for one pitch around a frame.
 *
 * Read from the raw tensors rather than the note list because
 * `outputToNotesPoly` also invents note starts from frame rises, and an invented
 * start has no pluck behind it — which is what lets us tell a real attack from a
 * ringing string. A few frames of slack absorb the model's own timing offset.
 */
export function peakActivation(activations: number[][], frame: number, midi: number): number {
  const bin = Math.round(midi) - MIDI_OFFSET;
  if (bin < 0 || bin >= 88) return 0;
  let peak = 0;
  for (let f = Math.max(0, frame - 1); f <= frame + 2 && f < activations.length; f++) {
    const value = activations[f]?.[bin] ?? 0;
    if (value > peak) peak = value;
  }
  return peak;
}
