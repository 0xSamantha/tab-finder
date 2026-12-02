import { useCallback, useEffect, useRef, useState } from 'react';
import type { TabAudio, TabSheet } from '../../../src/shared/types';
import { activeMarkIndices, beatSecondsFor, blockAt, COUNT_IN_BEATS } from './timeline';

export type PlaybackStatus = 'idle' | 'count-in' | 'playing' | 'paused';

export interface TabPlayback {
  status: PlaybackStatus;
  /** Indices into `sheet.marks` for the notes sounding right now. */
  activeMarks: number[];
  /** System the playhead is in, or `null` before playback. */
  activeBlock: number | null;
  /** Song position in seconds (coarse: it only updates when the display would change). */
  time: number;
  /** 1..COUNT_IN_BEATS while counting in, otherwise `null`. */
  countBeat: number | null;
  countIn: boolean;
  setCountIn: (value: boolean) => void;
  rate: number;
  setRate: (value: number) => void;
  /** Start from the top, after the count-in when it is enabled. */
  play: () => void;
  pause: () => void;
  resume: () => void;
  restart: () => void;
  toggle: () => void;
  canPlay: boolean;
  error: string | null;
}

/** Feedback while counting in: a short blip, the first beat accented. */
function scheduleTick(context: AudioContext, at: number, accent: boolean): void {
  const osc = context.createOscillator();
  const gain = context.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(accent ? 1568 : 1047, at);
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(accent ? 0.4 : 0.24, at + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.12);
  osc.connect(gain);
  gain.connect(context.destination);
  osc.start(at);
  osc.stop(at + 0.16);
}

function createAudioElement(): HTMLAudioElement {
  const audio = new Audio();
  audio.preload = 'auto';
  // Keeping the pitch makes half-speed practice usable.
  audio.preservesPitch = true;
  return audio;
}

/**
 * Play a tab along with its audio, with an optional count-in.
 *
 * Everything is scheduled from one clock: the ticks and the "which beat is it"
 * display read the `AudioContext` clock, and once the song starts the tab cursor
 * reads the audio element's `currentTime`. Nothing is sequenced as a chain of
 * delays, so a slow frame or a busy CPU cannot make the tab drift away from the
 * music — the cursor is simply *at* wherever the audio says it is.
 */
