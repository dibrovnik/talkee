mod errors;
pub mod file_jobs;
mod routing;
pub mod text_requests;

use self::routing::{
    is_likely_local_url, local_runtime_kind_from_endpoint, port_from_url,
    resolve_chat_completions_url, resolve_embeddings_url, resolve_managed_models_url,
    resolve_managed_transcription_url, resolve_whisper_model_download_url,
    resolve_whisper_models_url, resolve_whisper_url,
};
use crate::local_stt;
use crate::logger;
use crate::media;
use crate::prompt_config;
use crate::stt_hints;
use base64::Engine;
use reqwest::multipart;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

static TEXT_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static LOCAL_TEXT_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static LONG_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static LOCAL_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static LOCAL_LONG_HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
const DICTATION_STREAM_UPDATE_EVENT: &str = "dictation-stream:update";

/// Bounded budget for short interactive STT (dictation) requests.
const BOUNDED_HTTP_TIMEOUT_SECS: u64 = 120;
/// Budget for long file chunks, diarization and local model downloads.
const LONG_HTTP_TIMEOUT_SECS: u64 = 1800;

fn http_client() -> &'static reqwest::Client {
    HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            // Disable connection pooling so VPN / network changes take effect
            // immediately without requiring an app restart.
            .pool_max_idle_per_host(0)
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(BOUNDED_HTTP_TIMEOUT_SECS))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

fn long_http_client() -> &'static reqwest::Client {
    LONG_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .pool_max_idle_per_host(0)
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(LONG_HTTP_TIMEOUT_SECS))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

fn local_http_client() -> &'static reqwest::Client {
    LOCAL_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            // Loopback endpoints must bypass Windows/VPN system proxies.
            .no_proxy()
            .pool_max_idle_per_host(0)
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(BOUNDED_HTTP_TIMEOUT_SECS))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

fn local_long_http_client() -> &'static reqwest::Client {
    LOCAL_LONG_HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .no_proxy()
            .pool_max_idle_per_host(0)
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(LONG_HTTP_TIMEOUT_SECS))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

/// Only text processing reuses connections; audio clients retain their VPN policy.
fn text_http_client(is_local: bool) -> &'static reqwest::Client {
    let slot = if is_local {
        &LOCAL_TEXT_HTTP_CLIENT
    } else {
        &TEXT_HTTP_CLIENT
    };
    slot.get_or_init(|| {
        let mut builder = reqwest::Client::builder()
            .pool_max_idle_per_host(1)
            .pool_idle_timeout(Duration::from_secs(30))
            .retry(reqwest::retry::never())
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(if is_local {
                LONG_HTTP_TIMEOUT_SECS
            } else {
                BOUNDED_HTTP_TIMEOUT_SECS
            }));
        if is_local {
            builder = builder.no_proxy();
        }
        builder
            .build()
            .expect("valid text HTTP client configuration")
    })
}

/// Which HTTP client family an STT request may use.
///
/// Long file chunks need the 1800-second clients, while a short dictation keeps
/// the bounded 120-second client so a hung endpoint still fails promptly. The
/// long clients are never reused for dictation cleanup.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SttClientProfile {
    /// Short interactive audio: the bounded client.
    Bounded,
    /// Long file chunks: the long client for the matching endpoint family.
    Long,
}

/// Per-call STT options that differ between dictation and a file chunk.
#[derive(Clone, Copy, Debug)]
struct SttRequestOptions {
    /// Speaker diarization needs timed segments from the runtime.
    require_segments: bool,
    /// Offset added to every returned segment inside a chunked file job.
    segment_offset_seconds: f64,
    /// Which HTTP client family may serve this request.
    client_profile: SttClientProfile,
    /// Ordinary dictation only; file jobs never send vocabulary hints.
    allow_vocabulary_hints: bool,
}

/// Dictation keeps the bounded budget; file chunks get the long one.
pub fn stt_client_profile(is_file_chunk: bool) -> SttClientProfile {
    if is_file_chunk {
        SttClientProfile::Long
    } else {
        SttClientProfile::Bounded
    }
}

