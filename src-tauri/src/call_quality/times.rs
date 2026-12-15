//! Guard against invented minutes in a repeated, previously corroborated hour.
use std::collections::HashMap;

const HOURS: [&str; 24] = [
    "ноль",
    "час",
    "два",
    "три",
    "четыре",
    "пять",
    "шесть",
    "семь",
    "восемь",
    "девять",
    "десять",
    "одиннадцать",
    "двенадцать",
    "тринадцать",
    "четырнадцать",
    "пятнадцать",
    "шестнадцать",
    "семнадцать",
    "восемнадцать",
    "девятнадцать",
    "двадцать",
    "двадцать один",
    "двадцать два",
    "двадцать три",
];

#[derive(Default)]
pub(super) struct ConfirmedHours(HashMap<(String, usize), f64>);

impl ConfirmedHours {
    pub(super) fn check(&mut self, speaker: &str, start: f64, base: &str, donor: &str) -> String {
        let Some((prefix, tail)) = base.split_once(':') else {
            return base.into();
        };
        let Some(hour) = prefix
            .split_whitespace()
            .next_back()
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|h| *h < 24)
        else {
            return base.into();
        };
        let Some(minutes) = tail
            .get(..2)
            .and_then(|v| v.parse::<u8>().ok())
            .filter(|v| *v < 60)
        else {
            return base.into();
        };
        let key = (speaker.to_string(), hour);
        let spoken = format!("в {}", HOURS[hour]);
        let donor = donor.to_lowercase();
        if minutes == 0 && donor.contains(&format!("{spoken} ноль-ноль")) {
            self.0.insert(key, start);
        } else if minutes != 0 {
            let recent = self
                .0
                .remove(&key)
                .is_some_and(|earlier| (0.0..=600.0).contains(&(start - earlier)));
            let ending = donor.trim_end_matches(['.', '!', '?', ' ']);
            if recent
                && ending.split_whitespace().count() >= 3
                && ending.ends_with(&format!(" {spoken}"))
                && prefix.to_lowercase().ends_with(&format!("в {hour}"))
                && tail[2..].trim_matches(['.', '!', '?', ' ']).is_empty()
            {
                return format!("{prefix}:00{}", &tail[2..]);
            }
        }
        base.into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn requires_both_prior_confirmation_and_a_matching_spoken_hour() {
        let mut times = ConfirmedHours::default();
        let base = "Тогда семнадцатого числа в 10:30.";
        let donor = "Тогда семнадцатого числа в десять.";
        assert_eq!(times.check("a", 0., base, donor), base);
        times.check(
            "a",
            299.,
            "В 10:00, если удобно.",
            "В десять ноль-ноль, если удобно.",
        );
        assert_eq!(times.check("b", 400., base, donor), base);
        assert_eq!(
            times.check("a", 458., base, donor),
            "Тогда семнадцатого числа в 10:00."
        );
        times.check("a", 500., "В 10:00.", "В десять ноль-ноль.");
        assert_eq!(
            times.check("a", 510., base, "Тогда в десять тридцать."),
            base
        );
    }
}
