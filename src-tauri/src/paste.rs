use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::mpsc;

#[cfg(target_os = "macos")]
use objc2::runtime::{AnyObject, Bool};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::logger;

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> u8;
}

fn ensure_input_event_permission() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let trusted = unsafe { AXIsProcessTrusted() != 0 };
        if trusted {
            return Ok(());
        }
        return Err("Accessibility permission is required to paste text into other apps".into());
    }
    #[cfg(not(target_os = "macos"))]
    Ok(())
}

static LAST_EXTERNAL_APP: AtomicI32 = AtomicI32::new(0);

#[cfg(target_os = "macos")]
fn frontmost_app_pid() -> Option<i32> {
    unsafe {
        let workspace: *mut AnyObject =
            objc2::msg_send![objc2::class!(NSWorkspace), sharedWorkspace];
        if workspace.is_null() {
            return None;
        }
        let app: *mut AnyObject = objc2::msg_send![workspace, frontmostApplication];
        (!app.is_null()).then(|| objc2::msg_send![app, processIdentifier])
    }
}

#[cfg(target_os = "windows")]
fn frontmost_app_pid() -> Option<i32> {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_invalid() {
            return None;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        i32::try_from(pid).ok().filter(|pid| *pid > 0)
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn frontmost_app_pid() -> Option<i32> {
    None
}

#[cfg(target_os = "windows")]
thread_local! {
    static FOUND_HWND: std::cell::RefCell<Option<windows::Win32::Foundation::HWND>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(target_os = "windows")]
fn activate_pid(pid: i32) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowThreadProcessId, IsWindowVisible, SetForegroundWindow,
    };

    unsafe extern "system" fn enum_proc(
        hwnd: HWND,
        lparam: windows::Win32::Foundation::LPARAM,
    ) -> windows::core::BOOL {
        let target_pid = lparam.0 as u32;
        let mut pid: u32 = 0;
        unsafe {
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == target_pid && IsWindowVisible(hwnd).as_bool() {
                // Stop enumerating; the found HWND is smuggled back via the
                // thread-static slot below.
                FOUND_HWND.with(|slot| *slot.borrow_mut() = Some(hwnd));
                return windows::core::BOOL(0);
            }
        }
        windows::core::BOOL(1)
    }

    FOUND_HWND.with(|slot| *slot.borrow_mut() = None);
    let _ = unsafe {
        EnumWindows(
            Some(enum_proc),
            windows::Win32::Foundation::LPARAM(pid as isize),
        )
    };
    let hwnd = FOUND_HWND.with(|slot| *slot.borrow());
    match hwnd {
        Some(hwnd) => unsafe { SetForegroundWindow(hwnd).as_bool() },
        None => false,
    }
}

