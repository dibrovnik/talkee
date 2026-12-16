//! Dock presence: `showInDock` maps to the macOS activation policy.
//!
//! With the setting off, talkee runs as a menu-bar utility (`Accessory`): no
//! Dock icon and no ⌘Tab entry. While the settings window is open the app is
//! temporarily `Regular`, so the window can come to the front and be switched to.

use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(target_os = "macos")]
use tauri::ActivationPolicy;
use tauri::{AppHandle, Emitter, Manager};

use crate::{logger, settings_store, tray};

const DOCK_VISIBILITY_CHANGED_EVENT: &str = "dock-visibility-changed";
const SETTINGS_UPDATED_EVENT: &str = "settings-updated";

pub struct DockState {
    show_in_dock: AtomicBool,
}

pub fn show_in_dock(app: &AppHandle) -> bool {
    app.try_state::<DockState>()
        .map(|state| state.show_in_dock.load(Ordering::SeqCst))
        .unwrap_or(true)
}

fn settings_window_open(app: &AppHandle) -> bool {
    app.get_webview_window("settings")
        .and_then(|win| win.is_visible().ok())
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
fn apply_policy(app: &AppHandle, policy: ActivationPolicy) {
    if let Err(err) = app.set_activation_policy(policy) {
        logger::log_error("DOCK", &format!("Failed to set activation policy: {err}"));
    }
}

#[cfg(not(target_os = "macos"))]
fn apply_policy(app: &AppHandle, _policy: ()) {
    // No Dock/activation-policy concept on Windows; the tray and taskbar
    // buttons are always present. `showInDock` becomes a persisted no-op.
    let _ = app;
}

#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
fn apply_regular(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    apply_policy(app, ActivationPolicy::Regular);
    #[cfg(not(target_os = "macos"))]
    apply_policy(app, ());
}

#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
fn apply_accessory(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    apply_policy(app, ActivationPolicy::Accessory);
    #[cfg(not(target_os = "macos"))]
    apply_policy(app, ());
}

/// The app stays `Regular` while the settings window is open.
fn apply_current_policy(app: &AppHandle) {
    if show_in_dock(app) || settings_window_open(app) {
        apply_regular(app);
    } else {
        apply_accessory(app);
    }
}

/// Loads the preference at startup and applies it. `settings_will_open` keeps
/// the app `Regular` when the settings window is about to be shown.
pub fn init(app: &AppHandle, settings_will_open: bool) {
    let show = settings_store::read_show_in_dock(app).unwrap_or_else(|err| {
        logger::log_error(
            "DOCK",
            &format!("Failed to read Dock icon preference: {err}"),
        );
        true
    });
    app.manage(DockState {
        show_in_dock: AtomicBool::new(show),
    });
    if !show && !settings_will_open {
        apply_accessory(app);
    }
    logger::log_info("DOCK", &format!("Dock icon preference: show={show}"));
}

fn update_preference(app: &AppHandle, show: bool) {
    if let Some(state) = app.try_state::<DockState>() {
        state.show_in_dock.store(show, Ordering::SeqCst);
    }
    tray::set_dock_checked(app, show);
    apply_current_policy(app);
}

/// Called before the settings window is shown. The window needs `Regular`
/// so it can come to the front, even after a previous close left the app
/// as an accessory.
pub fn prepare_settings_window(app: &AppHandle) {
    apply_regular(app);
    #[cfg(target_os = "macos")]
    if let Err(err) = app.show() {
        logger::log_error("DOCK", &format!("Failed to show application: {err}"));
    }
}

/// The main window was hidden. Leave the Dock and the app switcher; the
/// menu-bar icon and overlay stay.
pub fn settings_window_closed(app: &AppHandle) {
    apply_accessory(app);
    // Accessory can order windows out. The pill or island should stay on screen.
    if let Some(window) = app.get_webview_window("widget") {
        if let Err(err) = window.show() {
            logger::log_error("DOCK", &format!("Failed to keep the widget visible: {err}"));
        }
    }
}

/// Tray toggle: the frontend is not involved, so the preference is persisted
/// here and open windows are told to refresh.
pub fn toggle_from_tray(app: &AppHandle) {
    let show = !show_in_dock(app);
    update_preference(app, show);
    if let Err(err) = settings_store::write_show_in_dock(app, show) {
        logger::log_error(
            "DOCK",
            &format!("Failed to save Dock icon preference: {err}"),
        );
    }
    let _ = app.emit(DOCK_VISIBILITY_CHANGED_EVENT, show);
    let _ = app.emit(SETTINGS_UPDATED_EVENT, ());
    logger::log_info("DOCK", &format!("Dock icon toggled from tray: show={show}"));
}

/// Applies a `showInDock` change made in the settings UI (already persisted by
/// the frontend).
#[tauri::command]
pub fn set_dock_visibility(app: AppHandle, show: bool) -> Result<(), String> {
    update_preference(&app, show);
    logger::log_info(
        "DOCK",
        &format!("Dock icon preference changed: show={show}"),
    );
    Ok(())
}
