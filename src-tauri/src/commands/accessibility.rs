#[cfg(target_os = "macos")]
const APP_BUNDLE_ID: &str = "com.talkee.app";

#[cfg(target_os = "macos")]
#[link(name = "AVFoundation", kind = "framework")]
unsafe extern "C" {
    static AVMediaTypeAudio: *const objc2::runtime::AnyObject;
}

#[cfg(any(target_os = "macos", test))]
fn microphone_permission_status(status: isize) -> &'static str {
    match status {
        3 => "granted",
        1 | 2 => "denied",
        _ => "unknown",
    }
}

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> u8;
    fn AXIsProcessTrustedWithOptions(options: *const std::ffi::c_void) -> u8;
    static kAXTrustedCheckOptionPrompt: *const std::ffi::c_void;
}

#[cfg(target_os = "macos")]
#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    static kCFBooleanTrue: *const std::ffi::c_void;
    static kCFTypeDictionaryKeyCallBacks: std::ffi::c_void;
    static kCFTypeDictionaryValueCallBacks: std::ffi::c_void;
    fn CFDictionaryCreate(
        allocator: *const std::ffi::c_void,
        keys: *const *const std::ffi::c_void,
        values: *const *const std::ffi::c_void,
        num_values: isize,
        key_callbacks: *const std::ffi::c_void,
        value_callbacks: *const std::ffi::c_void,
    ) -> *const std::ffi::c_void;
    fn CFRelease(cf: *const std::ffi::c_void);
}

/// Calls AXIsProcessTrustedWithOptions with prompt=true.
/// This makes macOS auto-add the current binary to the Accessibility list
/// and show the native prompt dialog — works even for raw dev binaries
/// that aren't .app bundles. Windows has no equivalent consent gate, so
/// this is a no-op there.
#[tauri::command]
pub async fn open_accessibility_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    unsafe {
        let keys = [kAXTrustedCheckOptionPrompt];
        let values = [kCFBooleanTrue];
        let options = CFDictionaryCreate(
            std::ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            1,
            &kCFTypeDictionaryKeyCallBacks as *const _,
            &kCFTypeDictionaryValueCallBacks as *const _,
        );
        AXIsProcessTrustedWithOptions(options);
        CFRelease(options);
    }
    Ok(())
}

#[tauri::command]
pub async fn reset_accessibility_permission() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // In dev mode, there is no .app bundle so tccutil cannot find
        // the bundle identifier. Just skip the reset — it is only
        // useful for production builds where the user re-requests
        // permission after denial.
        if cfg!(dev) {
            return Ok(());
        }

        let status = std::process::Command::new("tccutil")
            .arg("reset")
            .arg("Accessibility")
            .arg(APP_BUNDLE_ID)
            .status()
            .map_err(|e| format!("Failed to reset accessibility permission: {}", e))?;

        if !status.success() {
            return Err(format!(
                "tccutil reset Accessibility {} failed with status {}",
                APP_BUNDLE_ID, status
            ));
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn check_accessibility_permission() -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let trusted = unsafe { AXIsProcessTrustedWithOptions(std::ptr::null()) != 0 };
        if trusted {
            return Ok(true);
        }
        return Ok(unsafe { AXIsProcessTrusted() != 0 });
    }
    #[cfg(not(target_os = "macos"))]
    Ok(true)
}

#[tauri::command]
pub async fn check_microphone_permission() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        // AVAuthorizationStatus: notDetermined=0, restricted=1, denied=2,
        // authorized=3. This is a read-only TCC check and does not start an
        // audio session or trigger the native permission prompt.
        let status: isize = unsafe {
            objc2::msg_send![
                objc2::class!(AVCaptureDevice),
                authorizationStatusForMediaType: AVMediaTypeAudio
            ]
        };
        Ok(microphone_permission_status(status).to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        // Windows has no per-app TCC-style microphone prompt for WASAPI
        // capture outside the global Privacy toggle; presence of a default
        // input endpoint is the best available signal.
        use cpal::traits::{DeviceTrait, HostTrait};
        let host = cpal::default_host();
        let available = host.default_input_device().is_some_and(|device| {
            device.name().map(|_| ()).is_ok() || device.supported_input_configs().is_ok()
        });
        Ok(if available {
            "granted".to_string()
        } else {
            "unknown".to_string()
        })
    }
}

/// Reads System Settings > Accessibility > Display > Reduce transparency.
/// WKWebView does not reliably expose `prefers-reduced-transparency`, so the
/// frontend mirrors this value as a class on `<html>`. Windows WebView2
/// exposes the media query, so this stays false there.
#[tauri::command]
pub async fn check_reduce_transparency() -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let reduce: objc2::runtime::Bool = unsafe {
            let workspace: *mut objc2::runtime::AnyObject =
                objc2::msg_send![objc2::class!(NSWorkspace), sharedWorkspace];
            if workspace.is_null() {
                return Err("NSWorkspace is unavailable".to_string());
            }
            objc2::msg_send![workspace, accessibilityDisplayShouldReduceTransparency]
        };
        return Ok(reduce.as_bool());
    }
    #[cfg(not(target_os = "macos"))]
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::microphone_permission_status;

    #[test]
    fn maps_avfoundation_microphone_permission_statuses() {
        assert_eq!(microphone_permission_status(0), "unknown");
        assert_eq!(microphone_permission_status(1), "denied");
        assert_eq!(microphone_permission_status(2), "denied");
        assert_eq!(microphone_permission_status(3), "granted");
        assert_eq!(microphone_permission_status(99), "unknown");
    }
}