#[tauri::command]
pub fn remember_paste_target_window() -> Result<(), String> {
    if let Some(pid) =
        frontmost_app_pid().filter(|pid| *pid > 0 && *pid as u32 != std::process::id())
    {
        LAST_EXTERNAL_APP.store(pid, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
pub async fn paste_history_text(app: tauri::AppHandle, text: String) -> Result<(), String> {
    ensure_input_event_permission()?;
    let pid = LAST_EXTERNAL_APP.load(Ordering::Relaxed);
    if pid == 0 {
        return Err(
            "Откройте приложение, в которое нужно вставить текст, затем вернитесь в Talkee.".into(),
        );
    }

    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        #[cfg(target_os = "macos")]
        let activated = unsafe {
            let target: *mut AnyObject =
                objc2::msg_send![objc2::class!(NSRunningApplication), runningApplicationWithProcessIdentifier: pid];
            if target.is_null() {
                false
            } else {
                let activated: Bool = objc2::msg_send![target, activateWithOptions: 0usize];
                activated.as_bool()
            }
        };
        #[cfg(target_os = "windows")]
        let activated = activate_pid(pid);
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let activated = false;
        let _ = sender.send(activated);
    })
    .map_err(|error| error.to_string())?;
    if !receiver.await.unwrap_or(false) {
        return Err("Предыдущее приложение недоступно.".into());
    }
    for _ in 0..15 {
        if frontmost_app_pid() == Some(pid) {
            return paste_text_inner(app, text, Some(pid)).await;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    Err("Не удалось переключиться в предыдущее приложение.".into())
}

/// Simulate Cmd+V using CoreGraphics directly.
///
/// Unlike enigo (which sends separate Meta-press and V-click events that can
/// race), this creates key events with the Command flag baked into each event.
/// macOS always sees the V keystroke as "Cmd+V", eliminating the intermittent
/// bug where a bare "v" character is typed instead of paste.
#[cfg(target_os = "macos")]
fn simulate_macos_command_shortcut(keycode: u16) -> Result<(), String> {
    use std::ffi::c_void;

    type CGEventRef = *mut c_void;
    type CGEventSourceRef = *mut c_void;

    // kCGEventSourceStateCombinedSessionState
    const COMBINED_SESSION_STATE: i32 = 1;
    // kCGHIDEventTap
    const HID_EVENT_TAP: i32 = 0;
    // NX_COMMANDMASK
    const COMMAND_FLAG: u64 = 0x0010_0000;

    extern "C" {
        fn CGEventSourceCreate(state_id: i32) -> CGEventSourceRef;
        fn CGEventCreateKeyboardEvent(
            source: CGEventSourceRef,
            keycode: u16,
            key_down: bool,
        ) -> CGEventRef;
        fn CGEventSetFlags(event: CGEventRef, flags: u64);
        fn CGEventPost(tap: i32, event: CGEventRef);
        fn CFRelease(cf: *const c_void);
    }

    unsafe {
        let source = CGEventSourceCreate(COMBINED_SESSION_STATE);
        if source.is_null() {
            return Err("CGEventSourceCreate returned null".into());
        }

        let key_down = CGEventCreateKeyboardEvent(source, keycode, true);
        if key_down.is_null() {
            CFRelease(source as *const c_void);
            return Err("CGEventCreateKeyboardEvent (down) returned null".into());
        }
        CGEventSetFlags(key_down, COMMAND_FLAG);
        CGEventPost(HID_EVENT_TAP, key_down);

        std::thread::sleep(Duration::from_millis(20));

        let key_up = CGEventCreateKeyboardEvent(source, keycode, false);
        if key_up.is_null() {
            CFRelease(key_down as *const c_void);
            CFRelease(source as *const c_void);
            return Err("CGEventCreateKeyboardEvent (up) returned null".into());
        }
        CGEventSetFlags(key_up, COMMAND_FLAG);
        CGEventPost(HID_EVENT_TAP, key_up);

        CFRelease(key_up as *const c_void);
        CFRelease(key_down as *const c_void);
        CFRelease(source as *const c_void);
    }

    Ok(())
}

/// Simulate Cmd+V using CoreGraphics directly.
///
/// Unlike enigo (which sends separate Meta-press and V-click events that can
/// race), this creates key events with the Command flag baked into each event.
/// macOS always sees the V keystroke as "Cmd+V", eliminating the intermittent
/// bug where a bare "v" character is typed instead of paste.
#[cfg(target_os = "windows")]
fn simulate_windows_ctrl_shortcut(vk: u16) -> Result<(), String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY,
    };

    fn key_input(vk: u16, key_up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(vk),
                    wScan: 0,
                    dwFlags: if key_up {
                        KEYEVENTF_KEYUP
                    } else {
                        Default::default()
                    },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    // VK_CONTROL=0x11; the letter uses its plain virtual-key code.
    let inputs = [
        key_input(0x11, false),
        key_input(vk, false),
        key_input(vk, true),
        key_input(0x11, true),
    ];
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent == inputs.len() as u32 {
        Ok(())
    } else {
        Err(format!(
            "SendInput rejected the shortcut (sent {sent} of {} events)",
            inputs.len()
        ))
    }
}

fn simulate_cmd_v() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        simulate_macos_command_shortcut(0x09)
    }
    #[cfg(target_os = "windows")]
    {
        simulate_windows_ctrl_shortcut(0x56) // VK_V
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Err("Paste is not supported on this platform".to_string())
    }
}

fn simulate_cmd_c() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        simulate_macos_command_shortcut(0x08)
    }
    #[cfg(target_os = "windows")]
    {
        simulate_windows_ctrl_shortcut(0x43) // VK_C
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Err("Copy is not supported on this platform".to_string())
    }
}

