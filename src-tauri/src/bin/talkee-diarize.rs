// Sidecars are spawned by the GUI app; a Windows GUI subsystem binary never
// flashes a console window while stdio pipes keep working normally.
#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
compile_error!("talkee supports macOS and Windows only");

use hound::WavReader;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::{Cursor, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

/// Spawns a helper process without flashing a console window on Windows.
/// The sidecar itself is a GUI-subsystem binary, so console children
/// (python/tar/sherpa) would otherwise allocate a visible console.
fn child_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut command = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

const SERVER_NAME: &str = "talkee-diarize";
const MODEL_ID: &str = "sherpa-diarization-pyannote-titanet-int8";
const SEGMENTATION_FILE: &str = "pyannote-segmentation-3.0.int8.onnx";
const EMBEDDING_FILE: &str = "nemo_en_titanet_small.onnx";
const SEGMENTATION_URL: &str = "https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0/resolve/main/model.int8.onnx";
const EMBEDDING_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/nemo_en_titanet_small.onnx";
const VOICEPRINT_MODEL_ID: &str = "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced";
const VOICEPRINT_FILE: &str = "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx";
const VOICEPRINT_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx";
const MIN_VOICEPRINT_BYTES: u64 = 1_000_000;
const SHERPA_ONNX_VERSION: &str = "2.0.3";
// FastClusteringConfig.threshold is a cosine *distance*: larger values merge
// more clusters. 0.9 joined distinct speakers in real recordings; the library
// default (0.5) is the safe starting point for 2–6 participants.
const CLUSTER_THRESHOLD: f64 = 0.5;
const MAX_REQUEST_BYTES: usize = 1024 * 1024 * 1024;
const PORTABLE_PYTHON_VERSION: &str = "3.12.13";
const PORTABLE_PYTHON_RELEASE: &str = "20260510";
static REQUEST_COUNTER: AtomicU64 = AtomicU64::new(1);

const SHERPA_PYTHON_VALIDATE_SCRIPT: &str = r#"
import sys
import sherpa_onnx

segmentation_model, embedding_model = sys.argv[1], sys.argv[2]
segmentation = sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
    pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(model=segmentation_model),
    num_threads=1,
    debug=False,
    provider="cpu",
)
embedding = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
    model=embedding_model,
    num_threads=1,
    debug=False,
    provider="cpu",
)
clustering = sherpa_onnx.FastClusteringConfig(num_clusters=-1, threshold=0.5)
config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
    segmentation=segmentation,
    embedding=embedding,
    clustering=clustering,
)
if not config.validate():
    raise SystemExit(2)
sherpa_onnx.OfflineSpeakerDiarization(config)
"#;

const SHERPA_PYTHON_DIARIZATION_SCRIPT: &str = r#"
import array
import json
import math
import sys
import wave

import sherpa_onnx

MIN_SPEECH_SECONDS = 1.5
MAX_EMBEDDING_SECONDS = 60.0

segmentation_model, embedding_model, wav_path = sys.argv[1], sys.argv[2], sys.argv[3]
voiceprint_model = sys.argv[4] if len(sys.argv) > 4 else "-"
compute_embeddings = len(sys.argv) > 5 and sys.argv[5] == "1"

with wave.open(wav_path, "rb") as wav:
    if wav.getnchannels() != 1 or wav.getsampwidth() != 2 or wav.getframerate() != 16000:
        raise RuntimeError("Diarization expects mono 16-bit 16 kHz WAV")
    pcm = array.array("h")
    pcm.frombytes(wav.readframes(wav.getnframes()))

if sys.byteorder == "big":
    pcm.byteswap()

samples = array.array("f", (max(-1.0, min(1.0, sample / 32768.0)) for sample in pcm))
segmentation = sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
    pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(model=segmentation_model),
    num_threads=1,
    debug=False,
    provider="cpu",
)
embedding = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
    model=embedding_model,
    num_threads=1,
    debug=False,
    provider="cpu",
)
clustering = sherpa_onnx.FastClusteringConfig(num_clusters=-1, threshold=0.5)
config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
    segmentation=segmentation,
    embedding=embedding,
    clustering=clustering,
    min_duration_on=0.3,
    min_duration_off=0.5,
)
diarizer = sherpa_onnx.OfflineSpeakerDiarization(config)
result = diarizer.process(samples)

turns = []
cluster_spans = {}
for segment in result.sort_by_start_time():
    speaker = str(segment.speaker)
    if speaker.isdigit():
        speaker = f"SPEAKER_{int(speaker):02d}"
    elif not speaker.upper().startswith("SPEAKER_"):
        speaker = f"SPEAKER_{speaker}"
    speaker = speaker.upper()
    start = float(segment.start)
    end = float(segment.end)
    turns.append({"type": "turn", "start": start, "end": end, "speakerId": speaker})
    cluster_spans.setdefault(speaker, []).append((start, end))

for turn in turns:
    print("TALKEE_JSON " + json.dumps(turn), flush=True)

if compute_embeddings and voiceprint_model != "-":
    extractor_config = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
        model=voiceprint_model,
        num_threads=1,
        debug=False,
        provider="cpu",
    )
    extractor = sherpa_onnx.SpeakerEmbeddingExtractor(extractor_config)
    for speaker, spans in sorted(cluster_spans.items()):
        speech_seconds = sum(max(0.0, end - start) for start, end in spans)
        if speech_seconds < MIN_SPEECH_SECONDS:
            continue
        chunk = array.array("f")
        remaining = MAX_EMBEDDING_SECONDS
        for start, end in spans:
            if remaining <= 0:
                break
            take = min(max(0.0, end - start), remaining)
            if take <= 0:
                continue
            begin = max(0, int(start * 16000))
            finish = min(len(samples), int((start + take) * 16000))
            if finish > begin:
                chunk.extend(samples[begin:finish])
                remaining -= take
        if len(chunk) < int(MIN_SPEECH_SECONDS * 16000):
            continue
        stream = extractor.create_stream()
        stream.accept_waveform(sample_rate=16000, waveform=chunk)
        stream.input_finished()
        if not extractor.is_ready(stream):
            continue
        vector = extractor.compute(stream)
        norm = math.sqrt(sum(value * value for value in vector))
        if not vector or not math.isfinite(norm) or norm <= 1e-6:
            continue
        vector = [value / norm for value in vector]
        print(
            "TALKEE_JSON "
            + json.dumps(
                {
                    "type": "speaker",
                    "id": speaker,
                    "embedding": vector,
                    "speechSeconds": speech_seconds,
                }
            ),
            flush=True,
        )
"#;

const SHERPA_PYTHON_EMBEDDING_SCRIPT: &str = r#"
import array
import json
import math
import sys
import wave

import sherpa_onnx

model_path, wav_path = sys.argv[1], sys.argv[2]
with wave.open(wav_path, "rb") as wav:
    if wav.getnchannels() != 1 or wav.getsampwidth() != 2 or wav.getframerate() != 16000:
        raise RuntimeError("Embedding expects mono 16-bit 16 kHz WAV")
    pcm = array.array("h")
    pcm.frombytes(wav.readframes(wav.getnframes()))

