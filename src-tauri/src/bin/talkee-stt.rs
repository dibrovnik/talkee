// Sidecars are spawned by the GUI app; a Windows GUI subsystem binary never
// flashes a console window while stdio pipes keep working normally.
#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
compile_error!("talkee supports macOS and Windows only");

use hound::WavReader;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::{Cursor, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Once, OnceLock};
use std::time::{Duration, Instant, SystemTime};
use transcribe_cpp::{
    CommitPolicy, ExtSlot, Model, MoonshineStreamingOptions, ParakeetBufferedStreamOptions,
    ParakeetStreamOptions, RunExtension, RunOptions, SessionOptions, Stream, StreamExtension,
    StreamOptions, TimestampKind, VoxtralRealtimeStreamOptions, WhisperRunOptions,
};

const SERVER_NAME: &str = "talkee-stt";
const RUNTIME_API_VERSION: u32 = 3;
const MAX_REQUEST_BYTES: usize = 128 * 1024 * 1024;
const WHISPER_RUN_EXT_KIND: u32 = 0x4E524857;
const PARAKEET_STREAM_EXT_KIND: u32 = 0x54534B50;
const PARAKEET_BUFFERED_STREAM_EXT_KIND: u32 = 0x53424B50;
const MOONSHINE_STREAMING_EXT_KIND: u32 = 0x5453534D;
const VOXTRAL_REALTIME_EXT_KIND: u32 = 0x54535256;
const IDLE_UNLOAD_DEFAULT_SECS: u64 = 600;
const IDLE_UNLOAD_CHECK_INTERVAL_SECS: u64 = 30;
static INIT_TRANSCRIBE_CPP: Once = Once::new();

#[derive(Clone)]
struct RuntimeConfig {
    host: String,
    port: u16,
    data_dir: PathBuf,
    models_dir: PathBuf,
    idle_unload_secs: u64,
}

struct HttpRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

struct WhisperModel {
    id: &'static str,
    aliases: &'static [&'static str],
    file_name: &'static str,
    gguf_file_name: &'static str,
    url: &'static str,
    supports_streaming: bool,
}

struct MultipartData {
    fields: HashMap<String, String>,
    file: Vec<u8>,
}

#[derive(Serialize)]
struct StreamingTranscriptionEvent<'a> {
    status: &'a str,
    text: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<&'a str>,
}

const WHISPER_MODELS: &[WhisperModel] = &[
    WhisperModel {
        id: "whisper-tiny",
        aliases: &[
            "tiny",
            "Systran/faster-whisper-tiny",
            "openai/whisper-tiny",
            "whisper-tiny-q4_k.gguf",
        ],
        file_name: "whisper-tiny-q4_k.gguf",
        gguf_file_name: "whisper-tiny-q4_k.gguf",
        url: "https://huggingface.co/oxide-lab/whisper-tiny-GGUF/resolve/main/whisper.cpp/whisper-tiny-q4_k.gguf",
        supports_streaming: false,
    },
    WhisperModel {
        id: "whisper-base",
        aliases: &[
            "base",
            "Systran/faster-whisper-base",
            "openai/whisper-base",
            "whisper-base-q4_k.gguf",
        ],
        file_name: "whisper-base-q4_k.gguf",
        gguf_file_name: "whisper-base-q4_k.gguf",
        url: "https://huggingface.co/oxide-lab/whisper-base-GGUF/resolve/main/whisper.cpp/whisper-base-q4_k.gguf",
        supports_streaming: false,
    },
    WhisperModel {
        id: "whisper-small",
        aliases: &[
            "small",
            "Systran/faster-whisper-small",
            "openai/whisper-small",
            "whisper-small-q4_k.gguf",
        ],
        file_name: "whisper-small-q4_k.gguf",
        gguf_file_name: "whisper-small-q4_k.gguf",
        url: "https://huggingface.co/oxide-lab/whisper-small-GGUF/resolve/main/whisper.cpp/whisper-small-q4_k.gguf",
        supports_streaming: false,
    },
    WhisperModel {
        id: "whisper-medium",
        aliases: &[
            "medium",
            "Systran/faster-whisper-medium",
            "openai/whisper-medium",
            "whisper-medium-q4_k.gguf",
        ],
        file_name: "whisper-medium-q4_k.gguf",
        gguf_file_name: "whisper-medium-q4_k.gguf",
        url: "https://huggingface.co/oxide-lab/whisper-medium-GGUF/resolve/main/whisper.cpp/whisper-medium-q4_k.gguf",
        supports_streaming: false,
    },
    WhisperModel {
        id: "whisper-large-v3",
        aliases: &[
            "large-v3",
            "Systran/faster-whisper-large-v3",
            "openai/whisper-large-v3",
            "whisper-large-v3-q4_k.gguf",
        ],
        file_name: "whisper-large-v3-q4_k.gguf",
        gguf_file_name: "whisper-large-v3-q4_k.gguf",
        url: "https://huggingface.co/oxide-lab/whisper-large-v3-GGUF/resolve/main/whisper.cpp/whisper-large-v3-q4_k.gguf",
        supports_streaming: false,
    },
    WhisperModel {
        id: "whisper-large-v3-turbo",
        aliases: &[
            "large-v3-turbo",
            "Systran/faster-whisper-large-v3-turbo",
            "mlx-community/whisper-large-v3-turbo-4bit",
            "openai/whisper-large-v3-turbo",
            "whisper-large-v3-turbo-q4_k.gguf",
        ],
        file_name: "whisper-large-v3-turbo-q4_k.gguf",
        gguf_file_name: "whisper-large-v3-turbo-q4_k.gguf",
        url: "https://huggingface.co/oxide-lab/whisper-large-v3-turbo-GGUF/resolve/main/whisper.cpp/whisper-large-v3-turbo-q4_k.gguf",
        supports_streaming: false,
    },
    WhisperModel {
        id: "nvidia/parakeet-tdt-0.6b-v3",
        aliases: &[
            "mlx-community/parakeet-tdt-0.6b-v3",
            "parakeet-tdt-06b-v3",
            "parakeet-tdt-0.6b-v3",
            "parakeet-tdt-0.6b-v3-Q8_0.gguf",
        ],
        file_name: "parakeet-tdt-0.6b-v3-Q8_0.gguf",
        gguf_file_name: "parakeet-tdt-0.6b-v3-Q8_0.gguf",
        url: "https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/resolve/main/parakeet-tdt-0.6b-v3-Q8_0.gguf",
        supports_streaming: false,
    },
    WhisperModel {
        id: "nvidia/parakeet-tdt-0.6b-v2",
        aliases: &[
            "mlx-community/parakeet-tdt-0.6b-v2",
            "parakeet-tdt-06b-v2",
            "parakeet-tdt-0.6b-v2",
            "parakeet-tdt-0.6b-v2-Q8_0.gguf",
        ],
        file_name: "parakeet-tdt-0.6b-v2-Q8_0.gguf",
        gguf_file_name: "parakeet-tdt-0.6b-v2-Q8_0.gguf",
        url: "https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v2-gguf/resolve/main/parakeet-tdt-0.6b-v2-Q8_0.gguf",
        supports_streaming: false,
    },
    WhisperModel {
        id: "nvidia/nemotron-3.5-asr-streaming-0.6b",
        aliases: &[
            "nemotron-35-asr-streaming-06b",
            "nemotron-3.5-asr-streaming-0.6b",
            "nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf",
        ],
        file_name: "nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf",
        gguf_file_name: "nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf",
        url: "https://huggingface.co/handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf/resolve/main/nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf",
        supports_streaming: true,
    },
    WhisperModel {
        id: "nvidia/nemotron-speech-streaming-en-0.6b",
        aliases: &[
            "nemotron-speech-streaming-en-06b",
            "nemotron-speech-streaming-en-0.6b",
            "nemotron-speech-streaming-en-0.6b-Q8_0.gguf",
        ],
        file_name: "nemotron-speech-streaming-en-0.6b-Q8_0.gguf",
        gguf_file_name: "nemotron-speech-streaming-en-0.6b-Q8_0.gguf",
        url: "https://huggingface.co/handy-computer/nemotron-speech-streaming-en-0.6b-gguf/resolve/main/nemotron-speech-streaming-en-0.6b-Q8_0.gguf",
        supports_streaming: true,
    },
    WhisperModel {
        id: "moonshine-streaming-tiny",
        aliases: &["moonshine-streaming-tiny-Q8_0.gguf"],
        file_name: "moonshine-streaming-tiny-Q8_0.gguf",
        gguf_file_name: "moonshine-streaming-tiny-Q8_0.gguf",
        url: "https://huggingface.co/handy-computer/moonshine-streaming-tiny-gguf/resolve/main/moonshine-streaming-tiny-Q8_0.gguf",
        supports_streaming: true,
    },
    WhisperModel {
        id: "moonshine-streaming-small",
        aliases: &["moonshine-streaming-small-Q8_0.gguf"],
        file_name: "moonshine-streaming-small-Q8_0.gguf",
        gguf_file_name: "moonshine-streaming-small-Q8_0.gguf",
        url: "https://huggingface.co/handy-computer/moonshine-streaming-small-gguf/resolve/main/moonshine-streaming-small-Q8_0.gguf",
        supports_streaming: true,
    },
    WhisperModel {
        id: "Qwen/Qwen3-ASR-0.6B",
        aliases: &[
            "qwen3-asr-06b",
            "Qwen3-ASR-0.6B",
            "qwen3-asr-0.6b",
            "Qwen3-ASR-0.6B-Q8_0.gguf",
        ],
        file_name: "Qwen3-ASR-0.6B-Q8_0.gguf",
        gguf_file_name: "Qwen3-ASR-0.6B-Q8_0.gguf",
        url: "https://huggingface.co/handy-computer/Qwen3-ASR-0.6B-gguf/resolve/main/Qwen3-ASR-0.6B-Q8_0.gguf",
        supports_streaming: false,
    },
    WhisperModel {
        id: "ai-sage/GigaAM-v3",
        aliases: &[
            "gigaam-v3",
            "gigaam-v3-e2e-rnnt",
            "gigaam-v3-e2e-rnnt-Q4_K_M.gguf",
        ],
        file_name: "gigaam-v3-e2e-rnnt-Q4_K_M.gguf",
        gguf_file_name: "gigaam-v3-e2e-rnnt-Q4_K_M.gguf",
        url: "https://huggingface.co/handy-computer/gigaam-v3-e2e-rnnt-gguf/resolve/main/gigaam-v3-e2e-rnnt-Q4_K_M.gguf",
        supports_streaming: false,
    },
];

