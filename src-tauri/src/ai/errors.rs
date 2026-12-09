pub(super) fn local_stt_runtime_rejected_message(status_code: u16, body: &str) -> String {
    let detail = body
        .chars()
        .take(200)
        .collect::<String>()
        .trim()
        .to_string();
    if detail.is_empty() {
        format!(
            "Локальный STT runtime отклонил запрос ({}). Это не ошибка API-ключа.",
            status_code
        )
    } else {
        format!(
            "Локальный STT runtime отклонил запрос ({}). Это не ошибка API-ключа: {}",
            status_code, detail
        )
    }
}

pub(super) fn local_stt_runtime_error_message(status_code: u16, body: &str) -> String {
    let detail = local_stt_error_detail(body);
    match detail {
        Some(detail) => format!("Локальный STT вернул ошибку ({}): {}", status_code, detail),
        None => format!("Локальный STT вернул ошибку ({}).", status_code),
    }
}

fn local_stt_error_detail(body: &str) -> Option<String> {
    let json_message = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|value| {
            value
                .get("error")
                .and_then(|error| error.get("message"))
                .and_then(|message| message.as_str())
                .map(str::to_string)
        });
    let detail = json_message
        .as_deref()
        .map(str::trim)
        .filter(|detail| !detail.is_empty())
        .unwrap_or_else(|| body.trim());
    (!detail.is_empty()).then(|| detail.chars().take(300).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_runtime_error_prefers_the_json_message() {
        assert_eq!(
            local_stt_runtime_error_message(
                400,
                r#"{"error":{"message":"Failed to read enough bytes."}}"#
            ),
            "Локальный STT вернул ошибку (400): Failed to read enough bytes."
        );
        assert_eq!(
            local_stt_runtime_error_message(500, "plain failure"),
            "Локальный STT вернул ошибку (500): plain failure"
        );
        assert_eq!(
            local_stt_runtime_error_message(500, "   "),
            "Локальный STT вернул ошибку (500)."
        );
    }
}