impl SttClientProfile {
    fn client(self, is_local_endpoint: bool) -> reqwest::Client {
        match (self, is_local_endpoint) {
            (SttClientProfile::Long, true) => (*local_long_http_client()).clone(),
            (SttClientProfile::Long, false) => (*long_http_client()).clone(),
            (SttClientProfile::Bounded, true) => (*local_http_client()).clone(),
            (SttClientProfile::Bounded, false) => (*http_client()).clone(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub struct TranscribeRequest {
    pub audio_base64: String,
    pub language: String,
    pub api_key: String,
    pub whisper_api_key: Option<String>,
    pub style: String,
    pub whisper_endpoint: Option<String>,
    pub local_models_dir: Option<String>,
    pub whisper_model: Option<String>,
    pub file_name: Option<String>,
    pub mime_type: Option<String>,
    pub mode: Option<String>,
    pub streaming_enabled: Option<bool>,
    pub streaming_request_id: Option<String>,
    /// Ordinary dictation only: terms selected from the vocabulary snapshot.
    #[serde(default)]
    pub vocabulary_hints: Option<Vec<String>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DictationStreamUpdatePayload {
    request_id: String,
    status: String,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

#[derive(Deserialize, Debug)]
struct LocalStreamingTranscriptionEvent {
    status: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    message: Option<String>,
}

#[derive(Debug)]
enum LocalStreamingTranscriptionError {
    Http { status: u16, body: String },
    Request(String),
    Parse(String),
}

impl LocalStreamingTranscriptionError {
    fn into_message(self) -> String {
        match self {
            LocalStreamingTranscriptionError::Http { status, body } => {
                if matches!(status, 401 | 403) {
                    errors::local_stt_runtime_rejected_message(status, &body)
                } else {
                    format!("Whisper streaming API error ({})", status)
                }
            }
            LocalStreamingTranscriptionError::Request(message)
            | LocalStreamingTranscriptionError::Parse(message) => message,
        }
    }
}

#[derive(Serialize, Deserialize)]
pub struct TranscribeResponse {
    pub raw: String,
    pub cleaned: String,
    #[serde(default)]
    pub mode: TranscriptionMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speakers: Option<Vec<Speaker>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub segments: Option<Vec<SpeakerTranscriptSegment>>,
    /// True only when vocabulary hints actually reached the recognizer.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hints_applied: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TranscriptionMode {
    #[default]
    Plain,
    Speakers,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Speaker {
    pub id: String,
    pub label: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpeakerTranscriptSegment {
    pub start: f64,
    pub end: f64,
    pub speaker_id: String,
    pub speaker_label: String,
    pub text: String,
}

#[derive(Serialize, Deserialize)]
pub struct FilePathTranscriptionRequest {
    pub request_id: String,
    pub file_path: String,
    pub file_name: Option<String>,
    pub file_size: Option<u64>,
    pub language: String,
    pub api_key: String,
    pub whisper_api_key: Option<String>,
    pub style: String,
    pub whisper_endpoint: Option<String>,
    pub local_models_dir: Option<String>,
    pub whisper_model: Option<String>,
    pub use_own_key: bool,
    #[serde(default)]
    pub speaker_diarization: bool,
}

#[derive(Serialize, Clone)]
struct FileTranscriptionProgressPayload {
    request_id: String,
    status: String,
    current_chunk: usize,
    total_chunks: usize,
    message: String,
    #[serde(flatten)]
    work: Option<FileWorkProgress>,
}

#[derive(Serialize, Clone)]
struct FileWorkProgress {
    completed_chunks: usize,
    completed_audio_seconds: Option<f64>,
    total_audio_seconds: Option<f64>,
    transcription_elapsed_seconds: f64,
}

const FILE_TRANSCRIPTION_PROGRESS_EVENT: &str = "file-transcription-progress";

fn build_whisper_prompt(language: &str, style: &str) -> Option<String> {
    match prompt_config::build_whisper_hint(language, style) {
        Ok(hint) => hint,
        Err(err) => {
            logger::log_error("WHISPER", &format!("Failed to build whisper hint: {}", err));
            None
        }
    }
}

fn is_known_whisper_hallucination(text: &str) -> bool {
    let normalized = text.trim().to_lowercase();
    if normalized.is_empty() {
        return true;
    }

    let has_subtitle_credit_pattern = normalized.contains("редактор субтитров")
        || normalized.contains("editor subs")
        || normalized.contains("subtitles by");
    let has_proofreader_pattern = normalized.contains("корректор")
        || normalized.contains("proofread")
        || normalized.contains("correction by");
    let has_known_name = normalized.contains("синецк") || normalized.contains("егоров");

    has_subtitle_credit_pattern && (has_proofreader_pattern || has_known_name)
}

#[derive(Deserialize, Debug)]
struct WhisperSegment {
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    start: Option<f64>,
    #[serde(default)]
    end: Option<f64>,
    #[serde(default)]
    avg_logprob: Option<f64>,
    #[serde(default)]
    no_speech_prob: Option<f64>,
    #[serde(default)]
    compression_ratio: Option<f64>,
}

#[derive(Deserialize, Debug)]
struct WhisperResp {
    text: String,
    #[serde(default)]
    duration: Option<f64>,
    #[serde(default)]
    segments: Vec<WhisperSegment>,
}

#[derive(Clone, Debug, PartialEq)]
struct SttTranscriptSegment {
    start: f64,
    end: f64,
    text: String,
}

struct AudioTranscriptionResult {
    raw: String,
    cleaned: String,
    segments: Vec<SttTranscriptSegment>,
    hints_applied: bool,
}

fn plain_transcribe_response(raw: String, cleaned: String) -> TranscribeResponse {
    TranscribeResponse {
        raw,
        cleaned,
        mode: TranscriptionMode::Plain,
        speakers: None,
        segments: None,
        hints_applied: false,
    }
}

fn emit_dictation_stream_update(
    app: &AppHandle,
    request_id: &str,
    status: &str,
    text: &str,
    message: Option<&str>,
) {
    let payload = DictationStreamUpdatePayload {
        request_id: request_id.to_string(),
        status: status.to_string(),
        text: text.to_string(),
        message: message.map(ToString::to_string),
    };

    if let Err(err) = app.emit(DICTATION_STREAM_UPDATE_EVENT, payload) {
        logger::log_error(
            "WHISPER",
            &format!("Failed to emit dictation stream update: {}", err),
        );
    }
}

fn resolve_streaming_transcription_url(whisper_url: &str) -> String {
    let base = whisper_url.trim_end_matches('/');
    if base.ends_with("/stream") {
        base.to_string()
    } else {
        format!("{}/stream", base)
    }
}

struct WhisperMultipartParams<'a> {
    audio_bytes: Vec<u8>,
    file_name: &'a str,
    mime_type: &'a str,
    fields: &'a WhisperFormFields,
}

/// Text fields of one STT request; built once and reused by the streaming
/// attempt and its JSON fallback so both carry the same prompt.
#[derive(Debug, Clone, PartialEq)]
struct WhisperFormFields {
    fields: Vec<(&'static str, String)>,
    hints_applied: bool,
}

struct WhisperFieldParams<'a> {
    whisper_model: &'a str,
    is_transcribe_model: bool,
    is_local_endpoint: bool,
    require_segments: bool,
    use_streaming: bool,
    language: &'a str,
    lang_param: &'a str,
    base_prompt: Option<String>,
    hint_adapter: Option<stt_hints::SttHintAdapter>,
    vocabulary_hints: Option<&'a [String]>,
}

fn whisper_form_fields(params: WhisperFieldParams<'_>) -> WhisperFormFields {
    let WhisperFieldParams {
        whisper_model,
        is_transcribe_model,
        is_local_endpoint,
        require_segments,
        use_streaming,
        language,
        lang_param,
        base_prompt,
        hint_adapter,
        vocabulary_hints,
    } = params;

    // The managed runtime ignored `prompt` before it reached Whisper inference,
    // so it is sent there only together with vocabulary hints.
    let plan = stt_hints::plan_prompt(
        base_prompt,
        vocabulary_hints,
        hint_adapter,
        !is_local_endpoint,
    );
    let mut fields: Vec<(&'static str, String)> = vec![("model", whisper_model.to_string())];

    if is_transcribe_model {
        // gpt-4o-transcribe / gpt-4o-mini-transcribe accept only "json" or
        // "text" and take context through the documented `prompt` field.
        fields.push(("response_format", "json".to_string()));
    } else if is_local_endpoint {
        // Local runtime: use the most compatible response format.
        fields.push((
            "response_format",
            if require_segments {
                "verbose_json"
            } else {
                "json"
            }
            .to_string(),
        ));

        if !lang_param.is_empty() || (use_streaming && language == "auto") {
            fields.push((
                "language",
                if use_streaming && language == "auto" {
                    "auto".to_string()
                } else {
                    lang_param.to_string()
                },
            ));
        }

        if use_streaming {
            fields.push(("streaming", "true".to_string()));
        }
    } else {
        // Classic Whisper API (OpenAI / compatible): support verbose_json, language, prompt
        fields.push(("response_format", "verbose_json".to_string()));
    }

    if let Some(prompt) = plan.prompt {
        fields.push(("prompt", prompt));
    }
    if !is_transcribe_model && !is_local_endpoint && !lang_param.is_empty() {
        fields.push(("language", lang_param.to_string()));
    }

    WhisperFormFields {
        fields,
        hints_applied: plan.hints_applied,
    }
}

fn build_whisper_multipart_form(
    params: WhisperMultipartParams<'_>,
) -> Result<multipart::Form, String> {
    let file_part = multipart::Part::bytes(params.audio_bytes)
        .file_name(params.file_name.to_string())
        .mime_str(params.mime_type)
        .map_err(|e| format!("MIME error: {}", e))?;

    Ok(params.fields.fields.iter().fold(
        multipart::Form::new().part("file", file_part),
        |form, (name, value)| form.text(*name, value.clone()),
    ))
}

async fn send_local_streaming_transcription_request(
    app: &AppHandle,
    client: &reqwest::Client,
    whisper_url: &str,
    form: multipart::Form,
    request_id: &str,
) -> Result<String, LocalStreamingTranscriptionError> {
    let streaming_url = resolve_streaming_transcription_url(whisper_url);
    logger::log_info(
        "WHISPER",
        &format!("Sending streaming request to {}", streaming_url),
    );

    let mut response = client
        .post(&streaming_url)
        .multipart(form)
        .send()
        .await
        .map_err(|e| {
            LocalStreamingTranscriptionError::Request(format!(
                "Whisper streaming request failed: {}",
                e
            ))
        })?;

    let status = response.status();
    logger::log_info("WHISPER", &format!("Streaming response status: {}", status));

    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(LocalStreamingTranscriptionError::Http {
            status: status.as_u16(),
            body,
        });
    }

    let mut pending = String::new();
    let mut final_text = String::new();

    while let Some(chunk) = response.chunk().await.map_err(|e| {
        LocalStreamingTranscriptionError::Request(format!(
            "Whisper streaming response read failed: {}",
            e
        ))
    })? {
        pending.push_str(&String::from_utf8_lossy(&chunk));
        drain_local_streaming_lines(app, request_id, &mut pending, &mut final_text)?;
    }

    let trailing = pending.trim();
    if !trailing.is_empty() {
        let event = parse_local_streaming_event(trailing)?;
        apply_local_streaming_event(app, request_id, event, &mut final_text)?;
    }

    Ok(final_text.trim().to_string())
}

fn drain_local_streaming_lines(
    app: &AppHandle,
    request_id: &str,
    pending: &mut String,
    final_text: &mut String,
) -> Result<(), LocalStreamingTranscriptionError> {
    while let Some(index) = pending.find('\n') {
        let line = pending[..index].trim_end_matches('\r').trim().to_string();
        pending.drain(..index + 1);

        if line.is_empty() {
            continue;
        }

        let event = parse_local_streaming_event(&line)?;
        apply_local_streaming_event(app, request_id, event, final_text)?;
    }

    Ok(())
}

fn parse_local_streaming_event(
    line: &str,
) -> Result<LocalStreamingTranscriptionEvent, LocalStreamingTranscriptionError> {
    serde_json::from_str::<LocalStreamingTranscriptionEvent>(line).map_err(|_| {
        LocalStreamingTranscriptionError::Parse("Whisper streaming response parse error".into())
    })
}

fn apply_local_streaming_event(
    app: &AppHandle,
    request_id: &str,
    event: LocalStreamingTranscriptionEvent,
    final_text: &mut String,
) -> Result<(), LocalStreamingTranscriptionError> {
    match event.status.as_str() {
        "started" => {
            emit_dictation_stream_update(app, request_id, "started", &event.text, None);
        }
        "partial" => {
            *final_text = event.text.clone();
            emit_dictation_stream_update(app, request_id, "partial", &event.text, None);
        }
        "final" => {
            *final_text = event.text.clone();
            emit_dictation_stream_update(app, request_id, "final", &event.text, None);
        }
        "error" => {
            let message = event
                .message
                .unwrap_or_else(|| "Whisper streaming runtime returned an error".to_string());
            emit_dictation_stream_update(app, request_id, "error", &event.text, Some(&message));
            return Err(LocalStreamingTranscriptionError::Request(message));
        }
        other => {
            logger::log_info(
                "WHISPER",
                &format!("Ignoring unknown streaming event status: {}", other),
            );
        }
    }

    Ok(())
}

fn is_likely_short_uncertain_transcription(
    text: &str,
    duration_seconds: Option<f64>,
    segments: &[WhisperSegment],
) -> bool {
    let normalized = text.trim();
    if normalized.is_empty() {
        return true;
    }

    let duration_seconds = duration_seconds.unwrap_or_default();
    let short_audio = duration_seconds > 0.0 && duration_seconds <= 1.2;
    let short_text = normalized.chars().count() <= 18;
    let short_token_count = normalized.split_whitespace().count() <= 4;

    if !short_audio || !short_text || !short_token_count || segments.is_empty() {
        return false;
    }

    let all_high_no_speech = segments
        .iter()
        .all(|segment| segment.no_speech_prob.unwrap_or(0.0) >= 0.55);
    let all_low_confidence = segments
        .iter()
        .all(|segment| segment.avg_logprob.unwrap_or(0.0) <= -0.9);
    let any_high_compression = segments
        .iter()
        .any(|segment| segment.compression_ratio.unwrap_or(0.0) >= 2.2);

    all_high_no_speech || all_low_confidence || any_high_compression
}

fn normalize_repetition_key(value: &str) -> String {
    let normalized = value.trim().to_lowercase().replace('ё', "е");
    let mut key = String::with_capacity(normalized.len());

    for ch in normalized.chars() {
        if ch.is_alphanumeric() {
            key.push(ch);
        } else {
            key.push(' ');
        }
    }

    key.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_known_caption_artifact_key(key: &str) -> bool {
    key == "продолжение следует"
        || key == "to be continued"
        || key == "thanks for watching"
        || key == "спасибо за просмотр"
}

fn split_transcript_units(text: &str) -> Vec<String> {
    let mut units = Vec::new();
    let mut current = String::new();

    for ch in text.chars() {
        current.push(ch);
        if matches!(ch, '.' | '!' | '?' | '…' | '\n') {
            let trimmed = current.trim();
            if !normalize_repetition_key(trimmed).is_empty() {
                units.push(trimmed.to_string());
            }
            current.clear();
        }
    }

    let trimmed = current.trim();
    if !normalize_repetition_key(trimmed).is_empty() {
        units.push(trimmed.to_string());
    }

    if units.is_empty() && !text.trim().is_empty() {
        units.push(text.trim().to_string());
    }

    units
}

fn sanitize_repetitive_transcript_text(text: &str) -> String {
    let units = split_transcript_units(text);
    if units.is_empty() {
        return String::new();
    }

    let mut totals = std::collections::HashMap::<String, usize>::new();
    for unit in &units {
        let key = normalize_repetition_key(unit);
        if !key.is_empty() {
            *totals.entry(key).or_insert(0) += 1;
        }
    }

    let mut kept_counts = std::collections::HashMap::<String, usize>::new();
    let mut kept = Vec::new();

    for unit in units {
        let key = normalize_repetition_key(&unit);
        if key.is_empty() || is_known_caption_artifact_key(&key) {
            continue;
        }

        let total = totals.get(&key).copied().unwrap_or(0);
        if total >= 3 {
            let count = kept_counts.entry(key).or_insert(0);
            if *count >= 1 {
                continue;
            }
            *count += 1;
        }

        kept.push(unit);
    }

    kept.join(" ").trim().to_string()
}

fn is_repeated_segment_filter_candidate(key: &str) -> bool {
    if is_known_caption_artifact_key(key) {
        return true;
    }

    let token_count = key.split_whitespace().count();
    key == "спасибо" || (2..=12).contains(&token_count)
}

fn sanitize_stt_segments(segments: Vec<SttTranscriptSegment>) -> Vec<SttTranscriptSegment> {
    let mut cleaned = Vec::with_capacity(segments.len());
    for mut segment in segments {
        segment.text = sanitize_repetitive_transcript_text(&segment.text);
        if !segment.text.trim().is_empty() {
            cleaned.push(segment);
        }
    }

    let mut totals = std::collections::HashMap::<String, usize>::new();
    for segment in &cleaned {
        let key = normalize_repetition_key(&segment.text);
        if !key.is_empty() {
            *totals.entry(key).or_insert(0) += 1;
        }
    }

    let original_len = cleaned.len();
    let mut seen = std::collections::HashMap::<String, usize>::new();
    let filtered = cleaned
        .into_iter()
        .filter(|segment| {
            let key = normalize_repetition_key(&segment.text);
            if key.is_empty() || is_known_caption_artifact_key(&key) {
                return false;
            }

            let total = totals.get(&key).copied().unwrap_or(0);
            if total >= 3 && is_repeated_segment_filter_candidate(&key) {
                let count = seen.entry(key).or_insert(0);
                if *count >= 1 {
                    return false;
                }
                *count += 1;
            }

            true
        })
        .collect::<Vec<_>>();

    if filtered.len() != original_len {
        logger::log_info(
            "WHISPER",
            &format!(
                "Filtered repetitive local STT segments: before={}, after={}",
                original_len,
                filtered.len()
            ),
        );
    }

    filtered
}

#[tauri::command]
pub async fn transcribe_and_clean(
    app: AppHandle,
    req: TranscribeRequest,
) -> Result<TranscribeResponse, String> {
    logger::log_info(
        "API",
        &format!(
            "Starting transcription... style={}, language={}, whisper_model={:?}",
            req.style, req.language, req.whisper_model
        ),
    );

    let audio_bytes = base64::engine::general_purpose::STANDARD
        .decode(&req.audio_base64)
        .map_err(|e| {
            let err = format!("Base64 decode error: {}", e);
            logger::log_error("API", &err);
            err
        })?;

    let file_name = req
        .file_name
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("audio.webm")
        .to_string();
    let mime_type = req
        .mime_type
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("audio/webm")
        .to_string();

    transcribe_audio_bytes(app, &req, audio_bytes, file_name, mime_type).await
}

async fn transcribe_audio_bytes(
    app: AppHandle,
    req: &TranscribeRequest,
    audio_bytes: Vec<u8>,
    file_name: String,
    mime_type: String,
) -> Result<TranscribeResponse, String> {
    let result = transcribe_audio_bytes_internal(
        app,
        req,
        audio_bytes,
        file_name,
        mime_type,
        SttRequestOptions {
            require_segments: false,
            segment_offset_seconds: 0.0,
            // Dictation is short: never the long file budget.
            client_profile: stt_client_profile(false),
            allow_vocabulary_hints: true,
        },
    )
    .await?;
    let mut response = plain_transcribe_response(result.raw, result.cleaned);
    response.hints_applied = result.hints_applied;
    Ok(response)
}

/// Recognizes one ready WAV unit with a concrete local model.
///
/// Quality call transcription runs this helper twice per speaker turn: once for
/// the GigaAM base and once for the Parakeet donor. It deliberately reuses the
/// normal request path so runtime startup, model fallback, local WAV conversion
/// and proxy policy stay identical to file transcription.
pub(crate) async fn transcribe_local_wav_text(
    app: AppHandle,
    req: &TranscribeRequest,
    audio_bytes: Vec<u8>,
) -> Result<String, String> {
    let result = transcribe_audio_bytes_internal(
        app,
        req,
        audio_bytes,
        "talkee-call-quality-unit.wav".to_string(),
        "audio/wav".to_string(),
        SttRequestOptions {
            require_segments: false,
            segment_offset_seconds: 0.0,
            client_profile: stt_client_profile(true),
            allow_vocabulary_hints: false,
        },
    )
    .await?;
    Ok(if result.raw.trim().is_empty() {
        result.cleaned
    } else {
        result.raw
    })
}

async fn transcribe_audio_bytes_internal(
    app: AppHandle,
    req: &TranscribeRequest,
    audio_bytes: Vec<u8>,
    mut file_name: String,
    mut mime_type: String,
    options: SttRequestOptions,
) -> Result<AudioTranscriptionResult, String> {
    let SttRequestOptions {
        require_segments,
        segment_offset_seconds,
        client_profile,
        allow_vocabulary_hints,
    } = options;
    // Runtime startup talks to the local managed endpoint only.
    let client = local_http_client();

    // ── Step 1: Whisper Speech-to-Text ──────────────────────────────────
    let mut whisper_url = req
        .whisper_endpoint
        .as_ref()
        .filter(|s| !s.is_empty())
        .map(|s| {
            let base = s.trim_end_matches('/');
            if base.ends_with("/transcriptions") {
                base.to_string()
            } else if base.ends_with("/audio") {
                format!("{}/transcriptions", base)
            } else {
                format!("{}/v1/audio/transcriptions", base)
            }
        })
        .unwrap_or_else(|| "https://api.openai.com/v1/audio/transcriptions".to_string());

    let local_models_url =
        is_likely_local_url(&whisper_url).then(|| resolve_whisper_models_url(&whisper_url));
    let managed_runtime_kind = local_models_url
        .as_deref()
        .and_then(local_stt::managed_runtime_kind);

    if let (Some(models_url), Some(_)) = (local_models_url.as_deref(), managed_runtime_kind) {
        let runtime_base_url =
            local_stt::ensure_runtime(&app, client, models_url, req.local_models_dir.as_deref())
                .await?;
        whisper_url = resolve_managed_transcription_url(&runtime_base_url);
    }

    logger::log_info(
        "WHISPER",
        &format!(
            "Sending request to {}, audio_size: {} bytes",
            whisper_url,
            audio_bytes.len()
        ),
    );

    let audio_bytes = if is_likely_local_url(&whisper_url) {
        let input_file_name = file_name.clone();
        file_name = "talkee-local-stt.wav".to_string();
        mime_type = "audio/wav".to_string();
        media::convert_audio_to_local_stt_wav(&app, &audio_bytes, &input_file_name).await?
    } else {
        audio_bytes
    };

    let lang_param = if req.language == "auto" {
        String::new()
    } else {
        req.language.clone()
    };

    let mut whisper_model = req
        .whisper_model
        .as_deref()
        .unwrap_or("whisper-1")
        .to_string();
    if let Some(kind) = managed_runtime_kind {
        if let Ok(Some(installed_model)) = local_stt::resolve_installed_model_for_runtime(
            &app,
            kind,
            req.local_models_dir.as_deref(),
            &whisper_model,
        ) {
            if installed_model != whisper_model {
                logger::log_info(
                    "LOCAL_STT",
                    &format!(
                        "Requested local STT model {} is not installed; using {}",
                        whisper_model, installed_model
                    ),
                );
                whisper_model = installed_model;
            }
        }
    }
    let is_transcribe_model = whisper_model.contains("transcribe");

    // Local faster-whisper runtimes do not always support verbose_json.
    // Fall back to plain "json" for local endpoints so segments/duration won't
    // be available, but transcription will succeed.
    let is_local_endpoint = whisper_url.contains("127.0.0.1") || whisper_url.contains("localhost");
    let use_streaming =
        is_local_endpoint && req.streaming_enabled.unwrap_or(false) && !require_segments;
    let live_streaming_request_id = use_streaming
        .then(|| {
            req.streaming_request_id
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
        })
        .flatten();

    let whisper_key = if is_local_endpoint {
        None
    } else {
        req.whisper_api_key
            .as_ref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .or_else(|| Some(req.api_key.trim()).filter(|s| !s.is_empty()))
    };

    let stt_client = client_profile.client(is_local_endpoint);
    let hint_adapter = allow_vocabulary_hints
        .then(|| stt_hints::batch_adapter(&whisper_url, &whisper_model))
        .flatten();
    let form_fields = whisper_form_fields(WhisperFieldParams {
        whisper_model: &whisper_model,
        is_transcribe_model,
        is_local_endpoint,
        require_segments,
        use_streaming,
        language: &req.language,
        lang_param: &lang_param,
        base_prompt: build_whisper_prompt(&req.language, "classic"),
        hint_adapter,
        vocabulary_hints: req.vocabulary_hints.as_deref(),
    });
    let hints_applied = form_fields.hints_applied;
    if hints_applied {
        logger::log_info(
            "VOCABULARY",
            &format!(
                "event=stt_hints terms={}",
                req.vocabulary_hints.as_deref().map_or(0, <[String]>::len)
            ),
        );
    }

    let mut streaming_body: Option<WhisperResp> = None;
    if let Some(request_id) = live_streaming_request_id {
        let form = build_whisper_multipart_form(WhisperMultipartParams {
            audio_bytes: audio_bytes.clone(),
            file_name: &file_name,
            mime_type: &mime_type,
            fields: &form_fields,
        })?;

        match send_local_streaming_transcription_request(
            &app,
            &stt_client,
            &whisper_url,
            form,
            request_id,
        )
        .await
        {
            Ok(text) => {
                streaming_body = Some(WhisperResp {
                    text,
                    duration: None,
                    segments: Vec::new(),
                });
            }
            Err(LocalStreamingTranscriptionError::Http { status: 404, .. }) => {
                logger::log_info(
                    "WHISPER",
                    "Streaming endpoint unavailable, falling back to JSON transcription: status=404",
                );
            }
            Err(err) => {
                let message = err.into_message();
                emit_dictation_stream_update(&app, request_id, "error", "", Some(&message));
                logger::log_error("WHISPER", "Streaming transcription failed");
                return Err(message);
            }
        }
    }

    let whisper_body: WhisperResp = if let Some(body) = streaming_body {
        body
    } else {
        let form = build_whisper_multipart_form(WhisperMultipartParams {
            audio_bytes,
            file_name: &file_name,
            mime_type: &mime_type,
            fields: &form_fields,
        })?;

        let mut whisper_request = stt_client.post(&whisper_url).multipart(form);
        if let Some(whisper_key) = whisper_key {
            whisper_request = whisper_request.bearer_auth(whisper_key);
        }

        let whisper_res = whisper_request.send().await.map_err(|e| {
            let err = format!("Whisper request failed: {}", e);
            logger::log_error("WHISPER", &err);
            err
        })?;

        let status = whisper_res.status();
        logger::log_info("WHISPER", &format!("Response status: {}", status));

        if !status.is_success() {
            let body = whisper_res.text().await.unwrap_or_default();
            if is_local_endpoint && matches!(status.as_u16(), 401 | 403) {
                let err = errors::local_stt_runtime_rejected_message(status.as_u16(), &body);
                logger::log_error(
                    "WHISPER",
                    &format!("Local STT rejected request: status={}", status.as_u16()),
                );
                return Err(err);
            }

            let err = if is_local_endpoint {
                errors::local_stt_runtime_error_message(status.as_u16(), &body)
            } else {
                format!("Whisper API error ({})", status)
            };
            logger::log_error(
                "WHISPER",
                &format!("{} body_chars={}", err, body.chars().count()),
            );
            return Err(err);
        }

        whisper_res.json().await.map_err(|e| {
            let err = format!("Whisper response parse error: {}", e);
            logger::log_error("WHISPER", &err);
            err
        })?
    };
    let raw = whisper_body.text.trim().to_string();
    logger::log_info(
        "WHISPER",
        &format!("Transcribed: chars={}", raw.chars().count()),
    );

    if raw.is_empty() {
        logger::log_info("WHISPER", "Empty transcription, returning empty response");
        return Ok(AudioTranscriptionResult {
            raw: String::new(),
            cleaned: String::new(),
            segments: Vec::new(),
            hints_applied: false,
        });
    }

    let sanitized_raw = sanitize_repetitive_transcript_text(&raw);
    if sanitized_raw != raw {
        logger::log_info(
            "WHISPER",
            &format!(
                "Sanitized repetitive local STT text: before_chars={}, after_chars={}",
                raw.chars().count(),
                sanitized_raw.chars().count()
            ),
        );
    }

    if sanitized_raw.is_empty() {
        logger::log_info(
            "WHISPER",
            &format!(
                "Detected likely repetitive silence hallucination, dropping transcription: chars={}",
                raw.chars().count()
            ),
        );
        return Ok(AudioTranscriptionResult {
            raw: String::new(),
            cleaned: String::new(),
            segments: Vec::new(),
            hints_applied: false,
        });
    }

    if is_known_whisper_hallucination(&raw) {
        logger::log_info(
            "WHISPER",
            &format!(
                "Detected likely silence hallucination, dropping transcription: chars={}",
                raw.chars().count()
            ),
        );
        return Ok(AudioTranscriptionResult {
            raw: String::new(),
            cleaned: String::new(),
            segments: Vec::new(),
            hints_applied: false,
        });
    }

    // Transcribe models don't return segments/duration, skip uncertainty check
    if !is_transcribe_model
        && is_likely_short_uncertain_transcription(
            &raw,
            whisper_body.duration,
            &whisper_body.segments,
        )
    {
        logger::log_info(
            "WHISPER",
            &format!(
                "Detected likely short uncertain transcription, dropping result: chars={} duration={:?} segments={}",
                raw.chars().count(), whisper_body.duration, whisper_body.segments.len()
            ),
        );
        return Ok(AudioTranscriptionResult {
            raw: String::new(),
            cleaned: String::new(),
            segments: Vec::new(),
            hints_applied: false,
        });
    }

    logger::log_info("API", "Transcription complete");

    let raw_segments = whisper_body
        .segments
        .iter()
        .filter_map(|segment| {
            let text = segment.text.as_deref()?.trim();
            if text.is_empty() {
                return None;
            }

            let start = segment.start? + segment_offset_seconds;
            let end = segment.end? + segment_offset_seconds;
            if end <= start {
                return None;
            }

            Some(SttTranscriptSegment {
                start,
                end,
                text: text.to_string(),
            })
        })
        .collect::<Vec<_>>();
    let segments = sanitize_stt_segments(raw_segments);

    if require_segments && segments.is_empty() {
        if whisper_body.segments.is_empty() {
            return Err(
                "Для разделения по говорящим нужна локальная Whisper-модель с таймкодами."
                    .to_string(),
            );
        }

        logger::log_info(
            "WHISPER",
            "All timestamped local STT segments were filtered as repetitive hallucinations",
        );
        return Ok(AudioTranscriptionResult {
            raw: String::new(),
            cleaned: String::new(),
            segments: Vec::new(),
            hints_applied: false,
        });
    }

    let cleaned_raw = if require_segments && !segments.is_empty() {
        segments
            .iter()
            .map(|segment| segment.text.trim())
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    } else {
        sanitized_raw
    };

    Ok(AudioTranscriptionResult {
        raw: cleaned_raw.clone(),
        cleaned: cleaned_raw,
        segments,
        hints_applied,
    })
}

#[tauri::command]
pub async fn transcribe_only(
    app: AppHandle,
    mut req: TranscribeRequest,
) -> Result<TranscribeResponse, String> {
    req.mode = Some("transcribe_only".to_string());
    req.vocabulary_hints = None;
    transcribe_and_clean(app, req).await
}

fn emit_file_progress(
    app: &AppHandle,
    request_id: &str,
    status: &str,
    current_chunk: usize,
    total_chunks: usize,
    message: &str,
) {
    let _ = app.emit(
        FILE_TRANSCRIPTION_PROGRESS_EVENT,
        FileTranscriptionProgressPayload {
            request_id: request_id.to_string(),
            status: status.to_string(),
            current_chunk,
            total_chunks,
            message: message.to_string(),
            work: None,
        },
    );
}

fn emit_file_work_progress(
    app: &AppHandle,
    request_id: &str,
    current_chunk: usize,
    total_chunks: usize,
    message: &str,
    work: FileWorkProgress,
) {
    let _ = app.emit(
        FILE_TRANSCRIPTION_PROGRESS_EVENT,
        FileTranscriptionProgressPayload {
            request_id: request_id.to_string(),
            status: "transcribing".to_string(),
            current_chunk,
            total_chunks,
            message: message.to_string(),
            work: Some(work),
        },
    );
}

#[derive(Deserialize)]
struct DiarizationResponse {
    #[serde(default)]
    segments: Vec<DiarizationSegment>,
}

#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct DiarizationSegment {
    start: f64,
    end: f64,
    #[serde(alias = "speaker_id")]
    speaker_id: String,
}

fn is_repairable_diarization_runtime_error(message: &str) -> bool {
    let normalized = message.to_lowercase();
    normalized.contains("sherpa-onnx установлен")
        && (normalized.contains("diarization binary")
            || normalized.contains("binary для разметки говорящих")
            || normalized.contains("python runtime для разметки говорящих"))
}

fn file_transcription_uses_own_key(req: &FilePathTranscriptionRequest) -> bool {
    let whisper_url = resolve_whisper_url(req.whisper_endpoint.as_deref());
    req.use_own_key || is_likely_local_url(&whisper_url)
}

fn local_model_prefers_streaming_transcription(model: Option<&str>) -> bool {
    model
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.to_lowercase().contains("streaming"))
        .unwrap_or(false)
}

/// Whether the plain-file path may use the streaming protocol for this request.
///
/// The managed streaming runtime starts a stream only for a concrete language;
/// with `auto` (or an empty selection) it answers `unsupported language`, so the
/// request must take the ordinary JSON path instead of failing.
fn file_streaming_supported(
    is_local_stt_endpoint: bool,
    speaker_diarization: bool,
    model: Option<&str>,
    language: &str,
) -> bool {
    if !is_local_stt_endpoint || speaker_diarization {
        return false;
    }
    if !local_model_prefers_streaming_transcription(model) {
        return false;
    }
    !matches!(language.trim().to_lowercase().as_str(), "" | "auto")
}

fn local_file_transcription_segment_seconds(model: Option<&str>) -> Option<u32> {
    model
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_lowercase)
        .filter(|value| value.contains("gigaam"))
        .map(|_| 25)
}

fn ensure_diarized_file_preconditions(req: &FilePathTranscriptionRequest) -> Result<(), String> {
    let kind = local_runtime_kind_from_endpoint(req.whisper_endpoint.as_deref());
    if !req.use_own_key && kind.is_none() {
        return Err(
            "Для разделения по говорящим нужна локальная Whisper-модель с таймкодами.".to_string(),
        );
    }

    if kind != Some(local_stt::LocalRuntimeKind::Whisper) {
        return Err(
            "Для разделения по говорящим нужна локальная Whisper-модель с таймкодами.".to_string(),
        );
    }

    if req
        .whisper_model
        .as_deref()
        .unwrap_or_default()
        .contains("transcribe")
    {
        return Err(
            "Для разделения по говорящим нужна локальная Whisper-модель с таймкодами.".to_string(),
        );
    }

    Ok(())
}

async fn diarize_audio_file(
    app: &AppHandle,
    req: &FilePathTranscriptionRequest,
    wav_path: &std::path::Path,
) -> Result<Vec<DiarizationSegment>, String> {
    let runtime_client = long_http_client();
    let models_url = "http://127.0.0.1:8003/v1/models";
    let runtime_base_url = local_stt::ensure_runtime(
        app,
        runtime_client,
        models_url,
        req.local_models_dir.as_deref(),
    )
    .await?;
    let diarization_url = format!(
        "{}/v1/audio/diarization",
        runtime_base_url.trim_end_matches('/')
    );
    let bytes = fs::read(wav_path)
        .map_err(|err| format!("Не удалось прочитать WAV для разделения говорящих: {}", err))?;
    let file_part = multipart::Part::bytes(bytes)
        .file_name("talkee-diarization.wav")
        .mime_str("audio/wav")
        .map_err(|err| format!("MIME error: {}", err))?;
    let form = multipart::Form::new()
        .part("file", file_part)
        .text("model", local_stt::LOCAL_DIARIZATION_MODEL_ID);
    logger::log_info(
        "DIARIZATION",
        &format!("Sending request to {}", diarization_url),
    );
    let response = local_long_http_client()
        .post(&diarization_url)
        .multipart(form)
        .send()
        .await
        .map_err(|err| format!("Diarization request failed: {}", err))?;
    let status = response.status();
    logger::log_info("DIARIZATION", &format!("Response status: {}", status));
    let body = response
        .text()
        .await
        .map_err(|err| format!("Diarization response read failed: {}", err))?;

    if !status.is_success() {
        if matches!(status.as_u16(), 401 | 403) {
            let message = errors::local_stt_runtime_rejected_message(status.as_u16(), &body);
            logger::log_error("DIARIZATION", &message);
            return Err(message);
        }

        return Err(format!("Diarization error ({}): {}", status, body));
    }

    let parsed = serde_json::from_str::<DiarizationResponse>(&body)
        .map_err(|err| format!("Diarization returned an invalid response: {}", err))?;
    let mut segments = parsed
        .segments
        .into_iter()
        .filter(|segment| segment.end > segment.start && !segment.speaker_id.trim().is_empty())
        .collect::<Vec<_>>();
    segments.sort_by(|a, b| {
        a.start
            .partial_cmp(&b.start)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    if segments.is_empty() {
        return Err("Разделение говорящих не нашло речевых сегментов.".to_string());
    }

    Ok(segments)
}

fn overlap_seconds(stt: &SttTranscriptSegment, diarization: &DiarizationSegment) -> f64 {
    let start = stt.start.max(diarization.start);
    let end = stt.end.min(diarization.end);
    (end - start).max(0.0)
}

fn nearest_diarization_segment<'a>(
    stt: &SttTranscriptSegment,
    diarization_segments: &'a [DiarizationSegment],
) -> Option<&'a DiarizationSegment> {
    let stt_mid = (stt.start + stt.end) / 2.0;
    diarization_segments.iter().min_by(|left, right| {
        let left_mid = (left.start + left.end) / 2.0;
        let right_mid = (right.start + right.end) / 2.0;
        (left_mid - stt_mid)
            .abs()
            .partial_cmp(&(right_mid - stt_mid).abs())
            .unwrap_or(std::cmp::Ordering::Equal)
    })
}

fn speaker_for_stt_segment<'a>(
    stt: &SttTranscriptSegment,
    diarization_segments: &'a [DiarizationSegment],
) -> Option<&'a str> {
    let best_overlap = diarization_segments
        .iter()
        .map(|segment| (segment, overlap_seconds(stt, segment)))
        .filter(|(_, overlap)| *overlap > 0.0)
        .max_by(|(_, left), (_, right)| {
            left.partial_cmp(right).unwrap_or(std::cmp::Ordering::Equal)
        });

    if let Some((segment, _)) = best_overlap {
        return Some(segment.speaker_id.as_str());
    }

    nearest_diarization_segment(stt, diarization_segments)
        .map(|segment| segment.speaker_id.as_str())
}

fn speaker_labels(
    assigned_segments: &[(SttTranscriptSegment, String)],
) -> (Vec<Speaker>, std::collections::HashMap<String, String>) {
    let mut ordered_ids = Vec::<String>::new();
    for (_, speaker_id) in assigned_segments {
        if !ordered_ids.contains(speaker_id) {
            ordered_ids.push(speaker_id.clone());
        }
    }

    let mut labels = std::collections::HashMap::new();
    let speakers = ordered_ids
        .into_iter()
        .enumerate()
        .map(|(index, id)| {
            let label = format!("Гость {}", index + 1);
            labels.insert(id.clone(), label.clone());
            Speaker { id, label }
        })
        .collect::<Vec<_>>();

    (speakers, labels)
}

fn merge_speaker_segments(
    assigned_segments: Vec<(SttTranscriptSegment, String)>,
    labels: &std::collections::HashMap<String, String>,
) -> Vec<SpeakerTranscriptSegment> {
    let mut merged = Vec::<SpeakerTranscriptSegment>::new();
    for (segment, speaker_id) in assigned_segments {
        let label = labels
            .get(&speaker_id)
            .cloned()
            .unwrap_or_else(|| "Гость 1".to_string());

        if let Some(last) = merged.last_mut() {
            if last.speaker_id == speaker_id && segment.start - last.end < 1.2 {
                last.end = last.end.max(segment.end);
                if !last.text.ends_with(char::is_whitespace) {
                    last.text.push(' ');
                }
                last.text.push_str(segment.text.trim());
                continue;
            }
        }

        merged.push(SpeakerTranscriptSegment {
            start: segment.start,
            end: segment.end,
            speaker_id,
            speaker_label: label,
            text: segment.text.trim().to_string(),
        });
    }

    merged
}

fn format_timestamp(seconds: f64) -> String {
    let total = seconds.max(0.0).round() as u64;
    let hours = total / 3600;
    let minutes = (total % 3600) / 60;
    let seconds = total % 60;
    format!("{:02}:{:02}:{:02}", hours, minutes, seconds)
}

fn format_speaker_transcript(segments: &[SpeakerTranscriptSegment]) -> String {
    segments
        .iter()
        .map(|segment| {
            format!(
                "[{}] {}: {}",
                format_timestamp(segment.start),
                segment.speaker_label,
                segment.text.trim()
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn assemble_speaker_transcript(
    stt_segments: Vec<SttTranscriptSegment>,
    diarization_segments: Vec<DiarizationSegment>,
) -> Result<(String, Vec<Speaker>, Vec<SpeakerTranscriptSegment>), String> {
    let assigned_segments = stt_segments
        .into_iter()
        .filter_map(|segment| {
            let speaker_id = speaker_for_stt_segment(&segment, &diarization_segments)?.to_string();
            Some((segment, speaker_id))
        })
        .collect::<Vec<_>>();

    if assigned_segments.is_empty() {
        return Err("Не удалось сопоставить речь с говорящими.".to_string());
    }

    let (speakers, labels) = speaker_labels(&assigned_segments);
    let segments = merge_speaker_segments(assigned_segments, &labels);
    let transcript = format_speaker_transcript(&segments);

    Ok((transcript, speakers, segments))
}

#[tauri::command]
pub async fn transcribe_file_path(
    app: AppHandle,
    req: FilePathTranscriptionRequest,
) -> Result<TranscribeResponse, String> {
    let whisper_url = resolve_whisper_url(req.whisper_endpoint.as_deref());
    let is_local_stt_endpoint = is_likely_local_url(&whisper_url);
    let effective_use_own_key = file_transcription_uses_own_key(&req);
    logger::log_info(
        "FILE_TRANSCRIPTION",
        &format!(
            "Resolved file transcription mode: local_endpoint={}, use_own_key={}, effective_use_own_key={}, speaker_diarization={}, endpoint={}",
            is_local_stt_endpoint,
            req.use_own_key,
            effective_use_own_key,
            req.speaker_diarization,
            req.whisper_endpoint.as_deref().unwrap_or("")
        ),
    );

    let input_path = PathBuf::from(&req.file_path);
    let metadata =
        fs::metadata(&input_path).map_err(|err| format!("Не удалось прочитать файл: {}", err))?;
    if let Some(file_size) = req.file_size {
        if metadata.len() != file_size {
            logger::log_info(
                "FILE_TRANSCRIPTION",
                &format!(
                    "File size changed before transcription: declared={}, actual={}",
                    file_size,
                    metadata.len()
                ),
            );
        }
    }
    if let Some(file_name) = req
        .file_name
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    {
        logger::log_info(
            "FILE_TRANSCRIPTION",
            &format!("Starting file transcription: {}", file_name),
        );
    }
    if metadata.len() > media::MAX_FILE_TRANSCRIPTION_INPUT_BYTES {
        return Err(
            "Файл слишком большой. Максимальный размер для транскрибации: 8 ГБ.".to_string(),
        );
    }
    if req.speaker_diarization && effective_use_own_key {
        ensure_diarized_file_preconditions(&req)?;
    }

    // Cooperative cancellation for this request only: it never stops the
    // shared local runtime, so the next job still starts normally.
    let job = file_jobs::begin(&req.request_id);
    job.check()?;

    emit_file_progress(&app, &req.request_id, "preparing", 0, 0, "Готовим файл");

    let mut diarization_audio = None;
    let diarization_segments = if req.speaker_diarization {
        let prepared_diarization_audio =
            media::prepare_media_file_for_diarization(&app, &input_path).await?;
        if job.is_cancelled() {
            let _ = fs::remove_dir_all(&prepared_diarization_audio.temp_dir);
            return Err(file_jobs::CANCELLED_MESSAGE.to_string());
        }
        emit_file_progress(
            &app,
            &req.request_id,
            "diarizing",
            0,
            0,
            "Разделяем говорящих",
        );
        let result = diarize_audio_file(&app, &req, &prepared_diarization_audio.path).await;
        match result {
            Ok(segments) => {
                logger::log_info(
                    "FILE_TRANSCRIPTION",
                    "Reusing diarization WAV as input for local transcription chunks",
                );
                diarization_audio = Some(prepared_diarization_audio);
                Some(segments)
            }
            Err(err) => {
                let _ = fs::remove_dir_all(&prepared_diarization_audio.temp_dir);
                return Err(err);
            }
        }
    } else {
        None
    };

    let chunk_input_path = diarization_audio
        .as_ref()
        .map(|audio| audio.path.as_path())
        .unwrap_or(input_path.as_path());
    let prepared = match media::prepare_media_file_chunks_for_transcription(
        &app,
        chunk_input_path,
        is_local_stt_endpoint,
        is_local_stt_endpoint
            .then(|| local_file_transcription_segment_seconds(req.whisper_model.as_deref()))
            .flatten(),
    )
    .await
    {
        Ok(prepared) => prepared,
        Err(err) => {
            if let Some(audio) = &diarization_audio {
                let _ = fs::remove_dir_all(&audio.temp_dir);
            }
            return Err(err);
        }
    };
    let total_chunks = prepared.chunks.len();
    if job.is_cancelled() {
        let _ = fs::remove_dir_all(&prepared.temp_dir);
        if let Some(audio) = &diarization_audio {
            let _ = fs::remove_dir_all(&audio.temp_dir);
        }
        return Err(file_jobs::CANCELLED_MESSAGE.to_string());
    }
    emit_file_progress(
        &app,
        &req.request_id,
        "transcribing",
        0,
        total_chunks,
        "Распознаём фрагменты",
    );

    let file_streaming = file_streaming_supported(
        is_local_stt_endpoint,
        req.speaker_diarization,
        req.whisper_model.as_deref(),
        &req.language,
    );

    let base_req = TranscribeRequest {
        audio_base64: String::new(),
        language: req.language.clone(),
        api_key: req.api_key.clone(),
        whisper_api_key: req.whisper_api_key.clone(),
        style: req.style.clone(),
        whisper_endpoint: req.whisper_endpoint.clone(),
        local_models_dir: req.local_models_dir.clone(),
        whisper_model: req.whisper_model.clone(),
        file_name: None,
        mime_type: None,
        mode: Some("transcribe_only".to_string()),
        streaming_enabled: Some(file_streaming),
        streaming_request_id: file_streaming.then(|| req.request_id.clone()),
        vocabulary_hints: None,
    };

    let transcription_started = std::time::Instant::now();
    let total_audio_seconds = prepared.chunks.iter().try_fold(0.0, |sum, chunk| {
        chunk.duration_seconds.map(|duration| sum + duration)
    });
    let mut completed_audio_seconds = Some(0.0);
    let mut parts = Vec::with_capacity(total_chunks);
    let mut stt_segments = Vec::<SttTranscriptSegment>::new();
    for (index, chunk) in prepared.chunks.iter().enumerate() {
        if job.is_cancelled() {
            let _ = fs::remove_dir_all(&prepared.temp_dir);
            if let Some(audio) = &diarization_audio {
                let _ = fs::remove_dir_all(&audio.temp_dir);
            }
            return Err(file_jobs::CANCELLED_MESSAGE.to_string());
        }
        emit_file_work_progress(
            &app,
            &req.request_id,
            index + 1,
            total_chunks,
            &format!("Распознаём фрагмент {} из {}", index + 1, total_chunks),
            FileWorkProgress {
                completed_chunks: index,
                completed_audio_seconds,
                total_audio_seconds,
                transcription_elapsed_seconds: transcription_started.elapsed().as_secs_f64(),
            },
        );
        logger::log_info(
            "FILE_TRANSCRIPTION",
            &format!(
                "Transcribing chunk {} of {}, size={} bytes",
                index + 1,
                total_chunks,
                chunk.size_bytes
            ),
        );

        let text = {
            match fs::read(&chunk.path) {
                Ok(bytes) => match transcribe_audio_bytes_internal(
                    app.clone(),
                    &base_req,
                    bytes,
                    chunk.file_name.clone(),
                    chunk.mime_type.clone(),
                    SttRequestOptions {
                        require_segments: req.speaker_diarization,
                        segment_offset_seconds: chunk.start_offset_seconds,
                        // File chunks are long: never the dictation budget.
                        client_profile: stt_client_profile(true),
                        allow_vocabulary_hints: false,
                    },
                )
                .await
                {
                    Ok(result) => {
                        if req.speaker_diarization {
                            stt_segments.extend(result.segments);
                        }
                        if result.raw.trim().is_empty() {
                            result.cleaned
                        } else {
                            result.raw
                        }
                    }
                    Err(err) => {
                        let _ = fs::remove_dir_all(&prepared.temp_dir);
                        if let Some(audio) = &diarization_audio {
                            let _ = fs::remove_dir_all(&audio.temp_dir);
                        }
                        return Err(err);
                    }
                },
                Err(err) => {
                    let _ = fs::remove_dir_all(&prepared.temp_dir);
                    if let Some(audio) = &diarization_audio {
                        let _ = fs::remove_dir_all(&audio.temp_dir);
                    }
                    return Err(format!("Не удалось прочитать фрагмент аудио: {}", err));
                }
            }
        };

        let text = text.trim().to_string();
        if !text.is_empty() {
            parts.push(text);
        }
        completed_audio_seconds = completed_audio_seconds
            .zip(chunk.duration_seconds)
            .map(|(completed, duration)| completed + duration);
        emit_file_work_progress(
            &app,
            &req.request_id,
            index + 1,
            total_chunks,
            &format!("Завершён фрагмент {} из {}", index + 1, total_chunks),
            FileWorkProgress {
                completed_chunks: index + 1,
                completed_audio_seconds,
                total_audio_seconds,
                transcription_elapsed_seconds: transcription_started.elapsed().as_secs_f64(),
            },
        );
    }

    let _ = fs::remove_dir_all(&prepared.temp_dir);
    if let Some(audio) = &diarization_audio {
        let _ = fs::remove_dir_all(&audio.temp_dir);
    }

    if let Some(diarization_segments) = diarization_segments {
        job.check()?;
        emit_file_progress(
            &app,
            &req.request_id,
            "assembling",
            total_chunks,
            total_chunks,
            "Собираем протокол",
        );
        let (raw, speakers, segments) =
            assemble_speaker_transcript(stt_segments, diarization_segments)?;
        job.check()?;
        emit_file_progress(
            &app,
            &req.request_id,
            "done",
            total_chunks,
            total_chunks,
            "Готово",
        );

        return Ok(TranscribeResponse {
            cleaned: raw.clone(),
            raw,
            mode: TranscriptionMode::Speakers,
            speakers: Some(speakers),
            segments: Some(segments),
            hints_applied: false,
        });
    }

    job.check()?;
    emit_file_progress(
        &app,
        &req.request_id,
        "done",
        total_chunks,
        total_chunks,
        "Готово",
    );

    let raw = parts.join("\n\n");
    job.check()?;
    Ok(plain_transcribe_response(raw.clone(), raw))
}

// ── Connection test ──────────────────────────────────────────────────────

#[derive(Serialize, Deserialize)]
pub struct TestConnectionRequest {
    pub api_key: String,
    pub whisper_api_key: Option<String>,
    pub whisper_endpoint: Option<String>,
    pub local_models_dir: Option<String>,
    pub whisper_model: Option<String>,
    pub llm_api_key: Option<String>,
    pub llm_endpoint: Option<String>,
    pub llm_model: Option<String>,
    pub test_stt: bool,
    pub test_llm: bool,
}

#[derive(Serialize, Deserialize)]
pub struct TestConnectionResult {
    pub success: bool,
    pub message: String,
    pub latency_ms: u64,
}

#[derive(Deserialize)]
struct ModelsListResponse {
    #[serde(default)]
    data: Vec<ModelListItem>,
}

#[derive(Deserialize)]
struct ModelListItem {
    id: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ProcessTextRequest {
    #[serde(default)]
    pub managed_analysis: bool,
    #[serde(default)]
    pub request_id: Option<String>,
    #[serde(default)]
    pub entry_id: Option<String>,
    #[serde(default)]
    pub operation: Option<String>,
    #[serde(default)]
    pub deadline_ms: Option<u64>,
    pub text: String,
    pub prompt: String,
    #[serde(default)]
    pub temperature: Option<f64>,
    #[serde(default)]
    pub max_tokens: Option<i32>,
    /// OpenAI-compatible endpoint (cloud / local runtime / custom). Empty = OpenAI.
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
}

#[derive(Serialize)]
pub struct ProcessTextResponse {
    pub result: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct EmbedTextRequest {
    pub input: Vec<String>,
    /// OpenAI-compatible endpoint (cloud / local runtime / custom). Empty = OpenAI.
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub dimensions: Option<u32>,
}

#[derive(Serialize)]
pub struct EmbedTextResponse {
    pub embeddings: Vec<Vec<f32>>,
}

/// Provider-side "thinking" handling for a chat-completions request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ThinkingMode {
    /// Send nothing and let the provider default apply.
    ProviderDefault,
    /// DeepSeek enables thinking by default; a cleanup must not spend the 8/12 s
    /// budget on a reasoning trace, so the toggle is sent explicitly.
    Disabled,
}

/// DeepSeek enables thinking by default on its chat models. The toggle is only
/// sent to DeepSeek endpoints or model ids: other [OI]-compatible servers reject
/// unknown request fields, so they must keep the plain body.
fn chat_thinking_mode(url: &str, model: &str) -> ThinkingMode {
    let url = url.to_lowercase();
    let model = model.to_lowercase();
    if url.contains("deepseek") || model.starts_with("deepseek") {
        ThinkingMode::Disabled
    } else {
        ThinkingMode::ProviderDefault
    }
}

struct ChatCompletionRequest<'a> {
    model: &'a str,
    prompt: &'a str,
    user_text: &'a str,
    temperature: f64,
    max_tokens: Option<i32>,
    is_local: bool,
    thinking: ThinkingMode,
}

/// Body of the [OI]-compatible chat-completions call. Pure so the serialization
/// (including the provider-specific thinking toggle) is testable without a
/// network request.
fn chat_completion_payload(request: &ChatCompletionRequest<'_>) -> serde_json::Value {
    let mut payload = serde_json::json!({
        "model": request.model,
        "messages": [
            { "role": "system", "content": request.prompt },
            { "role": "user", "content": request.user_text },
        ],
        "temperature": request.temperature,
        "stream": false,
    });
    if request.is_local {
        let max_tokens = request.max_tokens.unwrap_or(1024).clamp(64, 2048);
        payload["max_tokens"] = serde_json::json!(max_tokens);
    }
    if request.thinking == ThinkingMode::Disabled {
        payload["thinking"] = serde_json::json!({ "type": "disabled" });
    }
    payload
}

/// Each started operation has one terminal record; payloads never enter logs.
#[tauri::command]
pub async fn process_text(req: ProcessTextRequest) -> Result<ProcessTextResponse, String> {
    static SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let started = std::time::Instant::now();
    let generated = format!(
        "text-{}-{}",
        std::process::id(),
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    );
    let request_id = logger::safe_field(req.request_id.as_deref().unwrap_or(&generated));
    let entry_id = logger::safe_field(req.entry_id.as_deref().unwrap_or("none"));
    let operation = if req.operation.as_deref() == Some("vocabulary-analysis") {
        "vocabulary-analysis"
    } else if req.operation.as_deref() == Some("cleanup") {
        "cleanup"
    } else {
        "text"
    };
    let url = resolve_chat_completions_url(req.endpoint.as_deref());
    logger::log_info("LLM", &format!(
        "event=start request_id={} entry_id={} operation={} endpoint={} model={} local={} input_chars={} deadline_ms={}",
        request_id, entry_id, operation, logger::safe_url(&url), logger::safe_field(req.model.as_deref().unwrap_or("gpt-4o-mini")),
        is_likely_local_url(&url), req.text.chars().count(), req.deadline_ms.map(|v| v.to_string()).unwrap_or_else(|| "none".into())
    ));
    let result = if operation == "vocabulary-analysis" {
        let id = req
            .request_id
            .as_deref()
            .ok_or("[text:request_id] Не указан идентификатор анализа")?;
        let (_guard, mut receiver) = text_requests::begin(id)?;
        let limit = if is_likely_local_url(&url) { 60 } else { 30 };
        tokio::select! {
            biased;
            _ = text_requests::cancelled(&mut receiver) => {
                cancel_managed_analysis(&req, &url, id).await;
                Err("[text:cancelled] Анализ отменён".into())
            },
            outcome = tokio::time::timeout(Duration::from_secs(limit), process_text_inner(&req, &url, &request_id)) => {
                match outcome {
                    Ok(result) => result,
                    Err(_) => { cancel_managed_analysis(&req, &url, id).await; Err("[text:timeout] Таймаут анализа".into()) }
                }
            }
        }
    } else {
        process_text_inner(&req, &url, &request_id).await
    };
    let (outcome, code, output_chars) = match &result {
        Ok(response) => (
            "success",
            "none".to_string(),
            response.result.chars().count(),
        ),
        Err(error) => ("error", text_error_code(error), 0),
    };
    logger::log_info("LLM", &format!(
        "event=end request_id={} entry_id={} operation={} outcome={} error_code={} total_ms={} output_chars={}",
        request_id, entry_id, operation, outcome, code, started.elapsed().as_millis(), output_chars
    ));
    result
}

async fn cancel_managed_analysis(req: &ProcessTextRequest, url: &str, id: &str) {
    if req.managed_analysis && is_likely_local_url(url) {
        if let Some(base) = url.strip_suffix("/v1/chat/completions") {
            let _ = text_http_client(true)
                .post(format!("{base}/v1/requests/cancel"))
                .json(&serde_json::json!({"request_id":id}))
                .timeout(Duration::from_secs(2))
                .send()
                .await;
        }
    }
}

fn text_error_code(error: &str) -> String {
    error
        .strip_prefix("[text:")
        .and_then(|v| v.split_once(']').map(|v| v.0))
        .map(logger::safe_field)
        .unwrap_or_else(|| "unknown".into())
}

#[derive(Deserialize)]
struct TextModelMessage {
    content: Option<String>,
}
#[derive(Deserialize)]
struct TextModelChoice {
    message: Option<TextModelMessage>,
    finish_reason: Option<String>,
}
#[derive(Deserialize)]
struct TextModelResponse {
    choices: Option<Vec<TextModelChoice>>,
    usage: Option<serde_json::Value>,
}

fn text_usage_fields(usage: Option<&serde_json::Value>) -> String {
    let Some(usage) = usage else {
        return "usage=unavailable".into();
    };
    let fields = [
        "prompt_tokens",
        "completion_tokens",
        "total_tokens",
        "prompt_cache_hit_tokens",
        "prompt_cache_miss_tokens",
    ]
    .iter()
    .filter_map(|key| {
        usage
            .get(*key)
            .and_then(serde_json::Value::as_u64)
            .map(|v| format!("{}={}", key, v))
    })
    .chain(
        usage
            .get("completion_tokens_details")
            .and_then(|v| v.get("reasoning_tokens"))
            .and_then(serde_json::Value::as_u64)
            .map(|v| format!("reasoning_tokens={}", v)),
    )
    .collect::<Vec<_>>()
    .join(" ");
    if fields.is_empty() {
        "usage=unavailable".into()
    } else {
        fields
    }
}

async fn process_text_inner(
    req: &ProcessTextRequest,
    url: &str,
    request_id: &str,
) -> Result<ProcessTextResponse, String> {
    let text = req.text.trim();
    let prompt = req.prompt.trim();
    if text.is_empty() {
        return Err("[text:empty_input] Нет текста для обработки".into());
    }
    if prompt.is_empty() {
        return Err("[text:empty_prompt] Промпт пустой".into());
    }
    let is_local = is_likely_local_url(url);
    let model = req
        .model
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or("gpt-4o-mini");
    let api_key = req
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty());
    if api_key.is_none() && !is_local {
        return Err("[text:missing_key] Не указан API-ключ для текстовой модели".into());
    }
    let mut payload = chat_completion_payload(&ChatCompletionRequest {
        model,
        prompt,
        user_text: text,
        temperature: req.temperature.unwrap_or(0.3),
        max_tokens: req.max_tokens,
        is_local,
        thinking: chat_thinking_mode(url, model),
    });
    if req.managed_analysis && req.operation.as_deref() == Some("vocabulary-analysis") && is_local {
        payload["request_id"] = serde_json::json!(req.request_id);
    }
    if req.operation.as_deref() == Some("vocabulary-analysis") {
        payload["max_tokens"] = serde_json::json!(req.max_tokens.unwrap_or(1024).clamp(64, 1024));
    }
    let mut request = text_http_client(is_local).post(url).json(&payload);
    if let Some(key) = api_key {
        request = request.bearer_auth(key);
    }
    let started = std::time::Instant::now();
    let operation = async {
        let response = request.send().await.map_err(|err| {
            if err.is_timeout() {
                "[text:timeout] Таймаут текстовой модели".to_string()
            } else if err.is_connect() {
                "[text:connect] Не удалось подключиться к текстовой модели".to_string()
            } else {
                "[text:transport] Ошибка соединения с текстовой моделью".to_string()
            }
        })?;
        let status = response.status();
        let provider_id = ["x-request-id", "request-id", "x-ds-request-id"]
            .iter()
            .find_map(|name| response.headers().get(*name).and_then(|v| v.to_str().ok()))
            .map(logger::safe_field)
            .unwrap_or_else(|| "unavailable".into());
        logger::log_info(
            "LLM",
            &format!(
                "event=headers request_id={} status={} headers_ms={} provider_request_id={}",
                request_id,
                status.as_u16(),
                started.elapsed().as_millis(),
                provider_id
            ),
        );
        // Never retain or echo an HTTP error body: providers can reflect secrets/input.
        if !status.is_success() {
            return Err(format!(
                "[text:http_{}] Ошибка текстовой модели (HTTP {})",
                status.as_u16(),
                status.as_u16()
            ));
        }
        response
            .text()
            .await
            .map_err(|_| "[text:read] Не удалось прочитать ответ модели".to_string())
    };
    let body = if let Some(deadline) = req.deadline_ms {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| "[text:clock] Не удалось проверить время запроса".to_string())?
            .as_millis() as u64;
        if deadline <= now {
            return Err("[text:timeout] Таймаут очистки текста".into());
        }
        tokio::time::timeout(Duration::from_millis(deadline - now), operation)
            .await
            .map_err(|_| "[text:timeout] Таймаут очистки текста".to_string())??
    } else {
        operation.await?
    };
    let parsed: TextModelResponse = serde_json::from_str(&body)
        .map_err(|_| "[text:parse] Модель вернула некорректный ответ".to_string())?;
    let usage = text_usage_fields(parsed.usage.as_ref());
    let choice = parsed.choices.and_then(|v| v.into_iter().next());
    let finish_reason = choice.as_ref().and_then(|v| v.finish_reason.as_deref());
    logger::log_info(
        "LLM",
        &format!(
            "event=response request_id={} finish_reason={} {}",
            request_id,
            logger::safe_field(finish_reason.unwrap_or("unavailable")),
            usage
        ),
    );
    if matches!(
        req.operation.as_deref(),
        Some("cleanup" | "vocabulary-analysis")
    ) && finish_reason == Some("length")
    {
        return Err("[text:truncated] Модель обрезала результат очистки".into());
    }
    let result = choice
        .and_then(|v| v.message)
        .and_then(|v| v.content)
        .unwrap_or_default();
    if result.trim().is_empty() {
        return Err("[text:empty_response] Модель вернула пустой ответ".into());
    }
    Ok(ProcessTextResponse { result })
}

#[tauri::command]
pub async fn embed_text(req: EmbedTextRequest) -> Result<EmbedTextResponse, String> {
    let input: Vec<String> = req
        .input
        .into_iter()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .collect();

    if input.is_empty() {
        return Err("Нет текста для embeddings".to_string());
    }
    if input.len() > 64 {
        return Err("Слишком много фрагментов для embeddings за один запрос".to_string());
    }
    let input_count = input.len();

    let url = resolve_embeddings_url(req.endpoint.as_deref());
    let is_local = is_likely_local_url(&url);
    let model = req
        .model
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("text-embedding-3-small")
        .to_string();
    let api_key = req
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());

    if api_key.is_none() && !is_local {
        return Err("Не указан API-ключ для embeddings".to_string());
    }

    logger::log_info(
        "LLM",
        &format!(
            "embed_text -> {} (model={}, local={}, chunks={})",
            url, model, is_local, input_count
        ),
    );

    let mut payload = serde_json::json!({
        "model": model,
        "input": input,
    });
    if let Some(dimensions) = req.dimensions {
        payload["dimensions"] = serde_json::json!(dimensions);
    }

    let client = if is_local {
        local_long_http_client()
    } else {
        http_client()
    };
    let mut request = client.post(&url).json(&payload);
    if let Some(key) = api_key {
        request = request.bearer_auth(key);
    }

    let response = request
        .send()
        .await
        .map_err(|err| format!("Запрос embeddings не удался: {}", err))?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|err| format!("Не удалось прочитать ответ embeddings: {}", err))?;

    if !status.is_success() {
        let snippet: String = body.chars().take(500).collect();
        return Err(format!("Ошибка embeddings ({}): {}", status, snippet));
    }

    #[derive(Deserialize)]
    struct EmbeddingData {
        embedding: Vec<f32>,
        index: Option<usize>,
    }
    #[derive(Deserialize)]
    struct EmbeddingsResponse {
        data: Vec<EmbeddingData>,
    }

    let parsed = serde_json::from_str::<EmbeddingsResponse>(&body)
        .map_err(|err| format!("Embeddings endpoint вернул некорректный ответ: {}", err))?;
    let mut indexed = parsed
        .data
        .into_iter()
        .enumerate()
        .map(|(fallback_index, item)| (item.index.unwrap_or(fallback_index), item.embedding))
        .collect::<Vec<_>>();
    indexed.sort_by_key(|(index, _)| *index);

    let embeddings = indexed
        .into_iter()
        .map(|(_, embedding)| embedding)
        .collect::<Vec<_>>();

    if embeddings.is_empty() {
        return Err("Embeddings endpoint вернул пустой ответ".to_string());
    }
    if embeddings.len() != input_count {
        return Err(format!(
            "Embeddings endpoint вернул {} vectors для {} фрагментов",
            embeddings.len(),
            input_count
        ));
    }

    Ok(EmbedTextResponse { embeddings })
}

async fn test_stt_connection(
    app: &AppHandle,
    client: &reqwest::Client,
    req: &TestConnectionRequest,
) -> Result<String, String> {
    let whisper_url = resolve_whisper_url(req.whisper_endpoint.as_deref());
    let mut models_url = resolve_whisper_models_url(&whisper_url);
    let managed_runtime_kind = local_stt::managed_runtime_kind(&models_url);
    let whisper_key = if is_likely_local_url(&models_url) {
        None
    } else {
        req.whisper_api_key
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| Some(req.api_key.as_str()).filter(|s| !s.trim().is_empty()))
    };

    if managed_runtime_kind.is_some() {
        let runtime_base_url =
            local_stt::ensure_runtime(app, client, &models_url, req.local_models_dir.as_deref())
                .await?;
        models_url = resolve_managed_models_url(&runtime_base_url);
    }

    let request_client = if is_likely_local_url(&models_url) {
        local_http_client()
    } else {
        client
    };
    let mut request = request_client.get(&models_url);
    if let Some(whisper_key) = whisper_key {
        request = request.bearer_auth(whisper_key);
    }

    let response = request.send().await.map_err(|err| {
        if err.is_connect() {
            if is_likely_local_url(&models_url) {
                "Локальный STT runtime пока недоступен. Нажмите «Скачать» для нужной Whisper-модели, Talkee запустит runtime автоматически.".to_string()
            } else {
                "Не удалось подключиться к STT endpoint. Проверьте адрес и сеть.".to_string()
            }
        } else if err.is_timeout() {
            "STT endpoint не ответил вовремя.".to_string()
        } else {
            format!("Ошибка проверки STT: {}", err)
        }
    })?;

    let status = response.status();
    if !status.is_success() {
        let error_text = response.text().await.unwrap_or_default();
        if is_likely_local_url(&models_url) && matches!(status.as_u16(), 401 | 403) {
            return Err(errors::local_stt_runtime_rejected_message(
                status.as_u16(),
                &error_text,
            ));
        }

        let message = match status.as_u16() {
            401 => "STT endpoint отклонил API-ключ.".to_string(),
            403 => "STT endpoint запретил доступ. Проверьте ключ и endpoint.".to_string(),
            404 => {
                if is_likely_local_url(&models_url) {
                    "Локальный STT endpoint отвечает, но не поддерживает проверку моделей по /v1/models.".to_string()
                } else {
                    "STT endpoint не поддерживает проверку по /v1/models.".to_string()
                }
            }
            _ => format!(
                "STT endpoint вернул ошибку {}: {}",
                status.as_u16(),
                error_text.chars().take(200).collect::<String>()
            ),
        };
        return Err(message);
    }

    let requested_model = req
        .whisper_model
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("whisper-1");

    let response_text = response
        .text()
        .await
        .map_err(|err| format!("Ошибка чтения STT ответа: {}", err))?;
    if let Ok(models) = serde_json::from_str::<ModelsListResponse>(&response_text) {
        let has_model = models.data.iter().any(|item| item.id == requested_model);
        if !has_model {
            if is_likely_local_url(&models_url) {
                let download_url = resolve_whisper_model_download_url(&models_url, requested_model);
                return Err(format!(
                    "STT сервер доступен, но модель «{}» не установлена. Установите её: curl {} -X POST",
                    requested_model, download_url
                ));
            }

            return Err(format!(
                "STT endpoint доступен, но модель «{}» на нём не найдена.",
                requested_model
            ));
        }
    }

    Ok(format!(
        "STT доступен, модель «{}» найдена.",
        requested_model
    ))
}

#[derive(Serialize, Deserialize)]
pub struct InstallSttModelRequest {
    pub api_key: String,
    pub whisper_api_key: Option<String>,
    pub whisper_endpoint: Option<String>,
    pub local_models_dir: Option<String>,
    pub whisper_model: String,
}

#[derive(Serialize, Deserialize)]
pub struct InstallSttModelResult {
    pub success: bool,
    pub message: String,
    pub whisper_endpoint: Option<String>,
}

#[derive(Deserialize)]
struct SttEndpointErrorResponse {
    error: SttEndpointError,
}

#[derive(Deserialize)]
struct SttEndpointError {
    message: String,
}

#[derive(Serialize, Deserialize)]
pub struct DeleteSttModelRequest {
    pub api_key: String,
    pub whisper_api_key: Option<String>,
    pub whisper_endpoint: Option<String>,
    pub local_models_dir: Option<String>,
    pub whisper_model: String,
}

#[derive(Serialize, Deserialize)]
pub struct DeleteSttModelResult {
    pub success: bool,
    pub message: String,
}

#[derive(Serialize, Deserialize)]
pub struct ListSttModelsRequest {
    pub api_key: String,
    pub whisper_api_key: Option<String>,
    pub whisper_endpoint: Option<String>,
    pub local_models_dir: Option<String>,
    pub whisper_model: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct ListSttModelsResult {
    pub success: bool,
    pub models: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installed_model_bytes: Option<std::collections::BTreeMap<String, u64>>,
    pub message: String,
    pub whisper_endpoint: Option<String>,
}

#[tauri::command]
pub async fn list_stt_models(
    app: AppHandle,
    req: ListSttModelsRequest,
) -> Result<ListSttModelsResult, String> {
    let whisper_url = resolve_whisper_url(req.whisper_endpoint.as_deref());
    let models_url = resolve_whisper_models_url(&whisper_url);
    let managed_runtime_kind = local_stt::managed_runtime_kind(&models_url);
    let effective_whisper_endpoint =
        managed_runtime_kind.map(|_| local_stt::resolve_stt_base_url_from_models_url(&models_url));
    if managed_runtime_kind.is_some() {
        let sizes = local_stt::installed_model_bytes(&app, req.local_models_dir.as_deref())?;
        let models = sizes.keys().cloned().collect();
        return Ok(ListSttModelsResult {
            success: true,
            models,
            installed_model_bytes: Some(sizes),
            message: "Список локальных моделей прочитан с диска.".to_string(),
            whisper_endpoint: effective_whisper_endpoint,
        });
    }

    let whisper_key = if is_likely_local_url(&models_url) {
        None
    } else {
        req.whisper_api_key
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| Some(req.api_key.as_str()).filter(|s| !s.trim().is_empty()))
    };

    let client = if is_likely_local_url(&models_url) {
        local_http_client()
    } else {
        http_client()
    };
    let mut request = client.get(&models_url);
    if let Some(whisper_key) = whisper_key {
        request = request.bearer_auth(whisper_key);
    }

    let response = match request.send().await {
        Ok(response) => Ok(response),
        Err(err) => Err(if err.is_connect() {
            if is_likely_local_url(&models_url) {
                "Локальный STT runtime пока недоступен. Нажмите «Скачать» для нужной Whisper-модели, Talkee запустит runtime автоматически."
                    .to_string()
            } else {
                "Не удалось подключиться к STT endpoint. Проверьте адрес и сеть.".to_string()
            }
        } else if err.is_timeout() {
            "STT endpoint не ответил вовремя.".to_string()
        } else {
            format!("Ошибка чтения моделей STT: {}", err)
        }),
    }?;

    let status = response.status();
    if !status.is_success() {
        let error_text = response.text().await.unwrap_or_default();
        return Ok(ListSttModelsResult {
            success: false,
            models: Vec::new(),
            installed_model_bytes: None,
            message: format!(
                "STT endpoint вернул ошибку {} при чтении моделей: {}",
                status.as_u16(),
                error_text.chars().take(200).collect::<String>()
            ),
            whisper_endpoint: effective_whisper_endpoint,
        });
    }

    let response_text = response
        .text()
        .await
        .map_err(|err| format!("Ошибка чтения STT ответа: {}", err))?;
    let mut models = serde_json::from_str::<ModelsListResponse>(&response_text)
        .map(|response| {
            response
                .data
                .into_iter()
                .map(|item| item.id)
                .collect::<Vec<_>>()
        })
        .map_err(|err| format!("STT endpoint вернул некорректный список моделей: {}", err))?;

    models.sort();

    Ok(ListSttModelsResult {
        success: true,
        models,
        installed_model_bytes: None,
        message: "Список локальных моделей обновлен.".to_string(),
        whisper_endpoint: effective_whisper_endpoint,
    })
}

#[tauri::command]
pub async fn warm_up_local_stt_runtime(
    app: AppHandle,
    req: ListSttModelsRequest,
) -> Result<ListSttModelsResult, String> {
    let whisper_url = resolve_whisper_url(req.whisper_endpoint.as_deref());
    let models_url = resolve_whisper_models_url(&whisper_url);
    if local_stt::managed_runtime_kind(&models_url) != Some(local_stt::LocalRuntimeKind::Whisper) {
        return Err(
            "Автоматический прогрев доступен только для локального STT runtime Talkee.".to_string(),
        );
    }

    let client = http_client();
    let runtime_base_url =
        local_stt::ensure_runtime(&app, client, &models_url, req.local_models_dir.as_deref())
            .await?;

    let warm_model = req
        .whisper_model
        .as_deref()
        .map(str::trim)
        .filter(|model| !model.is_empty())
        .and_then(|model| {
            local_stt::resolve_installed_model_for_runtime(
                &app,
                local_stt::LocalRuntimeKind::Whisper,
                req.local_models_dir.as_deref(),
                model,
            )
            .ok()
            .flatten()
        })
        .or_else(|| {
            local_stt::resolve_installed_model_for_runtime(
                &app,
                local_stt::LocalRuntimeKind::Whisper,
                req.local_models_dir.as_deref(),
                "",
            )
            .ok()
            .flatten()
        });

    if let Some(model) = warm_model {
        let warmup_url = format!("{}/v1/warmup", runtime_base_url.trim_end_matches('/'));
        match client
            .post(&warmup_url)
            .json(&serde_json::json!({ "model": model }))
            .send()
            .await
        {
            Ok(response) if response.status().is_success() => {
                logger::log_info(
                    "LOCAL_STT",
                    &format!("Requested local STT model warm-up: model={}", model),
                );
            }
            Ok(response) => {
                logger::log_info(
                    "LOCAL_STT",
                    &format!(
                        "Local STT warm-up returned status {} for model={}",
                        response.status(),
                        model
                    ),
                );
            }
            Err(err) => {
                logger::log_info(
                    "LOCAL_STT",
                    &format!("Local STT warm-up request failed: {}", err),
                );
            }
        }
    }

    let mut models = local_stt::installed_model_ids(&app, req.local_models_dir.as_deref())?;
    models.sort();

    Ok(ListSttModelsResult {
        success: true,
        models,
        installed_model_bytes: None,
        message: "Локальный STT runtime готов к распознаванию.".to_string(),
        whisper_endpoint: Some(runtime_base_url),
    })
}

#[tauri::command]
pub async fn install_stt_model(
    app: AppHandle,
    req: InstallSttModelRequest,
) -> Result<InstallSttModelResult, String> {
    let requested_model = req.whisper_model.trim();
    if requested_model.is_empty() {
        return Ok(InstallSttModelResult {
            success: false,
            message: "Укажите имя модели для установки.".to_string(),
            whisper_endpoint: None,
        });
    }

    logger::log_info(
        "STT_INSTALL",
        &format!("Installing STT model: {}", requested_model),
    );

    let whisper_url = resolve_whisper_url(req.whisper_endpoint.as_deref());
    let mut models_url = resolve_whisper_models_url(&whisper_url);
    let mut download_url = resolve_whisper_model_download_url(&models_url, requested_model);
    let mut effective_whisper_endpoint: Option<String> = None;
    let whisper_key = if is_likely_local_url(&models_url) {
        None
    } else {
        req.whisper_api_key
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| Some(req.api_key.as_str()).filter(|s| !s.trim().is_empty()))
    };

    let client = http_client();
    if local_stt::is_managed_whisper_runtime_url(&models_url) {
        let installed_model = local_stt::download_model_with_progress(
            &app,
            client,
            req.local_models_dir.as_deref(),
            requested_model,
        )
        .await
        .inspect_err(|message| {
            logger::log_error("STT_INSTALL", message);
        })?;
        let runtime_base_url =
            local_stt::ensure_runtime(&app, client, &models_url, req.local_models_dir.as_deref())
                .await
                .inspect_err(|message| {
                    logger::log_error("STT_INSTALL", message);
                })?;
        effective_whisper_endpoint = Some(runtime_base_url);

        logger::log_info(
            "STT_INSTALL",
            &format!("Local STT model installed: {}", installed_model),
        );
        return Ok(InstallSttModelResult {
            success: true,
            message: format!(
                "Модель «{}» скачана и готова к локальному распознаванию.",
                requested_model
            ),
            whisper_endpoint: effective_whisper_endpoint,
        });
    }

    let managed_runtime_kind = local_stt::managed_runtime_kind(&models_url);
    if let Some(kind) = managed_runtime_kind {
        if kind != local_stt::LocalRuntimeKind::Whisper {
            let runtime_label = match kind {
                local_stt::LocalRuntimeKind::Diarization => "Diarization",
                local_stt::LocalRuntimeKind::Whisper => "Transcribe.cpp",
            };
            local_stt::emit_model_download_progress_message(
                &app,
                requested_model,
                "preparing",
                0,
                None,
                &format!("Готовим локальный {} runtime.", runtime_label),
            );
        }

        let runtime_base_url =
            local_stt::ensure_runtime(&app, client, &models_url, req.local_models_dir.as_deref())
                .await
                .inspect_err(|message| {
                    logger::log_error("STT_INSTALL", message);
                })?;
        effective_whisper_endpoint = Some(runtime_base_url.clone());
        models_url = resolve_managed_models_url(&runtime_base_url);
        download_url = resolve_whisper_model_download_url(&models_url, requested_model);
    }

    let install_client = if is_likely_local_url(&download_url) {
        (*local_http_client()).clone()
    } else {
        (*client).clone()
    };
    let local_progress_stop: Option<Arc<AtomicBool>> = None;

    let mut request = install_client.post(&download_url);
    if let Some(whisper_key) = whisper_key {
        request = request.bearer_auth(whisper_key);
    }

    let cancellable_engine_download =
        managed_runtime_kind == Some(local_stt::LocalRuntimeKind::Diarization);
    if cancellable_engine_download {
        crate::download_cancel::clear(requested_model);
    }
    let send_result = if cancellable_engine_download {
        let send = request.send();
        tokio::pin!(send);
        loop {
            tokio::select! {
                result = &mut send => break result,
                _ = tokio::time::sleep(Duration::from_millis(400)) => {
                    if crate::download_cancel::is_cancel_requested(requested_model) {
                        if let Some(stop) = &local_progress_stop {
                            stop.store(true, Ordering::Relaxed);
                        }
                        if let (Some(kind), Some(port)) =
                            (managed_runtime_kind, port_from_url(&models_url))
                        {
                            if let Err(err) = local_stt::stop_managed_runtime(kind, port) {
                                logger::log_error("STT_INSTALL", &err);
                            }
                        }
                        crate::download_cancel::clear(requested_model);
                        local_stt::emit_model_download_progress_message(
                            &app,
                            requested_model,
                            "cancelled",
                            0,
                            None,
                            crate::download_cancel::CANCELLED_MESSAGE,
                        );
                        logger::log_info(
                            "STT_INSTALL",
                            &format!(
                                "User cancelled managed STT model download: {}",
                                requested_model
                            ),
                        );
                        return Err(crate::download_cancel::CANCELLED_MESSAGE.to_string());
                    }
                }
            }
        }
    } else {
        request.send().await
    };

    let response = send_result.map_err(|err| {
        if let Some(stop) = &local_progress_stop {
            stop.store(true, Ordering::Relaxed);
        }
        let message = if err.is_connect() {
            if is_likely_local_url(&download_url) {
                "Не удалось подключиться к локальному STT runtime после автоматического запуска."
                    .to_string()
            } else {
                "Не удалось подключиться к STT endpoint для установки модели.".to_string()
            }
        } else if err.is_timeout() {
            "STT сервер не ответил во время установки модели.".to_string()
        } else {
            format!("Ошибка установки модели: {}", err)
        };
        logger::log_error("STT_INSTALL", &message);
        message
    })?;
    if let Some(stop) = &local_progress_stop {
        stop.store(true, Ordering::Relaxed);
    }
    if cancellable_engine_download {
        crate::download_cancel::clear(requested_model);
    }

    let status = response.status();
    if !status.is_success() {
        let mut status_code = status.as_u16();
        let mut error_text = response.text().await.unwrap_or_default();

        if managed_runtime_kind == Some(local_stt::LocalRuntimeKind::Diarization)
            && is_repairable_diarization_runtime_error(&error_text)
        {
            logger::log_info(
                "STT_INSTALL",
                "Restarting Diarization runtime after incomplete sherpa-onnx runtime error",
            );
            if let Some(port) = port_from_url(&models_url) {
                if let Err(err) =
                    local_stt::stop_managed_runtime(local_stt::LocalRuntimeKind::Diarization, port)
                {
                    logger::log_error("STT_INSTALL", &err);
                }
                tokio::time::sleep(Duration::from_millis(700)).await;
            }

            if let Ok(runtime_base_url) = local_stt::ensure_runtime(
                &app,
                client,
                &models_url,
                req.local_models_dir.as_deref(),
            )
            .await
            {
                effective_whisper_endpoint = Some(runtime_base_url.clone());
                let retry_models_url = resolve_managed_models_url(&runtime_base_url);
                let retry_download_url =
                    resolve_whisper_model_download_url(&retry_models_url, requested_model);
                match install_client.post(&retry_download_url).send().await {
                    Ok(retry_response) if retry_response.status().is_success() => {
                        logger::log_info(
                            "STT_INSTALL",
                            "Diarization runtime repair succeeded after restart",
                        );
                        return Ok(InstallSttModelResult {
                            success: true,
                            message: format!(
                                "Модель «{}» скачана и готова к локальному распознаванию.",
                                requested_model
                            ),
                            whisper_endpoint: effective_whisper_endpoint.clone(),
                        });
                    }
                    Ok(retry_response) => {
                        status_code = retry_response.status().as_u16();
                        error_text = retry_response.text().await.unwrap_or_default();
                    }
                    Err(err) => {
                        error_text =
                            format!("Ошибка повторной установки diarization runtime: {}", err);
                    }
                }
            }
        }

        let error_detail = stt_endpoint_error_message(&error_text).unwrap_or_else(|| {
            error_text
                .chars()
                .take(200)
                .collect::<String>()
                .trim()
                .to_string()
        });
        let message = if is_likely_local_url(&download_url) && matches!(status_code, 401 | 403) {
            errors::local_stt_runtime_rejected_message(status_code, &error_text)
        } else {
            match status_code {
                401 => "STT endpoint отклонил API-ключ при установке модели.".to_string(),
                403 => {
                    "STT endpoint запретил установку модели. Проверьте права доступа.".to_string()
                }
                404 => format!(
                    "Модель «{}» не найдена в реестре локального STT runtime.",
                    requested_model
                ),
                409 => format!(
                    "Модель «{}» уже устанавливается или уже доступна.",
                    requested_model
                ),
                _ => format!(
                    "STT endpoint вернул ошибку {} при установке модели: {}",
                    status_code, error_detail
                ),
            }
        };
        logger::log_error("STT_INSTALL", &message);
        return Ok(InstallSttModelResult {
            success: false,
            message,
            whisper_endpoint: effective_whisper_endpoint.clone(),
        });
    }

    logger::log_info(
        "STT_INSTALL",
        &format!("STT model install request accepted: {}", requested_model),
    );
    if managed_runtime_kind == Some(local_stt::LocalRuntimeKind::Diarization) {
        local_stt::emit_model_download_progress_message(
            &app,
            requested_model,
            "downloaded",
            1,
            Some(1),
            "Модель скачана.",
        );
    }
    Ok(InstallSttModelResult {
        success: true,
        message: format!(
            "Модель «{}» скачана и готова к локальному распознаванию.",
            requested_model
        ),
        whisper_endpoint: effective_whisper_endpoint,
    })
}

fn stt_endpoint_error_message(response_text: &str) -> Option<String> {
    serde_json::from_str::<SttEndpointErrorResponse>(response_text)
        .ok()
        .map(|response| response.error.message.trim().to_string())
        .filter(|message| !message.is_empty())
}

#[tauri::command]
pub async fn delete_stt_model(
    app: AppHandle,
    req: DeleteSttModelRequest,
) -> Result<DeleteSttModelResult, String> {
    let requested_model = req.whisper_model.trim();
    if requested_model.is_empty() {
        return Ok(DeleteSttModelResult {
            success: false,
            message: "Укажите имя модели для удаления.".to_string(),
        });
    }

    logger::log_info(
        "STT_DELETE",
        &format!("Deleting STT model: {}", requested_model),
    );

    let whisper_url = resolve_whisper_url(req.whisper_endpoint.as_deref());
    let mut models_url = resolve_whisper_models_url(&whisper_url);
    let mut delete_url = resolve_whisper_model_download_url(&models_url, requested_model);
    let whisper_key = if is_likely_local_url(&models_url) {
        None
    } else {
        req.whisper_api_key
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| Some(req.api_key.as_str()).filter(|s| !s.trim().is_empty()))
    };

