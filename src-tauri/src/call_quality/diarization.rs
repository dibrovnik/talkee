//! Local diarization and voice-embedding client.
//!
//! The sidecar stays a plain loopback HTTP process. This module owns the
//! request/response contract so the orchestration code never builds multipart
//! forms or parses sidecar mistakes itself.

use crate::{local_stt, logger};
use reqwest::multipart;
use serde::Deserialize;
use std::path::Path;
use std::time::Duration;
use tauri::AppHandle;

const DIARIZATION_MODELS_URL: &str = "http://127.0.0.1:8003/v1/models";
const LONG_REQUEST_TIMEOUT_SECS: u64 = 3_600;

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpeakerTurn {
    pub start: f64,
    pub end: f64,
    #[serde(alias = "speaker_id")]
    pub speaker_id: String,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpeakerEmbedding {
    pub id: String,
    #[serde(default)]
    pub embedding: Vec<f32>,
    #[serde(default)]
    pub speech_seconds: f64,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DiarizationResponse {
    #[serde(default)]
    segments: Vec<SpeakerTurn>,
    #[serde(default)]
    speakers: Vec<SpeakerEmbedding>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddingResponse {
    pub embedding: Vec<f32>,
    #[serde(default)]
    pub dim: usize,
    #[serde(default)]
    pub model_id: String,
    #[serde(default)]
    pub duration_seconds: f64,
}

#[derive(Debug, Clone)]
pub struct DiarizationOutput {
    pub turns: Vec<SpeakerTurn>,
    pub speakers: Vec<SpeakerEmbedding>,
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(LONG_REQUEST_TIMEOUT_SECS))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

async fn ensure_sidecar(app: &AppHandle, local_models_dir: Option<&str>) -> Result<String, String> {
    let http = client();
    local_stt::ensure_runtime(app, &http, DIARIZATION_MODELS_URL, local_models_dir).await
}

/// Runs diarization and, when requested, asks the sidecar for one embedding per
/// cluster. The sidecar computes embeddings from concatenated cluster speech.
pub async fn diarize_wav(
    app: &AppHandle,
    local_models_dir: Option<&str>,
    wav_path: &Path,
    with_embeddings: bool,
) -> Result<DiarizationOutput, String> {
    let runtime_base_url = ensure_sidecar(app, local_models_dir).await?;
    let url = format!(
        "{}/v1/audio/diarization",
        runtime_base_url.trim_end_matches('/')
    );
    let bytes = tokio::fs::read(wav_path)
        .await
        .map_err(|error| format!("Не удалось прочитать WAV для разметки говорящих: {error}"))?;
    let file_part = multipart::Part::bytes(bytes)
        .file_name("talkee-quality-diarization.wav")
        .mime_str("audio/wav")
        .map_err(|error| format!("Не удалось подготовить аудио для разметки: {error}"))?;
    let mut form = multipart::Form::new()
        .part("file", file_part)
        .text("model", local_stt::LOCAL_DIARIZATION_MODEL_ID.to_string());
    form = form.text(
        "embeddings",
        if with_embeddings { "true" } else { "cached" },
    );

    logger::log_info(
        "CALL_QUALITY",
        &format!("Diarization request: embeddings={with_embeddings}"),
    );
    let response = client()
        .post(&url)
        .multipart(form)
        .send()
        .await
        .map_err(|error| format!("Запрос разметки говорящих не удался: {error}"))?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|error| format!("Не удалось прочитать ответ разметки говорящих: {error}"))?;
    if !status.is_success() {
        return Err(format!(
            "Разметка говорящих завершилась ошибкой ({}): {}",
            status,
            body.trim()
        ));
    }

    let parsed = serde_json::from_str::<DiarizationResponse>(&body)
        .map_err(|error| format!("Разметка говорящих вернула неверный ответ: {error}"))?;
    let mut turns = parsed
        .segments
        .into_iter()
        .filter(|turn| turn.end > turn.start && !turn.speaker_id.trim().is_empty())
        .collect::<Vec<_>>();
    turns.sort_by(|left, right| {
        left.start
            .partial_cmp(&right.start)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    if turns.is_empty() {
        return Err("Разметка говорящих не нашла речевых сегментов.".to_string());
    }

    Ok(DiarizationOutput {
        turns,
        speakers: parsed
            .speakers
            .into_iter()
            .filter(|speaker| !speaker.id.trim().is_empty() && !speaker.embedding.is_empty())
            .collect(),
    })
}

/// Extracts one normalized speaker embedding from a ready 16 kHz mono WAV.
pub async fn compute_embedding(
    app: &AppHandle,
    local_models_dir: Option<&str>,
    wav_bytes: Vec<u8>,
) -> Result<EmbeddingResponse, String> {
    let runtime_base_url = ensure_sidecar(app, local_models_dir).await?;
    let url = format!(
        "{}/v1/audio/embedding",
        runtime_base_url.trim_end_matches('/')
    );
    let file_part = multipart::Part::bytes(wav_bytes)
        .file_name("talkee-voice-profile.wav")
        .mime_str("audio/wav")
        .map_err(|error| format!("Не удалось подготовить образец голоса: {error}"))?;
    let form = multipart::Form::new().part("file", file_part);

    let response = client()
        .post(&url)
        .multipart(form)
        .send()
        .await
        .map_err(|error| format!("Не удалось вычислить голосовой профиль: {error}"))?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|error| format!("Не удалось прочитать ответ голосового профиля: {error}"))?;
    if !status.is_success() {
        return Err(format!(
            "Голосовой профиль завершился ошибкой ({}): {}",
            status,
            body.trim()
        ));
    }

    let mut parsed = serde_json::from_str::<EmbeddingResponse>(&body)
        .map_err(|error| format!("Голосовой профиль вернул неверный ответ: {error}"))?;
    normalize(&mut parsed.embedding);
    if parsed.embedding.is_empty() {
        return Err("Голосовой профиль вернул пустой embedding.".to_string());
    }
    if parsed.dim == 0 {
        parsed.dim = parsed.embedding.len();
    }
    Ok(parsed)
}

pub fn normalize(embedding: &mut [f32]) {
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

pub fn cosine_similarity(left: &[f32], right: &[f32]) -> f32 {
    if left.is_empty() || left.len() != right.len() {
        return 0.0;
    }
    let mut dot = 0.0f64;
    let mut left_norm = 0.0f64;
    let mut right_norm = 0.0f64;
    for (a, b) in left.iter().zip(right.iter()) {
        dot += f64::from(*a) * f64::from(*b);
        left_norm += f64::from(*a) * f64::from(*a);
        right_norm += f64::from(*b) * f64::from(*b);
    }
    if left_norm <= f64::EPSILON || right_norm <= f64::EPSILON {
        return 0.0;
    }
    (dot / (left_norm.sqrt() * right_norm.sqrt())) as f32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_to_unit_length() {
        let mut embedding = vec![3.0, 4.0];
        normalize(&mut embedding);
        assert!((embedding[0] - 0.6).abs() < 1e-6);
        assert!((embedding[1] - 0.8).abs() < 1e-6);
    }

    #[test]
    fn cosine_matches_identical_vectors() {
        let score = cosine_similarity(&[0.6, 0.8], &[0.6, 0.8]);
        assert!((score - 1.0).abs() < 1e-6);
    }

    #[test]
    fn cosine_rejects_different_dimensions() {
        assert_eq!(cosine_similarity(&[1.0], &[1.0, 2.0]), 0.0);
    }

    #[test]
    fn parses_speaker_embeddings() {
        let raw = r#"{
            "segments": [{"start": 0.0, "end": 1.0, "speakerId": "SPEAKER_00"}],
            "speakers": [{"id": "SPEAKER_00", "embedding": [0.1, 0.2], "speechSeconds": 12.0}]
        }"#;
        let parsed = serde_json::from_str::<DiarizationResponse>(raw).unwrap();
        assert_eq!(parsed.segments.len(), 1);
        assert_eq!(parsed.speakers[0].speech_seconds, 12.0);
    }
}
