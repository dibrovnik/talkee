//! Local voice-profile storage and speaker matching.
//!
//! Only normalized speaker embeddings are persisted. The enrollment recording
//! is converted and discarded; no sample audio or raw profile vector leaves the
//! app data directory.

use crate::call_quality::diarization::{self, SpeakerEmbedding};
use crate::{logger, media};
use base64::Engine;
use chrono::Utc;
use hound::WavReader;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub const VOICEPRINT_MODEL_ID: &str = "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced";
pub const VOICEPRINT_THRESHOLD: f32 = 0.62;
/// A cluster with less speech is too short for a reliable comparison.
pub const MIN_CLUSTER_SPEECH_SECONDS: f64 = 1.5;
/// The best match must be meaningfully better than the runner-up.
pub const MATCH_MARGIN: f32 = 0.03;
const PROFILE_VERSION: u32 = 1;
const MAX_SAMPLES: usize = 5;
const MIN_ENROLL_SECONDS: f64 = 15.0;
const MAX_ENROLL_SECONDS: f64 = 31.0;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceProfileSample {
    pub embedding: Vec<f32>,
    pub duration_seconds: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceProfileFile {
    pub version: u32,
    pub model_id: String,
    pub dim: usize,
    pub created_at: String,
    pub updated_at: String,
    pub samples: Vec<VoiceProfileSample>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceProfileStatus {
    pub enrolled: bool,
    pub available: bool,
    pub can_delete: bool,
    pub sample_count: usize,
    pub model_id: Option<String>,
    pub updated_at: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone)]
pub struct LoadedProfile {
    pub file: VoiceProfileFile,
    pub average_embedding: Vec<f32>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct VoiceprintMatch {
    pub cluster_id: String,
    pub score: f32,
}

fn app_data_voice_profile_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|error| format!("Не удалось найти папку данных Talkee: {error}"))
        .map(|dir| dir.join("voice-profile"))
}

pub fn profile_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_voice_profile_dir(app)?.join("profile.json"))
}

pub fn profile_from_bytes(bytes: &[u8]) -> Result<VoiceProfileFile, String> {
    let profile = serde_json::from_slice::<VoiceProfileFile>(bytes)
        .map_err(|error| format!("Профиль голоса повреждён: {error}"))?;
    if profile.version != PROFILE_VERSION {
        return Err("Версия профиля голоса не поддерживается.".to_string());
    }
    if profile.samples.is_empty() {
        return Err("В профиле голоса нет образцов.".to_string());
    }
    if profile.dim == 0
        || profile
            .samples
            .iter()
            .any(|sample| sample.embedding.len() != profile.dim)
    {
        return Err("Профиль голоса содержит embedding неверного размера.".to_string());
    }
    Ok(profile)
}

pub fn load_profile_file(path: &Path) -> Result<Option<VoiceProfileFile>, String> {
    match fs::read(path) {
        Ok(bytes) => profile_from_bytes(&bytes).map(Some),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Не удалось прочитать профиль голоса: {error}")),
    }
}

pub fn load_profile(app: &AppHandle) -> Result<Option<LoadedProfile>, String> {
    let path = profile_path(app)?;
    let Some(file) = load_profile_file(&path)? else {
        return Ok(None);
    };
    if file.model_id != VOICEPRINT_MODEL_ID {
        logger::log_info(
            "CALL_QUALITY",
            "Voice profile model changed; re-enrollment is required",
        );
        return Ok(None);
    }
    let average_embedding = average_embedding(&file.samples);
    if average_embedding.is_empty() {
        return Ok(None);
    }
    Ok(Some(LoadedProfile {
        file,
        average_embedding,
    }))
}

pub fn status(app: &AppHandle) -> VoiceProfileStatus {
    let file_exists = profile_path(app)
        .ok()
        .and_then(|path| fs::metadata(path).ok())
        .is_some();
    match load_profile(app) {
        Ok(Some(profile)) => VoiceProfileStatus {
            enrolled: true,
            available: true,
            can_delete: true,
            sample_count: profile.file.samples.len(),
            model_id: Some(profile.file.model_id),
            updated_at: Some(profile.file.updated_at),
            message: None,
        },
        Ok(None) => {
            let message = file_exists
                .then(|| "Профиль записан другой моделью — запишите голос заново.".to_string());
            VoiceProfileStatus {
                enrolled: false,
                available: true,
                can_delete: file_exists,
                sample_count: 0,
                model_id: None,
                updated_at: None,
                message,
            }
        }
        Err(message) => VoiceProfileStatus {
            enrolled: false,
            available: false,
            can_delete: file_exists,
            sample_count: 0,
            model_id: None,
            updated_at: None,
            message: Some(message),
        },
    }
}

