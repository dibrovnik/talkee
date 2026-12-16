use crate::{legacy_migration, llm_runtime, logger};
use tauri::AppHandle;

const SIDECAR_PROCESS_NAMES: &[&str] = &[
    "talkee-ffmpeg",
    "talkee-stt",
    "talkee-diarize",
    "talkee-llm",
];

/// Current sidecar names plus the legacy names, so an orphaned sidecar left by
/// a pre-rename session is cleaned up too.
fn managed_sidecar_process_names() -> impl Iterator<Item = &'static str> {
    SIDECAR_PROCESS_NAMES
        .iter()
        .chain(legacy_migration::LEGACY_SIDECAR_NAMES.iter())
        .copied()
}

pub fn quit(app: &AppHandle) {
    logger::log_info("SHUTDOWN", "Graceful application exit requested");
    llm_runtime::stop_runtime();
    terminate_sidecar_processes();
    app.exit(0);
}

fn terminate_sidecar_processes() {
    let processes = match crate::processes::list_processes() {
        Ok(processes) => processes,
        Err(err) => {
            logger::log_error(
                "SHUTDOWN",
                &format!("Failed to inspect managed sidecar processes: {err}"),
            );
            return;
        }
    };
    let current_pid = std::process::id();

    for (pid, command) in processes {
        if pid == current_pid
            || !managed_sidecar_process_names().any(|process_name| command.contains(process_name))
        {
            continue;
        }

        if crate::processes::kill_process(pid) {
            logger::log_info(
                "SHUTDOWN",
                &format!("Stopped managed sidecar process: pid={pid}"),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shutdown_covers_every_bundled_sidecar() {
        assert_eq!(
            SIDECAR_PROCESS_NAMES,
            &[
                "talkee-ffmpeg",
                "talkee-stt",
                "talkee-diarize",
                "talkee-llm"
            ]
        );
    }

    #[test]
    fn shutdown_also_covers_legacy_sidecar_names() {
        let names: Vec<&str> = managed_sidecar_process_names().collect();
        for legacy in legacy_migration::LEGACY_SIDECAR_NAMES {
            assert!(names.contains(legacy), "missing legacy sidecar {legacy}");
        }
    }
}
