import { useState, useRef, useCallback, useEffect } from 'react';
import { ApiRequestError, transcribeAudio } from '../services/api.ts';
import { encodeWav, toMono16k, WHISPER_SAMPLE_RATE } from '../utils/wav.ts';

/**
 * Push-to-talk voice capture (S3.6).
 *
 * Default engine: the server's self-hosted whisper.cpp (D2). The browser records
 * with MediaRecorder, converts the clip to 16 kHz mono WAV in memory, and posts it
 * to /api/transcribe. The audio is never saved, here or on the server (INV-11).
 *
 * VITE_STT=webspeech switches to Chrome's Web Speech API for development only:
 * it streams audio to Google and must never be used with real orders.
 */

export interface UseVoiceCaptureOptions {
  /** Called once per recording with the final words heard (never empty). */
  onFinal: (text: string) => void;
}

export interface UseVoiceCaptureReturn {
  isRecording: boolean;
  /** The clip is being turned into words (whisper engine only). */
  isTranscribing: boolean;
  transcript: string;
  error: string | null;
  startRecording: () => void;
  stopRecording: () => void;
  reset: () => void;
}

export type SttEngine = 'whisper' | 'webspeech';
export const STT_ENGINE: SttEngine = import.meta.env.VITE_STT === 'webspeech' ? 'webspeech' : 'whisper';

/** The server accepts up to 1 MiB (~32 s of 16 kHz WAV); stop a little before that. */
export const MAX_RECORDING_MS = 30_000;
const MIN_SAMPLES = WHISPER_SAMPLE_RATE / 5; // 0.2 s

const TYPE_INSTEAD = 'You can type the order instead.';
const RECORDER_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];

function micErrorMessage(err: unknown): string {
  const name = typeof err === 'object' && err !== null ? (err as { name?: unknown }).name : undefined;
  if (name === 'NotAllowedError' || name === 'SecurityError') return `Microphone access is blocked. Allow it in the browser, or type the order instead.`;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return `No microphone was found. ${TYPE_INSTEAD}`;
  return `The microphone could not be started. ${TYPE_INSTEAD}`;
}

// ── whisper.cpp (default) ─────────────────────────────────────────────────────

function useWhisperCapture({ onFinal }: UseVoiceCaptureOptions): UseVoiceCaptureReturn {
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);

  const onFinalRef = useRef(onFinal);
  onFinalRef.current = onFinal;
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const busyRef = useRef(false);
  // Bumped by reset/unmount so a late result from an abandoned clip is ignored.
  const genRef = useRef(0);

  const release = useCallback(() => {
    window.clearTimeout(timerRef.current);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    recorderRef.current = null;
  }, []);

  const finish = useCallback(
    async (chunks: Blob[], type: string, gen: number) => {
      release();
      setIsRecording(false);
      // The clip exists only in these local variables; it is dropped when this returns.
      const clip = new Blob(chunks, { type });
      chunks.length = 0;
      if (clip.size === 0) {
        busyRef.current = false;
        setError(`Nothing was recorded. ${TYPE_INSTEAD}`);
        return;
      }
      setIsTranscribing(true);
      try {
        const samples = await toMono16k(clip);
        if (samples.length < MIN_SAMPLES) throw new Error('too short');
        const { text } = await transcribeAudio(encodeWav(samples));
        if (gen !== genRef.current) return;
        const words = text.trim();
        if (!words) {
          setError(`No words were heard. Try again, or type the order.`);
          return;
        }
        setTranscript(words);
        onFinalRef.current(words);
      } catch (err) {
        if (gen !== genRef.current) return;
        if (err instanceof ApiRequestError) {
          // VOICE_UNAVAILABLE and friends carry a full sentence already.
          setError(err.code === 'UNAUTHORIZED' ? null : err.message);
        } else if (err instanceof Error && err.message === 'too short') {
          setError(`That was too short to hear. Hold the button a little longer, or type the order.`);
        } else {
          setError(`The recording could not be processed. ${TYPE_INSTEAD}`);
        }
      } finally {
        if (gen === genRef.current) {
          setIsTranscribing(false);
          busyRef.current = false;
        }
      }
    },
    [release],
  );

  const startRecording = useCallback(() => {
    if (busyRef.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError(`This browser cannot record audio. ${TYPE_INSTEAD}`);
      return;
    }
    busyRef.current = true;
    const gen = genRef.current;
    setError(null);
    setTranscript('');
    navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }).then(
      (stream) => {
        if (gen !== genRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const mimeType = RECORDER_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
        let recorder: MediaRecorder;
        try {
          recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        } catch (err) {
          stream.getTracks().forEach((t) => t.stop());
          busyRef.current = false;
          setError(micErrorMessage(err));
          return;
        }
        const chunks: Blob[] = [];
        recorder.ondataavailable = (e) => {
          if (e.data.size > 0) chunks.push(e.data);
        };
        recorder.onstop = () => {
          if (gen === genRef.current) void finish(chunks, recorder.mimeType || mimeType || 'audio/webm', gen);
        };
        streamRef.current = stream;
        recorderRef.current = recorder;
        recorder.start(250);
        setIsRecording(true);
        // Long clips would exceed the server's size cap: stop on the trader's behalf.
        timerRef.current = window.setTimeout(() => recorder.state === 'recording' && recorder.stop(), MAX_RECORDING_MS);
      },
      (err: unknown) => {
        if (gen !== genRef.current) return;
        busyRef.current = false;
        setError(micErrorMessage(err));
      },
    );
  }, [finish]);

  const stopRecording = useCallback(() => {
    const r = recorderRef.current;
    if (r && r.state === 'recording') r.stop();
  }, []);

  const reset = useCallback(() => {
    genRef.current += 1;
    const r = recorderRef.current;
    if (r && r.state !== 'inactive') r.stop();
    release();
    busyRef.current = false;
    setIsRecording(false);
    setIsTranscribing(false);
    setTranscript('');
    setError(null);
  }, [release]);

  useEffect(
    () => () => {
      genRef.current += 1;
      const r = recorderRef.current;
      if (r && r.state !== 'inactive') r.stop();
      release();
    },
    [release],
  );

  return { isRecording, isTranscribing, transcript, error, startRecording, stopRecording, reset };
}

