//! Quality call transcription: diarize first, then run a two-model cascade on
//! each speaker turn and assemble one chronological transcript.

mod cascade;
mod diarization;
mod echo;
mod merge;
mod reconcile;
mod times;
mod units;
mod voiceprint;

use crate::ai::{self, file_jobs, TranscribeRequest};
use crate::{local_stt, logger, media};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};

pub const CALL_QUALITY_PROGRESS_EVENT: &str = "call-quality-progress";
pub const FILE_QUALITY_PROGRESS_EVENT: &str = "file-transcription-progress";
pub const QUALITY_BASE_MODEL_ID: &str = "ai-sage/GigaAM-v3";
pub const QUALITY_DONOR_MODEL_ID: &str = "nvidia/parakeet-tdt-0.6b-v3";
const LOCAL_STT_ENDPOINT: &str = "http://127.0.0.1:8000";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QualityCallTrackRequest {
    pub kind: String,
    pub path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QualityCallRequest {
    pub request_id: String,
    pub language: String,
    pub tracks: Vec<QualityCallTrackRequest>,
    pub local_models_dir: Option<String>,
    #[serde(default)]
    pub base_model: Option<String>,
    #[serde(default)]
    pub donor_model: Option<String>,
    #[serde(default)]
    pub use_voice_profile: bool,
    #[serde(default)]
    pub mic_speaker_mode: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QualityFileRequest {
    pub request_id: String,
    pub file_path: String,
    pub language: String,
    pub local_models_dir: Option<String>,
    #[serde(default)]
    pub base_model: Option<String>,
    #[serde(default)]
    pub donor_model: Option<String>,
    #[serde(default)]
    pub use_voice_profile: bool,
    #[serde(default)]
    pub identify_first_speaker_as_user: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QualityTrackResult {
    pub kind: String,
    pub duration_seconds: f64,
    pub speech_seconds: f64,
    pub units: usize,
    pub replacements: usize,
    pub detected_speech: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QualityVoiceprintResult {
    pub enabled: bool,
    pub matched: bool,
    pub score: Option<f32>,
    pub sample_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QualityModels {
    pub base: String,
    pub donor: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QualityCallResult {
    pub text: String,
    pub speakers: Vec<merge::MergedSpeaker>,
    pub segments: Vec<merge::MergedSegment>,
    pub tracks: Vec<QualityTrackResult>,
    pub voiceprint: QualityVoiceprintResult,
    pub models: QualityModels,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
struct QualityProgressPayload {
    request_id: String,
    status: String,
    current_chunk: usize,
    total_chunks: usize,
    message: String,
    completed_chunks: usize,
    completed_audio_seconds: f64,
    total_audio_seconds: f64,
}

struct ProgressState {
    request_id: String,
    event: &'static str,
    total_units: usize,
    total_steps: usize,
    completed_steps: usize,
    completed_audio_seconds: f64,
    total_audio_seconds: f64,
}

impl ProgressState {
    fn emit(
        &self,
        app: &AppHandle,
        status: &str,
        current_chunk: usize,
        total_chunks: usize,
        message: &str,
    ) {
        let _ = app.emit(
            self.event,
            QualityProgressPayload {
                request_id: self.request_id.clone(),
                status: status.to_string(),
                current_chunk,
                total_chunks,
                message: message.to_string(),
                completed_chunks: self.completed_steps,
                completed_audio_seconds: self.completed_audio_seconds,
                total_audio_seconds: self.total_audio_seconds,
            },
        );
    }
}

struct TempDirGuard(PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct PreparedTrack {
    kind: merge::TrackKind,
    _temp_dir: TempDirGuard,
    wav_path: PathBuf,
    duration_seconds: f64,
    cluster_speakers: Vec<diarization::SpeakerEmbedding>,
    units: Vec<units::SpeechUnit>,
}

struct TrackTranscription {
    units: usize,
    speech_seconds: f64,
    replacements: usize,
    segments: Vec<merge::RawSegment>,
}

struct QualitySttConfig<'a> {
    language: &'a str,
    local_models_dir: Option<&'a str>,
    base_model: &'a str,
    donor_model: &'a str,
}

#[tauri::command]
pub fn get_call_voice_profile(app: AppHandle) -> Result<voiceprint::VoiceProfileStatus, String> {
    Ok(voiceprint::status(&app))
}

#[tauri::command]
pub async fn enroll_call_voice_profile(
    app: AppHandle,
    audio_base64: String,
    mime_type: Option<String>,
    local_models_dir: Option<String>,
) -> Result<voiceprint::VoiceProfileStatus, String> {
    voiceprint::enroll(&app, audio_base64, mime_type, local_models_dir).await
}

#[tauri::command]
pub fn delete_call_voice_profile(app: AppHandle) -> Result<voiceprint::VoiceProfileStatus, String> {
    voiceprint::remove(&app)
}

#[tauri::command]
pub async fn transcribe_call_quality(
    app: AppHandle,
    req: QualityCallRequest,
) -> Result<QualityCallResult, String> {
    let started = std::time::Instant::now();
    let job = file_jobs::begin(&req.request_id);
    let base_model = req
        .base_model
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(QUALITY_BASE_MODEL_ID)
        .to_string();
    let donor_model = req
        .donor_model
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(QUALITY_DONOR_MODEL_ID)
        .to_string();

    require_installed_model(&app, req.local_models_dir.as_deref(), &base_model)?;
    require_installed_model(&app, req.local_models_dir.as_deref(), &donor_model)?;
    require_diarization_model(&app, req.local_models_dir.as_deref())?;

    let mic_speaker_mode = req
        .mic_speaker_mode
        .as_deref()
        .unwrap_or("auto")
        .trim()
        .to_lowercase();
    if !matches!(mic_speaker_mode.as_str(), "auto" | "onlyme" | "several") {
        return Err("Неизвестный режим говорящих в микрофоне.".to_string());
    }
    let language = req.language.trim().to_lowercase();
    if !matches!(language.as_str(), "ru" | "auto" | "") {
        return Err(
            "Качественный разбор рассчитан на русскую речь с англицизмами. Выберите русский язык или «Авто»."
                .to_string(),
        );
    }

    let profile = if req.use_voice_profile {
        match voiceprint::load_profile(&app) {
            Ok(profile) => profile,
            Err(error) => {
                logger::log_error("CALL_QUALITY", &error);
                None
            }
        }
    } else {
        None
    };
    let mut warnings = Vec::<String>::new();
    if req.use_voice_profile && profile.is_none() {
        warnings.push(
            "Голосовой профиль не записан или несовместим: пользователь не будет отмечен автоматически."
                .to_string(),
        );
    }

    let mut progress = ProgressState {
        request_id: req.request_id.clone(),
        event: CALL_QUALITY_PROGRESS_EVENT,
        total_units: 0,
        total_steps: 0,
        completed_steps: 0,
        completed_audio_seconds: 0.0,
        total_audio_seconds: 0.0,
    };
    progress.emit(&app, "preparing", 0, 0, "Готовим дорожки созвона");
    job.check()?;

    let mut prepared_tracks = Vec::<PreparedTrack>::new();
    for track in &req.tracks {
        job.check()?;
        let kind = parse_track_kind(&track.kind)?;
        let label = track_label(kind);
        progress.emit(
            &app,
            "diarizing",
            0,
            0,
            &format!("Размечаем говорящих: {label}"),
        );
        let prepared = prepare_track(
            &app,
            req.local_models_dir.as_deref(),
            kind,
            Path::new(&track.path),
            profile.is_some(),
        )
        .await?;
        let (prepared, profile_warning) = prepared;
        if let Some(warning) = profile_warning {
            warnings.push(warning);
        }
        prepared_tracks.push(prepared);
    }
    reconcile::suppress_echo(&mut prepared_tracks);
    for prepared in &prepared_tracks {
        if !prepared.units.is_empty() {
            progress.total_units += prepared.units.len();
            progress.total_audio_seconds += prepared
                .units
                .iter()
                .map(units::SpeechUnit::duration_seconds)
                .sum::<f64>();
        }
    }

    if prepared_tracks.iter().all(|track| track.units.is_empty()) {
        return Err("В дорожках созвона не найдено речи.".to_string());
    }
    progress.total_steps = progress.total_units * 2;
    job.check()?;

    let mic_has_speech = prepared_tracks
        .iter()
        .any(|track| track.kind == merge::TrackKind::Mic && !track.units.is_empty());
    let system_has_speech = prepared_tracks
        .iter()
        .any(|track| track.kind == merge::TrackKind::System && !track.units.is_empty());
    let mic_voice_match = profile.as_ref().and_then(|profile| {
        prepared_tracks
            .iter()
            .find(|track| track.kind == merge::TrackKind::Mic)
            .and_then(|track| voiceprint::best_cluster_match(profile, &track.cluster_speakers))
    });
    let system_voice_match = profile.as_ref().and_then(|profile| {
        prepared_tracks
            .iter()
            .find(|track| track.kind == merge::TrackKind::System)
            .and_then(|track| voiceprint::best_cluster_match(profile, &track.cluster_speakers))
    });

    let mut matched_score = None;
    let mut track_segments = Vec::<merge::TrackSegments>::new();
    let mut track_results = Vec::<QualityTrackResult>::new();
    let mut used_profile_match = false;
    let stt_config = QualitySttConfig {
        language: &req.language,
        local_models_dir: req.local_models_dir.as_deref(),
        base_model: &base_model,
        donor_model: &donor_model,
    };

    let system_path = prepared_tracks
        .iter()
        .find(|t| t.kind == merge::TrackKind::System)
        .map(|t| t.wav_path.as_path());
    for track in &prepared_tracks {
        let is_mic = track.kind == merge::TrackKind::Mic;
        let mut user_cluster = if is_mic {
            mic_voice_match
                .as_ref()
                .map(|matched| matched.cluster_id.clone())
        } else if mic_has_speech {
            None
        } else {
            system_voice_match
                .as_ref()
                .map(|matched| matched.cluster_id.clone())
        };
        if is_mic {
            if let Some(matched) = mic_voice_match.as_ref() {
                if user_cluster.is_some() {
                    matched_score = Some(matched.score);
                    used_profile_match = true;
                }
            }
        } else if !mic_has_speech {
            if let Some(matched) = system_voice_match.as_ref() {
                if user_cluster.is_some() {
                    matched_score = Some(matched.score);
                    used_profile_match = true;
                }
            }
        }

        let force_mic_user = is_mic && mic_speaker_mode == "onlyme" && !track.units.is_empty();
        if force_mic_user {
            user_cluster = Some("USER".to_string());
        } else if is_mic
            && user_cluster.is_none()
            && mic_speaker_mode == "auto"
            && !track.units.is_empty()
        {
            let clusters = distinct_clusters(&track.units);
            if clusters.len() == 1 {
                user_cluster = clusters.into_iter().next();
            } else if system_has_speech {
                // In a classic call the mic should be the user. Diarization can
                // over-split one voice into several clusters, so accept a clear
                // dominant cluster; balanced speakers still stay unlabelled.
                user_cluster = dominant_cluster(&track.units);
            }
        }

        let (transcription, track_warnings) =
            transcribe_track(&app, &stt_config, track, system_path, &job, &mut progress).await?;
        warnings.extend(track_warnings);

        let mut segments = transcription.segments;
        if force_mic_user {
            for segment in &mut segments {
                segment.cluster_id = "USER".to_string();
            }
        }
        track_segments.push(merge::TrackSegments {
            kind: track.kind,
            segments,
            user_cluster,
        });
        track_results.push(QualityTrackResult {
            kind: track.kind.key().to_string(),
            duration_seconds: track.duration_seconds,
            speech_seconds: transcription.speech_seconds,
            units: transcription.units,
            replacements: transcription.replacements,
            detected_speech: transcription.speech_seconds > 0.0,
        });
    }

    progress.emit(
        &app,
        "assembling",
        progress.total_steps,
        progress.total_steps,
        "Собираем хронологический протокол",
    );
    job.check()?;
    let merged = merge::merge_tracks(&track_segments);
    if merged.segments.is_empty() {
        return Err("Не удалось собрать текст созвона.".to_string());
    }
    if !system_has_speech {
        warnings.push("Системная дорожка без речи: разбор построен по микрофону.".to_string());
    } else if !mic_has_speech {
        warnings.push("Микрофон без речи: разбор построен по системной дорожке.".to_string());
    }

    let voiceprint_result = QualityVoiceprintResult {
        enabled: req.use_voice_profile,
        matched: used_profile_match,
        score: matched_score,
        sample_count: profile
            .as_ref()
            .map_or(0, |profile| profile.file.samples.len()),
    };
    let replacements_total = track_results
        .iter()
        .map(|track| track.replacements)
        .sum::<usize>();

    logger::log_info(
        "CALL_QUALITY",
        &format!(
            "event=complete request_id={} tracks={} units={} replacements={} voiceprint_matched={} duration_ms={}",
            logger::safe_field(&req.request_id),
            req.tracks.len(),
            progress.total_units,
            replacements_total,
            used_profile_match,
            started.elapsed().as_millis()
        ),
    );

    Ok(QualityCallResult {
        text: merged.text,
        speakers: merged.speakers,
        segments: merged.segments,
        tracks: track_results,
        voiceprint: voiceprint_result,
        models: QualityModels {
            base: base_model,
            donor: donor_model,
        },
        warnings,
    })
}

#[tauri::command]
pub async fn transcribe_file_quality(
    app: AppHandle,
    req: QualityFileRequest,
) -> Result<QualityCallResult, String> {
    let started = std::time::Instant::now();
    let job = file_jobs::begin(&req.request_id);
    let base_model = req
        .base_model
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(QUALITY_BASE_MODEL_ID)
        .to_string();
    let donor_model = req
        .donor_model
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(QUALITY_DONOR_MODEL_ID)
        .to_string();

    require_installed_model(&app, req.local_models_dir.as_deref(), &base_model)?;
    require_installed_model(&app, req.local_models_dir.as_deref(), &donor_model)?;
    require_diarization_model(&app, req.local_models_dir.as_deref())?;

    let language = req.language.trim().to_lowercase();
    if !matches!(language.as_str(), "ru" | "auto" | "") {
        return Err(
            "Качественный разбор рассчитан на русскую речь с англицизмами. Выберите русский язык или «Авто»."
                .to_string(),
        );
    }

    let profile = if req.use_voice_profile {
        match voiceprint::load_profile(&app) {
            Ok(profile) => profile,
            Err(error) => {
                logger::log_error("CALL_QUALITY", &error);
                None
            }
        }
    } else {
        None
    };
    let mut warnings = Vec::<String>::new();
    if req.use_voice_profile && profile.is_none() {
        warnings.push(
            "Голосовой профиль не записан или несовместим: пользователь не будет отмечен автоматически."
                .to_string(),
        );
    }

    let mut progress = ProgressState {
        request_id: req.request_id.clone(),
        event: FILE_QUALITY_PROGRESS_EVENT,
        total_units: 0,
        total_steps: 0,
        completed_steps: 0,
        completed_audio_seconds: 0.0,
        total_audio_seconds: 0.0,
    };
    progress.emit(&app, "preparing", 0, 0, "Готовим файл");
    job.check()?;

    progress.emit(&app, "diarizing", 0, 0, "Размечаем говорящих: файл");
    let (prepared, profile_warning) = prepare_track(
        &app,
        req.local_models_dir.as_deref(),
        merge::TrackKind::File,
        Path::new(&req.file_path),
        profile.is_some(),
    )
    .await?;
    if let Some(warning) = profile_warning {
        warnings.push(warning);
    }
    if prepared.units.is_empty() {
        return Err("В файле не найдено речи.".to_string());
    }

    progress.total_units = prepared.units.len();
    progress.total_steps = progress.total_units * 2;
    progress.total_audio_seconds = prepared
        .units
        .iter()
        .map(units::SpeechUnit::duration_seconds)
        .sum::<f64>();
    job.check()?;

    let voice_match = profile
        .as_ref()
        .and_then(|profile| voiceprint::best_cluster_match(profile, &prepared.cluster_speakers));
    let user_cluster = resolve_file_user_cluster(
        voice_match.as_ref(),
        profile.is_some(),
        req.identify_first_speaker_as_user,
        prepared.units.first().map(|unit| unit.speaker_id.as_str()),
    );
    let matched_score = voice_match.as_ref().map(|matched| matched.score);
    let used_profile_match = voice_match.is_some();

    let stt_config = QualitySttConfig {
        language: &req.language,
        local_models_dir: req.local_models_dir.as_deref(),
        base_model: &base_model,
        donor_model: &donor_model,
    };
    let (transcription, track_warnings) =
        transcribe_track(&app, &stt_config, &prepared, None, &job, &mut progress).await?;
    warnings.extend(track_warnings);

    progress.emit(
        &app,
        "assembling",
        progress.total_steps,
        progress.total_steps,
        "Собираем протокол файла",
    );
    job.check()?;
    let merged = merge::merge_tracks(&[merge::TrackSegments {
        kind: merge::TrackKind::File,
        segments: transcription.segments,
        user_cluster,
    }]);
    if merged.segments.is_empty() {
        return Err("Не удалось собрать текст файла.".to_string());
    }

    let voiceprint_result = QualityVoiceprintResult {
        enabled: req.use_voice_profile,
        matched: used_profile_match,
        score: matched_score,
        sample_count: profile
            .as_ref()
            .map_or(0, |profile| profile.file.samples.len()),
    };
    let track_result = QualityTrackResult {
        kind: merge::TrackKind::File.key().to_string(),
        duration_seconds: prepared.duration_seconds,
        speech_seconds: transcription.speech_seconds,
        units: transcription.units,
        replacements: transcription.replacements,
        detected_speech: transcription.speech_seconds > 0.0,
    };

    logger::log_info(
        "CALL_QUALITY",
        &format!(
            "event=file_complete request_id={} units={} replacements={} voiceprint_matched={} duration_ms={}",
            logger::safe_field(&req.request_id),
            progress.total_units,
            track_result.replacements,
            used_profile_match,
            started.elapsed().as_millis()
        ),
    );

    Ok(QualityCallResult {
        text: merged.text,
        speakers: merged.speakers,
        segments: merged.segments,
        tracks: vec![track_result],
        voiceprint: voiceprint_result,
        models: QualityModels {
            base: base_model,
            donor: donor_model,
        },
        warnings,
    })
}

fn parse_track_kind(value: &str) -> Result<merge::TrackKind, String> {
    match value.trim().to_lowercase().as_str() {
        "mic" => Ok(merge::TrackKind::Mic),
        "system" => Ok(merge::TrackKind::System),
        other => Err(format!("Неизвестная дорожка созвона: {other}")),
    }
}

fn track_label(kind: merge::TrackKind) -> &'static str {
    match kind {
        merge::TrackKind::Mic => "микрофон",
        merge::TrackKind::System => "системный звук",
        merge::TrackKind::File => "файл",
    }
}

fn require_installed_model(
    app: &AppHandle,
    local_models_dir: Option<&str>,
    requested: &str,
) -> Result<(), String> {
    let installed = local_stt::resolve_installed_model_for_runtime(
        app,
        local_stt::LocalRuntimeKind::Whisper,
        local_models_dir,
        requested,
    )?;
    if installed.as_deref() != Some(requested) {
        return Err(format!(
            "Для качественного разбора не установлена модель «{requested}». Установите её в настройках моделей."
        ));
    }
    Ok(())
}

fn require_diarization_model(
    app: &AppHandle,
    local_models_dir: Option<&str>,
) -> Result<(), String> {
    let installed = local_stt::resolve_installed_model_for_runtime(
        app,
        local_stt::LocalRuntimeKind::Diarization,
        local_models_dir,
        local_stt::LOCAL_DIARIZATION_MODEL_ID,
    )?;
    if installed.is_none() {
        return Err(
            "Для качественного разбора не установлена модель разделения говорящих. Установите её в настройках."
                .to_string(),
        );
    }
    Ok(())
}

async fn prepare_track(
    app: &AppHandle,
    local_models_dir: Option<&str>,
    kind: merge::TrackKind,
    path: &Path,
    with_embeddings: bool,
) -> Result<(PreparedTrack, Option<String>), String> {
    let prepared = media::prepare_media_file_for_diarization(app, path).await?;
    let guard = TempDirGuard(prepared.temp_dir.clone());
    let wav_path = prepared.path;
    let duration_seconds = units::wav_duration_seconds(&wav_path)?;
    let mut warning = None;
    let mut output = match diarization::diarize_wav(
        app,
        local_models_dir,
        &wav_path,
        with_embeddings,
    )
    .await
    {
        Ok(output) => output,
        Err(error) if is_no_speech_error(&error) => diarization::DiarizationOutput {
            turns: Vec::new(),
            speakers: Vec::new(),
        },
        Err(error) if with_embeddings => {
            logger::log_error(
                    "CALL_QUALITY",
                    &format!(
                        "Diarization with voiceprint failed for track={}; retrying without embeddings: {}",
                        kind.key(),
                        error
                    ),
                );
            match diarization::diarize_wav(app, local_models_dir, &wav_path, false).await {
                Ok(output) => {
                    warning = Some(
                            "Голосовой профиль недоступен для части созвона: говорящие размечены без него."
                                .to_string(),
                        );
                    output
                }
                Err(retry_error) if is_no_speech_error(&retry_error) => {
                    diarization::DiarizationOutput {
                        turns: Vec::new(),
                        speakers: Vec::new(),
                    }
                }
                Err(retry_error) => return Err(retry_error),
            }
        }
        Err(error) => return Err(error),
    };
    reconcile::consolidate(&mut output);
    let turns = output
        .turns
        .iter()
        .map(|turn| units::SpeechTurn {
            start: turn.start,
            end: turn.end,
            speaker_id: turn.speaker_id.clone(),
        })
        .collect::<Vec<_>>();
    let planned = units::plan_units(&turns, duration_seconds);
    logger::log_info(
        "CALL_QUALITY",
        &format!(
            "track={} duration_s={:.1} raw_turns={} speech_units={} embeddings={}",
            kind.key(),
            duration_seconds,
            output.turns.len(),
            planned.len(),
            output.speakers.len()
        ),
    );
    Ok((
        PreparedTrack {
            kind,
            _temp_dir: guard,
            wav_path,
            duration_seconds,
            cluster_speakers: output.speakers,
            units: planned,
        },
        warning,
    ))
}

async fn transcribe_track(
    app: &AppHandle,
    config: &QualitySttConfig<'_>,
    track: &PreparedTrack,
    system_path: Option<&Path>,
    job: &file_jobs::FileJobGuard,
    progress: &mut ProgressState,
) -> Result<(TrackTranscription, Vec<String>), String> {
    let mut samples = units::read_pcm16_mono_16k(&track.wav_path)?;
    if track.kind == merge::TrackKind::Mic && !track.units.is_empty() {
        if let Some(path) = system_path {
            let reference = units::read_pcm16_mono_16k(path)?;
            let mut changed = 0;
            let block = 10 * units::STT_SAMPLE_RATE as usize;
            for (mic, system) in samples.chunks_mut(block).zip(reference.chunks(block)) {
                job.check()?;
                changed += echo::clean(mic, system);
            }
            logger::log_info("CALL_QUALITY", &format!("echo_filtered_samples={changed}"));
        }
    }
    let base_request = stt_request(config.base_model, config.language, config.local_models_dir);
    let donor_request = stt_request(config.donor_model, config.language, config.local_models_dir);
    let mut warnings = Vec::<String>::new();

    // The runtime keeps one model hot at a time. Two passes by model avoid
    // reloading GigaAM and Parakeet for every speech turn.
    let mut base_texts = Vec::<String>::with_capacity(track.units.len());
    for (index, unit) in track.units.iter().enumerate() {
        job.check()?;
        let wav_bytes = units::slice_wav_bytes(&samples, unit.start, unit.end)?;
        let base_text = ai::transcribe_local_wav_text(app.clone(), &base_request, wav_bytes)
            .await
            .map_err(|error| {
                format!(
                    "GigaAM не смогла распознать фрагмент {:.1}–{:.1} с: {}",
                    unit.start, unit.end, error
                )
            })?;
        base_texts.push(base_text);
        progress.completed_steps += 1;
        progress.completed_audio_seconds += unit.duration_seconds();
        progress.emit(
            app,
            "transcribing",
            progress.completed_steps,
            progress.total_steps,
            &format!(
                "Распознаём {}: GigaAM, фрагмент {} из {}",
                track_label(track.kind),
                index + 1,
                track.units.len()
            ),
        );
    }

    let mut donor_texts = Vec::<String>::with_capacity(track.units.len());
    let mut donor_warned = false;
    for (index, unit) in track.units.iter().enumerate() {
        job.check()?;
        let wav_bytes = units::slice_wav_bytes(&samples, unit.start, unit.end)?;
        let donor_text =
            match ai::transcribe_local_wav_text(app.clone(), &donor_request, wav_bytes).await {
                Ok(text) => text,
                Err(error) => {
                    logger::log_error(
                        "CALL_QUALITY",
                        &format!(
                            "Parakeet failed for track={} unit={}: {}",
                            track.kind.key(),
                            index + 1,
                            error
                        ),
                    );
                    if !donor_warned {
                        warnings.push(
                            "Parakeet не смог обработать часть созвона: использован текст GigaAM."
                                .to_string(),
                        );
                        donor_warned = true;
                    }
                    String::new()
                }
            };
        donor_texts.push(donor_text);
        progress.completed_steps += 1;
        progress.emit(
            app,
            "transcribing",
            progress.completed_steps,
            progress.total_steps,
            &format!(
                "Проверяем термины {}: Parakeet, фрагмент {} из {}",
                track_label(track.kind),
                index + 1,
                track.units.len()
            ),
        );
    }

    let mut segments = Vec::<merge::RawSegment>::new();
    let mut replacements = 0usize;
    let mut speech_seconds = 0.0f64;
    let mut confirmed_hours = times::ConfirmedHours::default();
    for ((unit, base_text), donor_text) in track.units.iter().zip(base_texts).zip(donor_texts) {
        let (text, applied) = if base_text.trim().is_empty() {
            (donor_text, 0usize)
        } else if donor_text.trim().is_empty() {
            (base_text, 0usize)
        } else {
            let result = cascade::cascade_text(&base_text, &donor_text);
            (
                confirmed_hours.check(&unit.speaker_id, unit.start, &result.text, &donor_text),
                result.replacements.len(),
            )
        };
        let text = text.trim().to_string();
        replacements += applied;
        speech_seconds += unit.duration_seconds();
        if !text.is_empty() {
            segments.push(merge::RawSegment {
                start: unit.start,
                end: unit.end,
                cluster_id: unit.speaker_id.clone(),
                text,
            });
        }
    }

    Ok((
        TrackTranscription {
            units: track.units.len(),
            speech_seconds,
            replacements,
            segments,
        },
        warnings,
    ))
}

fn stt_request(model: &str, language: &str, local_models_dir: Option<&str>) -> TranscribeRequest {
    TranscribeRequest {
        audio_base64: String::new(),
        language: language.to_string(),
        api_key: String::new(),
        whisper_api_key: None,
        style: "classic".to_string(),
        whisper_endpoint: Some(LOCAL_STT_ENDPOINT.to_string()),
        local_models_dir: local_models_dir.map(str::to_string),
        whisper_model: Some(model.to_string()),
        file_name: None,
        mime_type: None,
        mode: Some("transcribe_only".to_string()),
        streaming_enabled: Some(false),
        streaming_request_id: None,
        vocabulary_hints: None,
    }
}

fn distinct_clusters(units: &[units::SpeechUnit]) -> Vec<String> {
    let mut clusters = Vec::<String>::new();
    for unit in units {
        if !clusters.contains(&unit.speaker_id) {
            clusters.push(unit.speaker_id.clone());
        }
    }
    clusters
}

/// Returns the cluster with at least 80% of the microphone speech. This is only
/// used for the classic two-track call assumption, where over-splitting one
/// voice must not turn the user into a guest.
fn resolve_file_user_cluster(
    voice_match: Option<&voiceprint::VoiceprintMatch>,
    profile_present: bool,
    identify_first_speaker_as_user: bool,
    first_speaker: Option<&str>,
) -> Option<String> {
    if let Some(matched) = voice_match {
        return Some(matched.cluster_id.clone());
    }
    if !profile_present && identify_first_speaker_as_user {
        return first_speaker.map(str::to_string);
    }
    None
}

fn dominant_cluster(units: &[units::SpeechUnit]) -> Option<String> {
    let total = units
        .iter()
        .map(units::SpeechUnit::duration_seconds)
        .sum::<f64>();
    if total <= 0.0 {
        return None;
    }
    let mut by_cluster = Vec::<(String, f64)>::new();
    for unit in units {
        let duration = unit.duration_seconds();
        if let Some(entry) = by_cluster
            .iter_mut()
            .find(|(cluster, _)| *cluster == unit.speaker_id)
        {
            entry.1 += duration;
        } else {
            by_cluster.push((unit.speaker_id.clone(), duration));
        }
    }
    let (cluster, duration) = by_cluster.into_iter().max_by(|left, right| {
        left.1
            .partial_cmp(&right.1)
            .unwrap_or(std::cmp::Ordering::Equal)
    })?;
    (duration / total >= 0.8).then_some(cluster)
}

fn is_no_speech_error(message: &str) -> bool {
    let normalized = message.to_lowercase();
    normalized.contains("не нашла речевых сегментов")
        || normalized.contains("не нашёл речевых сегментов")
        || normalized.contains("не вернул сегменты говорящих")
        || normalized.contains("no speech")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit(start: f64, end: f64, cluster: &str) -> units::SpeechUnit {
        units::SpeechUnit {
            start,
            end,
            speaker_id: cluster.to_string(),
        }
    }

    #[test]
    fn distinct_clusters_preserve_first_appearance() {
        let clusters = distinct_clusters(&[
            unit(0.0, 1.0, "B"),
            unit(1.0, 2.0, "A"),
            unit(2.0, 3.0, "B"),
        ]);
        assert_eq!(clusters, vec!["B", "A"]);
    }

    #[test]
    fn no_speech_error_matches_sidecar_messages() {
        assert!(is_no_speech_error(
            "Разметка говорящих не нашла речевых сегментов."
        ));
        assert!(is_no_speech_error(
            "sherpa-onnx diarization не вернул сегменты говорящих."
        ));
        assert!(!is_no_speech_error("Модель ещё не скачана"));
    }

    #[test]
    fn dominant_microphone_cluster_requires_a_clear_majority() {
        assert_eq!(
            dominant_cluster(&[unit(0.0, 8.0, "A"), unit(8.0, 9.0, "B")]),
            Some("A".to_string())
        );
        assert_eq!(
            dominant_cluster(&[unit(0.0, 5.0, "A"), unit(5.0, 10.0, "B")]),
            None
        );
        assert_eq!(dominant_cluster(&[]), None);
    }

    #[test]
    fn file_user_cluster_prefers_profile_then_first_speaker() {
        let matched = voiceprint::VoiceprintMatch {
            cluster_id: "profile".to_string(),
            score: 0.8,
        };
        assert_eq!(
            resolve_file_user_cluster(Some(&matched), true, true, Some("first")),
            Some("profile".to_string())
        );
        assert_eq!(
            resolve_file_user_cluster(None, false, true, Some("first")),
            Some("first".to_string())
        );
        assert_eq!(
            resolve_file_user_cluster(None, false, false, Some("first")),
            None
        );
        assert_eq!(
            resolve_file_user_cluster(None, true, true, Some("first")),
            None
        );
        assert_eq!(resolve_file_user_cluster(None, false, true, None), None);
    }
}