fn paste_shortcut_label() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "Ctrl+V via SendInput"
    }
    #[cfg(not(target_os = "windows"))]
    {
        "Cmd+V via CGEvent"
    }
}

fn copy_shortcut_label() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "Ctrl+C via SendInput"
    }
    #[cfg(not(target_os = "windows"))]
    {
        "Cmd+C via CGEvent"
    }
}

fn clipboard_sentinel() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    format!("__TALKEE_SELECTION_SENTINEL_{}__", nanos)
}

fn selected_text_from_clipboard(copied_text: &str, sentinel: &str) -> Option<String> {
    if copied_text == sentinel || copied_text.trim().is_empty() {
        return None;
    }

    Some(copied_text.to_string())
}

fn wait_for_selected_text_from_clipboard<F>(
    mut read_text: F,
    sentinel: &str,
    timeout: Duration,
    interval: Duration,
) -> Result<String, String>
where
    F: FnMut() -> Result<String, String>,
{
    let started = std::time::Instant::now();
    let mut last_error: Option<String> = None;

    loop {
        match read_text() {
            Ok(copied_text) => {
                if let Some(selected_text) = selected_text_from_clipboard(&copied_text, sentinel) {
                    return Ok(selected_text);
                }
            }
            Err(err) => {
                last_error = Some(err);
            }
        }

        if started.elapsed() >= timeout {
            return Err(last_error.unwrap_or_else(|| "No selected text copied".to_string()));
        }

        std::thread::sleep(interval);
    }
}

/// Copy selected text by temporarily using the clipboard and simulating Cmd/Ctrl+C.
#[tauri::command]
pub async fn copy_selected_text(app: tauri::AppHandle) -> Result<String, String> {
    use tauri_plugin_clipboard_manager::ClipboardExt;

    ensure_input_event_permission()?;

    let previous_clipboard_text = app.clipboard().read_text().ok();
    let sentinel = clipboard_sentinel();
    let handle = app.clone();
    let (tx, rx) = mpsc::channel::<Result<String, String>>();

    app.run_on_main_thread(move || {
        let started = std::time::Instant::now();
        let result = (|| -> Result<String, String> {
            logger::log_info(
                "PASTE",
                "Preparing clipboard sentinel for selected text copy",
            );
            handle
                .clipboard()
                .write_text(sentinel.clone())
                .map_err(|e| format!("Clipboard sentinel write failed: {}", e))?;

            let copy_result = (|| -> Result<String, String> {
                std::thread::sleep(Duration::from_millis(90));

                logger::log_info("PASTE", &format!("Simulating {}", copy_shortcut_label()));
                simulate_cmd_c()?;

                wait_for_selected_text_from_clipboard(
                    || {
                        handle
                            .clipboard()
                            .read_text()
                            .map_err(|e| format!("Clipboard read after copy failed: {}", e))
                    },
                    &sentinel,
                    Duration::from_millis(1200),
                    Duration::from_millis(60),
                )
            })();

            let restore_result: Result<(), String> = match &previous_clipboard_text {
                Some(previous_text) => {
                    handle
                        .clipboard()
                        .write_text(previous_text.clone())
                        .map_err(|e| format!("Clipboard restore failed: {}", e))?;
                    Ok(())
                }
                None => {
                    handle
                        .clipboard()
                        .clear()
                        .map_err(|e| format!("Clipboard clear failed: {}", e))?;
                    Ok(())
                }
            };

            restore_result?;
            copy_result
        })();

        match &result {
            Ok(text) => logger::log_info(
                "PASTE",
                &format!(
                    "Selected text copy completed: chars={}, elapsed_ms={}",
                    text.chars().count(),
                    started.elapsed().as_millis()
                ),
            ),
            Err(err) => logger::log_error(
                "PASTE",
                &format!("{} (elapsed_ms={})", err, started.elapsed().as_millis()),
            ),
        }

        let _ = tx.send(result);
    })
    .map_err(|e| {
        format!(
            "Failed to schedule selected text copy on main thread: {}",
            e
        )
    })?;

    tokio::task::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("Failed waiting for selected text copy: {}", e))?
        .map_err(|e| format!("Failed receiving selected text copy result: {}", e))?
}

