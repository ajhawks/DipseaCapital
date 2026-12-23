# Voice with self-hosted whisper.cpp (S3.6)

Decision D2 (2026-12-22): speech-to-text runs on our own machine with
[whisper.cpp](https://github.com/ggml-org/whisper.cpp). No audio goes to Google,
OpenAI or any other cloud service, and no audio is ever stored (INV-10, INV-11).

## How it works

1. The trader presses the microphone (or **Alt + V**), speaks one order, and
   presses stop (or **Esc**). Recording stops on its own after 30 seconds.
2. The browser records with `MediaRecorder`, then converts the clip in memory to
   a 16 kHz mono 16-bit WAV (the format whisper.cpp reads natively, so no ffmpeg
   is needed anywhere).
3. The browser posts the WAV to `POST /api/transcribe` (signed-in session,
   same-origin check, 20 clips per minute per user, 1 MiB cap ≈ 32 s).
4. The server holds the clip in memory only and forwards it to whisper.cpp's
   `whisper-server` at `WHISPER_URL` (`POST /inference`). One attempt and a
   timeout (`WHISPER_TIMEOUT_MS`, default 15 s), never retried automatically.
5. The words come back, appear in "You said", and go through the same parse →
   draft flow as typed text. The clip is dropped as soon as the request ends.

What is kept: the audit log gets one `TRANSCRIPTION` row per clip with its size,
duration, latency, success or failure, and a SHA-256 hash and length of the
transcript (the same treatment `PARSE_REQUEST` gives typed text). Never the
audio, never the transcript text. Request logs never contain the body.

If whisper.cpp isn't configured or isn't running, the microphone shows
"Voice transcription is unavailable right now. You can type the order instead."
and typed entry works as normal.

## Try it on a Mac

Nothing below is installed or downloaded by the app; these are one-time steps
for you.

### 1. Install whisper.cpp

```sh
brew install whisper-cpp
whisper-server --help    # confirm the binary is on your PATH and see its flags
```

Homebrew's formula ships `whisper-server` (the HTTP server) along with
`whisper-cli`. If your version names the binary differently, `brew list
whisper-cpp | grep bin/` shows what it installed.

### 2. Download a model

Models are single `ggml-*.bin` files. For English trading speech, start with
`base.en` (a good speed/accuracy balance on Apple Silicon):

| Model | File | Size | Notes |
|---|---|---|---|
| tiny.en | `ggml-tiny.en.bin` | ~75 MiB | fastest, least accurate |
| **base.en** | **`ggml-base.en.bin`** | **~142 MiB** | **recommended start** |
| small.en | `ggml-small.en.bin` | ~466 MiB | more accurate, slower |

```sh
mkdir -p ~/whisper-models
curl -L -o ~/whisper-models/ggml-base.en.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin
```

(The whisper.cpp repository also has `models/download-ggml-model.sh base.en`,
which fetches the same file.)

### 3. Run whisper-server on loopback

```sh
whisper-server \
  --model ~/whisper-models/ggml-base.en.bin \
  --host 127.0.0.1 --port 8178 \
  --language en --threads 4
```

Keep `--host 127.0.0.1`: the server has no authentication of its own, so it
must not listen on a network interface. Check it answers (any short WAV will do):

```sh
curl -s http://127.0.0.1:8178/inference \
  -F file=@some-clip.wav -F response_format=json
# → {"text":" ..."}
```

### 4. Point the app at it

In your `.env`:

```sh
WHISPER_URL=http://127.0.0.1:8178
```

Restart the server (`npm run dev:server`), open the app, and press the
microphone. The browser asks for microphone permission the first time.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `WHISPER_URL` | unset (voice off) | Base URL of `whisper-server`; `/inference` is added |
| `WHISPER_ALLOWED_HOSTS` | empty | Extra host names allowed for `WHISPER_URL` (see below) |
| `WHISPER_TIMEOUT_MS` | 15000 (max 60000) | Per-clip timeout |
| `VITE_STT` (client build) | `whisper` | `webspeech` = Chrome's Web Speech API. **Development only**: it streams audio to Google. Never with real orders |

`WHISPER_URL` must be loopback (`127.0.0.1`, `localhost`, `::1`) or a
private-network IP (10/8, 172.16/12, 192.168/16, fc00::/7, link-local). Any
other host is refused, and voice reports "unavailable", unless its exact name is
listed in `WHISPER_ALLOWED_HOSTS`. That override is meant for a private service's
internal host name, never a public endpoint. Credentials in the URL and non-HTTP
schemes are refused.

## Testing without whisper.cpp

The tests never need the real binary or a model:

- `server/tests/transcribe.test.ts` runs a fake `whisper-server`
  (`server/tests/helpers/fakeWhisper.ts`) on 127.0.0.1 and covers sign-in, origin,
  content-type allowlist, size limits, whisper down / erroring / hanging, the host
  check, the audit row, and INV-11 (no file written: fs write calls are spied, a
  private temp directory and the server folder are checked unchanged).
- `e2e/voice-order.spec.ts` uses Chromium's fake microphone playing
  `e2e/fixtures/order-clip.wav`, a synthetic 2-second clip of tones made by
  `e2e/fixtures/make-order-clip.mjs` (no real voice). `/api/transcribe` is mocked;
  the tests check the browser really posts a 16 kHz mono WAV with signal in it.

## Vocabulary hint (`WHISPER_PROMPT`)

Every clip is sent with a short vocabulary-only prompt
(`Trading desk vocabulary: buy, sell, shares, limit, market, day.`). Measured on
2026-12-22 with `ggml-base.en` and macOS `say` clips: without it, 0 of 5 sides
came out right ("by 100 shares…", "Cell 500 TSLA…"); with it, 6 of 6. Silence
gave `[BLANK_AUDIO]` and noise a bracketed sound description (both stripped), so
the prompt did not leak into transcripts. Keep it vocabulary only: never put
example orders in it. Override with `WHISPER_PROMPT` if needed.

Real end-to-end (whisper → parser) on six synthetic clips: about 100–165 ms per
clip for whisper; 4 drafted correctly on the rule path, 1 via the local model
(~2 s), "Nvidia" heard as "and video" (→ symbol clarification, nothing guessed),
"good for the day" refused as an unsupported phrase (parser gap, logged).

## Not done yet / open questions

- **Hosting: on the Oracle VM (Revision 4, S4.7, 2026-12-22).** whisper.cpp
  `whisper-server` runs as the internal `whisper` service in
  `deploy/oracle/docker-compose.yml` (built from the pinned upstream tag, CPU
  only, 2 threads, model mounted read-only, no published port, no internet
  access), with `WHISPER_URL=http://whisper:8178` and
  `WHISPER_ALLOWED_HOSTS=whisper`. See `docs/deploy-oracle.md`. The notes below
  are about Render, which is now only the paid fallback.
- **Render (paid fallback). Decided 2026-12-22 (owner): no voice on Render.** No paid,
  memory-hungry whisper service on Render; on the hosted app the mic reports
  "voice unavailable" and typed entry works. (Previous note kept for reference:) On Render, whisper.cpp would have to run
  as a private service (not a public web service) in the same region, with
  `WHISPER_URL` set to its internal address and the host name added to
  `WHISPER_ALLOWED_HOSTS`. That needs a decision on instance size (CPU-only
  inference on `base.en` needs roughly 1–2 GB RAM and is slower than on a Mac),
  cost, and whether a private service meets the compliance bar. Not built.
- **Accuracy.** No audio eval yet (S5.1: ≥100 consented clips, WER and
  audio-to-draft accuracy). Model choice (`base.en` vs `small.en`) should follow
  that eval.
- **Ticker vocabulary.** whisper.cpp supports an initial `--prompt`; seeding it
  with common tickers may help, untested.