pub fn add_sample(
    profile: &mut VoiceProfileFile,
    embedding: Vec<f32>,
    duration_seconds: f32,
) -> Result<(), String> {
    if profile.samples.len() >= MAX_SAMPLES {
        return Err(format!(
            "Можно сохранить не больше {MAX_SAMPLES} образцов голоса. Удалите профиль и запишите его заново."
        ));
    }
    if embedding.is_empty() {
        return Err("Образец голоса получился пустым. Попробуйте записать ещё раз.".to_string());
    }
    if let Some(first) = profile.samples.first() {
        if first.embedding.len() != embedding.len() {
            return Err(
                "Размер голосового профиля изменился. Удалите профиль и запишите его заново."
                    .to_string(),
            );
        }
    }
    profile.dim = embedding.len();
    profile.updated_at = Utc::now().to_rfc3339();
    profile.samples.push(VoiceProfileSample {
        embedding,
        duration_seconds,
    });
    Ok(())
}

fn average_embedding(samples: &[VoiceProfileSample]) -> Vec<f32> {
    let Some(first) = samples.first() else {
        return Vec::new();
    };
    let dim = first.embedding.len();
    if dim == 0 || samples.iter().any(|sample| sample.embedding.len() != dim) {
        return Vec::new();
    }
    let mut average = vec![0.0f32; dim];
    for sample in samples {
        for (target, value) in average.iter_mut().zip(sample.embedding.iter()) {
            *target += *value;
        }
    }
    let count = samples.len() as f32;
    for value in &mut average {
        *value /= count;
    }
    diarization::normalize(&mut average);
    average
}

pub fn save_profile(path: &Path, profile: &VoiceProfileFile) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Не удалось подготовить папку профиля голоса: {error}"))?;
    }
    let json = serde_json::to_vec(profile)
        .map_err(|error| format!("Не удалось сохранить профиль голоса: {error}"))?;
    let temp_path = path.with_extension(format!("tmp-{}", std::process::id()));
    fs::write(&temp_path, json)
        .map_err(|error| format!("Не удалось записать профиль голоса: {error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&temp_path, fs::Permissions::from_mode(0o600))
            .map_err(|error| format!("Не удалось ограничить доступ к профилю голоса: {error}"))?;
    }
    fs::rename(&temp_path, path).map_err(|error| {
        let _ = fs::remove_file(&temp_path);
        format!("Не удалось сохранить профиль голоса: {error}")
    })
}

pub fn delete_profile(app: &AppHandle) -> Result<VoiceProfileStatus, String> {
    let path = profile_path(app)?;
    match fs::remove_file(&path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("Не удалось удалить профиль голоса: {error}")),
    }
    if let Some(parent) = path.parent() {
        let _ = fs::remove_dir(parent);
    }
    Ok(status(app))
}

fn wav_duration_bytes(bytes: &[u8]) -> Result<f64, String> {
    let reader = hound::WavReader::new(Cursor::new(bytes))
        .map_err(|error| format!("Не удалось прочитать образец голоса: {error}"))?;
    let spec = reader.spec();
    if spec.sample_rate == 0 || spec.channels == 0 {
        return Err("Образец голоса имеет неверный формат.".to_string());
    }
    let frames = reader.len() as f64 / f64::from(spec.channels);
    Ok(frames / f64::from(spec.sample_rate))
}

fn wav_levels(bytes: &[u8]) -> Result<(f32, f32), String> {
    let mut reader = WavReader::new(Cursor::new(bytes))
        .map_err(|error| format!("Не удалось прочитать образец голоса: {error}"))?;
    let mut peak = 0.0f32;
    let mut sum_squares = 0.0f64;
    let mut count = 0u64;
    for sample in reader.samples::<i16>() {
        let value = f32::from(
            sample.map_err(|error| format!("Не удалось прочитать образец голоса: {error}"))?,
        ) / 32768.0;
        peak = peak.max(value.abs());
        sum_squares += f64::from(value) * f64::from(value);
        count += 1;
    }
    if count == 0 {
        return Err("Образец голоса пуст.".to_string());
    }
    Ok((peak, (sum_squares / count as f64).sqrt() as f32))
}

