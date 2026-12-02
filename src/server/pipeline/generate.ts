import type {
  DetectedNote,
  Instrument,
  Sensitivity,
  TabAudio,
  TabResult,
  VideoInfo,
} from '../../shared/types';
import { CONFIG } from '../config';
import { droppedWarning, layoutTab } from '../tab/layout';
import { toNoteEvents } from '../tab/simplify';
import { extractPcm, ISOLATION, LOWEST_PLAYABLE_HZ, LOWEST_PLAYABLE_MIDI } from './audio';
import { ensureSourceAudio, findSourceAudio } from './download';
import { applyOctaveEvidence, BASS_OCTAVE_EVIDENCE } from './octave-evidence';
import { resolveQuery } from './resolve';
import { SENSITIVITY, transcribe } from './transcribe';
import {
  readTranscription,
  TRANSCRIPTION_VERSION,
  transcriptionKey,
  writeTranscription,
  type Transcription,
} from './transcription-cache';

export type Stage = 'resolving' | 'downloading' | 'decoding' | 'transcribing' | 'arranging' | 'done';

export interface StageUpdate {
  stage: Stage;
  progress: number;
  message: string;
}

export interface GenerateOptions {
  query: string;
  instrument: Instrument;
  tuningId?: string;
  maxFret?: number;
  sensitivity?: Sensitivity;
  isolate?: boolean;
  fromSeconds?: number;
  toSeconds?: number;
}

/**
 * The expensive half: download, isolate, run the model, clean up the notes.
 * Everything here depends only on the audio and the detection settings, so the
 * result is cached and can be laid out on any tuning afterwards.
 */
async function transcribeSource(
  options: GenerateOptions,
  video: VideoInfo,
  onStage: (update: StageUpdate) => void,
): Promise<Transcription> {
  const instrument = options.instrument;
  const sensitivity = options.sensitivity ?? 'balanced';
  const warnings: string[] = [];

  onStage({ stage: 'downloading', progress: 0.08, message: 'Downloading audio…' });
  const audio = await ensureSourceAudio(video);
  warnings.push(...audio.warnings);

  const profile = options.isolate === false ? ISOLATION.none : ISOLATION[instrument];
  const from = options.fromSeconds && options.fromSeconds > 0 ? options.fromSeconds : undefined;
  let to = options.toSeconds && options.toSeconds > 0 ? options.toSeconds : undefined;
  if (to !== undefined && to > CONFIG.maxAudioSeconds) {
    to = CONFIG.maxAudioSeconds;
    warnings.push(`Only the first ${Math.round(to / 60)} minutes were transcribed.`);
  }

  onStage({ stage: 'decoding', progress: 0.15, message: 'Isolating the audio…' });
  const { samples, seconds } = await extractPcm(audio.filePath, {
    fromSeconds: from,
    toSeconds: to,
    filter: profile.filter,
    sampleRate: CONFIG.sampleRate,
  });

  onStage({ stage: 'transcribing', progress: 0.2, message: 'Transcribing audio…' });
  const transcriptionStarted = Date.now();
  const detected: DetectedNote[] = await transcribe(samples, CONFIG.sampleRate, {
    profile,
    sensitivity,
    correctOctaveErrors: instrument === 'bass',
    monophonic: instrument === 'bass',
    octaveMinHz: LOWEST_PLAYABLE_HZ[instrument],
    onProgress: (fraction) =>
      onStage({
        stage: 'transcribing',
        progress: 0.2 + fraction * 0.65,
        message: `Transcribing audio… ${Math.round(fraction * 100)}%`,
      }),
  });
  const transcriptionMs = Date.now() - transcriptionStarted;

  onStage({ stage: 'arranging', progress: 0.88, message: 'Cleaning up the notes…' });
  const simplified = toNoteEvents(detected, {
    minMidi: profile.minMidi,
    maxMidi: profile.maxMidi,
    minVelocity: SENSITIVITY[sensitivity].minVelocity,
    preferLowest: instrument === 'bass',
    maxPolyphony: instrument === 'bass' ? 1 : 4,
  });

  // Octave evidence is applied after cleanup so the note set and its order are
  // already fixed: this only moves pitches, and cannot change which notes the
  // pipeline kept.
  const events =
    instrument === 'bass'
      ? applyOctaveEvidence(simplified.events, detected, {
          minMidi: LOWEST_PLAYABLE_MIDI.bass,
          ...BASS_OCTAVE_EVIDENCE,
        }).events
      : simplified.events;

  return {
    version: TRANSCRIPTION_VERSION,
    video,
    events,
    detected: detected.length,
    kept: simplified.kept,
    audioSeconds: seconds,
    window:
      from !== undefined || to !== undefined
        ? { fromSeconds: from ?? 0, toSeconds: to }
        : undefined,
    transcriptionMs,
    warnings,
    createdAt: new Date().toISOString(),
  };
}


