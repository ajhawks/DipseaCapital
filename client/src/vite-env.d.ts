/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * Speech-to-text engine. Default (unset): the server's self-hosted whisper.cpp.
   * `webspeech` is a development-only fallback: Chrome's Web Speech API sends
   * audio to Google, so it must never be used with real orders (D2, INV-10/11).
   */
  readonly VITE_STT?: 'whisper' | 'webspeech';
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