/// After Cmd+V the dictated text stays on the clipboard instead of restoring
/// whatever was there before the paste.
pub(crate) fn clipboard_text_after_paste<'a>(pasted: &'a str, _previous: Option<&str>) -> &'a str {
    pasted
}

/// Paste text by writing to clipboard and simulating Cmd+V
#[tauri::command]
pub async fn paste_text(app: tauri::AppHandle, text: String) -> Result<(), String> {
    paste_text_inner(app, text, None).await
}

async fn paste_text_inner(
    app: tauri::AppHandle,
    text: String,
    target_pid: Option<i32>,
) -> Result<(), String> {
    use tauri_plugin_clipboard_manager::ClipboardExt;

    ensure_input_event_permission()?;

    let char_count = text.chars().count();
    let previous_clipboard_text = app.clipboard().read_text().ok();

    logger::log_info(
        "PASTE",
        &format!("Scheduling paste on main thread, chars={}", char_count),
    );

    let handle = app.clone();
    let (tx, rx) = mpsc::channel::<Result<(), String>>();

    app.run_on_main_thread(move || {
        let result = (|| -> Result<(), String> {
            logger::log_info(
                "PASTE",
                &format!("Writing text to clipboard, chars={}", char_count),
            );
            handle
                .clipboard()
                .write_text(text.clone())
                .map_err(|e| format!("Clipboard write failed: {}", e))?;

            std::thread::sleep(Duration::from_millis(100));

            logger::log_info("PASTE", &format!("Simulating {}", paste_shortcut_label()));
            if target_pid.is_some() && frontmost_app_pid() != target_pid {
                return Err("Активное приложение сменилось до вставки.".into());
            }
            simulate_cmd_v()?;

            std::thread::sleep(Duration::from_millis(500));

            let kept = clipboard_text_after_paste(&text, previous_clipboard_text.as_deref());
            logger::log_info("PASTE", "Leaving dictated text on the clipboard");
            handle
                .clipboard()
                .write_text(kept)
                .map_err(|e| format!("Clipboard write failed: {}", e))?;

            Ok(())
        })();

        if let Err(err) = &result {
            logger::log_error("PASTE", err);
        } else {
            logger::log_info("PASTE", "Paste completed on main thread");
        }

        let _ = tx.send(result);
    })
    .map_err(|e| format!("Failed to schedule paste on main thread: {}", e))?;

    tokio::task::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("Failed waiting for paste completion: {}", e))?
        .map_err(|e| format!("Failed receiving paste result: {}", e))??;

    Ok(())
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{
        clipboard_text_after_paste, selected_text_from_clipboard,
        wait_for_selected_text_from_clipboard,
    };

    #[test]
    fn dictated_text_stays_on_the_clipboard() {
        assert_eq!(
            clipboard_text_after_paste("привет", Some("старое")),
            "привет"
        );
        assert_eq!(clipboard_text_after_paste("привет", None), "привет");
    }

    #[test]
    fn sentinel_means_no_selected_text() {
        assert_eq!(
            selected_text_from_clipboard("__sentinel__", "__sentinel__"),
            None
        );
    }

    #[test]
    fn blank_clipboard_means_no_selected_text() {
        assert_eq!(selected_text_from_clipboard(" \n\t", "__sentinel__"), None);
    }

    #[test]
    fn non_empty_clipboard_is_selected_text() {
        assert_eq!(
            selected_text_from_clipboard("hello", "__sentinel__"),
            Some("hello".to_string())
        );
    }

    #[test]
    fn waits_for_delayed_selected_text() {
        let mut attempts = 0;
        let selected_text = wait_for_selected_text_from_clipboard(
            || {
                attempts += 1;
                Ok(if attempts < 3 {
                    "__sentinel__".to_string()
                } else {
                    "delayed text".to_string()
                })
            },
            "__sentinel__",
            Duration::from_millis(50),
            Duration::from_millis(1),
        );

        assert_eq!(selected_text, Ok("delayed text".to_string()));
    }

    #[test]
    fn sentinel_timeout_means_no_selected_text() {
        let selected_text = wait_for_selected_text_from_clipboard(
            || Ok("__sentinel__".to_string()),
            "__sentinel__",
            Duration::ZERO,
            Duration::from_millis(1),
        );

        assert_eq!(selected_text, Err("No selected text copied".to_string()));
    }
}