    let client = http_client();
    if local_stt::is_managed_whisper_runtime_url(&models_url) {
        local_stt::ensure_runtime(&app, client, &models_url, req.local_models_dir.as_deref())
            .await
            .inspect_err(|message| {
                logger::log_error("STT_DELETE", message);
            })?;
        local_stt::delete_downloaded_model(&app, req.local_models_dir.as_deref(), requested_model)
            .inspect_err(|message| {
                logger::log_error("STT_DELETE", message);
            })?;

        return Ok(DeleteSttModelResult {
            success: true,
            message: format!("Модель «{}» удалена.", requested_model),
        });
    }

    if local_stt::managed_runtime_kind(&models_url).is_some() {
        let runtime_base_url =
            local_stt::ensure_runtime(&app, client, &models_url, req.local_models_dir.as_deref())
                .await
                .inspect_err(|message| {
                    logger::log_error("STT_DELETE", message);
                })?;
        models_url = resolve_managed_models_url(&runtime_base_url);
        delete_url = resolve_whisper_model_download_url(&models_url, requested_model);
    }

    let request_client = if is_likely_local_url(&delete_url) {
        local_http_client()
    } else {
        client
    };
    let mut request = request_client.delete(&delete_url);
    if let Some(whisper_key) = whisper_key {
        request = request.bearer_auth(whisper_key);
    }

