//! Chronological assembly of mic and system tracks.
//!
//! Quality mode transcribes each speaker turn separately, so by the time
//! segments arrive they are already attributed to a diarization cluster. This
//! module assigns stable, global speaker labels and interleaves both tracks by
//! time instead of printing one block per track.

use serde::Serialize;

/// Two consecutive segments of the same speaker are one turn when separated by
/// no more than this. It matches the call-capture transcript formatter.
pub const MERGE_GAP_SECONDS: f64 = 1.2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrackKind {
    Mic,
    System,
    File,
}

impl TrackKind {
    pub fn key(self) -> &'static str {
        match self {
            TrackKind::Mic => "mic",
            TrackKind::System => "system",
            TrackKind::File => "file",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct RawSegment {
    pub start: f64,
    pub end: f64,
    pub cluster_id: String,
    pub text: String,
}

#[derive(Debug, Clone)]
pub struct TrackSegments {
    pub kind: TrackKind,
    pub segments: Vec<RawSegment>,
    /// Cluster that the voiceprint or the source rule identified as the user.
    pub user_cluster: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MergedSpeaker {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MergedSegment {
    pub start: f64,
    pub end: f64,
    pub speaker_id: String,
    pub speaker_label: String,
    pub text: String,
}

#[derive(Debug, Clone, Default)]
pub struct MergedTranscript {
    pub text: String,
    pub speakers: Vec<MergedSpeaker>,
    pub segments: Vec<MergedSegment>,
}

#[derive(Debug, Clone)]
struct FlattenedSegment {
    kind: TrackKind,
    cluster_id: String,
    start: f64,
    end: f64,
    text: String,
}

/// Interleaves all tracks, assigns «Вы» and global «Гость N» labels, and merges
/// adjacent same-speaker segments.
pub fn merge_tracks(tracks: &[TrackSegments]) -> MergedTranscript {
    let user_key = tracks.iter().find_map(|track| {
        track
            .user_cluster
            .as_ref()
            .map(|cluster| (track.kind.key(), cluster.clone()))
    });

    let mut flattened = tracks
        .iter()
        .flat_map(|track| {
            track.segments.iter().filter_map(|segment| {
                let text = segment.text.trim();
                if text.is_empty() || segment.end <= segment.start {
                    return None;
                }
                Some(FlattenedSegment {
                    kind: track.kind,
                    cluster_id: segment.cluster_id.clone(),
                    start: segment.start,
                    end: segment.end,
                    text: text.to_string(),
                })
            })
        })
        .collect::<Vec<_>>();

    flattened.sort_by(|left, right| {
        left.start
            .partial_cmp(&right.start)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| {
                left.end
                    .partial_cmp(&right.end)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });

    let mut guest_index = 0usize;
    let mut labels = std::collections::HashMap::<(&'static str, String), MergedSpeaker>::new();
    let mut speakers = Vec::<MergedSpeaker>::new();
    let mut segments = Vec::<MergedSegment>::new();

    for item in flattened {
        let key = (item.kind.key(), item.cluster_id.clone());
        let is_user = user_key
            .as_ref()
            .map(|(kind, cluster)| *kind == item.kind.key() && *cluster == item.cluster_id)
            .unwrap_or(false);

        let speaker = labels.entry(key).or_insert_with(|| {
            let speaker = if is_user {
                MergedSpeaker {
                    id: "call_user".to_string(),
                    label: "Вы".to_string(),
                }
            } else {
                guest_index += 1;
                MergedSpeaker {
                    id: format!("call_guest_{guest_index}"),
                    label: format!("Гость {guest_index}"),
                }
            };
            speakers.push(speaker.clone());
            speaker
        });

        if let Some(previous) = segments.last_mut() {
            let same_speaker = previous.speaker_id == speaker.id;
            let close_enough = item.start - previous.end <= MERGE_GAP_SECONDS;
            if same_speaker && close_enough {
                previous.end = previous.end.max(item.end);
                if !previous.text.ends_with(char::is_whitespace) {
                    previous.text.push(' ');
                }
                previous.text.push_str(&item.text);
                continue;
            }
        }

        segments.push(MergedSegment {
            start: item.start,
            end: item.end,
            speaker_id: speaker.id.clone(),
            speaker_label: speaker.label.clone(),
            text: item.text,
        });
    }

    // The user stays first; guests follow in first-appearance order.
    speakers.sort_by_key(|speaker| {
        if speaker.id == "call_user" {
            0
        } else {
            speaker
                .id
                .rsplit('_')
                .next()
                .and_then(|value| value.parse::<usize>().ok())
                .unwrap_or(usize::MAX)
        }
    });

    let text = segments
        .iter()
        .map(|segment| {
            format!(
                "[{}] {}: {}",
                format_timestamp(segment.start),
                segment.speaker_label,
                segment.text
            )
        })
        .collect::<Vec<_>>()
        .join("\n");

    MergedTranscript {
        text,
        speakers,
        segments,
    }
}

pub fn format_timestamp(seconds: f64) -> String {
    let total = seconds.max(0.0).round() as u64;
    let hours = total / 3600;
    let minutes = (total % 3600) / 60;
    let seconds = total % 60;
    format!("{hours:02}:{minutes:02}:{seconds:02}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn segment(start: f64, end: f64, cluster: &str, text: &str) -> RawSegment {
        RawSegment {
            start,
            end,
            cluster_id: cluster.to_string(),
            text: text.to_string(),
        }
    }

    #[test]
    fn interleaves_tracks_and_labels_the_user_first() {
        let merged = merge_tracks(&[
            TrackSegments {
                kind: TrackKind::Mic,
                segments: vec![
                    segment(0.0, 2.0, "MIC_A", "Привет"),
                    segment(8.0, 9.0, "MIC_A", "Да"),
                ],
                user_cluster: Some("MIC_A".to_string()),
            },
            TrackSegments {
                kind: TrackKind::System,
                segments: vec![segment(3.0, 6.0, "SYS_A", "Здравствуйте")],
                user_cluster: None,
            },
        ]);

        assert_eq!(merged.speakers.len(), 2);
        assert_eq!(merged.speakers[0].label, "Вы");
        assert_eq!(merged.speakers[1].label, "Гость 1");
        assert_eq!(merged.segments.len(), 3);
        assert_eq!(merged.segments[0].speaker_label, "Вы");
        assert_eq!(merged.segments[1].speaker_label, "Гость 1");
        assert_eq!(merged.segments[2].speaker_label, "Вы");
        assert!(merged.text.starts_with("[00:00:00] Вы: Привет"));
    }

    #[test]
    fn numbers_guests_globally_across_tracks() {
        let merged = merge_tracks(&[
            TrackSegments {
                kind: TrackKind::Mic,
                segments: vec![segment(1.0, 2.0, "MIC_B", "Первый гость микрофона")],
                user_cluster: None,
            },
            TrackSegments {
                kind: TrackKind::System,
                segments: vec![segment(3.0, 4.0, "SYS_A", "Первый гость системы")],
                user_cluster: None,
            },
        ]);

        let labels = merged
            .segments
            .iter()
            .map(|segment| segment.speaker_label.as_str())
            .collect::<Vec<_>>();
        assert_eq!(labels, vec!["Гость 1", "Гость 2"]);
        assert_eq!(merged.speakers.len(), 2);
    }

    #[test]
    fn one_cluster_on_each_track_still_gets_distinct_guest_labels() {
        let merged = merge_tracks(&[
            TrackSegments {
                kind: TrackKind::Mic,
                segments: vec![segment(0.0, 2.0, "SYS_A", "Я в микрофоне")],
                user_cluster: None,
            },
            TrackSegments {
                kind: TrackKind::System,
                segments: vec![segment(2.5, 4.0, "SYS_A", "Я в системе")],
                user_cluster: None,
            },
        ]);
        assert_eq!(merged.speakers.len(), 2);
        assert_eq!(merged.segments[0].speaker_label, "Гость 1");
        assert_eq!(merged.segments[1].speaker_label, "Гость 2");
    }

    #[test]
    fn merges_adjacent_segments_of_the_same_speaker() {
        let merged = merge_tracks(&[TrackSegments {
            kind: TrackKind::Mic,
            segments: vec![
                segment(0.0, 1.0, "A", "Первая часть"),
                segment(1.2, 2.0, "A", "вторая часть"),
            ],
            user_cluster: Some("A".to_string()),
        }]);
        assert_eq!(merged.segments.len(), 1);
        assert_eq!(merged.segments[0].text, "Первая часть вторая часть");
    }

    #[test]
    fn drops_empty_segments() {
        let merged = merge_tracks(&[TrackSegments {
            kind: TrackKind::System,
            segments: vec![
                segment(0.0, 1.0, "A", "   "),
                segment(1.0, 2.0, "A", "Текст"),
            ],
            user_cluster: None,
        }]);
        assert_eq!(merged.segments.len(), 1);
        assert_eq!(merged.text, "[00:00:01] Гость 1: Текст");
    }

    #[test]
    fn no_speech_is_an_empty_result() {
        let merged = merge_tracks(&[]);
        assert!(merged.segments.is_empty());
        assert!(merged.speakers.is_empty());
        assert!(merged.text.is_empty());
    }

    #[test]
    fn a_file_track_keeps_the_user_and_guest_labels() {
        let merged = merge_tracks(&[TrackSegments {
            kind: TrackKind::File,
            segments: vec![
                segment(0.0, 2.0, "A", "Лекция"),
                segment(2.5, 4.0, "B", "Вопрос"),
            ],
            user_cluster: Some("A".to_string()),
        }]);
        assert_eq!(merged.speakers[0].label, "Вы");
        assert_eq!(merged.speakers[1].label, "Гость 1");
        assert!(merged.text.starts_with("[00:00:00] Вы: Лекция"));
    }
}
