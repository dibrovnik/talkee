//! Windows system-audio capture via WASAPI loopback.
//!
//! The default render endpoint is opened in shared mode with
//! `AUDCLNT_STREAMFLAGS_LOOPBACK`, which taps everything played through that
//! device — the Windows counterpart of the macOS Core Audio process tap.
//! Unlike macOS there is no per-process exclusion, so Talkee's own playback
//! (live translation voice) is captured too; callers that require exclusion
//! get a warning log instead of a hard failure.

use super::{
    system_track_path, system_wav_spec, CallCaptureSession, SystemAudioLevel, SystemAudioWriter,
    MUTE_CAPTURED_SYSTEM_AUDIO, REQUIRE_SELF_AUDIO_EXCLUSION,
};
use crate::logger;
use std::io::BufWriter;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

type SharedWriter = Arc<Mutex<Option<SystemAudioWriter<BufWriter<std::fs::File>>>>>;

pub struct WindowsCallCaptureState {
    stop: Arc<AtomicBool>,
    handle: Option<std::thread::JoinHandle<()>>,
    writer: SharedWriter,
    scratch_path: Option<PathBuf>,
}

impl WindowsCallCaptureState {
    pub fn level(&self) -> Result<SystemAudioLevel, String> {
        let guard = self
            .writer
            .lock()
            .map_err(|_| "Не удалось прочитать уровень системного звука.".to_string())?;
        match guard.as_ref() {
            Some(writer) => Ok(SystemAudioLevel {
                max_dbfs: writer.max_dbfs(),
                frames_above_noise_floor: writer.frames_above_noise_floor(),
                output_frames_written: writer.output_frames_written(),
            }),
            None => Ok(SystemAudioLevel {
                max_dbfs: -120.0,
                frames_above_noise_floor: 0,
                output_frames_written: 0,
            }),
        }
    }