    let response = request.send().await.map_err(|err| {
        let message = if err.is_connect() {
            if is_likely_local_url(&delete_url) {
                "Не удалось подключиться к локальному STT runtime после автоматического запуска."
                    .to_string()
            } else {
                "Не удалось подключиться к STT endpoint для удаления модели.".to_string()
            }
        } else if err.is_timeout() {
            "STT сервер не ответил во время удаления модели.".to_string()
        } else {
            format!("Ошибка удаления модели: {}", err)
        };
        logger::log_error("STT_DELETE", &message);
        message
    })?;

    let status = response.status();
    if !status.is_success() {
        let error_text = response.text().await.unwrap_or_default();
        let message = if is_likely_local_url(&delete_url) && matches!(status.as_u16(), 401 | 403) {
            errors::local_stt_runtime_rejected_message(status.as_u16(), &error_text)
        } else {
            match status.as_u16() {
                401 => "STT endpoint отклонил API-ключ при удалении модели.".to_string(),
                403 => {
                    "STT endpoint запретил удаление модели. Проверьте права доступа.".to_string()
                }
                404 => format!(
                    "Модель «{}» не найдена в реестре локального STT runtime.",
                    requested_model
                ),
                _ => format!(
                    "STT endpoint вернул ошибку {} при удалении модели: {}",
                    status.as_u16(),
                    error_text.chars().take(200).collect::<String>()
                ),
            }
        };
        logger::log_error("STT_DELETE", &message);
        return Ok(DeleteSttModelResult {
            success: false,
            message,
        });
    }