/// Matches each eligible cluster against the profile and returns only the best
/// confident match. A second cluster above the threshold does not also become
/// the user.
pub fn best_cluster_match(
    profile: &LoadedProfile,
    speakers: &[SpeakerEmbedding],
) -> Option<VoiceprintMatch> {
    let mut scored = speakers
        .iter()
        .filter(|speaker| speaker.speech_seconds >= MIN_CLUSTER_SPEECH_SECONDS)
        .filter(|speaker| !speaker.embedding.is_empty())
        .map(|speaker| VoiceprintMatch {
            cluster_id: speaker.id.clone(),
            score: diarization::cosine_similarity(&profile.average_embedding, &speaker.embedding),
        })
        .collect::<Vec<_>>();

    scored.sort_by(|left, right| {
        right
            .score
            .partial_cmp(&left.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let best = scored.first()?;
    if best.score < VOICEPRINT_THRESHOLD {
        return None;
    }
    if let Some(second) = scored.get(1) {
        if best.score - second.score < MATCH_MARGIN {
            return None;
        }
    }
    Some(best.clone())
}

pub async fn enroll(
    app: &AppHandle,
    audio_base64: String,
    mime_type: Option<String>,
    local_models_dir: Option<String>,
) -> Result<VoiceProfileStatus, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(audio_base64.as_bytes())
        .map_err(|error| format!("Не удалось прочитать запись голоса: {error}"))?;
    let input_name = if mime_type
        .as_deref()
        .map(|value| value.to_lowercase().contains("wav"))
        .unwrap_or(false)
    {
        "talkee-voice-profile.wav"
    } else {
        "talkee-voice-profile.webm"
    };
    let wav_bytes = media::convert_audio_to_local_stt_wav(app, &bytes, input_name).await?;
    let duration = wav_duration_bytes(&wav_bytes)?;
    if duration < MIN_ENROLL_SECONDS {
        return Err(format!(
            "Запись слишком короткая: {:.0} с. Говорите не меньше {:.0} секунд.",
            duration, MIN_ENROLL_SECONDS
        ));
    }
    if duration > MAX_ENROLL_SECONDS {
        return Err(format!(
            "Запись слишком длинная: {:.0} с. Достаточно 30 секунд.",
            duration
        ));
    }
    let (peak, rms) = wav_levels(&wav_bytes)?;
    if peak < 0.02 || rms < 0.003 {
        return Err(
            "В записи почти не слышно голоса. Проверьте микрофон и говорите громче.".to_string(),
        );
    }

    let embedding =
        diarization::compute_embedding(app, local_models_dir.as_deref(), wav_bytes).await?;
    logger::log_info(
        "CALL_QUALITY",
        &format!(
            "Voice embedding received: dim={}, duration_s={:.1}",
            embedding.dim, embedding.duration_seconds
        ),
    );
    let model_id = if embedding.model_id.trim().is_empty() {
        VOICEPRINT_MODEL_ID.to_string()
    } else {
        embedding.model_id.clone()
    };

    let path = profile_path(app)?;
    let mut profile = match load_profile_file(&path)? {
        Some(existing) => {
            if existing.model_id != model_id {
                return Err(
                    "Модель голосового профиля изменилась. Удалите профиль и запишите голос заново."
                        .to_string(),
                );
            }
            existing
        }
        None => VoiceProfileFile {
            version: PROFILE_VERSION,
            model_id: model_id.clone(),
            dim: embedding.dim,
            created_at: Utc::now().to_rfc3339(),
            updated_at: Utc::now().to_rfc3339(),
            samples: Vec::new(),
        },
    };

    add_sample(&mut profile, embedding.embedding, duration as f32)?;
    save_profile(&path, &profile)?;
    logger::log_info(
        "CALL_QUALITY",
        &format!(
            "Voice profile sample saved: samples={}, duration_s={:.1}, dim={}",
            profile.samples.len(),
            duration,
            profile.dim
        ),
    );
    Ok(status(app))
}

pub fn remove(app: &AppHandle) -> Result<VoiceProfileStatus, String> {
    let result = delete_profile(app)?;
    logger::log_info("CALL_QUALITY", "Voice profile deleted");
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(value: f32) -> VoiceProfileSample {
        VoiceProfileSample {
            embedding: vec![value, 0.0, 0.0],
            duration_seconds: 20.0,
        }
    }

    fn profile() -> VoiceProfileFile {
        VoiceProfileFile {
            version: PROFILE_VERSION,
            model_id: VOICEPRINT_MODEL_ID.to_string(),
            dim: 3,
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
            samples: vec![sample(1.0)],
        }
    }

    fn speaker(id: &str, embedding: Vec<f32>, seconds: f64) -> SpeakerEmbedding {
        SpeakerEmbedding {
            id: id.to_string(),
            embedding,
            speech_seconds: seconds,
        }
    }

    #[test]
    fn average_embedding_is_normalized() {
        let mut file = profile();
        file.samples = vec![sample(1.0), sample(1.0)];
        let average = average_embedding(&file.samples);
        assert!((average[0] - 1.0).abs() < 1e-6);
    }

    #[test]
    fn matching_picks_only_the_best_cluster() {
        let loaded = LoadedProfile {
            file: profile(),
            average_embedding: vec![1.0, 0.0, 0.0],
        };
        let matched = best_cluster_match(
            &loaded,
            &[
                speaker("A", vec![0.99, 0.01, 0.0], 20.0),
                speaker("B", vec![0.8, 0.6, 0.0], 20.0),
            ],
        )
        .expect("best match");
        assert_eq!(matched.cluster_id, "A");
    }

    #[test]
    fn matching_ignores_short_clusters() {
        let loaded = LoadedProfile {
            file: profile(),
            average_embedding: vec![1.0, 0.0, 0.0],
        };
        assert!(best_cluster_match(&loaded, &[speaker("A", vec![1.0, 0.0, 0.0], 0.8)],).is_none());
    }

    #[test]
    fn matching_requires_the_threshold() {
        let loaded = LoadedProfile {
            file: profile(),
            average_embedding: vec![1.0, 0.0, 0.0],
        };
        assert!(
            best_cluster_match(&loaded, &[speaker("A", vec![0.2, 0.98, 0.0], 20.0)],).is_none()
        );
    }

    #[test]
    fn matching_requires_a_margin_over_the_runner_up() {
        let loaded = LoadedProfile {
            file: profile(),
            average_embedding: vec![1.0, 0.0, 0.0],
        };
        assert!(best_cluster_match(
            &loaded,
            &[
                speaker("A", vec![1.0, 0.0, 0.0], 20.0),
                speaker("B", vec![0.999, 0.01, 0.0], 20.0),
            ],
        )
        .is_none());
    }

    #[test]
    fn rejects_a_corrupt_profile() {
        assert!(profile_from_bytes(b"{\"version\":1}").is_err());
        let mut broken = profile();
        broken.samples[0].embedding.clear();
        let bytes = serde_json::to_vec(&broken).unwrap();
        assert!(profile_from_bytes(&bytes).is_err());
    }

    #[test]
    fn caps_the_number_of_samples() {
        let mut file = profile();
        while file.samples.len() < MAX_SAMPLES {
            add_sample(&mut file, vec![1.0, 0.0, 0.0], 20.0).unwrap();
        }
        assert!(add_sample(&mut file, vec![1.0, 0.0, 0.0], 20.0).is_err());
    }

    fn wav_bytes(samples: &[i16]) -> Vec<u8> {
        use hound::{SampleFormat, WavSpec, WavWriter};
        let mut buffer = Cursor::new(Vec::<u8>::new());
        {
            let mut writer = WavWriter::new(
                &mut buffer,
                WavSpec {
                    channels: 1,
                    sample_rate: 16_000,
                    bits_per_sample: 16,
                    sample_format: SampleFormat::Int,
                },
            )
            .unwrap();
            for sample in samples {
                writer.write_sample(*sample).unwrap();
            }
            writer.finalize().unwrap();
        }
        buffer.into_inner()
    }

    #[test]
    fn rejects_silent_enrollment_but_accepts_loud_speech() {
        let silence = wav_bytes(&vec![0i16; 16_000]);
        let (peak, rms) = wav_levels(&silence).unwrap();
        assert!(peak < 0.02);
        assert!(rms < 0.003);

        let speech = wav_bytes(
            &(0..16_000)
                .map(|index| if index % 2 == 0 { 8_000 } else { -8_000 })
                .collect::<Vec<_>>(),
        );
        let (peak, rms) = wav_levels(&speech).unwrap();
        assert!(peak > 0.2);
        assert!(rms > 0.1);
    }
}