fn main() {
    init_transcribe_cpp();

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
    spawn_idle_model_unloader(Duration::from_secs(config.idle_unload_secs));
    for stream in listener.incoming() {
        match stream {
            Ok(stream) => {
                let connection_config = config.clone();
                if let Err(error) = std::thread::Builder::new()
                    .name("talkee-stt-connection".to_string())
                    .spawn(move || handle_connection(stream, &connection_config))
                {
                    eprintln!("failed to spawn connection worker: {}", error);
                }
            }
            Err(err) => eprintln!("connection error: {}", err),
        }
    }
}

fn parse_args() -> RuntimeConfig {
    let mut host = "127.0.0.1".to_string();
    let mut port = 8000;
    let mut data_dir = default_data_dir();
    let mut custom_models_dir: Option<PathBuf> = None;
    let mut idle_unload_secs = IDLE_UNLOAD_DEFAULT_SECS;

    let mut args = env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--host" => {
                if let Some(value) = args.next() {
                    host = value;
                }
            }
            "--port" => {
                if let Some(value) = args.next() {
                    port = value.parse().unwrap_or(port);
                }
            }
            "--data-dir" => {
                if let Some(value) = args.next() {
                    data_dir = PathBuf::from(value);
                }
            }
            "--models-dir" => {
                if let Some(value) = args.next() {
                    custom_models_dir = Some(PathBuf::from(value));
                }
            }
            "--idle-unload-secs" => {
                if let Some(value) = args.next() {
                    idle_unload_secs = value.parse().unwrap_or(idle_unload_secs);
                }
            }
            _ => {}
        }
    }

    let models_dir = custom_models_dir.unwrap_or_else(|| data_dir.join("models"));

    RuntimeConfig {
        host,
        port,
        data_dir,
        models_dir,
        idle_unload_secs,
    }
}