    Ok(DeleteSttModelResult {
        success: true,
        message: format!("Модель «{}» удалена.", requested_model),
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn vocabulary_batch_fields_use_documented_prompt() {
        for (endpoint, model) in [
            ("https://api.openai.com/v1", "gpt-4o-transcribe"),
            ("https://api.groq.com/openai/v1", "whisper-large-v3"),
        ] {
            let hints = vec!["PIM".to_owned()];
            let plan = whisper_form_fields(WhisperFieldParams {
                whisper_model: model,
                is_transcribe_model: model.contains("transcribe"),
                is_local_endpoint: false,
                require_segments: false,
                use_streaming: false,
                language: "ru",
                lang_param: "ru",
                base_prompt: Some("Language.".into()),
                hint_adapter: stt_hints::batch_adapter(endpoint, model),
                vocabulary_hints: Some(&hints),
            });
            assert!(plan.hints_applied);
            assert!(plan
                .fields
                .iter()
                .any(|(key, value)| *key == "prompt" && value.ends_with("PIM.")));
            assert!(!plan.fields.iter().any(|(key, _)| *key == "instructions"));
            assert!(plan
                .fields
                .iter()
                .any(|(key, value)| *key == "model" && value == model));
        }
    }

    #[test]
    fn streaming_parse_error_never_echoes_transcript_or_response_body() {
        let error = super::parse_local_streaming_event("{PRIVATE_TRANSCRIPT_BODY")
            .err()
            .unwrap()
            .into_message();
        assert!(error.contains("parse error"));
        assert!(!error.contains("PRIVATE_TRANSCRIPT_BODY"));
    }
    async fn read_text_request(socket: &mut tokio::net::TcpStream) -> serde_json::Value {
        use tokio::io::AsyncReadExt;
        let mut header = Vec::new();
        while !header.ends_with(b"\r\n\r\n") {
            header.push(socket.read_u8().await.unwrap());
        }
        let header = String::from_utf8(header).unwrap();
        let length: usize = header
            .lines()
            .find_map(|line| {
                line.to_lowercase()
                    .strip_prefix("content-length:")
                    .map(|v| v.trim().parse().unwrap())
            })
            .unwrap();
        let mut body = vec![0; length];
        socket.read_exact(&mut body).await.unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    fn text_request(endpoint: String) -> ProcessTextRequest {
        ProcessTextRequest {
            managed_analysis: false,
            text: "Hello".into(),
            prompt: "Clean".into(),
            endpoint: Some(endpoint),
            model: Some("test".into()),
            api_key: None,
            deadline_ms: None,
            temperature: None,
            max_tokens: None,
            operation: None,
            request_id: None,
            entry_id: None,
        }
    }

    async fn text_mock_response(
        status: u16,
        body: &str,
        operation: Option<&str>,
    ) -> Result<ProcessTextResponse, String> {
        use tokio::io::AsyncWriteExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
        let response = format!(
            "HTTP/1.1 {} Mock\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            status,
            body.len(),
            body
        );
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            read_text_request(&mut socket).await;
            socket.write_all(response.as_bytes()).await.unwrap();
        });
        let mut req = text_request(endpoint);
        req.operation = operation.map(str::to_owned);
        let result = process_text(req).await;
        server.await.unwrap();
        result
    }

    #[tokio::test]
    async fn only_cleanup_rejects_truncated_text_and_legacy_responses_work() {
        let truncated =
            r#"{"choices":[{"message":{"content":"Partial"},"finish_reason":"length"}]}"#;
        assert!(text_mock_response(200, truncated, Some("cleanup"))
            .await
            .err()
            .unwrap()
            .contains("truncated"));
        assert_eq!(
            text_mock_response(200, truncated, None)
                .await
                .unwrap()
                .result,
            "Partial"
        );
        let legacy = r#"{"choices":[{"message":{"content":"Hello."}}]}"#;
        assert_eq!(
            text_mock_response(200, legacy, Some("cleanup"))
                .await
                .unwrap()
                .result,
            "Hello."
        );
        assert!(
            text_mock_response(200, r#"{"choices":[]}"#, Some("cleanup"))
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn text_diagnostics_record_status_errors_and_usage_without_payloads() {
        for (status, body, code) in [
            (401, "sk-SECRET BODY_INPUT", Some("http_401")),
            (429, "sk-SECRET BODY_INPUT", Some("http_429")),
            (500, "sk-SECRET BODY_INPUT", Some("http_500")),
            (200, "malformed BODY_INPUT", Some("parse")),
            (200, r#"{"choices":[]}"#, Some("empty_response")),
            (
                200,
                r#"{"choices":[{"message":{"content":"PRIVATE_OUTPUT"}}]}"#,
                None,
            ),
            (
                200,
                r#"{"choices":[{"message":{"content":"PRIVATE_OUTPUT"},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":3,"total_tokens":15,"prompt_cache_hit_tokens":8}}"#,
                None,
            ),
        ] {
            logger::take_test_logs();
            let result = text_mock_response(status, body, Some("cleanup")).await;
            if let Some(code) = code {
                assert_eq!(text_error_code(&result.err().unwrap()), code);
            } else {
                assert!(result.is_ok());
            }
            let lines = logger::take_test_logs();
            assert_eq!(
                lines.iter().filter(|v| v.contains("event=start")).count(),
                1
            );
            assert_eq!(lines.iter().filter(|v| v.contains("event=end")).count(), 1);
            let text = lines.join("\n");
            assert!(text.contains(&format!("status={}", status)));
            assert!(text.contains("headers_ms="));
            assert!(text.contains("total_ms="));
            for secret in [
                "sk-SECRET",
                "BODY_INPUT",
                "PRIVATE_OUTPUT",
                "Hello",
                "Clean",
            ] {
                assert!(!text.contains(secret));
            }
            if body.contains("prompt_tokens") {
                assert!(text.contains("prompt_tokens=12 completion_tokens=3 total_tokens=15 prompt_cache_hit_tokens=8"));
            } else if code.is_none() {
                assert!(text.contains("usage=unavailable"));
            }
        }
        assert_eq!(
            logger::safe_url("https://user:sk-SECRET@api.example.com/v1?token=SECRET#SECRET"),
            "https://api.example.com/v1"
        );
        assert_eq!(text_usage_fields(None), "usage=unavailable");
    }

    #[tokio::test]
    async fn text_connection_failure_has_no_post_retry_and_next_call_recovers() {
        use tokio::io::AsyncWriteExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            for attempt in 0..3 {
                let (mut socket, _) =
                    tokio::time::timeout(Duration::from_secs(3), listener.accept())
                        .await
                        .unwrap()
                        .unwrap();
                read_text_request(&mut socket).await;
                if attempt != 1 {
                    let body = r#"{"choices":[{"message":{"content":"Hello."}}]}"#;
                    socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).as_bytes()).await.unwrap();
                }
                // On attempt 1, closing without headers simulates a transport failure.
            }
            assert!(
                tokio::time::timeout(Duration::from_millis(100), listener.accept())
                    .await
                    .is_err()
            );
        });
        assert!(process_text(text_request(endpoint.clone())).await.is_ok());
        logger::take_test_logs();
        let err = process_text(text_request(endpoint.clone()))
            .await
            .err()
            .unwrap();
        assert_eq!(text_error_code(&err), "transport");
        let logs = logger::take_test_logs().join(" ");
        assert!(logs.contains("outcome=error error_code=transport"));
        assert!(process_text(text_request(endpoint)).await.is_ok());
        server.await.unwrap();
    }

    #[tokio::test]
    async fn expired_cleanup_deadline_does_not_send_a_request() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut req = text_request(format!("http://{}/v1", listener.local_addr().unwrap()));
        req.deadline_ms = Some(1);
        logger::take_test_logs();
        assert_eq!(
            text_error_code(&process_text(req).await.err().unwrap()),
            "timeout"
        );
        assert!(
            tokio::time::timeout(Duration::from_millis(100), listener.accept())
                .await
                .is_err()
        );
        let logs = logger::take_test_logs();
        assert_eq!(logs.iter().filter(|v| v.contains("event=end")).count(), 1);
        assert!(logs.last().unwrap().contains("error_code=timeout"));
    }