    pub fn stop_and_finalize(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
        let writer = self.writer.lock().ok().and_then(|mut guard| guard.take());
        if let Some(writer) = writer {
            logger::log_info(
                "CALL_CAPTURE",
                &format!(
                    "System audio capture level: max={:.1} dBFS, frames_above_noise_floor={}",
                    writer.max_dbfs(),
                    writer.frames_above_noise_floor()
                ),
            );
            if let Err(err) = writer.finalize() {
                logger::log_error(
                    "CALL_CAPTURE",
                    &format!("Failed to finalize system WAV: {}", err),
                );
            }
        }
        if let Some(path) = self.scratch_path.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

pub fn start_windows_system_audio_capture(
    session: &CallCaptureSession,
    save_audio: bool,
) -> Result<Option<WindowsCallCaptureState>, String> {
    if REQUIRE_SELF_AUDIO_EXCLUSION.load(Ordering::SeqCst) {
        logger::log_error(
            "CALL_CAPTURE",
            "WASAPI loopback cannot exclude Talkee playback; captured system audio may contain call-translation voice output",
        );
    }
    if MUTE_CAPTURED_SYSTEM_AUDIO.load(Ordering::SeqCst) {
        logger::log_error(
            "CALL_CAPTURE",
            "Muting captured system audio is not possible with WASAPI loopback; source playback stays audible",
        );
    }

    let path = system_track_path(session, save_audio)?;
    if !save_audio {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
    }

    let writer: SharedWriter = Arc::new(Mutex::new(None));
    let stop = Arc::new(AtomicBool::new(false));
    let (ready_tx, ready_rx) = mpsc::channel::<Result<String, String>>();
    let thread_writer = Arc::clone(&writer);
    let thread_stop = Arc::clone(&stop);
    let thread_session_id = session.id.clone();
    let thread_path = path.clone();
    let handle = std::thread::Builder::new()
        .name("talkee-wasapi-loopback".to_string())
        .spawn(move || {
            run_loopback(
                thread_writer,
                thread_stop,
                thread_path,
                thread_session_id,
                ready_tx,
            );
        })
        .map_err(|err| format!("Не удалось запустить захват системного звука: {}", err))?;

    match ready_rx.recv_timeout(Duration::from_secs(10)) {
        Ok(Ok(description)) => {
            logger::log_info(
                "CALL_CAPTURE",
                &format!(
                    "Started WASAPI loopback system audio capture: {}",
                    description
                ),
            );
            Ok(Some(WindowsCallCaptureState {
                stop,
                handle: Some(handle),
                writer,
                scratch_path: if save_audio { None } else { Some(path) },
            }))
        }
        Ok(Err(err)) => {
            let _ = handle.join();
            Err(err)
        }
        Err(_) => {
            stop.store(true, Ordering::SeqCst);
            let _ = handle.join();
            Err("Захват системного звука не запустился вовремя.".to_string())
        }
    }
}

// Converts interleaved endpoint samples to mono f32. Pure and unit tested.
fn samples_to_mono_f32(
    data: &[u8],
    channels: usize,
    is_float: bool,
    bits_per_sample: u16,
) -> Vec<f32> {
    if channels == 0 {
        return Vec::new();
    }
    if is_float && bits_per_sample == 32 {
        let frame_bytes = 4 * channels;
        data.chunks(frame_bytes)
            .filter(|frame| frame.len() == frame_bytes)
            .map(|frame| {
                let mut sum = 0.0f32;
                for channel in 0..channels {
                    let offset = channel * 4;
                    sum += f32::from_le_bytes([
                        frame[offset],
                        frame[offset + 1],
                        frame[offset + 2],
                        frame[offset + 3],
                    ]);
                }
                sum / channels as f32
            })
            .collect()
    } else if !is_float && bits_per_sample == 16 {
        let frame_bytes = 2 * channels;
        data.chunks(frame_bytes)
            .filter(|frame| frame.len() == frame_bytes)
            .map(|frame| {
                let mut sum = 0.0f32;
                for channel in 0..channels {
                    let offset = channel * 2;
                    sum += i16::from_le_bytes([frame[offset], frame[offset + 1]]) as f32 / 32_768.0;
                }
                sum / channels as f32
            })
            .collect()
    } else {
        Vec::new()
    }
}

fn run_loopback(
    writer: SharedWriter,
    stop: Arc<AtomicBool>,
    path: PathBuf,
    session_id: String,
    ready_tx: mpsc::Sender<Result<String, String>>,
) {
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};

    let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    // S_OK(0) and S_FALSE(1) both mean this thread owns the COM init.
    let com_owned = hr.0 == 0 || hr.0 == 1;
    if let Err(err) = run_loopback_inner(&writer, &stop, &path, &session_id, &ready_tx) {
        logger::log_error("CALL_CAPTURE", &err);
    }
    if com_owned {
        unsafe { CoUninitialize() };
    }
}

fn run_loopback_inner(
    writer: &SharedWriter,
    stop: &Arc<AtomicBool>,
    path: &PathBuf,
    session_id: &str,
    ready_tx: &mpsc::Sender<Result<String, String>>,
) -> Result<(), String> {
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator,
        MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_LOOPBACK,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_ALL};

