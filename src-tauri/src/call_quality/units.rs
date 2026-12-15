//! Speech-unit planning for quality call transcription.
//!
//! Quality mode diarizes a track first, then sends each speaker turn to both
//! ASR models. Turning raw diarization output into practical units is a pure
//! problem: very short turns are noise, adjacent turns of the same speaker are
//! one utterance, and no unit may exceed the short-form ASR window.

use hound::{SampleFormat, WavReader, WavSpec, WavWriter};
use std::io::Cursor;
use std::path::Path;

/// GigaAM is trained on utterances up to about 25 seconds. 20 seconds leaves
/// room for a sentence that starts mid-window without approaching that limit.
pub const MAX_UNIT_SECONDS: f64 = 20.0;
/// Diarization frequently produces sub-second fragments at turn boundaries.
pub const MIN_UNIT_SECONDS: f64 = 0.35;
/// Two turns of the same speaker closer than this are one utterance.
pub const MERGE_GAP_SECONDS: f64 = 0.8;

pub const STT_SAMPLE_RATE: u32 = 16_000;

#[derive(Debug, Clone, PartialEq)]
pub struct SpeechTurn {
    pub start: f64,
    pub end: f64,
    pub speaker_id: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SpeechUnit {
    pub start: f64,
    pub end: f64,
    pub speaker_id: String,
}

impl SpeechUnit {
    pub fn duration_seconds(&self) -> f64 {
        (self.end - self.start).max(0.0)
    }
}

/// Cleans, sorts and merges raw diarization turns.
///
/// Invalid intervals are dropped, everything is clamped to the track, adjacent
/// same-speaker turns within [`MERGE_GAP_SECONDS`] are joined, and fragments
/// shorter than [`MIN_UNIT_SECONDS`] are discarded.
pub fn normalize_turns(raw: &[SpeechTurn], track_duration: f64) -> Vec<SpeechTurn> {
    let duration = track_duration.max(0.0);
    let mut turns = raw
        .iter()
        .filter_map(|turn| {
            let start = turn.start.max(0.0).min(duration);
            let end = turn.end.max(0.0).min(duration);
            if end <= start {
                return None;
            }
            Some(SpeechTurn {
                start,
                end,
                speaker_id: turn.speaker_id.trim().to_string(),
            })
        })
        .filter(|turn| !turn.speaker_id.is_empty())
        .collect::<Vec<_>>();

    turns.sort_by(|left, right| {
        left.start
            .partial_cmp(&right.start)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| {
                left.end
                    .partial_cmp(&right.end)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });

    let mut merged = Vec::<SpeechTurn>::with_capacity(turns.len());
    for turn in turns {
        if let Some(previous) = merged.last_mut() {
            let same_speaker = previous.speaker_id == turn.speaker_id;
            let close_enough = turn.start - previous.end <= MERGE_GAP_SECONDS;
            if same_speaker && close_enough {
                previous.end = previous.end.max(turn.end);
                continue;
            }
        }
        merged.push(turn);
    }

    merged
        .into_iter()
        .filter(|turn| turn.end - turn.start >= MIN_UNIT_SECONDS)
        .collect()
}

/// Splits normalized turns into ASR-sized units. A long continuous turn becomes
/// several consecutive units that still belong to the same speaker.
pub fn split_turns(turns: &[SpeechTurn], max_seconds: f64) -> Vec<SpeechUnit> {
    let limit = max_seconds.max(MIN_UNIT_SECONDS);
    let mut units = Vec::<SpeechUnit>::new();

    for turn in turns {
        let duration = turn.end - turn.start;
        if duration <= limit {
            units.push(SpeechUnit {
                start: turn.start,
                end: turn.end,
                speaker_id: turn.speaker_id.clone(),
            });
            continue;
        }

        let mut start = turn.start;
        while start < turn.end {
            let mut end = (start + limit).min(turn.end);
            // Share the last window instead of discarding a short trailing word.
            if turn.end > end && turn.end - end < MIN_UNIT_SECONDS {
                end = start + (turn.end - start) / 2.0;
            }
            if end - start >= MIN_UNIT_SECONDS {
                units.push(SpeechUnit {
                    start,
                    end,
                    speaker_id: turn.speaker_id.clone(),
                });
            }
            start = end;
        }
    }

    units
}

/// Full planning pipeline: normalize raw turns, then split for the ASR window.
pub fn plan_units(raw: &[SpeechTurn], track_duration: f64) -> Vec<SpeechUnit> {
    split_turns(&normalize_turns(raw, track_duration), MAX_UNIT_SECONDS)
}

/// Reads a PCM16 mono 16 kHz WAV and returns its samples.
pub fn read_pcm16_mono_16k(path: &Path) -> Result<Vec<i16>, String> {
    let mut reader = WavReader::open(path)
        .map_err(|error| format!("Не удалось открыть WAV дорожки: {error}"))?;
    let spec = reader.spec();
    validate_ready_spec(spec)?;
    reader
        .samples::<i16>()
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Не удалось прочитать WAV дорожки: {error}"))
}

/// Writes a mono 16 kHz PCM16 WAV slice to memory.
pub fn slice_wav_bytes(samples: &[i16], start: f64, end: f64) -> Result<Vec<u8>, String> {
    let start_index = seconds_to_sample(start, samples.len());
    let end_index = seconds_to_sample(end, samples.len()).max(start_index);
    let slice = &samples[start_index..end_index];

    let spec = WavSpec {
        channels: 1,
        sample_rate: STT_SAMPLE_RATE,
        bits_per_sample: 16,
        sample_format: SampleFormat::Int,
    };
    let mut buffer = Cursor::new(Vec::<u8>::new());
    {
        let mut writer = WavWriter::new(&mut buffer, spec)
            .map_err(|error| format!("Не удалось подготовить WAV фрагмента: {error}"))?;
        for sample in slice {
            writer
                .write_sample(*sample)
                .map_err(|error| format!("Не удалось записать WAV фрагмент: {error}"))?;
        }
        writer
            .finalize()
            .map_err(|error| format!("Не удалось завершить WAV фрагмент: {error}"))?;
    }

    Ok(buffer.into_inner())
}

fn validate_ready_spec(spec: WavSpec) -> Result<(), String> {
    if spec.channels != 1 {
        return Err("Для качественного разбора дорожка должна быть mono.".to_string());
    }
    if spec.sample_rate != STT_SAMPLE_RATE {
        return Err("Для качественного разбора дорожка должна быть 16 kHz.".to_string());
    }
    if spec.bits_per_sample != 16 || spec.sample_format != SampleFormat::Int {
        return Err("Для качественного разбора дорожка должна быть PCM 16-bit.".to_string());
    }
    Ok(())
}

fn seconds_to_sample(seconds: f64, total_samples: usize) -> usize {
    let index = (seconds.max(0.0) * f64::from(STT_SAMPLE_RATE)).round() as usize;
    index.min(total_samples)
}

/// WAV duration in seconds for a ready 16 kHz mono PCM16 file.
pub fn wav_duration_seconds(path: &Path) -> Result<f64, String> {
    let reader = WavReader::open(path)
        .map_err(|error| format!("Не удалось открыть WAV дорожки: {error}"))?;
    let spec = reader.spec();
    validate_ready_spec(spec)?;
    let samples = reader.len() as f64;
    Ok(samples / f64::from(spec.sample_rate).max(1.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(start: f64, end: f64, speaker: &str) -> SpeechTurn {
        SpeechTurn {
            start,
            end,
            speaker_id: speaker.to_string(),
        }
    }

    #[test]
    fn merges_adjacent_turns_of_the_same_speaker() {
        let turns = normalize_turns(
            &[
                turn(0.0, 1.0, "A"),
                turn(1.4, 2.2, "A"),
                turn(2.1, 3.0, "B"),
            ],
            10.0,
        );
        assert_eq!(turns, vec![turn(0.0, 2.2, "A"), turn(2.1, 3.0, "B")]);
    }

    #[test]
    fn keeps_a_real_pause_between_same_speaker_turns() {
        let turns = normalize_turns(&[turn(0.0, 1.0, "A"), turn(2.0, 3.0, "A")], 10.0);
        assert_eq!(turns.len(), 2);
    }

    #[test]
    fn drops_fragments_shorter_than_the_minimum() {
        let turns = normalize_turns(
            &[
                turn(0.0, 0.1, "A"),
                turn(1.0, 1.2, "B"),
                turn(2.0, 3.0, "C"),
            ],
            10.0,
        );
        assert_eq!(turns, vec![turn(2.0, 3.0, "C")]);
    }

    #[test]
    fn clamps_out_of_range_turns_and_ignores_empty_intervals() {
        let turns = normalize_turns(
            &[
                turn(-2.0, 1.0, "A"),
                turn(9.0, 12.0, "B"),
                turn(3.0, 3.0, "C"),
            ],
            10.0,
        );
        assert_eq!(turns, vec![turn(0.0, 1.0, "A"), turn(9.0, 10.0, "B")]);
    }

    #[test]
    fn preserves_short_tail() {
        let units = plan_units(&[turn(0.0, 20.15, "A")], 21.0);
        assert_eq!(units.len(), 2);
        assert_eq!(units[0].end, units[1].start);
        assert_eq!(units[1].end, 20.15);
    }

    #[test]
    fn splits_a_long_turn_into_bounded_units() {
        let units = split_turns(&[turn(0.0, 47.0, "A")], MAX_UNIT_SECONDS);
        assert_eq!(units.len(), 3);
        assert_eq!(
            units[0],
            SpeechUnit {
                start: 0.0,
                end: 20.0,
                speaker_id: "A".into()
            }
        );
        assert_eq!(
            units[1],
            SpeechUnit {
                start: 20.0,
                end: 40.0,
                speaker_id: "A".into()
            }
        );
        assert_eq!(
            units[2],
            SpeechUnit {
                start: 40.0,
                end: 47.0,
                speaker_id: "A".into()
            }
        );
    }

    #[test]
    fn plan_units_merges_then_splits() {
        let units = plan_units(
            &[
                turn(0.0, 0.5, "A"),
                turn(0.7, 15.0, "A"),
                turn(15.2, 40.0, "A"),
                turn(40.5, 41.0, "B"),
            ],
            60.0,
        );
        assert_eq!(units.len(), 3);
        assert_eq!(units[0].speaker_id, "A");
        assert_eq!(units[2].speaker_id, "B");
        assert!(units
            .iter()
            .all(|unit| unit.duration_seconds() <= MAX_UNIT_SECONDS));
    }

    #[test]
    fn slices_cover_the_requested_seconds() {
        let samples = (0..16_000).map(|value| value as i16).collect::<Vec<_>>();
        let bytes = slice_wav_bytes(&samples, 0.25, 0.5).unwrap();
        let reader = WavReader::new(Cursor::new(bytes)).unwrap();
        assert_eq!(reader.spec().sample_rate, STT_SAMPLE_RATE);
        assert_eq!(reader.len(), 4_000);
    }

    #[test]
    fn slice_clamps_beyond_the_end() {
        let samples = vec![0i16; 16_000];
        let bytes = slice_wav_bytes(&samples, 0.9, 10.0).unwrap();
        let reader = WavReader::new(Cursor::new(bytes)).unwrap();
        assert_eq!(reader.len(), 1_600);
    }
}