    #[tokio::test]
    async fn text_requests_reuse_one_connection_without_extra_posts() {
        use tokio::io::AsyncWriteExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            for _ in 0..2 {
                let payload = read_text_request(&mut socket).await;
                assert_eq!(payload["messages"][1]["content"], "Hello");
                let body =
                    r#"{"choices":[{"message":{"content":"Hello."},"finish_reason":"stop"}]}"#;
                socket
                    .write_all(
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{}",
                            body.len(),
                            body
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
            }
            assert!(
                tokio::time::timeout(Duration::from_millis(100), listener.accept())
                    .await
                    .is_err()
            );
        });
        for _ in 0..2 {
            let result = tokio::time::timeout(
                Duration::from_secs(3),
                process_text(text_request(endpoint.clone())),
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!(result.result, "Hello.");
        }
        server.await.unwrap();
    }

    #[test]
    fn file_progress_does_not_complete_a_started_chunk() {
        let payload = super::FileTranscriptionProgressPayload {
            request_id: "file-1".to_string(),
            status: "transcribing".to_string(),
            current_chunk: 2,
            total_chunks: 2,
            message: String::new(),
            work: Some(super::FileWorkProgress {
                completed_chunks: 1,
                completed_audio_seconds: Some(25.0),
                total_audio_seconds: Some(40.0),
                transcription_elapsed_seconds: 10.0,
            }),
        };
        let json = serde_json::to_value(payload).unwrap();
        assert_eq!(json["current_chunk"], 2);
        assert_eq!(json["completed_chunks"], 1);
        assert_eq!(json["completed_audio_seconds"], 25.0);
        assert_eq!(json["request_id"], "file-1");
    }