    let enumerator: IMMDeviceEnumerator = unsafe {
        CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .map_err(|err| format!("Не удалось создать WASAPI enumerator: {}", err))?
    };
    let device = unsafe {
        enumerator
            .GetDefaultAudioEndpoint(eRender, eMultimedia)
            .map_err(|err| {
                format!(
                    "Не удалось получить устройство вывода по умолчанию: {}",
                    err
                )
            })?
    };
    let client: IAudioClient = unsafe {
        device
            .Activate::<IAudioClient>(CLSCTX_ALL, None)
            .map_err(|err| format!("Не удалось активировать WASAPI-клиент: {}", err))?
    };
    let mix_format = unsafe {
        client
            .GetMixFormat()
            .map_err(|err| format!("Не удалось получить формат устройства вывода: {}", err))?
    };
    let (channels, sample_rate, is_float, bits_per_sample) = unsafe {
        let fmt = &*mix_format;
        let channels = (fmt.nChannels.max(1)) as usize;
        let sample_rate = fmt.nSamplesPerSec.max(1);
        let tag = fmt.wFormatTag;
        let bits = fmt.wBitsPerSample;
        // WAVE_FORMAT_IEEE_FLOAT=3, WAVE_FORMAT_PCM=1, extensible=0xFFFE.
        let is_float = tag == 3 || (tag == 0xFFFE && bits == 32);
        (
            channels,
            sample_rate,
            is_float,
            bits.max(if is_float { 32 } else { 16 }),
        )
    };
    if !((is_float && bits_per_sample == 32) || (!is_float && bits_per_sample == 16)) {
        unsafe { CoTaskMemFree(Some(mix_format.cast())) };
        return Err(format!(
            "WASAPI loopback: неподдерживаемый формат {}Hz/{}ch/{}bit float={}",
            sample_rate, channels, bits_per_sample, is_float
        ));
    }
    let init_result = unsafe {
        client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_LOOPBACK,
            0,
            0,
            mix_format,
            None,
        )
    };
    unsafe { CoTaskMemFree(Some(mix_format.cast())) };
    init_result.map_err(|err| format!("Не удалось инициализировать WASAPI loopback: {}", err))?;

    let wav_writer = hound::WavWriter::create(path, system_wav_spec())
        .map_err(|err| format!("Не удалось открыть system.wav для записи: {}", err))?;
    {
        let mut guard = writer
            .lock()
            .map_err(|_| "Не удалось подготовить WASAPI writer.".to_string())?;
        *guard = Some(SystemAudioWriter::new(wav_writer, sample_rate));
    }

    let capture: IAudioCaptureClient = unsafe {
        client
            .GetService()
            .map_err(|err| format!("Не удалось получить WASAPI capture client: {}", err))?
    };
    unsafe {
        client
            .Start()
            .map_err(|err| format!("Не удалось запустить WASAPI loopback: {}", err))?
    };

    let description = format!(
        "session={}, source={}Hz/{}ch/{}bit float={}",
        session_id, sample_rate, channels, bits_per_sample, is_float
    );
    let _ = ready_tx.send(Ok(description));

    let mut silent_frames = 0u64;
    while !stop.load(Ordering::SeqCst) {
        let packet_frames = match unsafe { capture.GetNextPacketSize() } {
            Ok(frames) => frames,
            Err(err) => {
                logger::log_error(
                    "CALL_CAPTURE",
                    &format!("WASAPI GetNextPacketSize failed: {}", err),
                );
                std::thread::sleep(Duration::from_millis(10));
                continue;
            }
        };
        if packet_frames == 0 {
            std::thread::sleep(Duration::from_millis(5));
            continue;
        }
        let mut data_ptr: *mut u8 = std::ptr::null_mut();
        let mut frames_to_read: u32 = packet_frames;
        let mut flags: u32 = 0;
        let mut device_position: u64 = 0;
        let mut qpc_position: u64 = 0;
        if let Err(err) = unsafe {
            capture.GetBuffer(
                &mut data_ptr,
                &mut frames_to_read,
                &mut flags,
                Some(&mut device_position),
                Some(&mut qpc_position),
            )
        } {
            logger::log_error("CALL_CAPTURE", &format!("WASAPI GetBuffer failed: {}", err));
            std::thread::sleep(Duration::from_millis(10));
            continue;
        }
        let bytes_per_frame = channels * (bits_per_sample as usize / 8);
        let byte_len = frames_to_read as usize * bytes_per_frame;
        let samples: Vec<f32> = if flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0 {
            silent_frames = silent_frames.saturating_add(frames_to_read as u64);
            vec![0.0; frames_to_read as usize]
        } else if data_ptr.is_null() {
            Vec::new()
        } else {
            let slice = unsafe { std::slice::from_raw_parts(data_ptr, byte_len) };
            samples_to_mono_f32(slice, channels, is_float, bits_per_sample)
        };
        let _ = unsafe { capture.ReleaseBuffer(frames_to_read) };
        if samples.is_empty() {
            continue;
        }
        if let Ok(mut guard) = writer.lock() {
            if let Some(active_writer) = guard.as_mut() {
                for mono in samples {
                    active_writer.write_source_frame(mono);
                }
            }
        }
    }

    let _ = unsafe { client.Stop() };
    if silent_frames > 0 {
        logger::log_info(
            "CALL_CAPTURE",
            &format!("WASAPI loopback silent frames: {silent_frames}"),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_stereo_float_to_mono_average() {
        let mut data = Vec::new();
        for sample in [1.0f32, -1.0, 0.5, 0.25] {
            data.extend_from_slice(&sample.to_le_bytes());
        }
        let mono = samples_to_mono_f32(&data, 2, true, 32);
        assert_eq!(mono, vec![0.0, 0.375]);
    }

    #[test]
    fn converts_stereo_pcm16_to_mono_average() {
        let mut data = Vec::new();
        for sample in [32_767i16, -32_768i16, 16_384i16, 0i16] {
            data.extend_from_slice(&sample.to_le_bytes());
        }
        let mono = samples_to_mono_f32(&data, 2, false, 16);
        assert!((mono[0]).abs() < 0.001);
        assert!((mono[1] - 0.25).abs() < 0.001);
    }

    #[test]
    fn rejects_unknown_layouts() {
        assert!(samples_to_mono_f32(&[0u8; 8], 0, true, 32).is_empty());
        assert!(samples_to_mono_f32(&[0u8; 8], 2, true, 24).is_empty());
    }

    /// Manual/CI audio-device smoke test (`cargo test -- --ignored`): plays a
    /// sine tone through the default render endpoint and verifies WASAPI
    /// loopback captures it into the WAV track.
    #[test]
    #[ignore = "requires an active audio output device"]
    fn captures_system_playback_into_wav() {
        use super::start_windows_system_audio_capture;
        use crate::call_capture::{
            CallCaptureSession, CallCaptureStatus, CallCaptureTrack, CallCaptureTrackKind,
        };
        use std::time::Instant;

        let dir = std::env::temp_dir().join(format!("talkee-loopback-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("temp dir");

        let play_path = dir.join("tone.wav");
        {
            let spec = hound::WavSpec {
                channels: 1,
                sample_rate: 44_100,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            };
            let mut writer = hound::WavWriter::create(&play_path, spec).expect("tone wav");
            for index in 0..(44_100 * 2) {
                let sample = ((index as f32 / 44_100.0) * 440.0 * std::f32::consts::TAU).sin();
                writer
                    .write_sample((sample * 0.5 * i16::MAX as f32) as i16)
                    .expect("tone sample");
            }
            writer.finalize().expect("finalize tone");
        }

        let system_path = dir.join("system.wav");
        let session = CallCaptureSession {
            id: "loopback-test".to_string(),
            platform: "windows".to_string(),
            status: CallCaptureStatus::Recording,
            started_at: chrono::Utc::now().to_rfc3339(),
            ended_at: None,
            directory: dir.to_string_lossy().to_string(),
            tracks: vec![CallCaptureTrack {
                kind: CallCaptureTrackKind::System,
                label: "Созвон".to_string(),
                path: system_path.to_string_lossy().to_string(),
                channels: 1,
                sample_rate: 16_000,
            }],
            native_mic_active: false,
            live_transcription: None,
        };

        let state = start_windows_system_audio_capture(&session, true)
            .expect("start loopback")
            .expect("loopback state");

        let play_path_for_thread = play_path.clone();
        let player = std::thread::spawn(move || {
            use std::os::windows::ffi::OsStrExt;
            use windows::core::PCWSTR;
            use windows::Win32::Media::Audio::{PlaySoundW, SND_FILENAME, SND_NODEFAULT};
            let mut wide: Vec<u16> = play_path_for_thread.as_os_str().encode_wide().collect();
            wide.push(0);
            unsafe {
                let _ = PlaySoundW(PCWSTR(wide.as_ptr()), None, SND_FILENAME | SND_NODEFAULT);
            }
        });

        let started = Instant::now();
        let mut captured_frames = 0u64;
        while started.elapsed().as_secs_f32() < 1.5 {
            std::thread::sleep(std::time::Duration::from_millis(100));
            if let Ok(level) = state.level() {
                captured_frames = level.output_frames_written;
                if captured_frames > 0 && level.frames_above_noise_floor > 0 {
                    break;
                }
            }
        }

        let _ = player.join();
        state.stop_and_finalize();

        let level_after = hound::WavReader::open(&system_path).expect("system wav");
        let spec = level_after.spec();
        assert_eq!(spec.sample_rate, 16_000);
        assert_eq!(spec.channels, 1);
        let samples = level_after.into_samples::<i16>().count();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(
            captured_frames > 0 && samples > 1_000,
            "loopback captured no audio: frames={captured_frames}, wav_samples={samples}"
        );
    }
}
