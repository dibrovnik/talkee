//! Reconcile local speaker clusters before slicing audio for ASR.
use super::diarization::{cosine_similarity, DiarizationOutput, SpeakerEmbedding};
use super::{merge::TrackKind, PreparedTrack};
use std::collections::HashMap;

pub(super) fn consolidate(output: &mut DiarizationOutput) {
    // Match only against retained anchors, never transitively through a weak cluster.
    output
        .speakers
        .sort_by(|a, b| b.speech_seconds.total_cmp(&a.speech_seconds));
    let mut anchors = Vec::<SpeakerEmbedding>::new();
    let mut aliases = HashMap::new();
    for speaker in output.speakers.drain(..) {
        let best = anchors
            .iter()
            .map(|anchor| {
                (
                    anchor,
                    cosine_similarity(&anchor.embedding, &speaker.embedding),
                )
            })
            .max_by(|a, b| a.1.total_cmp(&b.1));
        if let Some((anchor, _)) = best.filter(|(_, score)| *score >= 0.75) {
            aliases.insert(speaker.id, anchor.id.clone());
        } else {
            anchors.push(speaker);
        }
    }
    output.speakers = anchors;
    for turn in &mut output.turns {
        if let Some(id) = aliases.get(&turn.speaker_id) {
            turn.speaker_id.clone_from(id);
        }
    }
    // A sub-threshold cluster fully contained in another turn would send
    // the same mono samples through both recognizers a second time.
    let mut spans = HashMap::new();
    for turn in &output.turns {
        *spans.entry(turn.speaker_id.clone()).or_insert(0.0) += turn.end - turn.start;
    }
    let mut longest_end = 0.0_f64;
    output.turns.sort_by(|a, b| {
        a.start
            .total_cmp(&b.start)
            .then_with(|| b.end.total_cmp(&a.end))
    });
    output.turns.retain(|t| {
        if spans[&t.speaker_id] < 1.5 && t.end <= longest_end {
            return false;
        }
        longest_end = longest_end.max(t.end);
        true
    });
}

pub(super) fn suppress_echo(tracks: &mut [PreparedTrack]) {
    let Some(system) = tracks.iter().find(|t| t.kind == TrackKind::System) else {
        return;
    };
    let Some(mic) = tracks.iter().find(|t| t.kind == TrackKind::Mic) else {
        return;
    };
    let mut echoes = vec![false; mic.units.len()];
    for voice in &mic.cluster_speakers {
        for remote in &system.cluster_speakers {
            let score = cosine_similarity(&voice.embedding, &remote.embedding);
            if score < 0.55 {
                continue;
            }
            let mut covered = 0.0;
            let mut total = 0.0;
            let mut candidates = Vec::new();
            for (index, local) in mic
                .units
                .iter()
                .enumerate()
                .filter(|(_, u)| u.speaker_id == voice.id)
            {
                let mut overlap = 0.0;
                total += local.duration_seconds();
                let first = system
                    .units
                    .partition_point(|u| u.start < local.start - super::units::MAX_UNIT_SECONDS);
                for other in system.units[first..]
                    .iter()
                    .take_while(|u| u.start < local.end)
                    .filter(|u| u.speaker_id == remote.id)
                {
                    overlap += (local.end.min(other.end) - local.start.max(other.start)).max(0.0);
                }
                covered += overlap;
                if overlap + 0.5 >= local.duration_seconds() * 0.8 && overlap > 0.0 {
                    candidates.push(index);
                }
            }
            if total > 0.0 && covered >= total * 0.85 {
                for index in candidates {
                    echoes[index] = true;
                }
            }
        }
    }
    if let Some(track) = tracks.iter_mut().find(|t| t.kind == TrackKind::Mic) {
        let mut flags = echoes.into_iter();
        track.units.retain(|_| !flags.next().unwrap_or(false));
        track
            .cluster_speakers
            .retain(|s| track.units.iter().any(|u| u.speaker_id == s.id));
    }
}
#[cfg(test)]
mod tests {
    use super::super::{diarization::SpeakerTurn, units::SpeechUnit, TempDirGuard};
    use super::*;

    fn voice(id: &str, x: f32, y: f32) -> SpeakerEmbedding {
        SpeakerEmbedding {
            id: id.into(),
            embedding: vec![x, y],
            speech_seconds: 10.0,
        }
    }

    #[test]
    fn joins_fragments_without_forcing_a_speaker_count() {
        let mut output = DiarizationOutput {
            speakers: vec![
                voice("a", 1., 0.),
                voice("b", 0.96, 0.28),
                voice("c", 0., 1.),
            ],
            turns: vec![SpeakerTurn {
                start: 1.,
                end: 4.,
                speaker_id: "b".into(),
            }],
        };
        consolidate(&mut output);
        assert_eq!(output.speakers.len(), 2);
        assert_eq!(output.turns[0].speaker_id, "a");
    }

    #[test]
    fn removes_echo_without_dropping_an_interruption_or_a_separate_turn() {
        let unit = |id: &str, start, end| SpeechUnit {
            speaker_id: id.into(),
            start,
            end,
        };
        let track = |kind, units| PreparedTrack {
            kind,
            units,
            cluster_speakers: vec![voice("a", 1., 0.), voice("b", 0., 1.)],
            duration_seconds: 15.,
            wav_path: Default::default(),
            _temp_dir: TempDirGuard(Default::default()),
        };
        let mut tracks = [
            track(
                TrackKind::Mic,
                vec![unit("a", 0., 10.), unit("b", 2., 4.), unit("a", 12., 13.)],
            ),
            track(TrackKind::System, vec![unit("a", 0., 10.)]),
        ];
        suppress_echo(&mut tracks);
        assert_eq!(
            tracks[0].units,
            vec![unit("b", 2., 4.), unit("a", 12., 13.)]
        );
    }
}