if sys.byteorder == "big":
    pcm.byteswap()

samples = array.array("f", (max(-1.0, min(1.0, sample / 32768.0)) for sample in pcm))
extractor_config = sherpa_onnx.SpeakerEmbeddingExtractorConfig(
    model=model_path,
    num_threads=1,
    debug=False,
    provider="cpu",
)
extractor = sherpa_onnx.SpeakerEmbeddingExtractor(extractor_config)
stream = extractor.create_stream()
stream.accept_waveform(sample_rate=16000, waveform=samples)
stream.input_finished()
if not extractor.is_ready(stream):
    raise RuntimeError("Audio is too short for a speaker embedding")
vector = extractor.compute(stream)
norm = math.sqrt(sum(value * value for value in vector))
if not vector or not math.isfinite(norm) or norm <= 1e-6:
    raise RuntimeError("Speaker embedding is empty")
vector = [value / norm for value in vector]
print(
    json.dumps(
        {
            "embedding": vector,
            "dim": len(vector),
            "modelId": "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced",
            "durationSeconds": float(len(samples)) / 16000.0,
        }
    ),
    flush=True,
)
"#;

struct RuntimeConfig {
    host: String,
    port: u16,
    data_dir: PathBuf,
    models_dir: PathBuf,
}

struct HttpRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

struct MultipartData {
    fields: HashMap<String, String>,
    file: Vec<u8>,
}

struct PortablePythonAsset {
    target: &'static str,
    url: &'static str,
    sha256: &'static str,
}

#[derive(Debug)]
struct SpeakerTurn {
    start: f64,
    end: f64,
    speaker_id: String,
}

#[derive(Debug, Clone)]
struct SpeakerEmbedding {
    id: String,
    embedding: Vec<f32>,
    speech_seconds: f64,
}

#[derive(Debug, Default)]
struct DiarizationOutput {
    turns: Vec<SpeakerTurn>,
    speakers: Vec<SpeakerEmbedding>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type")]
enum SherpaJsonLine {
    #[serde(rename = "turn")]
    Turn {
        start: f64,
        end: f64,
        #[serde(rename = "speakerId")]
        speaker_id: String,
    },
    #[serde(rename = "speaker")]
    Speaker {
        id: String,
        embedding: Vec<f32>,
        #[serde(rename = "speechSeconds", default)]
        speech_seconds: f64,
    },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EmbeddingOutput {
    embedding: Vec<f32>,
    #[serde(default)]
    dim: usize,
    #[serde(default)]
    model_id: String,
    #[serde(default)]
    duration_seconds: f64,
}

const PORTABLE_PYTHON_ASSETS: &[PortablePythonAsset] = &[
    PortablePythonAsset {
        target: "aarch64-apple-darwin",
        url: "https://github.com/astral-sh/python-build-standalone/releases/download/20260510/cpython-3.12.13%2B20260510-aarch64-apple-darwin-install_only.tar.gz",
        sha256: "5a30271f8d345a5b02b0c9e4e31e0f1e1455a8e4a04fba95cd9762472abc3b17",
    },
    PortablePythonAsset {
        target: "x86_64-apple-darwin",
        url: "https://github.com/astral-sh/python-build-standalone/releases/download/20260510/cpython-3.12.13%2B20260510-x86_64-apple-darwin-install_only.tar.gz",
        sha256: "cd369e76973c3179bc578230d8615ab621968ed758c5e32f636eecef4ad79894",
    },
    PortablePythonAsset {
        target: "x86_64-pc-windows-msvc",
        url: "https://github.com/astral-sh/python-build-standalone/releases/download/20260510/cpython-3.12.13%2B20260510-x86_64-pc-windows-msvc-install_only.tar.gz",
        sha256: "346dfbcb95171dd6d1275e6f8cb2e656cc15cb054c399ae54db57bfad4b1a60f",
    },
];

fn main() {
    let config = parse_args();
    if let Err(err) = fs::create_dir_all(&config.data_dir) {
        eprintln!("failed to prepare data dir: {}", err);
        std::process::exit(1);
    }
    if let Err(err) = fs::create_dir_all(&config.models_dir) {
        eprintln!("failed to prepare model dir: {}", err);
        std::process::exit(1);
    }

    let bind_addr = format!("{}:{}", config.host, config.port);
    let listener = TcpListener::bind(&bind_addr).unwrap_or_else(|err| {
        eprintln!("failed to bind {}: {}", bind_addr, err);
        std::process::exit(1);
    });

    eprintln!("{} listening on {}", SERVER_NAME, bind_addr);
    for stream in listener.incoming() {
        match stream {
            Ok(stream) => handle_connection(stream, &config),
            Err(err) => eprintln!("connection error: {}", err),
        }
    }
}

fn parse_args() -> RuntimeConfig {
    let mut host = "127.0.0.1".to_string();
    let mut port = 8003u16;
    let mut data_dir = env::temp_dir().join("talkee-diarize");
    let mut models_dir = data_dir.join("models");
    let args = env::args().skip(1).collect::<Vec<_>>();
    let mut index = 0;

    while index < args.len() {
        match args[index].as_str() {
            "--host" if index + 1 < args.len() => {
                host = args[index + 1].clone();
                index += 2;
            }
            "--port" if index + 1 < args.len() => {
                port = args[index + 1].parse().unwrap_or(port);
                index += 2;
            }
            "--data-dir" if index + 1 < args.len() => {
                data_dir = PathBuf::from(&args[index + 1]);
                index += 2;
            }
            "--models-dir" if index + 1 < args.len() => {
                models_dir = PathBuf::from(&args[index + 1]);
                index += 2;
            }
            _ => {
                index += 1;
            }
        }
    }

    RuntimeConfig {
        host,
        port,
        data_dir,
        models_dir,
    }
}

fn handle_connection(mut stream: TcpStream, config: &RuntimeConfig) {
    let response = match read_request(&mut stream) {
        Ok(request) => route_request(&request, config),
        Err(err) => (
            400,
            json!({ "error": { "message": err, "type": "local_diarization_error" } }).to_string(),
        ),
    };
    let _ = write_json(&mut stream, response.0, response.1);
}

fn read_request(stream: &mut TcpStream) -> Result<HttpRequest, String> {
    let mut buffer = Vec::new();
    let mut temp = [0u8; 8192];
    let mut header_end = None;
    let mut content_length = 0usize;

    loop {
        let read = stream.read(&mut temp).map_err(|err| err.to_string())?;
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&temp[..read]);
        if buffer.len() > MAX_REQUEST_BYTES {
            return Err("request too large".to_string());
        }
        if header_end.is_none() {
            if let Some(pos) = find_subsequence(&buffer, b"\r\n\r\n") {
                header_end = Some(pos + 4);
                let headers = String::from_utf8_lossy(&buffer[..pos]);
                for line in headers.lines().skip(1) {
                    if let Some((name, value)) = line.split_once(':') {
                        if name.eq_ignore_ascii_case("content-length") {
                            content_length = value.trim().parse().unwrap_or(0);
                        }
                    }
                }
            }
        }
        if let Some(end) = header_end {
            if buffer.len() >= end + content_length {
                break;
            }
        }
    }