fn default_data_dir() -> PathBuf {
    if cfg!(windows) {
        env::var("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| env::temp_dir())
            .join("com.talkee.app")
            .join("local-stt")
    } else {
        env::var("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|_| env::temp_dir())
            .join("Library")
            .join("Application Support")
            .join("com.talkee.app")
            .join("local-stt")
    }
}

fn handle_connection(mut stream: TcpStream, config: &RuntimeConfig) {
    let request = match read_request(&mut stream) {
        Ok(request) => request,
        Err(message) => {
            let _ = write_json(&mut stream, 400, json!({ "error": message }).to_string());
            return;
        }
    };

    if is_live_transcription_request(&request) {
        if let Err((status, message)) = transcribe_live(&request, config, &mut stream) {
            let _ = write_json(
                &mut stream,
                status,
                json!({ "error": { "message": message, "type": "local_stt_error" } }).to_string(),
            );
        }
        return;
    }

    if is_streaming_transcription_request(&request) {
        if let Err((status, message)) = transcribe_streaming(&request, config, &mut stream) {
            let _ = write_json(
                &mut stream,
                status,
                json!({ "error": { "message": message, "type": "local_stt_error" } }).to_string(),
            );
        }
        return;
    }

    let response = route_request(&request, config);
    let _ = write_json(&mut stream, response.0, response.1);
}

fn read_request(stream: &mut TcpStream) -> Result<HttpRequest, String> {
    let mut buffer = Vec::new();
    let mut temp = [0u8; 8192];
    let header_end;

    loop {
        let bytes_read = stream
            .read(&mut temp)
            .map_err(|err| format!("read error: {}", err))?;
        if bytes_read == 0 {
            return Err("empty request".to_string());
        }
        buffer.extend_from_slice(&temp[..bytes_read]);
        if buffer.len() > MAX_REQUEST_BYTES {
            return Err("request too large".to_string());
        }
        if let Some(index) = find_subsequence(&buffer, b"\r\n\r\n") {
            header_end = index + 4;
            break;
        }
    }

    let header_text = String::from_utf8_lossy(&buffer[..header_end]);
    let mut lines = header_text.lines();
    let first_line = lines.next().ok_or_else(|| "bad request".to_string())?;
    let mut first_parts = first_line.split_whitespace();
    let method = first_parts
        .next()
        .ok_or_else(|| "missing method".to_string())?
        .to_string();
    let path = first_parts
        .next()
        .ok_or_else(|| "missing path".to_string())?
        .to_string();

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((key, value)) = line.split_once(':') {
            headers.insert(key.trim().to_lowercase(), value.trim().to_string());
        }
    }

    let content_length = headers
        .get("content-length")
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(0);
    let path_only = path.split('?').next().unwrap_or(&path);
    let is_live_request = method == "POST" && path_only == "/v1/audio/transcriptions/live";

    if is_live_request {
        return Ok(HttpRequest {
            method,
            path,
            headers,
            body: buffer[header_end..].to_vec(),
        });
    }

    while buffer.len() < header_end + content_length {
        let bytes_read = stream
            .read(&mut temp)
            .map_err(|err| format!("read body error: {}", err))?;
        if bytes_read == 0 {
            break;
        }
        buffer.extend_from_slice(&temp[..bytes_read]);
        if buffer.len() > MAX_REQUEST_BYTES {
            return Err("request too large".to_string());
        }
    }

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
        ("OPTIONS", "/v1/audio/transcriptions/stream" | "/v1/audio/transcriptions/live") => (
            200,
            json!({
                "status": "ok",
                "runtime": SERVER_NAME,
                "api_version": RUNTIME_API_VERSION,
                "route": path
            })
            .to_string(),
        ),
        ("GET", "/health") => (
            200,
            json!({
                "status": "ok",
                "runtime": SERVER_NAME,
                "engine": "transcribe.cpp",
                "api_version": RUNTIME_API_VERSION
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
        ("POST", "/v1/audio/transcriptions") => match transcribe(request, config) {
            Ok(body) => (200, body),
            Err((status, message)) => (
                status,
                json!({ "error": { "message": message, "type": "local_stt_error" } }).to_string(),
            ),
        },
        ("POST", "/v1/warmup") => match warmup_model(request, config) {
            Ok(body) => (200, body),
            Err((status, message)) => (
                status,
                json!({ "error": { "message": message, "type": "local_stt_error" } }).to_string(),
            ),
        },
        ("GET", "/v1/status") => {
            let cache = model_cache()
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let (loaded_model, last_used_secs) = match cache.status() {
                Some((label, secs)) => (json!(label), json!(secs)),
                None => (json!(null), json!(null)),
            };
            (
                200,
                json!({
                    "runtime": SERVER_NAME,
                    "loaded_model": loaded_model,
                    "last_used_secs": last_used_secs
                })
                .to_string(),
            )
        }
        _ if request.method == "POST" && path.starts_with("/v1/models/") => {
            let encoded_model = path.trim_start_matches("/v1/models/");
            let model = percent_decode(encoded_model);
            match install_model(config, &model) {
                Ok(id) => (
                    200,
                    json!({
                        "id": id,
                        "object": "model",
                        "status": "downloaded"
                    })
                    .to_string(),
                ),
                Err((status, message)) => (
                    status,
                    json!({ "error": { "message": message, "type": "local_stt_error" } })
                        .to_string(),
                ),
            }
        }
        _ if request.method == "DELETE" && path.starts_with("/v1/models/") => {
            let encoded_model = path.trim_start_matches("/v1/models/");
            let model = percent_decode(encoded_model);
            match delete_model(config, &model) {
                Ok(id) => (
                    200,
                    json!({
                        "id": id,
                        "object": "model",
                        "status": "deleted"
                    })
                    .to_string(),
                ),
                Err((status, message)) => (
                    status,
                    json!({ "error": { "message": message, "type": "local_stt_error" } })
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

fn is_streaming_transcription_request(request: &HttpRequest) -> bool {
    let path = request.path.split('?').next().unwrap_or(&request.path);
    request.method == "POST" && path == "/v1/audio/transcriptions/stream"
}

fn is_live_transcription_request(request: &HttpRequest) -> bool {
    let path = request.path.split('?').next().unwrap_or(&request.path);
    request.method == "POST" && path == "/v1/audio/transcriptions/live"
}

fn find_model(value: &str) -> Option<&'static WhisperModel> {
    WHISPER_MODELS.iter().find(|model| {
        model.id.eq_ignore_ascii_case(value)
            || model.file_name.eq_ignore_ascii_case(value)
            || model
                .aliases
                .iter()
                .any(|alias| alias.eq_ignore_ascii_case(value))
    })
}

fn model_path(config: &RuntimeConfig, model: &WhisperModel) -> PathBuf {
    config.models_dir.join(model.gguf_file_name)
}

fn marker_path(config: &RuntimeConfig, model: &WhisperModel) -> PathBuf {
    config
        .models_dir
        .join(format!("{}.json", safe_marker_file_stem(model.id)))
}

fn download_model_path(config: &RuntimeConfig, model: &WhisperModel) -> PathBuf {
    model_path(config, model)
}

fn safe_marker_file_stem(value: &str) -> String {
    value
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_') {
                ch
            } else {
                '_'
            }
        })
        .collect()
}

fn install_model(config: &RuntimeConfig, requested: &str) -> Result<String, (u16, String)> {
    let model = find_model(requested).ok_or_else(|| {
        (
            404,
            format!(
                "Модель «{}» не поддерживается встроенным transcribe.cpp runtime.",
                requested
            ),
        )
    })?;

    fs::create_dir_all(&config.models_dir).map_err(|err| {
        (
            500,
            format!("Не удалось подготовить директорию моделей: {}", err),
        )
    })?;

    let path = download_model_path(config, model);
    if !path.is_file() {
        let temp_path = path.with_extension("download");
        let mut response = reqwest::blocking::get(model.url)
            .and_then(|response| response.error_for_status())
            .map_err(|err| {
                (
                    502,
                    format!("Не удалось скачать модель «{}»: {}", model.id, err),
                )
            })?;

        let mut file = fs::File::create(&temp_path).map_err(|err| {
            (
                500,
                format!("Не удалось сохранить модель «{}»: {}", model.id, err),
            )
        })?;
        std::io::copy(&mut response, &mut file).map_err(|err| {
            let _ = fs::remove_file(&temp_path);
            (
                502,
                format!("Не удалось записать модель «{}»: {}", model.id, err),
            )
        })?;
        file.flush().map_err(|err| {
            let _ = fs::remove_file(&temp_path);
            (
                500,
                format!("Не удалось завершить запись модели «{}»: {}", model.id, err),
            )
        })?;
        fs::rename(&temp_path, &path).map_err(|err| {
            let _ = fs::remove_file(&temp_path);
            (
                500,
                format!("Не удалось установить модель «{}»: {}", model.id, err),
            )
        })?;
    }

    write_model_marker(config, model)?;
    Ok(model.id.to_string())
}

fn delete_model(config: &RuntimeConfig, requested: &str) -> Result<String, (u16, String)> {
    let model = find_model(requested).ok_or_else(|| {
        (
            404,
            format!(
                "Модель «{}» не поддерживается встроенным transcribe.cpp runtime.",
                requested
            ),
        )
    })?;

    let path = download_model_path(config, model);
    if path.is_file() {
        fs::remove_file(&path).map_err(|err| {
            (
                500,
                format!("Не удалось удалить модель «{}»: {}", model.id, err),
            )
        })?;
    }

    let marker = marker_path(config, model);
    if marker.is_file() {
        fs::remove_file(&marker).map_err(|err| {
            (
                500,
                format!(
                    "Не удалось удалить состояние модели «{}»: {}",
                    model.id, err
                ),
            )
        })?;
    }

    let temp_path = path.with_extension("download");
    if temp_path.is_file() {
        let _ = fs::remove_file(temp_path);
    }

    Ok(model.id.to_string())
}

fn write_model_marker(config: &RuntimeConfig, model: &WhisperModel) -> Result<(), (u16, String)> {
    let marker = json!({
        "id": model.id,
        "file": model.file_name,
        "engine": "transcribe.cpp"
    });
    fs::write(marker_path(config, model), marker.to_string()).map_err(|err| {
        (
            500,
            format!(
                "Не удалось сохранить состояние модели «{}»: {}",
                model.id, err
            ),
        )
    })
}

fn installed_models(config: &RuntimeConfig) -> Vec<String> {
    let mut models = WHISPER_MODELS
        .iter()
        .filter(|model| model_path(config, model).is_file())
        .map(|model| model.id.to_string())
        .collect::<Vec<_>>();
    models.sort();
    models
}

#[derive(Deserialize)]
struct WarmupRequest {
    model: String,
}

/// Cache key: the model file path plus its modification time, so a re-downloaded
/// model file invalidates the cached handle.
#[derive(Clone, PartialEq, Eq)]
struct ModelCacheKey {
    path: PathBuf,
    modified: Option<SystemTime>,
}

/// transcribe.cpp allows one active stream per loaded model instance. Call
/// capture opens microphone and system streams at the same time, so the cache
/// keeps a small pool of independent instances of the same file instead of
/// failing the second channel with "model busy".
const MAX_MODEL_INSTANCES: usize = 4;

struct ModelSlot<T> {
    model: Arc<T>,
    busy: Arc<AtomicBool>,
}

/// Small pool that keeps the most recently used model loaded and hands each
/// concurrent stream its own model instance.
struct ModelCache<T> {
    key: Option<ModelCacheKey>,
    label: Option<String>,
    slots: Vec<ModelSlot<T>>,
    last_used: Instant,
}

impl<T> Default for ModelCache<T> {
    fn default() -> Self {
        Self {
            key: None,
            label: None,
            slots: Vec::new(),
            last_used: Instant::now(),
        }
    }
}

impl<T> ModelCache<T> {
    fn new() -> Self {
        Self::default()
    }

    fn try_acquire_idle(&self) -> Option<CachedModel<T>> {
        for slot in &self.slots {
            if !slot.busy.swap(true, Ordering::AcqRel) {
                return Some(CachedModel {
                    model: Arc::clone(&slot.model),
                    load_ms: 0,
                    from_cache: true,
                    lease: Some(Arc::clone(&slot.busy)),
                });
            }
        }
        None
    }

    /// Return an idle cached model when it matches `path`/mtime. When every
    /// loaded instance is streaming, load one more instance up to the cap.
    fn get_or_load<F>(
        &mut self,
        path: &Path,
        label: &str,
        loader: F,
    ) -> Result<CachedModel<T>, String>
    where
        F: FnOnce(&Path) -> Result<T, String>,
    {
        let key = ModelCacheKey {
            path: path.to_path_buf(),
            modified: fs::metadata(path)
                .and_then(|metadata| metadata.modified())
                .ok(),
        };

        if self.key.as_ref() != Some(&key) {
            self.key = Some(key);
            self.label = Some(label.to_string());
            self.slots.clear();
        }
        self.last_used = Instant::now();

        if let Some(cached) = self.try_acquire_idle() {
            return Ok(cached);
        }
        if self.slots.len() >= MAX_MODEL_INSTANCES {
            return Err(
                "model busy: все экземпляры модели заняты потоковым распознаванием".to_string(),
            );
        }

        let concurrent = !self.slots.is_empty();
        let started = Instant::now();
        let loaded = loader(path)?;
        let load_ms = started.elapsed().as_millis();
        if concurrent {
            eprintln!(
                "{} loaded additional concurrent model instance={} load_ms={} slots={}",
                SERVER_NAME,
                label,
                load_ms,
                self.slots.len() + 1
            );
        }

        let model = Arc::new(loaded);
        let busy = Arc::new(AtomicBool::new(true));
        self.slots.push(ModelSlot {
            model: Arc::clone(&model),
            busy: Arc::clone(&busy),
        });

        Ok(CachedModel {
            model,
            load_ms,
            from_cache: false,
            lease: Some(busy),
        })
    }

    /// `(loaded_model, last_used_secs)` for the loaded model, or `None` when idle.
    fn status(&self) -> Option<(String, u64)> {
        let label = self.label.as_ref()?;
        self.slots.first()?;
        Some((label.clone(), self.last_used.elapsed().as_secs()))
    }

    /// Drop the model when it has been idle for at least `max_idle`, returning
    /// the path of the unloaded model. A live stream keeps every instance busy,
    /// so unloading never interrupts it.
    fn unload_if_idle(&mut self, max_idle: Duration) -> Option<PathBuf> {
        if self.slots.is_empty() {
            return None;
        }
        if self.last_used.elapsed() < max_idle
            || self
                .slots
                .iter()
                .any(|slot| slot.busy.load(Ordering::Acquire))
        {
            return None;
        }

        let path = self.key.as_ref().map(|key| key.path.clone());
        self.slots.clear();
        self.key = None;
        self.label = None;
        path
    }
}

struct CachedModel<T> {
    model: Arc<T>,
    load_ms: u128,
    from_cache: bool,
    /// Released when the request (or the whole live stream) finishes.
    lease: Option<Arc<AtomicBool>>,
}

impl<T> Drop for CachedModel<T> {
    fn drop(&mut self) {
        if let Some(lease) = self.lease.take() {
            lease.store(false, Ordering::Release);
        }
    }
}

static MODEL_CACHE: OnceLock<Mutex<ModelCache<Model>>> = OnceLock::new();

fn model_cache() -> &'static Mutex<ModelCache<Model>> {
    MODEL_CACHE.get_or_init(|| Mutex::new(ModelCache::new()))
}

fn load_model_cached(path: &Path, label: &str) -> Result<CachedModel<Model>, String> {
    let mut cache = model_cache()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    cache.get_or_load(path, label, |path| {
        Model::load(path).map_err(|err| err.to_string())
    })
}

fn log_transcription_timings(model_id: &str, cached: &CachedModel<Model>, inference_ms: u128) {
    eprintln!(
        "{} transcribe model_load_ms={} inference_ms={} from_cache={} model={}",
        SERVER_NAME, cached.load_ms, inference_ms, cached.from_cache, model_id
    );
}

fn perf_core_count() -> usize {
    static CORES: OnceLock<usize> = OnceLock::new();
    *CORES.get_or_init(|| {
        #[cfg(target_os = "macos")]
        if let Some(count) = sysctl_perflevel0_physicalcpu() {
            return count;
        }

        std::thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(0)
    })
}

#[cfg(target_os = "macos")]
fn sysctl_perflevel0_physicalcpu() -> Option<usize> {
    use std::ffi::CString;

    let name = CString::new("hw.perflevel0.physicalcpu").ok()?;
    let mut value: i32 = 0;
    let mut size = std::mem::size_of::<i32>();
    let result = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            &mut value as *mut i32 as *mut libc::c_void,
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };

    (result == 0 && value > 0).then_some(value as usize)
}

fn session_options() -> SessionOptions {
    SessionOptions {
        n_threads: perf_core_count() as i32,
        ..Default::default()
    }
}

fn warmup_model(request: &HttpRequest, config: &RuntimeConfig) -> Result<String, (u16, String)> {
    let payload: WarmupRequest = serde_json::from_slice(&request.body)
        .map_err(|err| (400, format!("Некорректное тело warmup-запроса: {}", err)))?;
    let model = find_model(&payload.model).ok_or_else(|| {
        (
            404,
            format!(
                "Модель «{}» не поддерживается встроенным transcribe.cpp runtime.",
                payload.model
            ),
        )
    })?;

    let path = model_path(config, model);
    if !path.is_file() {
        return Err((404, format!("Модель «{}» ещё не скачана.", model.id)));
    }

    let cached = load_model_cached(&path, model.id).map_err(|err| {
        (
            500,
            format!(
                "Не удалось загрузить модель «{}» через transcribe.cpp: {}",
                model.id, err
            ),
        )
    })?;

    eprintln!(
        "{} warmup model_load_ms={} from_cache={} model={}",
        SERVER_NAME, cached.load_ms, cached.from_cache, model.id
    );

    Ok(json!({
        "status": "ok",
        "model": model.id,
        "model_load_ms": cached.load_ms as u64,
        "from_cache": cached.from_cache
    })
    .to_string())
}

fn spawn_idle_model_unloader(max_idle: Duration) {
    let build = std::thread::Builder::new()
        .name("talkee-stt-idle-unload".to_string())
        .spawn(move || loop {
            std::thread::sleep(Duration::from_secs(IDLE_UNLOAD_CHECK_INTERVAL_SECS));
            let mut cache = model_cache()
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(path) = cache.unload_if_idle(max_idle) {
                eprintln!(
                    "{} unloaded idle model after {}s: {}",
                    SERVER_NAME,
                    max_idle.as_secs(),
                    path.display()
                );
            }
        });

    if let Err(err) = build {
        eprintln!(
            "{} failed to spawn idle model unloader: {}",
            SERVER_NAME, err
        );
    }
}

fn transcribe(request: &HttpRequest, config: &RuntimeConfig) -> Result<String, (u16, String)> {
    let multipart = parse_multipart(request)?;
    let requested_model = multipart
        .fields
        .get("model")
        .map(String::as_str)
        .unwrap_or("whisper-tiny");
    let model = find_model(requested_model).ok_or_else(|| {
        (
            404,
            format!(
                "Модель «{}» не поддерживается встроенным transcribe.cpp runtime.",
                requested_model
            ),
        )
    })?;

    let path = model_path(config, model);
    if !path.is_file() {
        return Err((404, format!("Модель «{}» ещё не скачана.", model.id)));
    }

    let audio = read_wav_mono_16k(&multipart.file)?;
    if is_low_signal_audio(&audio) {
        return transcription_response(String::new(), Vec::new(), &multipart.fields);
    }

    let cached_model = load_model_cached(&path, model.id).map_err(|err| {
        (
            500,
            format!(
                "Не удалось загрузить модель «{}» через transcribe.cpp: {}",
                model.id, err
            ),
        )
    })?;
    let loaded_model = &cached_model.model;
    let capabilities = loaded_model.capabilities();
    let supports_whisper_options = loaded_model.accepts_ext(ExtSlot::Run, WHISPER_RUN_EXT_KIND);
    let mut session = loaded_model
        .session_with(&session_options())
        .map_err(|err| {
            (
                500,
                format!("Не удалось создать transcribe.cpp session: {}", err),
            )
        })?;
    let streaming_requested = streaming_requested_from_fields(&multipart.fields);
    let mut options = if streaming_requested {
        run_options_from_fields_with_auto(
            &multipart.fields,
            capabilities.max_timestamp_kind,
            supports_whisper_options,
            true,
        )
    } else {
        run_options_from_fields(
            &multipart.fields,
            capabilities.max_timestamp_kind,
            supports_whisper_options,
        )
    };
    if streaming_requested {
        options.language = normalize_streaming_language(model, options.language.as_deref());
        if !model.supports_streaming {
            return Err((
                400,
                format!("Модель «{}» не поддерживает streaming-режим.", model.id),
            ));
        }

        let Some(stream_extension) = stream_extension_for_model(loaded_model) else {
            return Err((
                400,
                format!(
                    "transcribe.cpp не сообщил streaming extension для модели «{}».",
                    model.id
                ),
            ));
        };
        let inference_started = Instant::now();
        let text = run_streaming_transcription(&mut session, &audio, &options, stream_extension)?;
        log_transcription_timings(
            model.id,
            &cached_model,
            inference_started.elapsed().as_millis(),
        );
        return transcription_response(text, Vec::new(), &multipart.fields);
    }

    let inference_started = Instant::now();
    let transcript = session.run(&audio, &options).map_err(|err| {
        (
            500,
            format!("transcribe.cpp не смог распознать аудио: {}", err),
        )
    })?;
    log_transcription_timings(
        model.id,
        &cached_model,
        inference_started.elapsed().as_millis(),
    );

    let segments = transcript
        .segments
        .iter()
        .map(|segment| {
            json!({
                "start": segment.t0_ms as f64 / 1000.0,
                "end": segment.t1_ms as f64 / 1000.0,
                "text": segment.text.trim()
            })
        })
        .collect::<Vec<_>>();
    let text = transcript.text.trim().to_string();
    transcription_response(text, segments, &multipart.fields)
}

fn transcribe_streaming(
    request: &HttpRequest,
    config: &RuntimeConfig,
    writer: &mut impl Write,
) -> Result<(), (u16, String)> {
    let multipart = parse_multipart(request)?;
    let requested_model = multipart
        .fields
        .get("model")
        .map(String::as_str)
        .unwrap_or("whisper-tiny");
    let model = find_model(requested_model).ok_or_else(|| {
        (
            404,
            format!(
                "Модель «{}» не поддерживается встроенным transcribe.cpp runtime.",
                requested_model
            ),
        )
    })?;

    let path = model_path(config, model);
    if !path.is_file() {
        return Err((404, format!("Модель «{}» ещё не скачана.", model.id)));
    }

    let audio = read_wav_mono_16k(&multipart.file)?;
    if is_low_signal_audio(&audio) {
        write_ndjson_headers(writer)?;
        write_streaming_event(writer, "started", "", None)?;
        write_streaming_event(writer, "final", "", None)?;
        return Ok(());
    }

    let cached_model = load_model_cached(&path, model.id).map_err(|err| {
        (
            500,
            format!(
                "Не удалось загрузить модель «{}» через transcribe.cpp: {}",
                model.id, err
            ),
        )
    })?;
    let loaded_model = &cached_model.model;
    let capabilities = loaded_model.capabilities();
    let supports_whisper_options = loaded_model.accepts_ext(ExtSlot::Run, WHISPER_RUN_EXT_KIND);
    let mut session = loaded_model
        .session_with(&session_options())
        .map_err(|err| {
            (
                500,
                format!("Не удалось создать transcribe.cpp session: {}", err),
            )
        })?;
    let mut options = run_options_from_fields_with_auto(
        &multipart.fields,
        capabilities.max_timestamp_kind,
        supports_whisper_options,
        true,
    );
    options.language = normalize_streaming_language(model, options.language.as_deref());

    if !model.supports_streaming {
        return Err((
            400,
            format!("Модель «{}» не поддерживает streaming-режим.", model.id),
        ));
    }

    let Some(stream_extension) = stream_extension_for_model(loaded_model) else {
        return Err((
            400,
            format!(
                "transcribe.cpp не сообщил streaming extension для модели «{}».",
                model.id
            ),
        ));
    };

    write_ndjson_headers(writer)?;
    write_streaming_event(writer, "started", "", None)?;

    let inference_started = Instant::now();
    let streaming_result = run_streaming_transcription_with_events(
        &mut session,
        &audio,
        &options,
        stream_extension,
        writer,
    );
    log_transcription_timings(
        model.id,
        &cached_model,
        inference_started.elapsed().as_millis(),
    );

    if let Err((_, message)) = streaming_result {
        let _ = write_streaming_event(writer, "error", "", Some(&message));
    }

    Ok(())
}

fn transcribe_live(
    request: &HttpRequest,
    config: &RuntimeConfig,
    connection: &mut TcpStream,
) -> Result<(), (u16, String)> {
    let fields = live_fields_from_query(&request.path);
    let requested_model = fields
        .get("model")
        .map(String::as_str)
        .unwrap_or("whisper-tiny");
    let model = find_model(requested_model).ok_or_else(|| {
        (
            404,
            format!(
                "Модель «{}» не поддерживается встроенным transcribe.cpp runtime.",
                requested_model
            ),
        )
    })?;

    if !model.supports_streaming {
        return Err((
            400,
            format!(
                "Модель «{}» не поддерживает live streaming-режим.",
                model.id
            ),
        ));
    }

    let path = model_path(config, model);
    if !path.is_file() {
        return Err((404, format!("Модель «{}» ещё не скачана.", model.id)));
    }

    let cached_model = load_model_cached(&path, model.id).map_err(|err| {
        (
            500,
            format!(
                "Не удалось загрузить модель «{}» через transcribe.cpp: {}",
                model.id, err
            ),
        )
    })?;
    let loaded_model = &cached_model.model;
    let capabilities = loaded_model.capabilities();
    let supports_whisper_options = loaded_model.accepts_ext(ExtSlot::Run, WHISPER_RUN_EXT_KIND);
    let mut session = loaded_model
        .session_with(&session_options())
        .map_err(|err| {
            (
                500,
                format!("Не удалось создать transcribe.cpp session: {}", err),
            )
        })?;
    let mut options = run_options_from_fields_with_auto(
        &fields,
        capabilities.max_timestamp_kind,
        supports_whisper_options,
        true,
    );
    options.language = normalize_streaming_language(model, options.language.as_deref());

    let Some(stream_extension) = stream_extension_for_model(loaded_model) else {
        return Err((
            400,
            format!(
                "transcribe.cpp не сообщил streaming extension для модели «{}».",
                model.id
            ),
        ));
    };

    write_ndjson_headers(connection)?;
    write_streaming_event(connection, "started", "", None)?;

    let stream_options = StreamOptions {
        commit_policy: CommitPolicy::Auto,
        family: Some(stream_extension),
        ..Default::default()
    };
    let mut transcribe_stream = session.stream(&options, &stream_options).map_err(|err| {
        (
            500,
            format!("transcribe.cpp не смог начать live streaming: {}", err),
        )
    })?;

    let mut last_text = String::new();
    let mut pending_pcm = Vec::new();
    let inference_started = Instant::now();
    let initial_audio = take_live_pcm16_samples(&mut pending_pcm, &request.body);
    if !initial_audio.is_empty() {
        feed_live_audio(
            &mut transcribe_stream,
            &initial_audio,
            connection,
            &mut last_text,
        )?;
    }

    let mut buffer = [0u8; 8192];
    loop {
        let read = connection.read(&mut buffer).map_err(|err| {
            (
                500,
                format!("Не удалось прочитать live audio stream: {}", err),
            )
        })?;
        if read == 0 {
            break;
        }

        let audio = take_live_pcm16_samples(&mut pending_pcm, &buffer[..read]);
        if audio.is_empty() {
            continue;
        }

        feed_live_audio(&mut transcribe_stream, &audio, connection, &mut last_text)?;
    }

    transcribe_stream.finalize().map_err(|err| {
        (
            500,
            format!("transcribe.cpp live streaming finalize failed: {}", err),
        )
    })?;

    let final_text = transcribe_stream.text().display().trim().to_string();
    if final_text != last_text {
        write_streaming_partial_if_changed(connection, &mut last_text, &final_text)?;
    }
    write_streaming_event(connection, "final", &final_text, None)?;
    log_transcription_timings(
        model.id,
        &cached_model,
        inference_started.elapsed().as_millis(),
    );

    Ok(())
}

fn live_fields_from_query(path: &str) -> HashMap<String, String> {
    let mut fields = HashMap::new();
    let Some((_, query)) = path.split_once('?') else {
        return fields;
    };

    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        fields.insert(
            percent_decode(&key.replace('+', " ")),
            percent_decode(&value.replace('+', " ")),
        );
    }

    fields
}

fn take_live_pcm16_samples(pending: &mut Vec<u8>, bytes: &[u8]) -> Vec<f32> {
    pending.extend_from_slice(bytes);
    let sample_bytes = pending.len() - (pending.len() % 2);
    if sample_bytes == 0 {
        return Vec::new();
    }

    let audio = pending[..sample_bytes]
        .as_chunks::<2>()
        .0
        .iter()
        .map(|chunk| i16::from_le_bytes([chunk[0], chunk[1]]) as f32 / i16::MAX as f32)
        .collect::<Vec<_>>();
    pending.drain(..sample_bytes);
    audio
}

fn feed_live_audio(
    stream: &mut Stream<'_>,
    audio: &[f32],
    writer: &mut impl Write,
    last_text: &mut String,
) -> Result<(), (u16, String)> {
    stream.feed(audio).map_err(|err| {
        (
            500,
            format!("transcribe.cpp live streaming feed failed: {}", err),
        )
    })?;

    let current_text = stream.text().display().trim().to_string();
    write_streaming_partial_if_changed(writer, last_text, &current_text)?;
    Ok(())
}

fn init_transcribe_cpp() {
    INIT_TRANSCRIBE_CPP.call_once(|| {
        transcribe_cpp::init_logging();
        if let Err(err) = transcribe_cpp::init_backends_default() {
            eprintln!("failed to initialize transcribe.cpp backends: {}", err);
            return;
        }

        let devices = transcribe_cpp::devices()
            .into_iter()
            .map(|device| format!("{} ({})", device.name, device.kind))
            .collect::<Vec<_>>()
            .join(", ");
        eprintln!(
            "{} using transcribe.cpp {} devices=[{}]",
            SERVER_NAME,
            transcribe_cpp::version(),
            devices
        );
        eprintln!("{} threads={}", SERVER_NAME, perf_core_count());
    });
}

fn run_options_from_fields(
    fields: &HashMap<String, String>,
    max_timestamp_kind: TimestampKind,
    supports_whisper_options: bool,
) -> RunOptions {
    let mut options = run_options_from_fields_with_auto(
        fields,
        max_timestamp_kind,
        supports_whisper_options,
        false,
    );
    if !supports_whisper_options {
        // Nemotron, Parakeet, Moonshine, Qwen and GigaAM choose their language
        // internally for buffered runs. Passing a Whisper-style language hint
        // makes these model families reject an otherwise valid request.
        options.language = None;
    }
    options
}

fn run_options_from_fields_with_auto(
    fields: &HashMap<String, String>,
    max_timestamp_kind: TimestampKind,
    supports_whisper_options: bool,
    keep_auto_language: bool,
) -> RunOptions {
    let language = fields
        .get("language")
        .map(|language| language.trim())
        .filter(|language| !language.is_empty() && (keep_auto_language || *language != "auto"))
        .map(ToString::to_string);

    RunOptions {
        timestamps: match max_timestamp_kind {
            TimestampKind::None => TimestampKind::None,
            _ => TimestampKind::Segment,
        },
        language,
        family: supports_whisper_options.then(|| {
            RunExtension::Whisper(WhisperRunOptions {
                initial_prompt: fields
                    .get("prompt")
                    .map(|prompt| prompt.trim())
                    .filter(|prompt| !prompt.is_empty())
                    .map(ToString::to_string),
                condition_on_prev_tokens: Some(false),
                temperature: Some(0.0),
                temperature_inc: Some(0.0),
                compression_ratio_thold: Some(2.2),
                logprob_thold: Some(-1.0),
                no_speech_thold: Some(0.6),
                max_prev_context_tokens: Some(0),
                ..Default::default()
            })
        }),
        ..Default::default()
    }
}

fn streaming_requested_from_fields(fields: &HashMap<String, String>) -> bool {
    fields
        .get("streaming")
        .map(|value| {
            matches!(
                value.trim().to_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
        .unwrap_or(false)
}

fn normalize_streaming_language(model: &WhisperModel, language: Option<&str>) -> Option<String> {
    let trimmed = language.map(str::trim).filter(|value| !value.is_empty());

    if model.id == "nvidia/nemotron-3.5-asr-streaming-0.6b" {
        return Some(
            match trimmed.unwrap_or("auto") {
                "auto" => "auto",
                "ru" => "ru-RU",
                "en" => "en-US",
                "de" => "de-DE",
                "fr" => "fr-FR",
                "es" => "es-ES",
                "it" => "it-IT",
                "pt" => "pt-BR",
                "zh" | "zh-Hans" => "zh-CN",
                "ja" => "ja-JP",
                "ko" => "ko-KR",
                "hi" => "hi-IN",
                "ar" => "ar-AR",
                value => value,
            }
            .to_string(),
        );
    }

    if model.id == "nvidia/nemotron-speech-streaming-en-0.6b" {
        return Some("en-US".to_string());
    }

    if model.id.starts_with("moonshine-streaming-") {
        return None;
    }

    trimmed.map(ToString::to_string)
}

fn stream_extension_for_model(model: &Model) -> Option<StreamExtension> {
    if model.accepts_ext(ExtSlot::Stream, PARAKEET_STREAM_EXT_KIND) {
        return Some(StreamExtension::ParakeetStream(
            ParakeetStreamOptions::default(),
        ));
    }

    if model.accepts_ext(ExtSlot::Stream, PARAKEET_BUFFERED_STREAM_EXT_KIND) {
        return Some(StreamExtension::ParakeetBuffered(
            ParakeetBufferedStreamOptions::default(),
        ));
    }

    if model.accepts_ext(ExtSlot::Stream, MOONSHINE_STREAMING_EXT_KIND) {
        return Some(StreamExtension::MoonshineStreaming(
            MoonshineStreamingOptions::default(),
        ));
    }

    if model.accepts_ext(ExtSlot::Stream, VOXTRAL_REALTIME_EXT_KIND) {
        return Some(StreamExtension::VoxtralRealtime(
            VoxtralRealtimeStreamOptions::default(),
        ));
    }

    None
}

fn run_streaming_transcription(
    session: &mut transcribe_cpp::Session,
    audio: &[f32],
    run_options: &RunOptions,
    stream_extension: StreamExtension,
) -> Result<String, (u16, String)> {
    let stream_options = StreamOptions {
        commit_policy: CommitPolicy::Auto,
        family: Some(stream_extension),
        ..Default::default()
    };
    let mut stream = session
        .stream(run_options, &stream_options)
        .map_err(|err| {
            (
                500,
                format!("transcribe.cpp не смог начать streaming: {}", err),
            )
        })?;

    for chunk in audio.chunks(1600) {
        stream.feed(chunk).map_err(|err| {
            (
                500,
                format!("transcribe.cpp streaming feed failed: {}", err),
            )
        })?;
    }

    stream.finalize().map_err(|err| {
        (
            500,
            format!("transcribe.cpp streaming finalize failed: {}", err),
        )
    })?;

    Ok(stream.text().display().trim().to_string())
}

fn run_streaming_transcription_with_events(
    session: &mut transcribe_cpp::Session,
    audio: &[f32],
    run_options: &RunOptions,
    stream_extension: StreamExtension,
    writer: &mut impl Write,
) -> Result<String, (u16, String)> {
    let stream_options = StreamOptions {
        commit_policy: CommitPolicy::Auto,
        family: Some(stream_extension),
        ..Default::default()
    };
    let mut stream = session
        .stream(run_options, &stream_options)
        .map_err(|err| {
            (
                500,
                format!("transcribe.cpp не смог начать streaming: {}", err),
            )
        })?;

    let mut last_text = String::new();
    for chunk in audio.chunks(1600) {
        stream.feed(chunk).map_err(|err| {
            (
                500,
                format!("transcribe.cpp streaming feed failed: {}", err),
            )
        })?;

        let current_text = stream.text().display().trim().to_string();
        write_streaming_partial_if_changed(writer, &mut last_text, &current_text)?;
    }

    stream.finalize().map_err(|err| {
        (
            500,
            format!("transcribe.cpp streaming finalize failed: {}", err),
        )
    })?;

    let final_text = stream.text().display().trim().to_string();
    if final_text != last_text {
        write_streaming_partial_if_changed(writer, &mut last_text, &final_text)?;
    }
    write_streaming_event(writer, "final", &final_text, None)?;

    Ok(final_text)
}

fn write_streaming_partial_if_changed(
    writer: &mut impl Write,
    last_text: &mut String,
    text: &str,
) -> Result<bool, (u16, String)> {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed == last_text {
        return Ok(false);
    }

    write_streaming_event(writer, "partial", trimmed, None)?;
    *last_text = trimmed.to_string();
    Ok(true)
}

fn write_streaming_event(
    writer: &mut impl Write,
    status: &str,
    text: &str,
    message: Option<&str>,
) -> Result<(), (u16, String)> {
    let event = StreamingTranscriptionEvent {
        status,
        text,
        message,
    };
    let line = serde_json::to_string(&event).map_err(|err| {
        (
            500,
            format!("Не удалось сериализовать streaming event: {}", err),
        )
    })?;
    writer
        .write_all(line.as_bytes())
        .and_then(|_| writer.write_all(b"\n"))
        .and_then(|_| writer.flush())
        .map_err(|err| {
            (
                500,
                format!("Не удалось отправить streaming event: {}", err),
            )
        })
}

fn write_ndjson_headers(writer: &mut impl Write) -> Result<(), (u16, String)> {
    writer
        .write_all(
            b"HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson; charset=utf-8\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
        )
        .and_then(|_| writer.flush())
        .map_err(|err| (500, format!("Не удалось открыть streaming response: {}", err)))
}

fn transcription_response(
    text: String,
    segments: Vec<serde_json::Value>,
    fields: &HashMap<String, String>,
) -> Result<String, (u16, String)> {
    let response_format = fields
        .get("response_format")
        .map(|value| value.trim())
        .unwrap_or("json");

    if response_format == "verbose_json" {
        Ok(json!({ "text": text, "segments": segments }).to_string())
    } else {
        Ok(json!({ "text": text }).to_string())
    }
}

fn is_low_signal_audio(audio: &[f32]) -> bool {
    if audio.is_empty() {
        return true;
    }

    let mut peak = 0.0f32;
    let mut sum_squares = 0.0f64;
    for sample in audio {
        let abs = sample.abs();
        peak = peak.max(abs);
        sum_squares += (*sample as f64) * (*sample as f64);
    }
    let rms = (sum_squares / audio.len() as f64).sqrt() as f32;

    peak < 0.001 && rms < 0.0001
}

fn parse_multipart(request: &HttpRequest) -> Result<MultipartData, (u16, String)> {
    let content_type = request.headers.get("content-type").ok_or_else(|| {
        (
            400,
            "Для локальной транскрипции нужен multipart/form-data.".to_string(),
        )
    })?;
    let boundary = content_type
        .split(';')
        .map(str::trim)
        .find_map(|part| part.strip_prefix("boundary="))
        .map(|value| value.trim_matches('"').as_bytes().to_vec())
        .ok_or_else(|| (400, "В multipart/form-data нет boundary.".to_string()))?;
    let boundary_marker = [b"--".as_slice(), boundary.as_slice()].concat();

    let mut fields = HashMap::new();
    let mut file = Vec::new();

    for part in split_by_subsequence(&request.body, &boundary_marker) {
        if part.is_empty() || part == b"--" || part == b"--\r\n" {
            continue;
        }
        let part = trim_part(part);
        let Some(header_end) = find_subsequence(part, b"\r\n\r\n") else {
            continue;
        };
        let header_text = String::from_utf8_lossy(&part[..header_end]);
        // `trim_part` already removed the boundary separator. Do not trim the
        // body again: a file part may legitimately end in LF or CRLF, and a
        // second trim would truncate the last audio sample.
        let body = &part[header_end + 4..];
        let name = header_text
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

fn read_wav_mono_16k(bytes: &[u8]) -> Result<Vec<f32>, (u16, String)> {
    let reader = WavReader::new(Cursor::new(bytes))
        .map_err(|err| (400, format!("Локальный STT ожидает WAV audio: {}", err)))?;
    let spec = reader.spec();
    if spec.sample_rate != 16000 {
        return Err((400, "WAV должен быть 16 kHz.".to_string()));
    }
    if spec.channels != 1 && spec.channels != 2 {
        return Err((400, "WAV должен быть mono или stereo.".to_string()));
    }
    if spec.bits_per_sample != 16 {
        return Err((400, "WAV должен быть PCM 16-bit.".to_string()));
    }

    let channels = spec.channels;
    let samples = reader
        .into_samples::<i16>()
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| (400, format!("Не удалось прочитать WAV samples: {}", err)))?;
    if channels == 1 {
        Ok(samples
            .into_iter()
            .map(|sample| sample as f32 / i16::MAX as f32)
            .collect())
    } else {
        Ok(samples
            .as_chunks::<2>()
            .0
            .iter()
            .map(|frame| {
                let left = frame[0] as f32 / i16::MAX as f32;
                let right = frame[1] as f32 / i16::MAX as f32;
                (left + right) * 0.5
            })
            .collect())
    }
}

fn extract_multipart_name(line: &str) -> Option<String> {
    line.split(';').map(str::trim).find_map(|part| {
        part.strip_prefix("name=")
            .map(|value| value.trim_matches('"').to_string())
    })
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
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn low_signal_audio_is_detected_before_model_run() {
        assert!(is_low_signal_audio(&vec![0.0; 16_000]));
        assert!(is_low_signal_audio(&vec![0.00005; 16_000]));
        assert!(!is_low_signal_audio(&vec![0.01; 16_000]));
    }

    #[test]
    fn run_options_keep_auto_language_empty() {
        let mut fields = HashMap::new();
        fields.insert("language".to_string(), "auto".to_string());

        let options = run_options_from_fields(&fields, TimestampKind::Segment, true);

        assert_eq!(options.language, None);
        assert_eq!(options.timestamps, TimestampKind::Segment);
    }

    #[test]
    fn prompt_reaches_whisper_inference_only_and_preserves_guardrails() {
        let fields = HashMap::from([("prompt".into(), "PIM, Dev.".into())]);
        let options = run_options_from_fields(&fields, TimestampKind::Segment, true);
        match options.family.unwrap() {
            RunExtension::Whisper(whisper) => {
                assert_eq!(whisper.initial_prompt.as_deref(), Some("PIM, Dev."));
                assert_eq!(whisper.condition_on_prev_tokens, Some(false));
                assert_eq!(whisper.no_speech_thold, Some(0.6));
                assert_eq!(whisper.max_prev_context_tokens, Some(0));
            }
            _ => panic!("Whisper options missing"),
        }
        assert!(
            run_options_from_fields(&fields, TimestampKind::Segment, false)
                .family
                .is_none()
        );
        assert!(is_low_signal_audio(&vec![0.0; 16_000]));
    }

    #[test]
    fn run_options_pass_explicit_language() {
        let mut fields = HashMap::new();
        fields.insert("language".to_string(), "ru".to_string());

        let options = run_options_from_fields(&fields, TimestampKind::Segment, true);

        assert_eq!(options.language.as_deref(), Some("ru"));
    }

    #[test]
    fn buffered_non_whisper_models_omit_language_hint() {
        let mut fields = HashMap::new();
        fields.insert("language".to_string(), "ru".to_string());

        let options = run_options_from_fields(&fields, TimestampKind::Segment, false);

        assert_eq!(options.language, None);
    }

    #[test]
    fn multipart_preserves_file_bytes_that_end_like_a_line_break() {
        fn parse(body: Vec<u8>) -> MultipartData {
            parse_multipart(&HttpRequest {
                method: "POST".to_string(),
                path: "/v1/audio/transcriptions".to_string(),
                headers: HashMap::from([(
                    "content-type".to_string(),
                    "multipart/form-data; boundary=test-boundary".to_string(),
                )]),
                body,
            })
            .expect("multipart body")
        }

        for audio in [vec![0x01, 0x02, 0x0A], vec![0x01, 0x02, 0x0D, 0x0A]] {
            let mut body = Vec::new();
            body.extend_from_slice(
                b"--test-boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"unit.wav\"\r\nContent-Type: audio/wav\r\n\r\n",
            );
            body.extend_from_slice(&audio);
            body.extend_from_slice(
                b"\r\n--test-boundary\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nai-sage/GigaAM-v3\r\n--test-boundary--\r\n",
            );

            let multipart = parse(body);

            assert_eq!(multipart.file, audio);
            assert_eq!(
                multipart.fields.get("model").map(String::as_str),
                Some("ai-sage/GigaAM-v3")
            );
        }
    }

    #[test]
    fn streaming_fields_parse_boolean_values() {
        let mut fields = HashMap::new();
        assert!(!streaming_requested_from_fields(&fields));

        fields.insert("streaming".to_string(), "true".to_string());
        assert!(streaming_requested_from_fields(&fields));

        fields.insert("streaming".to_string(), "0".to_string());
        assert!(!streaming_requested_from_fields(&fields));
    }

    #[test]
    fn live_query_fields_are_decoded() {
        let fields = live_fields_from_query(
            "/v1/audio/transcriptions/live?model=nvidia%2Fnemotron-3.5-asr-streaming-0.6b&language=ru-RU",
        );

        assert_eq!(
            fields.get("model").map(String::as_str),
            Some("nvidia/nemotron-3.5-asr-streaming-0.6b"),
        );
        assert_eq!(fields.get("language").map(String::as_str), Some("ru-RU"));
    }

    #[test]
    fn streaming_routes_support_fast_capability_probes() {
        let root = env::temp_dir().join("talkee-stt-route-probe-test");
        let config = RuntimeConfig {
            host: "127.0.0.1".to_string(),
            port: 0,
            data_dir: root.clone(),
            models_dir: root.join("models"),
            idle_unload_secs: IDLE_UNLOAD_DEFAULT_SECS,
        };

        for path in [
            "/v1/audio/transcriptions/stream",
            "/v1/audio/transcriptions/live",
        ] {
            let request = HttpRequest {
                method: "OPTIONS".to_string(),
                path: path.to_string(),
                headers: HashMap::new(),
                body: Vec::new(),
            };
            let (status, body) = route_request(&request, &config);

            assert_eq!(status, 200);
            assert!(body.contains(path));
        }
    }

    #[test]
    fn live_pcm16_decoder_keeps_odd_byte_for_next_chunk() {
        let mut pending = Vec::new();
        let first = take_live_pcm16_samples(&mut pending, &[0x00, 0x40, 0x00]);
        assert_eq!(first.len(), 1);
        assert!((first[0] - 0.50001526).abs() < 0.0001);
        assert_eq!(pending, vec![0x00]);

        let second = take_live_pcm16_samples(&mut pending, &[0xC0]);
        assert_eq!(second.len(), 1);
        assert!((second[0] + 0.50001526).abs() < 0.0001);
        assert!(pending.is_empty());
    }

    #[test]
    fn streaming_partial_events_are_deduplicated_before_final() {
        let mut output = Vec::new();
        let mut last_text = String::new();

        assert!(
            write_streaming_partial_if_changed(&mut output, &mut last_text, "Привет")
                .expect("first partial")
        );
        assert!(
            !write_streaming_partial_if_changed(&mut output, &mut last_text, "Привет")
                .expect("duplicate partial")
        );
        assert!(
            write_streaming_partial_if_changed(&mut output, &mut last_text, "Привет, мир",)
                .expect("second partial")
        );
        write_streaming_event(&mut output, "final", &last_text, None).expect("final");

        let lines = String::from_utf8(output).expect("utf8");
        let events = lines
            .lines()
            .map(|line| serde_json::from_str::<serde_json::Value>(line).expect("json"))
            .collect::<Vec<_>>();

        assert_eq!(events.len(), 3);
        assert_eq!(events[0]["status"], "partial");
        assert_eq!(events[0]["text"], "Привет");
        assert_eq!(events[1]["status"], "partial");
        assert_eq!(events[1]["text"], "Привет, мир");
        assert_eq!(events[2]["status"], "final");
        assert_eq!(events[2]["text"], events[1]["text"]);
    }

    #[test]
    fn streaming_run_options_keep_auto_language() {
        let mut fields = HashMap::new();
        fields.insert("language".to_string(), "auto".to_string());

        let options =
            run_options_from_fields_with_auto(&fields, TimestampKind::Segment, false, true);

        assert_eq!(options.language.as_deref(), Some("auto"));
        assert_eq!(options.timestamps, TimestampKind::Segment);
    }

    #[test]
    fn marker_path_sanitizes_model_ids_with_slashes() {
        let root = env::temp_dir().join("talkee-stt-marker-test");
        let config = RuntimeConfig {
            host: "127.0.0.1".to_string(),
            port: 0,
            data_dir: root.clone(),
            models_dir: root.join("models"),
            idle_unload_secs: IDLE_UNLOAD_DEFAULT_SECS,
        };
        let model = find_model("nvidia/nemotron-3.5-asr-streaming-0.6b").expect("model");

        assert_eq!(
            marker_path(&config, model),
            config
                .models_dir
                .join("nvidia_nemotron-3.5-asr-streaming-0.6b.json")
        );
    }

    #[test]
    fn new_streaming_models_resolve_aliases_and_marker_paths() {
        let root = env::temp_dir().join("talkee-stt-new-streaming-test");
        let config = RuntimeConfig {
            host: "127.0.0.1".to_string(),
            port: 0,
            data_dir: root.clone(),
            models_dir: root.join("models"),
            idle_unload_secs: IDLE_UNLOAD_DEFAULT_SECS,
        };
        let cases = [
            (
                "nemotron-35-asr-streaming-06b",
                "nvidia/nemotron-3.5-asr-streaming-0.6b",
                "nvidia_nemotron-3.5-asr-streaming-0.6b.json",
            ),
            (
                "nemotron-speech-streaming-en-06b",
                "nvidia/nemotron-speech-streaming-en-0.6b",
                "nvidia_nemotron-speech-streaming-en-0.6b.json",
            ),
            (
                "moonshine-streaming-tiny-Q8_0.gguf",
                "moonshine-streaming-tiny",
                "moonshine-streaming-tiny.json",
            ),
            (
                "moonshine-streaming-small-Q8_0.gguf",
                "moonshine-streaming-small",
                "moonshine-streaming-small.json",
            ),
        ];

        for (requested, expected_id, expected_marker) in cases {
            let model = find_model(requested).expect("model");
            assert_eq!(model.id, expected_id);
            assert!(model.supports_streaming);
            assert_eq!(
                marker_path(&config, model),
                config.models_dir.join(expected_marker)
            );
        }
    }

    #[test]
    fn nemotron_streaming_normalizes_simple_language_to_locale() {
        let model = find_model("nvidia/nemotron-3.5-asr-streaming-0.6b").expect("model");

        assert_eq!(
            normalize_streaming_language(model, Some("ru")).as_deref(),
            Some("ru-RU")
        );
        assert_eq!(
            normalize_streaming_language(model, Some("auto")).as_deref(),
            Some("auto")
        );
    }

    #[test]
    fn english_nemotron_streaming_forces_english_locale() {
        let model = find_model("nvidia/nemotron-speech-streaming-en-0.6b").expect("model");

        assert_eq!(
            normalize_streaming_language(model, Some("ru")).as_deref(),
            Some("en-US")
        );
    }

    #[test]
    fn moonshine_streaming_omits_language_hint() {
        let model = find_model("moonshine-streaming-tiny").expect("model");

        assert_eq!(normalize_streaming_language(model, Some("ru")), None);
    }

    #[test]
    fn gigaam_resolves_base_model_and_gguf_aliases() {
        let model = find_model("ai-sage/GigaAM-v3").expect("model");

        assert_eq!(model.id, "ai-sage/GigaAM-v3");
        assert_eq!(model.file_name, "gigaam-v3-e2e-rnnt-Q4_K_M.gguf");
        assert!(!model.supports_streaming);
        assert_eq!(
            find_model("gigaam-v3-e2e-rnnt-Q4_K_M.gguf")
                .expect("gguf alias")
                .id,
            model.id
        );
    }

    #[test]
    fn model_path_uses_gguf_only() {
        let root = env::temp_dir().join(format!(
            "talkee-stt-test-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("time")
                .as_nanos()
        ));
        let models_dir = root.join("models");
        fs::create_dir_all(&models_dir).expect("models dir");

        let model = find_model("whisper-base").expect("model");
        let gguf_path = models_dir.join(model.gguf_file_name);
        fs::write(&gguf_path, b"gguf").expect("gguf");

        let config = RuntimeConfig {
            host: "127.0.0.1".to_string(),
            port: 0,
            data_dir: root.clone(),
            models_dir,
            idle_unload_secs: IDLE_UNLOAD_DEFAULT_SECS,
        };

        assert_eq!(model_path(&config, model), gguf_path);
        assert_eq!(download_model_path(&config, model), gguf_path);

        let _ = fs::remove_dir_all(root);
    }

    fn unique_cache_path(name: &str) -> PathBuf {
        env::temp_dir().join(format!(
            "talkee-stt-cache-{}-{}",
            name,
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("time")
                .as_nanos()
        ))
    }

    #[test]
    fn model_cache_hits_after_first_load() {
        let path = unique_cache_path("hit");
        fs::write(&path, b"model").expect("write");
        let mut cache = ModelCache::<u32>::new();
        let mut loads = 0;

        let first = cache
            .get_or_load(&path, "m", |_| {
                loads += 1;
                Ok(7u32)
            })
            .expect("first load");
        assert!(!first.from_cache);
        assert_eq!(*first.model, 7);
        drop(first);

        let second = cache
            .get_or_load(&path, "m", |_| {
                loads += 1;
                Ok(9u32)
            })
            .expect("second load");
        assert!(second.from_cache);
        assert_eq!(*second.model, 7);
        assert_eq!(loads, 1);

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn model_cache_reloads_when_the_path_changes() {
        let first_path = unique_cache_path("first");
        let second_path = unique_cache_path("second");
        fs::write(&first_path, b"a").expect("write first");
        fs::write(&second_path, b"b").expect("write second");

        let mut cache = ModelCache::<u32>::new();
        let first = cache
            .get_or_load(&first_path, "a", |_| Ok(1u32))
            .expect("first load");
        assert!(!first.from_cache);

        let second = cache
            .get_or_load(&second_path, "b", |_| Ok(2u32))
            .expect("second load");
        assert!(!second.from_cache);
        assert_eq!(*second.model, 2);
        assert_eq!(cache.status().map(|(label, _)| label).as_deref(), Some("b"));

        let _ = fs::remove_file(&first_path);
        let _ = fs::remove_file(&second_path);
    }

    #[test]
    fn model_cache_serves_concurrent_leases_from_separate_instances() {
        let path = unique_cache_path("concurrent");
        fs::write(&path, b"model").expect("write");
        let mut cache = ModelCache::<u32>::new();
        let mut loads = 0;

        let first = cache
            .get_or_load(&path, "m", |_| {
                loads += 1;
                Ok(1u32)
            })
            .expect("first lease");
        let second = cache
            .get_or_load(&path, "m", |_| {
                loads += 1;
                Ok(2u32)
            })
            .expect("second lease");

        assert!(!second.from_cache);
        assert_eq!(*first.model, 1);
        assert_eq!(*second.model, 2);
        assert_eq!(loads, 2);

        drop(first);
        drop(second);
        let reused = cache
            .get_or_load(&path, "m", |_| {
                loads += 1;
                Ok(3u32)
            })
            .expect("reused lease");
        assert!(reused.from_cache);
        assert_eq!(loads, 2);

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn model_cache_never_unloads_an_active_lease() {
        let path = unique_cache_path("busy");
        fs::write(&path, b"model").expect("write");
        let mut cache = ModelCache::<u32>::new();

        let lease = cache.get_or_load(&path, "m", |_| Ok(5u32)).expect("lease");
        assert!(cache.unload_if_idle(Duration::ZERO).is_none());
        drop(lease);
        assert_eq!(cache.unload_if_idle(Duration::ZERO), Some(path.clone()));

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn model_cache_unloads_after_idle_timeout() {
        let path = unique_cache_path("idle");
        fs::write(&path, b"model").expect("write");

        let mut cache = ModelCache::<u32>::new();
        cache.get_or_load(&path, "m", |_| Ok(3u32)).expect("load");
        assert!(cache.status().is_some());

        assert!(cache.unload_if_idle(Duration::from_secs(3600)).is_none());
        assert!(cache.status().is_some());

        let unloaded = cache.unload_if_idle(Duration::ZERO);
        assert_eq!(unloaded, Some(path.clone()));
        assert!(cache.status().is_none());

        let _ = fs::remove_file(&path);
    }
}
