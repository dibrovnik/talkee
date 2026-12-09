# Local STT Runtime

Talkee supports a managed local STT runtime named `talkee-stt`. The app uses it for local models without requiring Docker.

## Recommended catalog and compatibility

The visible suggestions are limited to three Russian-capable models:

| Model | Runtime id | Mode |
| --- | --- | --- |
| Nemotron 3.5 ASR Streaming 0.6B | `nvidia/nemotron-3.5-asr-streaming-0.6b` | streaming (main scenario) |
| GigaAM v3 | `ai-sage/GigaAM-v3` | batch, 25-second segment window |
| Whisper large-v3-turbo | `whisper-large-v3-turbo` | batch |

Only Nemotron advertises native streaming; GigaAM and Whisper large-v3-turbo run as
batch models in this runtime, and the file pipeline keeps the 25-second window for
the GigaAM RNNT model (`local_file_transcription_segment_seconds`).

The runtime keeps up to four model instances of the active file. Each concurrent
stream (for example call microphone + system preview, or a file job while a live
preview runs) receives its own idle instance; a fifth simultaneous stream fails
with `model busy` instead of corrupting an active one. Extra instances are loaded
lazily only when every existing instance is busy. Idle unloading waits until all
instances are free.

For Russian calls the final transcript prefers an installed batch model
(GigaAM v3, then Whisper large-v3-turbo) while Nemotron remains the live preview
model. No model is downloaded or selected automatically; the preference only
uses models already installed and explicitly chosen languages.

The runtime registry itself is not trimmed: the resolver still maps earlier values —
runtime ids (`whisper-small`), GGUF file names (`whisper-small-q4_k.gguf`,
`gigaam-v3-e2e-rnnt-Q4_K_M.gguf`) and Hugging Face ids (`Qwen/Qwen3-ASR-0.6B`,
`ai-sage/GigaAM-v3`) — so an already installed model and the user's saved choice
keep working. Such models are shown in the models tab with a "previously
installed" note instead of being dropped.

Installs stay explicit: Talkee never downloads or removes a model on its own. A
model that is no longer suggested is neither deleted nor hidden while its file is
present; removing it requires the user's delete action.

## Runtime Lookup

When a local model is installed, Talkee:

1. Checks whether the local OpenAI-compatible endpoint is already available at `http://127.0.0.1:8000`.
2. Tries to start a bundled Tauri sidecar named `talkee-stt`.
3. If the sidecar is not bundled, downloads a platform-specific runtime from a manifest.
4. Starts the downloaded runtime and waits for `/health`.
5. Calls `POST /v1/models/:model` to install the selected model.

The runtime manifest URL defaults to:

```text
https://talkee.ru/downloads/talkee-stt/manifest.json
```

For development it can be overridden with:

```text
TALKEE_STT_RUNTIME_MANIFEST=https://example.test/manifest.json
```

## Manifest Format

```json
{
  "version": "0.1.0",
  "macos-aarch64": {
    "url": "https://talkee.ru/downloads/talkee-stt/0.1.0/talkee-stt-aarch64-apple-darwin",
    "sha256": "..."
  },
  "macos-x86_64": {
    "url": "https://talkee.ru/downloads/talkee-stt/0.1.0/talkee-stt-x86_64-apple-darwin",
    "sha256": "..."
  }
}
```

## Runtime API

The runtime must bind to localhost only.

```text
GET  /health
GET  /v1/models
POST /v1/models/:model
POST /v1/audio/transcriptions
```

`GET /v1/models` should return:

```json
{
  "data": [
    { "id": "Systran/faster-whisper-large-v3-turbo" }
  ]
}
```

`POST /v1/audio/transcriptions` should accept OpenAI-compatible multipart form data and return:

```json
{
  "text": "Recognized text"
}
```

## Diarization runtime API

`talkee-diarize` runs on its managed loopback port (default `8003`) and exposes:

```text
GET  /health
GET  /v1/models
POST /v1/models/:model
POST /v1/audio/diarization
POST /v1/audio/embedding
```

`GET /health` returns `runtime: "talkee-diarize"`, `engine: "sherpa-onnx"` and
`api_version: 2`. Talkee treats an older runtime as stale and restarts it, so a
cached sidecar from an earlier app version cannot be reused without the
embedding endpoint.

`POST /v1/audio/diarization` accepts a 16 kHz mono PCM16 WAV. With the form field
`embeddings=true` it also returns one CAM++ embedding per speaker cluster:

```json
{
  "segments": [{ "start": 0.0, "end": 5.1, "speakerId": "SPEAKER_00" }],
  "speakers": [
    { "id": "SPEAKER_00", "embedding": [0.01, -0.02], "speechSeconds": 5.1 }
  ]
}
```

`POST /v1/audio/embedding` accepts the same WAV contract and returns one
normalized embedding for voice-profile enrollment:

```json
{
  "embedding": [0.01, -0.02],
  "dim": 192,
  "modelId": "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced",
  "durationSeconds": 20.0
}
```

The CAM++ model is downloaded lazily only when an embedding is requested.
Diarization clustering uses cosine distance (`FastClusteringConfig.threshold`),
so the current threshold is `0.5`; voiceprint identification uses cosine
similarity (`0.62` with a `0.03` runner-up margin). The managed Python venv pins
`sherpa-onnx==2.0.3`, the version used to verify these scripts.

### Подсказки словаря

В managed Whisper поле HTTP prompt подключено к WhisperRunOptions.initial_prompt.
Словарная часть ограничена 200 UTF-8 байт и идёт после существующей подсказки языка.
condition_on_prev_tokens=false, max_prev_context_tokens=0 и порог no_speech=0.6
сохранены; низкоуровневая проверка тишины выполняется до inference.
Nemotron, GigaAM, Parakeet и Moonshine игнорируют Whisper-параметры и не получают
словарного prompt от приложения. На них словарь работает через точные замены финала.