    let header_end = header_end.ok_or_else(|| "invalid HTTP request".to_string())?;
    let header_text = String::from_utf8_lossy(&buffer[..header_end]);
    let mut lines = header_text.lines();
    let request_line = lines
        .next()
        .ok_or_else(|| "missing request line".to_string())?;
    let mut request_parts = request_line.split_whitespace();
    let method = request_parts.next().unwrap_or("").to_string();
    let path = request_parts.next().unwrap_or("").to_string();
    let headers = lines
        .filter_map(|line| {
            line.split_once(':')
                .map(|(name, value)| (name.trim().to_lowercase(), value.trim().to_string()))
        })
        .collect::<HashMap<_, _>>();
    let body_end = (header_end + content_length).min(buffer.len());

    Ok(HttpRequest {
        method,
        path,
        headers,
        body: buffer[header_end..body_end].to_vec(),
    })
}

fn route_request(request: &HttpRequest, config: &RuntimeConfig) -> (u16, String) {
    let path = request.path.split('?').next().unwrap_or(&request.path);

    match (request.method.as_str(), path) {
        ("GET", "/health") => (
            200,
            json!({
                "status": "ok",
                "runtime": SERVER_NAME,
                "engine": "sherpa-onnx",
                "api_version": 2
            })
            .to_string(),
        ),
        ("GET", "/v1/models") => (
            200,
            json!({
                "object": "list",
                "data": installed_models(config)
                    .into_iter()
                    .map(|id| json!({ "id": id, "object": "model" }))
                    .collect::<Vec<_>>()
            })
            .to_string(),
        ),
        ("POST", "/v1/audio/diarization") => match diarize(request, config) {
            Ok(output) => (
                200,
                json!({
                    "segments": output.turns.into_iter().map(|turn| json!({
                        "start": turn.start,
                        "end": turn.end,
                        "speakerId": turn.speaker_id
                    })).collect::<Vec<_>>(),
                    "speakers": output.speakers.into_iter().map(|speaker| json!({
                        "id": speaker.id,
                        "embedding": speaker.embedding,
                        "speechSeconds": speaker.speech_seconds
                    })).collect::<Vec<_>>()
                })
                .to_string(),
            ),
            Err((status, message)) => (
                status,
                json!({ "error": { "message": message, "type": "local_diarization_error" } })
                    .to_string(),
            ),
        },
        ("POST", "/v1/audio/embedding") => match extract_embedding(request, config) {
            Ok(output) => {
                let dim = if output.dim == 0 {
                    output.embedding.len()
                } else {
                    output.dim
                };
                let model_id = if output.model_id.trim().is_empty() {
                    VOICEPRINT_MODEL_ID.to_string()
                } else {
                    output.model_id.clone()
                };
                (
                    200,
                    json!({
                        "embedding": output.embedding,
                        "dim": dim,
                        "modelId": model_id,
                        "durationSeconds": output.duration_seconds
                    })
                    .to_string(),
                )
            }
            Err((status, message)) => (
                status,
                json!({ "error": { "message": message, "type": "local_voiceprint_error" } })
                    .to_string(),
            ),
        },
        _ if request.method == "POST" && path.starts_with("/v1/models/") => {
            let model = percent_decode(path.trim_start_matches("/v1/models/"));
            match install_model(config, &model) {
                Ok(id) => (
                    200,
                    json!({ "id": id, "object": "model", "status": "downloaded" }).to_string(),
                ),
                Err((status, message)) => (
                    status,
                    json!({ "error": { "message": message, "type": "local_diarization_error" } })
                        .to_string(),
                ),
            }
        }
        _ if request.method == "DELETE" && path.starts_with("/v1/models/") => {
            let model = percent_decode(path.trim_start_matches("/v1/models/"));
            match delete_model(config, &model) {
                Ok(id) => (
                    200,
                    json!({ "id": id, "object": "model", "status": "deleted" }).to_string(),
                ),
                Err((status, message)) => (
                    status,
                    json!({ "error": { "message": message, "type": "local_diarization_error" } })
                        .to_string(),
                ),
            }
        }
        _ => (
            404,
            json!({ "error": "Not found", "path": path }).to_string(),
        ),
    }
}

fn model_dir(config: &RuntimeConfig) -> PathBuf {
    config.models_dir.join(MODEL_ID)
}

fn segmentation_path(config: &RuntimeConfig) -> PathBuf {
    model_dir(config).join(SEGMENTATION_FILE)
}

fn embedding_path(config: &RuntimeConfig) -> PathBuf {
    model_dir(config).join(EMBEDDING_FILE)
}

fn voiceprint_dir(config: &RuntimeConfig) -> PathBuf {
    config.models_dir.join(VOICEPRINT_MODEL_ID)
}

fn voiceprint_path(config: &RuntimeConfig) -> PathBuf {
    voiceprint_dir(config).join(VOICEPRINT_FILE)
}

fn marker_path(config: &RuntimeConfig) -> PathBuf {
    model_dir(config).join("model.json")
}

fn installed_models(config: &RuntimeConfig) -> Vec<String> {
    if segmentation_path(config).is_file()
        && embedding_path(config).is_file()
        && marker_path(config).is_file()
    {
        vec![MODEL_ID.to_string()]
    } else {
        Vec::new()
    }
}

fn install_model(config: &RuntimeConfig, requested: &str) -> Result<String, (u16, String)> {
    if !requested.eq_ignore_ascii_case(MODEL_ID) {
        return Err((
            404,
            format!(
                "Модель «{}» не поддерживается встроенным diarization runtime.",
                requested
            ),
        ));
    }

    let dir = model_dir(config);
    fs::create_dir_all(&dir).map_err(|err| {
        (
            500,
            format!("Не удалось подготовить директорию модели: {}", err),
        )
    })?;
    download_file_if_missing(
        SEGMENTATION_URL,
        &segmentation_path(config),
        SEGMENTATION_FILE,
    )?;
    download_file_if_missing(EMBEDDING_URL, &embedding_path(config), EMBEDDING_FILE)?;
    ensure_sherpa_runtime(config)?;
    fs::write(
        marker_path(config),
        json!({
            "id": MODEL_ID,
            "engine": "sherpa-onnx",
            "segmentation": SEGMENTATION_FILE,
            "embedding": EMBEDDING_FILE
        })
        .to_string(),
    )
    .map_err(|err| {
        (
            500,
            format!("Не удалось сохранить состояние модели: {}", err),
        )
    })?;

    Ok(MODEL_ID.to_string())
}

fn ensure_voiceprint_model(config: &RuntimeConfig) -> Result<(), (u16, String)> {
    let path = voiceprint_path(config);
    if path
        .metadata()
        .map(|metadata| metadata.len() >= MIN_VOICEPRINT_BYTES)
        .unwrap_or(false)
    {
        return Ok(());
    }

    let dir = voiceprint_dir(config);
    fs::create_dir_all(&dir).map_err(|err| {
        (
            500,
            format!("Не удалось подготовить папку модели голоса: {}", err),
        )
    })?;
    let temp_path = path.with_extension("download");
    let mut response = reqwest::blocking::get(VOICEPRINT_URL)
        .and_then(|response| response.error_for_status())
        .map_err(|err| (502, format!("Не удалось скачать модель голоса: {}", err)))?;
    let mut file = fs::File::create(&temp_path)
        .map_err(|err| (500, format!("Не удалось сохранить модель голоса: {}", err)))?;
    std::io::copy(&mut response, &mut file).map_err(|err| {
        let _ = fs::remove_file(&temp_path);
        (502, format!("Не удалось записать модель голоса: {}", err))
    })?;
    file.flush().map_err(|err| {
        let _ = fs::remove_file(&temp_path);
        (
            500,
            format!("Не удалось завершить запись модели голоса: {}", err),
        )
    })?;
    let size = temp_path
        .metadata()
        .map(|metadata| metadata.len())
        .unwrap_or(0);
    if size < MIN_VOICEPRINT_BYTES {
        let _ = fs::remove_file(&temp_path);
        return Err((
            502,
            "Скачанная модель голоса повреждена или слишком мала.".to_string(),
        ));
    }
    fs::rename(&temp_path, &path).map_err(|err| {
        let _ = fs::remove_file(&temp_path);
        (500, format!("Не удалось установить модель голоса: {}", err))
    })?;
    eprintln!("{} voiceprint model installed: {} bytes", SERVER_NAME, size);
    Ok(())
}

fn download_file_if_missing(url: &str, path: &Path, label: &str) -> Result<(), (u16, String)> {
    if path.is_file() {
        return Ok(());
    }

    let temp_path = path.with_extension("download");
    let mut response = reqwest::blocking::get(url)
        .and_then(|response| response.error_for_status())
        .map_err(|err| (502, format!("Не удалось скачать {}: {}", label, err)))?;
    let mut file = fs::File::create(&temp_path)
        .map_err(|err| (500, format!("Не удалось сохранить {}: {}", label, err)))?;
    std::io::copy(&mut response, &mut file).map_err(|err| {
        let _ = fs::remove_file(&temp_path);
        (502, format!("Не удалось записать {}: {}", label, err))
    })?;
    file.flush().map_err(|err| {
        let _ = fs::remove_file(&temp_path);
        (
            500,
            format!("Не удалось завершить запись {}: {}", label, err),
        )
    })?;
    fs::rename(&temp_path, path).map_err(|err| {
        let _ = fs::remove_file(&temp_path);
        (500, format!("Не удалось установить {}: {}", label, err))
    })
}

fn delete_model(config: &RuntimeConfig, requested: &str) -> Result<String, (u16, String)> {
    if !requested.eq_ignore_ascii_case(MODEL_ID) {
        return Err((
            404,
            format!(
                "Модель «{}» не поддерживается встроенным diarization runtime.",
                requested
            ),
        ));
    }

    let dir = model_dir(config);
    if dir.is_dir() {
        fs::remove_dir_all(&dir)
            .map_err(|err| (500, format!("Не удалось удалить модель: {}", err)))?;
    }

    Ok(MODEL_ID.to_string())
}

fn diarize(
    request: &HttpRequest,
    config: &RuntimeConfig,
) -> Result<DiarizationOutput, (u16, String)> {
    let multipart = parse_multipart(request)?;
    let requested_model = multipart
        .fields
        .get("model")
        .map(String::as_str)
        .unwrap_or(MODEL_ID);
    if !requested_model.eq_ignore_ascii_case(MODEL_ID) {
        return Err((
            404,
            format!(
                "Модель «{}» не поддерживается встроенным diarization runtime.",
                requested_model
            ),
        ));
    }
    if !segmentation_path(config).is_file() || !embedding_path(config).is_file() {
        return Err((404, format!("Модель «{}» ещё не скачана.", MODEL_ID)));
    }
    validate_wav_mono_16k(&multipart.file)?;
    let with_embeddings = multipart
        .fields
        .get("embeddings")
        .map(|value| {
            matches!(
                value.trim().to_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
        .unwrap_or(false);
    if with_embeddings {
        ensure_voiceprint_model(config)?;
    }

    let input_path = unique_temp_path("diarization-input", "wav");
    fs::write(&input_path, &multipart.file).map_err(|err| {
        (
            500,
            format!("Не удалось сохранить WAV для diarization: {}", err),
        )
    })?;
    let cached = multipart
        .fields
        .get("embeddings")
        .is_some_and(|v| v == "cached")
        && voiceprint_path(config)
            .metadata()
            .is_ok_and(|m| m.len() >= MIN_VOICEPRINT_BYTES);
    let result =
        run_sherpa_diarization(config, &input_path, with_embeddings || cached).or_else(|error| {
            if cached {
                run_sherpa_diarization(config, &input_path, false)
            } else {
                Err(error)
            }
        });
    let _ = fs::remove_file(&input_path);
    result
}

fn extract_embedding(
    request: &HttpRequest,
    config: &RuntimeConfig,
) -> Result<EmbeddingOutput, (u16, String)> {
    let multipart = parse_multipart(request)?;
    validate_wav_mono_16k(&multipart.file)?;
    ensure_voiceprint_model(config)?;

    let input_path = unique_temp_path("voiceprint-input", "wav");
    fs::write(&input_path, &multipart.file).map_err(|err| {
        (
            500,
            format!("Не удалось сохранить WAV для голосового профиля: {}", err),
        )
    })?;
    let result = run_embedding_script(config, &input_path);
    let _ = fs::remove_file(&input_path);
    result
}

fn run_sherpa_diarization(
    config: &RuntimeConfig,
    input_path: &Path,
    with_embeddings: bool,
) -> Result<DiarizationOutput, (u16, String)> {
    if !with_embeddings {
        if let Some(binary) = resolve_sherpa_binary() {
            return run_sherpa_binary_diarization(config, input_path, &binary);
        }
    }

    ensure_sherpa_runtime(config)?;
    run_sherpa_python_diarization(config, input_path, with_embeddings)
}

fn run_sherpa_binary_diarization(
    config: &RuntimeConfig,
    input_path: &Path,
    binary: &Path,
) -> Result<DiarizationOutput, (u16, String)> {
    let output = child_command(binary)
        .arg(format!(
            "--segmentation.pyannote-model={}",
            segmentation_path(config).to_string_lossy()
        ))
        .arg(format!(
            "--embedding.model={}",
            embedding_path(config).to_string_lossy()
        ))
        .arg(format!(
            "--clustering.cluster-threshold={CLUSTER_THRESHOLD}"
        ))
        .arg(input_path)
        .output()
        .map_err(|err| {
            (
                500,
                format!(
                    "Не удалось запустить sherpa-onnx diarization binary «{}»: {}",
                    binary.display(),
                    err
                ),
            )
        })?;

    if !output.status.success() {
        return Err((
            500,
            format!(
                "sherpa-onnx diarization завершился с ошибкой: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ),
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut turns = stdout
        .lines()
        .filter_map(parse_sherpa_turn_line)
        .collect::<Vec<_>>();
    sort_turns(&mut turns);
    if turns.is_empty() {
        return Err((
            500,
            "sherpa-onnx diarization не вернул сегменты говорящих.".to_string(),
        ));
    }

    Ok(DiarizationOutput {
        turns,
        speakers: Vec::new(),
    })
}

fn resolve_sherpa_binary() -> Option<PathBuf> {
    if let Ok(value) = env::var("TALKEE_SHERPA_DIARIZATION_BIN") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            if command_runs(&path, &["--help"]) {
                return Some(path);
            }
        }
    }

    let system_binary = PathBuf::from("sherpa-onnx-offline-speaker-diarization");
    if command_runs(&system_binary, &["--help"]) {
        return Some(system_binary);
    }

    None
}

fn ensure_sherpa_runtime(config: &RuntimeConfig) -> Result<(), (u16, String)> {
    let venv_dir = config.data_dir.join("sherpa-onnx-venv");
    prepare_sherpa_venv(&venv_dir)?;
    if validate_sherpa_python_runtime(config, &venv_python_path(&venv_dir)) {
        return Ok(());
    }

    let _ = fs::remove_dir_all(&venv_dir);
    prepare_sherpa_venv(&venv_dir)?;
    if validate_sherpa_python_runtime(config, &venv_python_path(&venv_dir)) {
        return Ok(());
    }

    Err((
        500,
        "sherpa-onnx установлен, но Python runtime для разметки говорящих не запускается."
            .to_string(),
    ))
}

/// Prepares the sherpa-onnx Python environment without requiring the
/// diarization models. Voice enrollment may happen before diarization is
/// installed; the embedding endpoint only needs the CAM++ file.
fn ensure_sherpa_python_env(config: &RuntimeConfig) -> Result<(), (u16, String)> {
    let venv_dir = config.data_dir.join("sherpa-onnx-venv");
    prepare_sherpa_venv(&venv_dir)?;
    let python = venv_python_path(&venv_dir);
    if python_imports_sherpa(&python) {
        return Ok(());
    }

    let _ = fs::remove_dir_all(&venv_dir);
    prepare_sherpa_venv(&venv_dir)?;
    if python_imports_sherpa(&python) {
        return Ok(());
    }

    Err((
        500,
        "sherpa-onnx установлен, но Python runtime для голосового профиля не запускается."
            .to_string(),
    ))
}

fn python_imports_sherpa(python: &Path) -> bool {
    child_command(python)
        .args(["-c", "import sherpa_onnx"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

fn command_runs(path: &Path, args: &[&str]) -> bool {
    child_command(path)
        .args(args)
        .output()
        .map(|output| {
            output.status.success() || !output.stderr.is_empty() || !output.stdout.is_empty()
        })
        .unwrap_or(false)
}

fn run_sherpa_python_diarization(
    config: &RuntimeConfig,
    input_path: &Path,
    with_embeddings: bool,
) -> Result<DiarizationOutput, (u16, String)> {
    let venv_dir = config.data_dir.join("sherpa-onnx-venv");
    let python = venv_python_path(&venv_dir);
    let script_path = unique_temp_path("sherpa-diarization", "py");
    fs::write(&script_path, SHERPA_PYTHON_DIARIZATION_SCRIPT).map_err(|err| {
        (
            500,
            format!("Не удалось подготовить Python diarization script: {}", err),
        )
    })?;

    let voiceprint = if with_embeddings {
        voiceprint_path(config)
    } else {
        PathBuf::from("-")
    };
    let output = child_command(&python)
        .arg(&script_path)
        .arg(segmentation_path(config))
        .arg(embedding_path(config))
        .arg(input_path)
        .arg(&voiceprint)
        .arg(if with_embeddings { "1" } else { "0" })
        .output()
        .map_err(|err| {
            (
                500,
                format!(
                    "Не удалось запустить Python diarization runtime «{}»: {}",
                    python.display(),
                    err
                ),
            )
        });
    let _ = fs::remove_file(&script_path);
    let output = output?;

    if !output.status.success() {
        return Err((
            500,
            format!(
                "sherpa-onnx diarization завершился с ошибкой: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ),
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let parsed = parse_sherpa_output(&stdout);
    if parsed.turns.is_empty() {
        return Err((
            500,
            "sherpa-onnx diarization не вернул сегменты говорящих.".to_string(),
        ));
    }
    Ok(parsed)
}

fn run_embedding_script(
    config: &RuntimeConfig,
    input_path: &Path,
) -> Result<EmbeddingOutput, (u16, String)> {
    ensure_sherpa_python_env(config)?;
    let venv_dir = config.data_dir.join("sherpa-onnx-venv");
    let python = venv_python_path(&venv_dir);
    let script_path = unique_temp_path("sherpa-voiceprint", "py");
    fs::write(&script_path, SHERPA_PYTHON_EMBEDDING_SCRIPT).map_err(|err| {
        (
            500,
            format!("Не удалось подготовить Python voiceprint script: {}", err),
        )
    })?;

    let output = child_command(&python)
        .arg(&script_path)
        .arg(voiceprint_path(config))
        .arg(input_path)
        .output()
        .map_err(|err| {
            (
                500,
                format!(
                    "Не удалось запустить Python voiceprint runtime «{}»: {}",
                    python.display(),
                    err
                ),
            )
        });
    let _ = fs::remove_file(&script_path);
    let output = output?;

    if !output.status.success() {
        return Err((
            500,
            format!(
                "Голосовой профиль завершился с ошибкой: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ),
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut parsed = stdout
        .lines()
        .rev()
        .find_map(|line| serde_json::from_str::<EmbeddingOutput>(line.trim()).ok())
        .ok_or_else(|| (500, "Voiceprint runtime не вернул embedding.".to_string()))?;
    normalize_embedding(&mut parsed.embedding);
    if parsed.embedding.is_empty() {
        return Err((
            500,
            "Voiceprint runtime вернул пустой embedding.".to_string(),
        ));
    }
    if parsed.dim == 0 {
        parsed.dim = parsed.embedding.len();
    }
    Ok(parsed)
}

fn parse_sherpa_output(stdout: &str) -> DiarizationOutput {
    let mut output = DiarizationOutput::default();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if let Some(json_line) = trimmed.strip_prefix("TALKEE_JSON ") {
            match serde_json::from_str::<SherpaJsonLine>(json_line) {
                Ok(SherpaJsonLine::Turn {
                    start,
                    end,
                    speaker_id,
                }) if end > start && !speaker_id.trim().is_empty() => {
                    output.turns.push(SpeakerTurn {
                        start,
                        end,
                        speaker_id: speaker_id.trim().to_uppercase(),
                    });
                }
                Ok(SherpaJsonLine::Speaker {
                    id,
                    embedding,
                    speech_seconds,
                }) if !id.trim().is_empty() && !embedding.is_empty() => {
                    let mut embedding = embedding;
                    normalize_embedding(&mut embedding);
                    output.speakers.push(SpeakerEmbedding {
                        id: id.trim().to_uppercase(),
                        embedding,
                        speech_seconds,
                    });
                }
                _ => {}
            }
            continue;
        }
        if let Some(turn) = parse_sherpa_turn_line(trimmed) {
            output.turns.push(turn);
        }
    }
    sort_turns(&mut output.turns);
    output
}

fn sort_turns(turns: &mut [SpeakerTurn]) {
    turns.sort_by(|a, b| {
        a.start
            .partial_cmp(&b.start)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
}

fn normalize_embedding(embedding: &mut [f32]) {
    let norm = embedding
        .iter()
        .map(|value| f64::from(*value) * f64::from(*value))
        .sum::<f64>()
        .sqrt();
    if norm <= f64::EPSILON {
        return;
    }
    for value in embedding {
        *value = (f64::from(*value) / norm) as f32;
    }
}

fn validate_sherpa_python_runtime(config: &RuntimeConfig, python: &Path) -> bool {
    child_command(python)
        .arg("-c")
        .arg(SHERPA_PYTHON_VALIDATE_SCRIPT)
        .arg(segmentation_path(config))
        .arg(embedding_path(config))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

fn prepare_sherpa_venv(venv_dir: &Path) -> Result<(), (u16, String)> {
    let venv_python = venv_python_path(venv_dir);
    let mut force_portable_python = false;

    if venv_dir.is_dir() && !venv_is_usable(&venv_python) {
        fs::remove_dir_all(venv_dir).map_err(|err| {
            (
                500,
                format!(
                    "Не удалось очистить поврежденный sherpa-onnx Python venv: {}",
                    err
                ),
            )
        })?;
        force_portable_python = true;
    }

    if !venv_python.is_file() {
        if let Err(first_error) = create_sherpa_venv(venv_dir, force_portable_python) {
            if force_portable_python {
                return Err(first_error);
            }
            let _ = fs::remove_dir_all(venv_dir);
            if let Err(second_error) = create_sherpa_venv(venv_dir, true) {
                return Err((
                    500,
                    format!(
                        "{}\nПовтор через встроенный Python runtime тоже не удался: {}",
                        first_error.1, second_error.1
                    ),
                ));
            }
        }
    }

    if let Err(first_error) = install_sherpa_dependencies(&venv_python) {
        let _ = fs::remove_dir_all(venv_dir);
        create_sherpa_venv(venv_dir, true)?;
        if let Err(second_error) = install_sherpa_dependencies(&venv_python_path(venv_dir)) {
            return Err((
                500,
                format!(
                    "Не удалось установить sherpa-onnx dependencies: {}\nПовтор через встроенный Python runtime тоже не удался: {}",
                    first_error, second_error
                ),
            ));
        }
    }

    Ok(())
}

fn create_sherpa_venv(venv_dir: &Path, force_portable_python: bool) -> Result<(), (u16, String)> {
    let python = if force_portable_python {
        install_portable_python(venv_dir)?
    } else {
        find_system_python()
            .map(Ok)
            .unwrap_or_else(|| install_portable_python(venv_dir))?
    };
    let output = child_command(&python)
        .args(["-m", "venv"])
        .arg(venv_dir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|err| {
            (
                500,
                format!("Не удалось создать Python venv для sherpa-onnx: {}", err),
            )
        })?;
    if !output.status.success() {
        return Err((
            500,
            format!(
                "Не удалось создать Python venv для sherpa-onnx: {}",
                command_output_message(
                    &output,
                    "python -m venv завершился без диагностического текста. На Debian/Ubuntu установите пакет python3.12-venv."
                )
            ),
        ));
    }

    Ok(())
}

fn install_sherpa_dependencies(venv_python: &Path) -> Result<(), String> {
    let package = format!("sherpa-onnx=={}", SHERPA_ONNX_VERSION);
    let output = child_command(venv_python)
        .args(["-m", "pip", "install", "--upgrade", "pip", &package])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|err| format!("Не удалось установить sherpa-onnx dependencies: {}", err))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(command_output_message(
            &output,
            "python -m pip завершился без диагностического текста. Проверьте, что в Python venv доступен pip.",
        ))
    }
}

fn command_output_message(output: &std::process::Output, fallback: &str) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    match (stderr.is_empty(), stdout.is_empty()) {
        (false, false) => format!("{}\n{}", stderr, stdout),
        (false, true) => stderr,
        (true, false) => stdout,
        (true, true) => fallback.to_string(),
    }
}

fn venv_bin_dir(venv_dir: &Path) -> PathBuf {
    if cfg!(windows) {
        venv_dir.join("Scripts")
    } else {
        venv_dir.join("bin")
    }
}

fn venv_python_path(venv_dir: &Path) -> PathBuf {
    if cfg!(windows) {
        venv_bin_dir(venv_dir).join("python.exe")
    } else {
        venv_bin_dir(venv_dir).join("python")
    }
}

fn venv_is_usable(python: &Path) -> bool {
    python_is_supported_path(python)
        && child_command(python)
            .args(["-c", "import pip, pyexpat, xml.parsers.expat"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
}

fn find_system_python() -> Option<String> {
    env::var("TALKEE_SHERPA_PYTHON")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .filter(|value| python_is_supported(value))
        .filter(|value| python_supports_venv(value))
        .or_else(|| {
            // On Windows the versioned `python3.x` names are usually Microsoft
            // Store stubs; `python` and the `py` launcher are the real entries.
            let candidates: &[&str] = if cfg!(windows) {
                &["python", "py"]
            } else {
                &[
                    "python3.12",
                    "python3.11",
                    "python3.10",
                    "python3.13",
                    "python3",
                    "python",
                ]
            };
            candidates
                .iter()
                .copied()
                .find(|candidate| python_is_supported(candidate) && python_supports_venv(candidate))
                .map(str::to_string)
        })
}

fn install_portable_python(venv_dir: &Path) -> Result<String, (u16, String)> {
    let engine_dir = venv_dir
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| env::temp_dir().join("talkee-diarize-python"));
    let python_path = portable_python_path(&engine_dir);
    if python_path.is_file() && python_is_supported_path(&python_path) {
        return Ok(python_path.to_string_lossy().to_string());
    }

    let asset = portable_python_asset().ok_or_else(|| {
        (
            500,
            format!(
                "Для этой платформы нет встроенного Python runtime: {}.",
                platform_target()
            ),
        )
    })?;
    let install_dir = portable_python_dir(&engine_dir);
    let temp_dir = engine_dir.join(format!(
        "python-download-{}",
        REQUEST_COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    let archive_path = engine_dir.join(format!(
        "python-{}-{}.tar.gz.download",
        PORTABLE_PYTHON_VERSION,
        platform_target()
    ));
    let _ = fs::remove_dir_all(&temp_dir);
    fs::create_dir_all(&temp_dir).map_err(|err| {
        (
            500,
            format!(
                "Не удалось подготовить временную папку Python runtime: {}",
                err
            ),
        )
    })?;

    let bytes = reqwest::blocking::get(asset.url)
        .and_then(|response| response.error_for_status())
        .map_err(|err| {
            (
                502,
                format!("Не удалось скачать встроенный Python runtime: {}", err),
            )
        })?
        .bytes()
        .map_err(|err| {
            (
                502,
                format!("Не удалось прочитать встроенный Python runtime: {}", err),
            )
        })?;
    verify_sha256(&bytes, asset.sha256)?;
    fs::write(&archive_path, &bytes).map_err(|err| {
        (
            500,
            format!("Не удалось сохранить встроенный Python runtime: {}", err),
        )
    })?;

    // bsdtar ships with Windows (System32\tar.exe) and auto-detects the
    // gzip tarball via `-xf`; macOS keeps the explicit `/usr/bin/tar -xzf`.
    let tar_program = if cfg!(windows) { "tar" } else { "/usr/bin/tar" };
    let tar_flag = if cfg!(windows) { "-xf" } else { "-xzf" };
    let output = child_command(tar_program)
        .args([
            tar_flag,
            &archive_path.to_string_lossy(),
            "-C",
            &temp_dir.to_string_lossy(),
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|err| {
            (
                500,
                format!("Не удалось распаковать встроенный Python runtime: {}", err),
            )
        })?;
    if !output.status.success() {
        let _ = fs::remove_file(&archive_path);
        let _ = fs::remove_dir_all(&temp_dir);
        return Err((
            500,
            format!(
                "Не удалось распаковать встроенный Python runtime: {}",
                String::from_utf8_lossy(&output.stderr)
            ),
        ));
    }

    let extracted_python_dir = temp_dir.join("python");
    if !extracted_python_dir.is_dir() {
        let _ = fs::remove_file(&archive_path);
        let _ = fs::remove_dir_all(&temp_dir);
        return Err((
            500,
            "Архив встроенного Python runtime имеет неожиданную структуру.".to_string(),
        ));
    }

    let _ = fs::remove_dir_all(&install_dir);
    fs::rename(&extracted_python_dir, &install_dir).map_err(|err| {
        (
            500,
            format!("Не удалось установить встроенный Python runtime: {}", err),
        )
    })?;
    let _ = fs::remove_file(&archive_path);
    let _ = fs::remove_dir_all(&temp_dir);

    if python_path.is_file() && python_is_supported_path(&python_path) {
        Ok(python_path.to_string_lossy().to_string())
    } else {
        Err((
            500,
            "Встроенный Python runtime установлен, но не запускается.".to_string(),
        ))
    }
}

fn portable_python_dir(engine_dir: &Path) -> PathBuf {
    engine_dir.join(format!(
        "python-{}-{}-{}",
        PORTABLE_PYTHON_VERSION,
        PORTABLE_PYTHON_RELEASE,
        platform_target()
    ))
}

fn portable_python_path(engine_dir: &Path) -> PathBuf {
    // The install_only Windows layout puts python.exe at the archive root;
    // the macOS layout keeps it under bin/.
    if cfg!(windows) {
        portable_python_dir(engine_dir).join("python.exe")
    } else {
        portable_python_dir(engine_dir).join("bin").join("python3")
    }
}

fn portable_python_asset() -> Option<&'static PortablePythonAsset> {
    let target = platform_target();
    PORTABLE_PYTHON_ASSETS
        .iter()
        .find(|asset| asset.target == target)
}

fn platform_target() -> &'static str {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "aarch64-apple-darwin",
        ("macos", "x86_64") => "x86_64-apple-darwin",
        ("windows", "x86_64") => "x86_64-pc-windows-msvc",
        _ => "unsupported",
    }
}

fn verify_sha256(bytes: &[u8], expected: &str) -> Result<(), (u16, String)> {
    let actual = hex::encode(Sha256::digest(bytes));
    if actual.eq_ignore_ascii_case(expected.trim()) {
        Ok(())
    } else {
        Err((
            502,
            "Встроенный Python runtime не прошел проверку целостности.".to_string(),
        ))
    }
}

fn python_is_supported(name: &str) -> bool {
    let output = child_command(name)
        .args([
            "-c",
            "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output();
    let Ok(output) = output else {
        return false;
    };
    if !output.status.success() {
        return false;
    }

    let version = String::from_utf8_lossy(&output.stdout);
    let Some((major, minor)) = parse_python_version(&version) else {
        return false;
    };

    major == 3 && (10..=13).contains(&minor)
}

fn python_supports_venv(name: &str) -> bool {
    child_command(name)
        .args(["-c", "import venv, ensurepip, pyexpat, xml.parsers.expat"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

fn python_is_supported_path(path: &Path) -> bool {
    let output = child_command(path)
        .args([
            "-c",
            "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output();
    let Ok(output) = output else {
        return false;
    };
    if !output.status.success() {
        return false;
    }

    let version = String::from_utf8_lossy(&output.stdout);
    let Some((major, minor)) = parse_python_version(&version) else {
        return false;
    };

    major == 3 && (10..=13).contains(&minor)
}

fn parse_python_version(value: &str) -> Option<(u32, u32)> {
    let trimmed = value.trim();
    let (major, minor) = trimmed.split_once('.')?;
    Some((major.parse().ok()?, minor.parse().ok()?))
}

fn parse_sherpa_turn_line(line: &str) -> Option<SpeakerTurn> {
    let trimmed = line.trim();
    let parts = trimmed.split_whitespace().collect::<Vec<_>>();
    if parts.len() != 4 || parts[1] != "--" {
        return None;
    }
    let start = parts[0].parse::<f64>().ok()?;
    let end = parts[2].parse::<f64>().ok()?;
    let speaker_id = parts[3]
        .trim()
        .replace("speaker_", "SPEAKER_")
        .to_uppercase();
    if end <= start || !speaker_id.starts_with("SPEAKER_") {
        return None;
    }

    Some(SpeakerTurn {
        start,
        end,
        speaker_id,
    })
}

fn validate_wav_mono_16k(bytes: &[u8]) -> Result<(), (u16, String)> {
    let reader = WavReader::new(Cursor::new(bytes))
        .map_err(|err| (400, format!("Diarization ожидает WAV audio: {}", err)))?;
    let spec = reader.spec();
    if spec.sample_rate != 16000 {
        return Err((400, "WAV должен быть 16 kHz.".to_string()));
    }
    if spec.channels != 1 {
        return Err((400, "WAV должен быть mono.".to_string()));
    }
    if spec.bits_per_sample != 16 {
        return Err((400, "WAV должен быть PCM 16-bit.".to_string()));
    }
    Ok(())
}

fn parse_multipart(request: &HttpRequest) -> Result<MultipartData, (u16, String)> {
    let content_type = request.headers.get("content-type").ok_or_else(|| {
        (
            400,
            "Для локального diarization нужен multipart/form-data.".to_string(),
        )
    })?;
    let boundary = content_type
        .split(';')
        .map(str::trim)
        .find_map(|part| part.strip_prefix("boundary="))
        .map(|value| value.trim_matches('"').to_string())
        .ok_or_else(|| (400, "Не найден multipart boundary.".to_string()))?;
    let delimiter = format!("--{}", boundary);
    let mut fields = HashMap::new();
    let mut file = Vec::new();

    for raw_part in split_by_subsequence(&request.body, delimiter.as_bytes()) {
        let part = trim_part(raw_part);
        if part.is_empty() || part == b"--" {
            continue;
        }
        let Some(header_end) = find_subsequence(part, b"\r\n\r\n") else {
            continue;
        };
        let header = String::from_utf8_lossy(&part[..header_end]);
        // `trim_part` already removed the boundary separator. A second trim
        // would corrupt file bytes that legitimately end in LF or CRLF.
        let body = &part[header_end + 4..];
        let name = header
            .lines()
            .find(|line| line.to_lowercase().starts_with("content-disposition:"))
            .and_then(extract_multipart_name);

        match name.as_deref() {
            Some("file") => file = body.to_vec(),
            Some(name) => {
                fields.insert(name.to_string(), String::from_utf8_lossy(body).to_string());
            }
            None => {}
        }
    }

    if file.is_empty() {
        return Err((400, "В запросе нет аудиофайла.".to_string()));
    }

    Ok(MultipartData { fields, file })
}

fn extract_multipart_name(line: &str) -> Option<String> {
    line.split(';').map(str::trim).find_map(|part| {
        part.strip_prefix("name=")
            .map(|value| value.trim_matches('"').to_string())
    })
}

fn unique_temp_path(prefix: &str, extension: &str) -> PathBuf {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    let pid = std::process::id();
    env::temp_dir().join(format!(
        "talkee-{}-{}-{}.{}",
        prefix,
        pid,
        now,
        extension.trim_start_matches('.')
    ))
}

fn split_by_subsequence<'a>(bytes: &'a [u8], needle: &[u8]) -> Vec<&'a [u8]> {
    let mut parts = Vec::new();
    let mut start = 0;
    while let Some(relative) = find_subsequence(&bytes[start..], needle) {
        parts.push(&bytes[start..start + relative]);
        start += relative + needle.len();
    }
    parts.push(&bytes[start..]);
    parts
}

fn trim_part(bytes: &[u8]) -> &[u8] {
    let bytes = bytes.strip_prefix(b"\r\n").unwrap_or(bytes);
    trim_trailing_crlf(bytes)
}

fn trim_trailing_crlf(bytes: &[u8]) -> &[u8] {
    bytes
        .strip_suffix(b"\r\n")
        .or_else(|| bytes.strip_suffix(b"\n"))
        .unwrap_or(bytes)
}

fn find_subsequence(bytes: &[u8], needle: &[u8]) -> Option<usize> {
    bytes
        .windows(needle.len())
        .position(|window| window == needle)
}

fn write_json(stream: &mut TcpStream, status: u16, body: String) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        _ => "Internal Server Error",
    };
    let response = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        status,
        reason,
        body.len(),
        body
    );
    stream.write_all(response.as_bytes())
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;

    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[index + 1..index + 3]) {
                if let Ok(byte) = u8::from_str_radix(hex, 16) {
                    decoded.push(byte);
                    index += 3;
                    continue;
                }
            }
        }
        decoded.push(bytes[index]);
        index += 1;
    }

    String::from_utf8_lossy(&decoded).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_json_turns_and_cluster_embeddings() {
        let stdout = concat!(
            "TALKEE_JSON {\"type\":\"turn\",\"start\":0.0,\"end\":1.2,\"speakerId\":\"SPEAKER_00\"}\n",
            "TALKEE_JSON {\"type\":\"turn\",\"start\":1.5,\"end\":2.0,\"speakerId\":\"SPEAKER_01\"}\n",
            "TALKEE_JSON {\"type\":\"speaker\",\"id\":\"SPEAKER_00\",\"embedding\":[3.0,4.0],\"speechSeconds\":9.5}\n",
        );
        let parsed = parse_sherpa_output(stdout);
        assert_eq!(parsed.turns.len(), 2);
        assert_eq!(parsed.speakers.len(), 1);
        assert_eq!(parsed.speakers[0].speech_seconds, 9.5);
        assert!((parsed.speakers[0].embedding[0] - 0.6).abs() < 1e-6);
        assert!((parsed.speakers[0].embedding[1] - 0.8).abs() < 1e-6);
    }

    #[test]
    fn ignores_malformed_json_and_keeps_old_binary_lines() {
        let stdout = concat!(
            "TALKEE_JSON {\"type\":\"speaker\"\n",
            "0.100 -- 2.300 SPEAKER_03\n",
        );
        let parsed = parse_sherpa_output(stdout);
        assert_eq!(parsed.turns.len(), 1);
        assert_eq!(parsed.turns[0].speaker_id, "SPEAKER_03");
        assert!(parsed.speakers.is_empty());
    }

    #[test]
    fn sorts_turns_by_start_time() {
        let stdout = concat!(
            "TALKEE_JSON {\"type\":\"turn\",\"start\":5.0,\"end\":6.0,\"speakerId\":\"SPEAKER_01\"}\n",
            "TALKEE_JSON {\"type\":\"turn\",\"start\":1.0,\"end\":2.0,\"speakerId\":\"SPEAKER_00\"}\n",
        );
        let parsed = parse_sherpa_output(stdout);
        assert_eq!(parsed.turns[0].start, 1.0);
        assert_eq!(parsed.turns[1].start, 5.0);
    }

    #[test]
    fn multipart_preserves_file_bytes_that_end_like_a_line_break() {
        for audio in [vec![0x01, 0x02, 0x0A], vec![0x01, 0x02, 0x0D, 0x0A]] {
            let mut body = Vec::new();
            body.extend_from_slice(
                b"--test-boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"unit.wav\"\r\nContent-Type: audio/wav\r\n\r\n",
            );
            body.extend_from_slice(&audio);
            body.extend_from_slice(
                b"\r\n--test-boundary\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nsherpa\r\n--test-boundary--\r\n",
            );
            let multipart = parse_multipart(&HttpRequest {
                method: "POST".to_string(),
                path: "/v1/audio/diarization".to_string(),
                headers: HashMap::from([(
                    "content-type".to_string(),
                    "multipart/form-data; boundary=test-boundary".to_string(),
                )]),
                body,
            })
            .expect("multipart body");

            assert_eq!(multipart.file, audio);
            assert_eq!(
                multipart.fields.get("model").map(String::as_str),
                Some("sherpa")
            );
        }
    }
}