    use super::*;

    #[test]
    fn file_chunks_use_the_long_client_and_dictation_stays_bounded() {
        assert_eq!(stt_client_profile(true), SttClientProfile::Long);
        assert_eq!(stt_client_profile(false), SttClientProfile::Bounded);
        // The long budget exists precisely because the bounded one is short, and
        // the bounded one still covers the 8 s API / 12 s local cleanup budgets
        // that live in the frontend.
        const {
            assert!(LONG_HTTP_TIMEOUT_SECS > BOUNDED_HTTP_TIMEOUT_SECS);
            assert!(BOUNDED_HTTP_TIMEOUT_SECS >= 12);
        }
    }

    #[test]
    fn plain_file_streaming_needs_a_local_streaming_model_and_a_concrete_language() {
        let nemotron = Some("nvidia/nemotron-3.5-asr-streaming-0.6b");

        assert!(file_streaming_supported(true, false, nemotron, "ru"));
        // Speaker separation still needs chunk segments: no streaming there.
        assert!(!file_streaming_supported(true, true, nemotron, "ru"));
        // Batch models and API endpoints keep their verified path.
        assert!(!file_streaming_supported(
            true,
            false,
            Some("whisper-large-v3-turbo"),
            "ru"
        ));
        assert!(!file_streaming_supported(false, false, nemotron, "ru"));
        // The managed runtime only starts a stream for a concrete language.
        assert!(!file_streaming_supported(true, false, nemotron, "auto"));
        assert!(!file_streaming_supported(true, false, nemotron, "AUTO"));
        assert!(!file_streaming_supported(true, false, nemotron, ""));
        assert!(!file_streaming_supported(true, false, nemotron, "   "));
    }