export async function generateTab(
  options: GenerateOptions,
  onStage: (update: StageUpdate) => void = () => {},
): Promise<TabResult> {
  const started = Date.now();
  const instrument = options.instrument;
  const warnings: string[] = [];

  onStage({ stage: 'resolving', progress: 0.02, message: 'Finding the song on YouTube…' });
  const { video, candidates } = await resolveQuery(options.query);
  if (candidates.length > 1) {
    warnings.push(
      `Used the top search result ("${video.title}"). If that is the wrong recording, paste the YouTube link instead.`,
    );
  }

  // The transcription does not depend on the tuning, so it is cached on its
  // own. Picking another tuning or fret limit then only re-runs the layout
  // pass below, which takes milliseconds instead of re-analysing the audio.
  const key = transcriptionKey(options, video.id);
  let transcription = readTranscription(key);
  const reused = transcription !== null;
  if (transcription) {
    onStage({ stage: 'arranging', progress: 0.85, message: 'Reusing the cached transcription…' });
  } else {
    transcription = await transcribeSource(options, video, onStage);
    writeTranscription(key, transcription);
  }

  const layoutStarted = Date.now();
  onStage({ stage: 'arranging', progress: 0.95, message: 'Laying out the tab…' });
  const layout = layoutTab(transcription.events, options);
  const layoutMs = Date.now() - layoutStarted;

  warnings.push(...transcription.warnings);
  if (transcription.kept === 0) {
    warnings.push(
      'No notes were detected. The track may not have an audible bass/guitar part, or try a different section or a lower "cleanliness" setting.',
    );
  } else if (transcription.kept < 12) {
    warnings.push(
      `Only ${transcription.kept} notes were detected, so this tab is probably incomplete. Try lowering the cleanliness setting.`,
    );
  }
  const dropped = droppedWarning(layout);
  if (dropped) warnings.push(dropped);

  // Playback needs the audio, and the notes were placed on the timeline of the
  // (possibly cropped) decode, so tell the client where tab time 0 sits in the
  // file. The download is still cached for transcription, so this normally just
  // works; if it was pruned the client hides the player.
  const audioFile = findSourceAudio(video.id);
  const audio: TabAudio | undefined = audioFile
    ? {
        url: `/api/audio/${encodeURIComponent(video.id)}`,
        offsetSeconds: options.fromSeconds && options.fromSeconds > 0 ? options.fromSeconds : 0,
        durationSeconds: Number(transcription.audioSeconds.toFixed(2)),
      }
    : undefined;

  const result: TabResult = {
    video,
    instrument,
    sheet: layout.sheet,
    notes: layout.notes,
    audio,
    stats: {
      audioSeconds: Number(transcription.audioSeconds.toFixed(1)),
      notesDetected: transcription.detected,
      notesKept: transcription.kept,
      columns: layout.columns.length,
      transcriptionMs: transcription.transcriptionMs,
      layoutMs,
      totalMs: Date.now() - started,
    },
    warnings,
    cached: reused,
    suggestion: layout.suggestion
      ? { tuningId: layout.suggestion.tuningId, tuningLabel: layout.suggestion.tuningLabel }
      : undefined,
  };

  onStage({
    stage: 'done',
    progress: 1,
    message: reused ? 'Re-laid out from the cached transcription.' : 'Done.',
  });
  return result;
}