// ── Web Speech (development only) ─────────────────────────────────────────────

type WebkitWindow = Window & { webkitSpeechRecognition?: typeof SpeechRecognition };

function useWebSpeechCapture({ onFinal }: UseVoiceCaptureOptions): UseVoiceCaptureReturn {
  const [isRecording, setIsRecording] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);

  const onFinalRef = useRef(onFinal);
  onFinalRef.current = onFinal;
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const finalTranscriptRef = useRef('');

  const startRecording = useCallback(() => {
    const SpeechRecognitionImpl = window.SpeechRecognition ?? (window as WebkitWindow).webkitSpeechRecognition;

    if (!SpeechRecognitionImpl) {
      setError(`Speech recognition is not supported in this browser. ${TYPE_INSTEAD}`);
      return;
    }

    finalTranscriptRef.current = '';
    setTranscript('');
    setError(null);

    const recognition = new SpeechRecognitionImpl();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'en-US';

    recognition.onresult = (event: SpeechRecognitionEvent) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (!result) continue;
        const text = result[0]?.transcript ?? '';
        if (result.isFinal) {
          finalTranscriptRef.current += text;
        } else {
          interim += text;
        }
      }
      setTranscript(finalTranscriptRef.current + interim);
    };

    recognition.onerror = (event: SpeechRecognitionErrorEvent) => {
      setError(`Microphone error: ${event.error}. ${TYPE_INSTEAD}`);
      setIsRecording(false);
    };

    recognition.onend = () => {
      const words = finalTranscriptRef.current.trim();
      setTranscript(finalTranscriptRef.current);
      setIsRecording(false);
      if (recognitionRef.current === recognition && words) onFinalRef.current(words);
      recognitionRef.current = null;
    };

    recognitionRef.current = recognition;
    recognition.start();
    setIsRecording(true);
  }, []);

  const stopRecording = useCallback(() => {
    recognitionRef.current?.stop();
  }, []);

  const reset = useCallback(() => {
    const r = recognitionRef.current;
    recognitionRef.current = null;
    r?.abort();
    finalTranscriptRef.current = '';
    setIsRecording(false);
    setTranscript('');
    setError(null);
  }, []);

  return { isRecording, isTranscribing: false, transcript, error, startRecording, stopRecording, reset };
}

/** The engine is fixed per build, so the same hook runs on every render. */
export const useVoiceCapture: (opts: UseVoiceCaptureOptions) => UseVoiceCaptureReturn =
  STT_ENGINE === 'webspeech' ? useWebSpeechCapture : useWhisperCapture;