    #[test]
    fn file_progress_payload_keeps_the_request_id_for_streaming_drafts() {
        let payload = super::FileTranscriptionProgressPayload {
            request_id: "job-42".to_string(),
            status: "transcribing".to_string(),
            current_chunk: 1,
            total_chunks: 3,
            message: String::new(),
            work: Some(super::FileWorkProgress {
                completed_chunks: 0,
                completed_audio_seconds: Some(0.0),
                total_audio_seconds: Some(75.0),
                transcription_elapsed_seconds: 1.5,
            }),
        };
        let json = serde_json::to_value(payload).unwrap();
        // The streaming draft is addressed by exactly this id.
        assert_eq!(json["request_id"], "job-42");
        assert_eq!(json["completed_chunks"], 0);
    }

    fn stt(start: f64, end: f64, text: &str) -> SttTranscriptSegment {
        SttTranscriptSegment {
            start,
            end,
            text: text.to_string(),
        }
    }

    fn dia(start: f64, end: f64, speaker_id: &str) -> DiarizationSegment {
        DiarizationSegment {
            start,
            end,
            speaker_id: speaker_id.to_string(),
        }
    }

    fn file_req(use_own_key: bool, endpoint: &str) -> FilePathTranscriptionRequest {
        FilePathTranscriptionRequest {
            request_id: "test".to_string(),
            file_path: "test.wav".to_string(),
            file_name: Some("test.wav".to_string()),
            file_size: None,
            language: "ru".to_string(),
            api_key: "stale-key".to_string(),
            whisper_api_key: None,
            style: "classic".to_string(),
            whisper_endpoint: Some(endpoint.to_string()),
            local_models_dir: None,
            whisper_model: Some("whisper-large-v3-turbo".to_string()),
            use_own_key,
            speaker_diarization: true,
        }
    }

    #[test]
    fn local_file_diarization_preconditions_follow_endpoint_not_stale_mode_flag() {
        let request = file_req(false, "http://127.0.0.1:8000");

        assert!(ensure_diarized_file_preconditions(&request).is_ok());
    }

    #[test]
    fn file_transcription_routing_uses_local_endpoint_over_stale_mode_flag() {
        let local_request = file_req(false, "http://127.0.0.1:8000");
        let remote_request = file_req(false, "https://api.openai.com/v1");

        assert!(file_transcription_uses_own_key(&local_request));
        assert!(!file_transcription_uses_own_key(&remote_request));
    }

    #[test]
    fn local_streaming_models_use_streaming_transcription_for_files() {
        assert!(local_model_prefers_streaming_transcription(Some(
            "nvidia/nemotron-3.5-asr-streaming-0.6b"
        )));
        assert!(local_model_prefers_streaming_transcription(Some(
            "moonshine-streaming-small"
        )));
        assert!(!local_model_prefers_streaming_transcription(Some(
            "whisper-large-v3-turbo"
        )));
        assert!(!local_model_prefers_streaming_transcription(None));
    }

    #[test]
    fn gigaam_file_transcription_uses_short_model_window() {
        assert_eq!(
            local_file_transcription_segment_seconds(Some("ai-sage/GigaAM-v3")),
            Some(25)
        );
        assert_eq!(
            local_file_transcription_segment_seconds(Some("gigaam-v3-e2e-rnnt")),
            Some(25)
        );
        assert_eq!(
            local_file_transcription_segment_seconds(Some("whisper-large-v3-turbo")),
            None
        );
    }

    #[test]
    fn assigns_speaker_by_maximum_overlap() {
        let diarization = vec![dia(0.0, 3.0, "SPEAKER_00"), dia(3.0, 8.0, "SPEAKER_01")];
        let speaker = speaker_for_stt_segment(&stt(2.0, 6.0, "hello"), &diarization);

        assert_eq!(speaker, Some("SPEAKER_01"));
    }

    #[test]
    fn falls_back_to_nearest_speaker_when_overlap_is_missing() {
        let diarization = vec![dia(0.0, 2.0, "SPEAKER_00"), dia(8.0, 10.0, "SPEAKER_01")];
        let speaker = speaker_for_stt_segment(&stt(4.8, 5.0, "gap"), &diarization);

        assert_eq!(speaker, Some("SPEAKER_00"));
    }

    #[test]
    fn maps_speaker_ids_to_guest_labels_in_first_appearance_order() {
        let (transcript, speakers, segments) = assemble_speaker_transcript(
            vec![
                stt(600.0, 602.0, "Второй chunk"),
                stt(603.0, 605.0, "Ответ"),
            ],
            vec![
                dia(599.0, 602.5, "SPEAKER_01"),
                dia(602.5, 606.0, "SPEAKER_00"),
            ],
        )
        .expect("speaker transcript");

        assert_eq!(speakers[0].id, "SPEAKER_01");
        assert_eq!(speakers[0].label, "Гость 1");
        assert_eq!(speakers[1].id, "SPEAKER_00");
        assert_eq!(segments[0].start, 600.0);
        assert!(transcript.starts_with("[00:10:00] Гость 1:"));
    }

    #[test]
    fn merges_adjacent_segments_for_same_speaker_under_pause_threshold() {
        let (_, _, segments) = assemble_speaker_transcript(
            vec![stt(0.0, 1.0, "Давайте"), stt(1.8, 2.5, "начнем")],
            vec![dia(0.0, 3.0, "SPEAKER_00")],
        )
        .expect("speaker transcript");

        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0].text, "Давайте начнем");
    }

    #[test]
    fn removes_caption_artifact_units_from_local_stt_text() {
        let text = sanitize_repetitive_transcript_text(
            "Продолжение следует... Продолжение следует... Сколько уйдет времени?",
        );

        assert_eq!(text, "Сколько уйдет времени?");
    }

    #[test]
    fn compacts_repeated_sentence_runs_inside_segment() {
        let text = sanitize_repetitive_transcript_text(
            "Проверим пайплайн. Убедимся в том, что у нас все было. Убедимся в том, что у нас все было. Убедимся в том, что у нас все было.",
        );

        assert_eq!(
            text,
            "Проверим пайплайн. Убедимся в том, что у нас все было."
        );
    }

    #[test]
    fn filters_repeated_low_information_stt_segments() {
        let segments = sanitize_stt_segments(vec![
            stt(0.0, 1.0, "Спасибо."),
            stt(30.0, 31.0, "Спасибо."),
            stt(60.0, 61.0, "Спасибо."),
            stt(90.0, 94.0, "Реальная фраза"),
        ]);

        assert_eq!(segments.len(), 2);
        assert_eq!(segments[0].text, "Спасибо.");
        assert_eq!(segments[1].text, "Реальная фраза");
    }

    #[test]
    fn plain_response_keeps_legacy_raw_cleaned_shape() {
        let response = plain_transcribe_response("raw".to_string(), "cleaned".to_string());

        assert_eq!(response.raw, "raw");
        assert_eq!(response.cleaned, "cleaned");
        assert_eq!(response.mode, TranscriptionMode::Plain);
        assert!(response.speakers.is_none());
        assert!(response.segments.is_none());
    }

    #[test]
    fn deepseek_text_requests_disable_thinking_explicitly() {
        let endpoint = "https://api.deepseek.com/chat/completions";
        let model = "deepseek-flash";
        let payload = chat_completion_payload(&ChatCompletionRequest {
            model,
            prompt: "cleanup",
            user_text: "исходный текст",
            temperature: 0.2,
            max_tokens: None,
            is_local: false,
            thinking: chat_thinking_mode(endpoint, model),
        });

        assert_eq!(chat_thinking_mode(endpoint, model), ThinkingMode::Disabled);
        assert_eq!(
            payload["thinking"],
            serde_json::json!({ "type": "disabled" })
        );
        assert_eq!(payload["model"], model);
        assert_eq!(payload["messages"][0]["content"], "cleanup");
        assert_eq!(payload["messages"][1]["content"], "исходный текст");
        assert_eq!(payload["temperature"], 0.2);
        assert_eq!(payload["stream"], false);
        // Remote cleanup requests keep no output cap.
        assert!(payload.get("max_tokens").is_none());
    }

    #[test]
    fn non_deepseek_text_requests_keep_the_plain_body() {
        let payload = chat_completion_payload(&ChatCompletionRequest {
            model: "gpt-4o-mini",
            prompt: "cleanup",
            user_text: "text",
            temperature: 0.3,
            max_tokens: Some(512),
            is_local: false,
            thinking: chat_thinking_mode(
                "https://api.openai.com/v1/chat/completions",
                "gpt-4o-mini",
            ),
        });

        assert!(payload.get("thinking").is_none());
        assert!(payload.get("max_tokens").is_none());
        // A DeepSeek model id on a custom endpoint still opts out of thinking.
        assert_eq!(
            chat_thinking_mode("http://127.0.0.1:9000", "deepseek-chat"),
            ThinkingMode::Disabled
        );
    }

    #[test]
    fn local_text_requests_keep_the_bounded_max_tokens_without_thinking() {
        let endpoint = "http://127.0.0.1:8011/v1/chat/completions";
        let model = "qwen3-1.7b-instruct-q4";
        let local_payload = |max_tokens: Option<i32>| {
            chat_completion_payload(&ChatCompletionRequest {
                model,
                prompt: "cleanup",
                user_text: "text",
                temperature: 0.3,
                max_tokens,
                is_local: true,
                thinking: chat_thinking_mode(endpoint, model),
            })
        };

        assert_eq!(
            chat_thinking_mode(endpoint, model),
            ThinkingMode::ProviderDefault
        );
        assert_eq!(local_payload(None)["max_tokens"], 1024);
        assert_eq!(local_payload(Some(10_000))["max_tokens"], 2048);
        assert_eq!(local_payload(Some(1))["max_tokens"], 64);
        assert!(local_payload(None).get("thinking").is_none());
    }
}

#[tauri::command]
pub async fn test_api_connection(
    app: AppHandle,
    req: TestConnectionRequest,
) -> Result<TestConnectionResult, String> {
    logger::log_info("TEST", "Testing API connection...");

    let client = http_client();
    let start = std::time::Instant::now();

    let mut messages: Vec<String> = Vec::new();

    if req.test_stt {
        match test_stt_connection(&app, client, &req).await {
            Ok(message) => messages.push(message),
            Err(message) => {
                logger::log_error("TEST", &format!("STT test failed: {}", message));
                let latency_ms = start.elapsed().as_millis() as u64;
                return Ok(TestConnectionResult {
                    success: false,
                    message,
                    latency_ms,
                });
            }
        }
    }

    if req.test_llm {
        logger::log_info(
            "TEST",
            "Skipping LLM test: own API/local modes are STT-only by policy",
        );
    }

    if messages.is_empty() {
        let latency_ms = start.elapsed().as_millis() as u64;
        return Ok(TestConnectionResult {
            success: false,
            message: "Нет активных endpoint'ов для проверки.".to_string(),
            latency_ms,
        });
    }

    let latency_ms = start.elapsed().as_millis() as u64;
    logger::log_info("TEST", &format!("Connection OK, {}ms", latency_ms));
    Ok(TestConnectionResult {
        success: true,
        message: format!("{} ({}ms)", messages.join(" "), latency_ms),
        latency_ms,
    })
}

#[cfg(test)]
mod cleanup_deadline_tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    #[tokio::test]
    async fn cleanup_deadline_closes_stalled_http_connection() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = [0u8; 4096];
            assert!(socket.read(&mut buffer).await.unwrap() > 0);
            // The client must close its connection when its deadline expires.
            assert_eq!(
                tokio::time::timeout(Duration::from_secs(2), socket.read(&mut buffer))
                    .await
                    .unwrap()
                    .unwrap(),
                0
            );
        });
        let deadline = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64
            + 200;
        let result = process_text(ProcessTextRequest {
            managed_analysis: false,
            request_id: None,
            entry_id: None,
            operation: Some("cleanup".into()),
            text: "Hello".into(),
            prompt: "Clean".into(),
            deadline_ms: Some(deadline),
            temperature: None,
            max_tokens: None,
            endpoint: Some(endpoint),
            model: Some("test".into()),
            api_key: None,
        })
        .await;
        assert!(matches!(result, Err(message) if message.contains("Таймаут")));
        server.await.unwrap();
    }
}