export function useTabPlayback(sheet: TabSheet, track: TabAudio | undefined): TabPlayback {
  const [status, setStatus] = useState<PlaybackStatus>('idle');
  const [activeMarks, setActiveMarks] = useState<number[]>([]);
  const [activeBlock, setActiveBlock] = useState<number | null>(null);
  const [time, setTime] = useState(0);
  const [countBeat, setCountBeat] = useState<number | null>(null);
  const [countIn, setCountInState] = useState(true);
  const [rate, setRateState] = useState(1);
  const [error, setError] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const frameRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  /** Where beat 1 lands on the AudioContext clock, and how long a beat is. */
  const countRef = useRef<{ at: number; beat: number } | null>(null);
  const resumeCountInRef = useRef(false);
  const statusRef = useRef<PlaybackStatus>('idle');
  /** Last values pushed into state, so the render loop can skip no-op updates. */
  const lastRef = useRef({ beat: 0, key: '', block: -1, time: -1 });

  // Latest props/settings for the render loop, which runs outside React.
  const trackRef = useRef(track);
  const sheetRef = useRef(sheet);
  const rateRef = useRef(rate);
  const countInRef = useRef(countIn);
  useEffect(() => {
    trackRef.current = track;
    sheetRef.current = sheet;
    rateRef.current = rate;
    countInRef.current = countIn;
  }, [track, sheet, rate, countIn]);

  const setStatusBoth = useCallback((next: PlaybackStatus): void => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const stopLoop = useCallback((): void => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
  }, []);

  const ensureContext = useCallback((): AudioContext => {
    if (!contextRef.current) contextRef.current = new AudioContext();
    const context = contextRef.current;
    if (context.state === 'suspended') void context.resume();
    return context;
  }, []);

  const ensureAudio = useCallback((): HTMLAudioElement => {
    if (!audioRef.current) audioRef.current = createAudioElement();
    return audioRef.current;
  }, []);

  /** One frame of the cursor: counts in, then follows the audio element. */
  const tick = useCallback((): void => {
    frameRef.current = requestAnimationFrame(tick);

    const audio = audioRef.current;
    const current = sheetRef.current;
    const at = trackRef.current;
    if (!audio || !at) return;

    // Beats are read off the AudioContext clock the ticks were scheduled on.
    const context = contextRef.current;
    const counting = countRef.current;
    if (counting && context) {
      const elapsed = context.currentTime - counting.at;
      if (elapsed >= 0) {
        const beat = Math.min(COUNT_IN_BEATS, Math.floor(elapsed / counting.beat) + 1);
        if (beat !== lastRef.current.beat) {
          lastRef.current.beat = beat;
          setCountBeat(beat);
        }
      }
    }

    // The song clock. This is the only thing the cursor trusts.
    const songTime = audio.currentTime - at.offsetSeconds;
    const following = statusRef.current === 'playing' || statusRef.current === 'paused';

    if (following && songTime >= at.durationSeconds - 0.02) {
      audio.pause();
      stopLoop();
      setStatusBoth('idle');
      setActiveMarks([]);
      setActiveBlock(null);
      setTime(at.durationSeconds);
      lastRef.current = { beat: 0, key: '', block: -1, time: -1 };
      return;
    }

    const indices = following ? activeMarkIndices(current.marks, songTime) : [];
    const key = indices.join(',');
    if (key !== lastRef.current.key) {
      lastRef.current.key = key;
      setActiveMarks(indices);
    }

    if (following) {
      const block = blockAt(current.blockTimes, songTime);
      if (block !== lastRef.current.block) {
        lastRef.current.block = block;
        setActiveBlock(block);
      }
    }

    // The readout only needs tenths of a second, so do not re-render for less.
    if (Math.abs(songTime - lastRef.current.time) >= 0.2) {
      lastRef.current.time = songTime;
      setTime(Math.max(0, songTime));
    }
  }, [setStatusBoth, stopLoop]);

  const startLoop = useCallback((): void => {
    if (frameRef.current === null) frameRef.current = requestAnimationFrame(tick);
  }, [tick]);

  /** Play from the top, honouring the count-in toggle. */
  const start = useCallback(
    (withCountIn: boolean): void => {
      const at = trackRef.current;
      if (!at) return;
      const audio = ensureAudio();
      if (audio.getAttribute('src') !== at.url) {
        audio.src = at.url;
        audio.load();
      }
      const context = ensureContext();
      setError(null);

      const beat = beatSecondsFor(sheetRef.current.stepSeconds, rateRef.current);
      const beats = withCountIn ? COUNT_IN_BEATS : 0;
      // A hair of lead time so the first tick is not scheduled in the past.
      const from = context.currentTime + 0.06;
      for (let i = 0; i < beats; i++) scheduleTick(context, from + i * beat, i === 0);

      countRef.current = beats > 0 ? { at: from, beat } : null;
      audio.playbackRate = rateRef.current;
      try {
        audio.currentTime = at.offsetSeconds;
      } catch {
        /* no metadata yet: the element will start at 0 and get corrected below */
      }
      lastRef.current = { beat: 0, key: '', block: -1, time: -1 };
      setActiveMarks([]);
      setActiveBlock(null);
      setTime(0);

      const begin = (): void => {
        timerRef.current = null;
        countRef.current = null;
        lastRef.current.beat = 0;
        setCountBeat(null);
        const started = audio.play();
        if (started) {
          started.catch((cause: unknown) => {
            setError(
              cause instanceof Error && cause.name === 'NotAllowedError'
                ? 'The browser blocked playback — press Play to try again.'
                : 'The song audio could not be started.',
            );
            setStatusBoth('idle');
            stopLoop();
          });
        }
        setStatusBoth('playing');
        startLoop();
      };

      clearTimer();
      if (beats === 0) {
        begin();
        return;
      }
      setStatusBoth('count-in');
      setCountBeat(1);
      startLoop();
      // One hand-off, not a per-beat chain: after this the audio clock rules.
      timerRef.current = window.setTimeout(
        begin,
        Math.max(0, (from + beats * beat - context.currentTime) * 1000),
      );
    },
    [clearTimer, ensureAudio, ensureContext, setStatusBoth, startLoop, stopLoop],
  );

  const pause = useCallback((): void => {
    clearTimer();
    const audio = audioRef.current;
    const wasCounting = statusRef.current === 'count-in';
    resumeCountInRef.current = wasCounting;
    countRef.current = null;
    audio?.pause();
    if (wasCounting && audio) {
      // The song never started, so resuming replays the count-in from the top.
      try {
        audio.currentTime = trackRef.current?.offsetSeconds ?? 0;
      } catch {
        /* ignore */
      }
      setActiveMarks([]);
      setActiveBlock(null);
      setTime(0);
      lastRef.current = { beat: 0, key: '', block: -1, time: -1 };
    }
    setCountBeat(null);
    setStatusBoth('paused');
    stopLoop();
  }, [clearTimer, setStatusBoth, stopLoop]);

  const resume = useCallback((): void => {
    if (!trackRef.current) return;
    if (resumeCountInRef.current) {
      resumeCountInRef.current = false;
      start(countInRef.current);
      return;
    }
    const audio = audioRef.current;
    if (!audio) {
      start(countInRef.current);
      return;
    }
    audio.playbackRate = rateRef.current;
    const started = audio.play();
    if (started) {
      started.catch(() => {
        setError('The song audio could not be started.');
        setStatusBoth('idle');
      });
    }
    setStatusBoth('playing');
    startLoop();
  }, [setStatusBoth, start, startLoop]);

  const play = useCallback((): void => {
    resumeCountInRef.current = false;
    start(countInRef.current);
  }, [start]);

  const restart = useCallback((): void => {
    resumeCountInRef.current = false;
    audioRef.current?.pause();
    setActiveMarks([]);
    setActiveBlock(null);
    setTime(0);
    start(countInRef.current);
  }, [start]);

  const toggle = useCallback((): void => {
    if (statusRef.current === 'playing' || statusRef.current === 'count-in') pause();
    else if (statusRef.current === 'paused') resume();
    else play();
  }, [pause, play, resume]);

  const setCountIn = useCallback(
    (value: boolean): void => {
      setCountInState(value);
      countInRef.current = value;
      // Switching it off mid-count starts the song instead of waiting.
      if (!value && statusRef.current === 'count-in') start(false);
    },
    [start],
  );

  const setRate = useCallback(
    (value: number): void => {
      setRateState(value);
      rateRef.current = value;
      const audio = audioRef.current;
      if (statusRef.current === 'playing') {
        if (audio) audio.playbackRate = value;
      } else if (statusRef.current === 'count-in') {
        // Re-time the ticks so the count-in keeps matching the song tempo.
        start(true);
      }
    },
    [start],
  );

  // Point the element at the new song (and warm it up) whenever the tab changes.
  useEffect(() => {
    const audio = ensureAudio();
    if (!track) {
      audio.pause();
      audio.removeAttribute('src');
      return;
    }
    if (audio.getAttribute('src') !== track.url) {
      audio.src = track.url;
      audio.load();
    }
    const onError = (): void => {
      setError('The song audio could not be loaded — transcribe the song again to play along.');
    };
    // Belt and braces: the loop normally stops at `durationSeconds`, but the
    // element knows the real end of the file better than the decoder does.
    const onEnded = (): void => {
      stopLoop();
      countRef.current = null;
      resumeCountInRef.current = false;
      setStatusBoth('idle');
      setActiveMarks([]);
      setActiveBlock(null);
    };
    audio.addEventListener('error', onError);
    audio.addEventListener('ended', onEnded);
    return () => {
      audio.removeEventListener('error', onError);
      audio.removeEventListener('ended', onEnded);
    };
  }, [ensureAudio, setStatusBoth, stopLoop, track?.url]);

  // A different tab starts from the top again.
  useEffect(() => {
    audioRef.current?.pause();
    clearTimer();
    stopLoop();
    countRef.current = null;
    resumeCountInRef.current = false;
    lastRef.current = { beat: 0, key: '', block: -1, time: -1 };
    setStatusBoth('idle');
    setActiveMarks([]);
    setActiveBlock(null);
    setTime(0);
    setCountBeat(null);
    setError(null);
  }, [clearTimer, setStatusBoth, sheet, stopLoop]);

  useEffect(
    () => () => {
      clearTimer();
      stopLoop();
      audioRef.current?.pause();
      const context = contextRef.current;
      contextRef.current = null;
      if (context && context.state !== 'closed') void context.close();
    },
    [clearTimer, stopLoop],
  );

  return {
    status,
    activeMarks,
    activeBlock,
    time,
    countBeat,
    countIn,
    setCountIn,
    rate,
    setRate,
    play,
    pause,
    resume,
    restart,
    toggle,
    canPlay: Boolean(track),
    error,
  };
}
