//! Cross-platform process listing/killing used to clean up stale managed
//! sidecars. Unix shells out to `ps`/`kill`; Windows uses CIM via PowerShell
//! (stock `ps`/`kill` do not exist) plus `taskkill`.

use std::process::Command;

/// Builds a helper command that never opens a console window on Windows.
fn hidden_command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// Returns `(pid, command line)` pairs for every visible process.
pub fn list_processes() -> Result<Vec<(u32, String)>, String> {
    #[cfg(windows)]
    {
        let output = hidden_command("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "$OutputEncoding = [System.Text.Encoding]::UTF8; \
                 [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; \
                 Get-CimInstance Win32_Process | ForEach-Object { \
                   if ($_.CommandLine) { \"{0}`t{1}\" -f $_.ProcessId, $_.CommandLine } \
                 }",
            ])
            .output()
            .map_err(|err| format!("Не удалось перечислить процессы: {}", err))?;
        let text = String::from_utf8_lossy(&output.stdout);
        let mut processes = Vec::new();
        for line in text.lines() {
            if let Some((pid_text, command)) = line.split_once('\t') {
                if let Ok(pid) = pid_text.trim().parse::<u32>() {
                    processes.push((pid, command.to_string()));
                }
            }
        }
        Ok(processes)
    }
    #[cfg(not(windows))]
    {
        let output = hidden_command("ps")
            .args(["-ax", "-o", "pid=,command="])
            .output()
            .map_err(|err| format!("Не удалось перечислить процессы: {}", err))?;
        let text = String::from_utf8_lossy(&output.stdout);
        let mut processes = Vec::new();
        for line in text.lines() {
            let trimmed = line.trim_start();
            if let Some((pid_text, command)) = trimmed.split_once(char::is_whitespace) {
                if let Ok(pid) = pid_text.parse::<u32>() {
                    processes.push((pid, command.trim().to_string()));
                }
            }
        }
        Ok(processes)
    }
}

/// Terminate a process by PID. Returns true when the kill command succeeded.
pub fn kill_process(pid: u32) -> bool {
    #[cfg(windows)]
    {
        hidden_command("taskkill")
            .args(["/PID", &pid.to_string(), "/F"])
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        hidden_command("kill")
            .arg(pid.to_string())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }
}

#[cfg(test)]
mod tests {
    use super::list_processes;

    #[test]
    fn lists_at_least_the_current_process() {
        let processes = list_processes().expect("process listing should work");
        let current = std::process::id();
        assert!(
            processes.iter().any(|(pid, _)| *pid == current),
            "current pid {current} not listed among {} processes",
            processes.len()
        );
    }
}
