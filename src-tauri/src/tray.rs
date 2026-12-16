use crate::{
    app_menu,
    commands::{dock, settings_window, widget},
    logger, shutdown,
};
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::sync::Mutex;
use tauri::{
    image::Image,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{TrayIcon, TrayIconBuilder},
    App, AppHandle, Emitter, Manager, Wry,
};

const TRAY_ID: &str = "talkee-main-tray";

// Template images: macOS keeps only the alpha channel, so a single black glyph
// works on both light and dark menu bars. The @2x bitmap keeps the glyph crisp.
// Windows ignores the template flag and renders the bitmap as-is, so it gets
// the full-color app icon instead of an invisible-on-dark-taskbar glyph.
#[cfg(not(windows))]
const TRAY_ICON_PNG: &[u8] = include_bytes!("../icons/tray/tray@2x.png");
#[cfg(not(windows))]
const TRAY_ICON_RECORDING_PNG: &[u8] = include_bytes!("../icons/tray/tray-recording@2x.png");
#[cfg(windows)]
const TRAY_ICON_WINDOWS_PNG: &[u8] = include_bytes!("../icons/32x32.png");

#[cfg(windows)]
fn tray_icon_bytes(recording: bool) -> (&'static [u8], bool) {
    let _ = recording;
    (TRAY_ICON_WINDOWS_PNG, false)
}

#[cfg(not(windows))]
fn tray_icon_bytes(recording: bool) -> (&'static [u8], bool) {
    if recording {
        (TRAY_ICON_RECORDING_PNG, true)
    } else {
        (TRAY_ICON_PNG, true)
    }
}
const TRAY_OPEN_ID: &str = "talkee-tray-open";
const TRAY_CALL_ID: &str = "talkee-tray-call";
const TRAY_HISTORY_ID: &str = "talkee-tray-history";
const TRAY_FILE_ID: &str = "talkee-tray-file";
const TRAY_CHAT_ID: &str = "talkee-tray-chat";
const TRAY_MODELS_ID: &str = "talkee-tray-models";
const TRAY_TRANSLATOR_ID: &str = "talkee-tray-translator";
const TRAY_PROMPTS_ID: &str = "talkee-tray-prompts";
const TRAY_SETTINGS_ID: &str = "talkee-tray-settings";
const TRAY_DOCK_ID: &str = "talkee-tray-dock";
#[cfg(debug_assertions)]
const TRAY_ONBOARDING_ID: &str = "talkee-tray-onboarding";
const TRAY_QUIT_ID: &str = "talkee-tray-quit";

struct TrayState {
    _tray: TrayIcon,
    call_item: MenuItem<Wry>,
    call_action: Mutex<Option<CallAction>>,
    dock_item: CheckMenuItem<Wry>,
    cleanup_item: CheckMenuItem<Wry>,
    cleanup_styles: Submenu<Wry>,
    cleanup_presets: Mutex<Vec<CheckMenuItem<Wry>>>,
}

#[derive(Debug, PartialEq, Eq)]
enum TrayAction {
    Call,
    CleanupToggle,
    CleanupSelect(String),
    Open,
    History,
    FileTranscription,
    Chat,
    Models,
    Translator,
    Prompts,
    Settings,
    Dock,
    #[cfg(debug_assertions)]
    Onboarding,
    Quit,
}

fn tray_action(menu_id: &str) -> Option<TrayAction> {
    if let Some(id) = menu_id.strip_prefix("talkee-cleanup-preset:") {
        return Some(TrayAction::CleanupSelect(id.to_string()));
    }
    match menu_id {
        "talkee-cleanup-toggle" => Some(TrayAction::CleanupToggle),
        TRAY_CALL_ID => Some(TrayAction::Call),
        TRAY_OPEN_ID => Some(TrayAction::Open),
        TRAY_HISTORY_ID => Some(TrayAction::History),
        TRAY_FILE_ID => Some(TrayAction::FileTranscription),
        TRAY_CHAT_ID => Some(TrayAction::Chat),
        TRAY_MODELS_ID => Some(TrayAction::Models),
        TRAY_TRANSLATOR_ID => Some(TrayAction::Translator),
        TRAY_PROMPTS_ID => Some(TrayAction::Prompts),
        TRAY_SETTINGS_ID => Some(TrayAction::Settings),
        TRAY_DOCK_ID => Some(TrayAction::Dock),
        #[cfg(debug_assertions)]
        TRAY_ONBOARDING_ID => Some(TrayAction::Onboarding),
        TRAY_QUIT_ID => Some(TrayAction::Quit),
        _ => None,
    }
}

fn run_settings_action<F>(action_name: &'static str, action: F)
where
    F: Future<Output = Result<(), String>> + Send + 'static,
{
    tauri::async_runtime::spawn(async move {
        if let Err(err) = action.await {
            logger::log_error(
                "TRAY",
                &format!("Failed to run {action_name} from tray: {err}"),
            );
        }
    });
}

fn open_settings(app: &AppHandle) {
    run_settings_action("open settings", settings_window::open_settings(app.clone()));
}

fn open_talkee(app: &AppHandle) {
    if let Err(err) = widget::restore_widget_window(app, "tray-open", false) {
        logger::log_error(
            "TRAY",
            &format!("Failed to restore widget from tray: {err}"),
        );
    }
    open_settings(app);
}

fn open_settings_tab(app: &AppHandle, tab: &'static str) {
    run_settings_action(
        "open settings tab",
        settings_window::open_settings_tab(app.clone(), tab.to_owned(), None),
    );
}

pub fn setup(app: &App) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, TRAY_OPEN_ID, "Открыть Talkee…", true, None::<&str>)?;
    let call_item = MenuItem::with_id(
        app,
        TRAY_CALL_ID,
        "Начать запись созвона",
        false,
        None::<&str>,
    )?;
    let history_item = MenuItem::with_id(app, TRAY_HISTORY_ID, "История…", true, None::<&str>)?;
    let file_item = MenuItem::with_id(
        app,
        TRAY_FILE_ID,
        "Транскрибация файла…",
        true,
        None::<&str>,
    )?;
    let chat_item = MenuItem::with_id(app, TRAY_CHAT_ID, "Чат…", true, None::<&str>)?;
    let models_item = MenuItem::with_id(
        app,
        TRAY_MODELS_ID,
        "Диктовка и модели…",
        true,
        None::<&str>,
    )?;
    let prompts_item =
        MenuItem::with_id(app, TRAY_PROMPTS_ID, "Стиль и промпты…", true, None::<&str>)?;
    let translator_item =
        MenuItem::with_id(app, TRAY_TRANSLATOR_ID, "Переводчик…", true, None::<&str>)?;
    let settings_item = MenuItem::with_id(
        app,
        TRAY_SETTINGS_ID,
        "Настройки…",
        true,
        Some("CmdOrCtrl+,"),
    )?;
    let dock_item = CheckMenuItem::with_id(
        app,
        TRAY_DOCK_ID,
        "Показывать значок в Dock",
        true,
        dock::show_in_dock(app.handle()),
        None::<&str>,
    )?;
    #[cfg(debug_assertions)]
    let onboarding_item = MenuItem::with_id(
        app,
        TRAY_ONBOARDING_ID,
        "Онбординг (DEV)…",
        true,
        None::<&str>,
    )?;
    let about_item = PredefinedMenuItem::about(
        app,
        Some("О программе Talkee"),
        Some(app_menu::about_metadata(app)),
    )?;
    let quit_item = MenuItem::with_id(
        app,
        TRAY_QUIT_ID,
        "Завершить Talkee",
        true,
        Some("CmdOrCtrl+Q"),
    )?;
    let cleanup_item = CheckMenuItem::with_id(
        app,
        "talkee-cleanup-toggle",
        "ИИ-очистка текста",
        true,
        false,
        None::<&str>,
    )?;
    let cleanup_styles = Submenu::new(app, "Стиль очистки", true)?;
    let menu = Menu::with_items(
        app,
        &[
            &open_item,
            &PredefinedMenuItem::separator(app)?,
            &call_item,
            &history_item,
            &file_item,
            &chat_item,
            &PredefinedMenuItem::separator(app)?,
            &models_item,
            &prompts_item,
            &cleanup_item,
            &cleanup_styles,
            &translator_item,
            &PredefinedMenuItem::separator(app)?,
            &settings_item,
            &dock_item,
            #[cfg(debug_assertions)]
            &onboarding_item,
            &PredefinedMenuItem::separator(app)?,
            &about_item,
            &quit_item,
        ],
    )?;

    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Talkee")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match tray_action(event.id().as_ref()) {
            Some(TrayAction::CleanupToggle) => {
                let _ = app.emit_to(
                    "widget",
                    "tray-cleanup-action",
                    CleanupAction {
                        kind: "toggle",
                        id: None,
                    },
                );
            }
            Some(TrayAction::CleanupSelect(id)) => {
                let _ = app.emit_to(
                    "widget",
                    "tray-cleanup-action",
                    CleanupAction {
                        kind: "select",
                        id: Some(id),
                    },
                );
            }
            Some(TrayAction::Call) => {
                let state = app.state::<TrayState>();
                let action = state
                    .call_action
                    .lock()
                    .ok()
                    .and_then(|mut action| action.take());
                if let Some(action) = action {
                    let _ = state.call_item.set_enabled(false);
                    if let Err(error) = app.emit_to("widget", "tray-call-action", action) {
                        logger::log_error(
                            "TRAY",
                            &format!("Failed to dispatch call action: {error}"),
                        );
                        if let Ok(mut current) = state.call_action.lock() {
                            *current = Some(action);
                        }
                        let _ = state.call_item.set_enabled(true);
                    }
                }
            }
            Some(TrayAction::Open) => open_talkee(app),
            Some(TrayAction::History) => open_settings_tab(app, "main"),
            Some(TrayAction::FileTranscription) => open_settings_tab(app, "file"),
            Some(TrayAction::Chat) => open_settings_tab(app, "chat"),
            Some(TrayAction::Models) => open_settings_tab(app, "model"),
            Some(TrayAction::Translator) => open_settings_tab(app, "interpreter"),
            Some(TrayAction::Prompts) => open_settings_tab(app, "style"),
            Some(TrayAction::Settings) => open_settings_tab(app, "settings"),
            Some(TrayAction::Dock) => dock::toggle_from_tray(app),
            #[cfg(debug_assertions)]
            Some(TrayAction::Onboarding) => run_settings_action(
                "open onboarding",
                settings_window::open_dev_onboarding(app.clone()),
            ),
            Some(TrayAction::Quit) => shutdown::quit(app),
            None => {}
        });

    let (icon_bytes, as_template) = tray_icon_bytes(false);
    let icon = Image::from_bytes(icon_bytes)?;
    let tray = builder
        .icon(icon)
        .icon_as_template(as_template)
        .build(app)?;
    app.manage(TrayState {
        _tray: tray,
        call_item,
        call_action: Mutex::new(None),
        dock_item,
        cleanup_item,
        cleanup_styles,
        cleanup_presets: Mutex::new(Vec::new()),
    });
    logger::log_info("TRAY", "System tray initialized");
    Ok(())
}

/// Keeps the tray check mark in sync with the Dock icon preference.
pub fn set_dock_checked(app: &AppHandle, checked: bool) {
    if let Some(state) = app.try_state::<TrayState>() {
        if let Err(err) = state.dock_item.set_checked(checked) {
            logger::log_error("TRAY", &format!("Failed to update Dock menu item: {err}"));
        }
    }
}

/// Switches the menu-bar icon between the idle and recording variants.
///
/// Called from the frontend while dictation or call capture is running. The
/// icon is re-applied with `set_icon_with_as_template` so the template flag is
/// preserved without a second render pass (avoids a visible flicker).
#[tauri::command]
pub fn set_tray_recording(app: AppHandle, recording: bool) -> Result<(), String> {
    let tray = app
        .tray_by_id(TRAY_ID)
        .ok_or_else(|| "tray icon is not initialized".to_string())?;
    let (bytes, as_template) = tray_icon_bytes(recording);
    let icon = Image::from_bytes(bytes).map_err(|error| error.to_string())?;
    tray.set_icon_with_as_template(Some(icon), as_template)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn call_menu_disables_busy_states_and_consumes_action_once() {
        assert_eq!(
            call_menu_presentation(CallMenuPhase::Idle, true).1,
            Some(CallAction::Start)
        );
        assert_eq!(call_menu_presentation(CallMenuPhase::Idle, false).1, None);
        assert_eq!(
            call_menu_presentation(CallMenuPhase::Recording, false).1,
            Some(CallAction::Stop)
        );
        for phase in [
            CallMenuPhase::Starting,
            CallMenuPhase::Processing,
            CallMenuPhase::Success,
            CallMenuPhase::Error,
        ] {
            assert_eq!(call_menu_presentation(phase, true).1, None);
        }
        let action = Mutex::new(Some(CallAction::Start));
        assert_eq!(action.lock().unwrap().take(), Some(CallAction::Start));
        assert_eq!(action.lock().unwrap().take(), None);
    }

    #[test]
    fn maps_supported_tray_menu_actions() {
        assert_eq!(tray_action(TRAY_CALL_ID), Some(TrayAction::Call));
        assert_eq!(tray_action(TRAY_OPEN_ID), Some(TrayAction::Open));
        assert_eq!(tray_action(TRAY_HISTORY_ID), Some(TrayAction::History));
        assert_eq!(
            tray_action(TRAY_FILE_ID),
            Some(TrayAction::FileTranscription)
        );
        assert_eq!(tray_action(TRAY_CHAT_ID), Some(TrayAction::Chat));
        assert_eq!(tray_action(TRAY_MODELS_ID), Some(TrayAction::Models));
        assert_eq!(
            tray_action(TRAY_TRANSLATOR_ID),
            Some(TrayAction::Translator)
        );
        assert_eq!(tray_action(TRAY_PROMPTS_ID), Some(TrayAction::Prompts));
        assert_eq!(tray_action(TRAY_SETTINGS_ID), Some(TrayAction::Settings));
        assert_eq!(tray_action(TRAY_DOCK_ID), Some(TrayAction::Dock));
        #[cfg(debug_assertions)]
        assert_eq!(
            tray_action(TRAY_ONBOARDING_ID),
            Some(TrayAction::Onboarding)
        );
        assert_eq!(tray_action(TRAY_QUIT_ID), Some(TrayAction::Quit));
        assert_eq!(tray_action("unknown"), None);
    }
}

#[derive(Clone, Serialize)]
struct CleanupAction {
    kind: &'static str,
    id: Option<String>,
}
#[derive(Deserialize)]
pub struct CleanupPreset {
    id: String,
    name: String,
}
#[tauri::command]
pub fn update_cleanup_menu(
    app: AppHandle,
    enabled: bool,
    presets: Vec<CleanupPreset>,
    selected_id: String,
) -> Result<(), String> {
    let mut ids = std::collections::HashSet::new();
    if presets
        .iter()
        .any(|preset| preset.id.is_empty() || preset.name.is_empty() || !ids.insert(&preset.id))
    {
        return Err("Invalid cleanup presets".into());
    }
    let state = app.state::<TrayState>();
    let mut items = state
        .cleanup_presets
        .lock()
        .map_err(|err| err.to_string())?;
    for item in items.drain(..) {
        state
            .cleanup_styles
            .remove(&item)
            .map_err(|err| err.to_string())?;
    }
    for preset in presets {
        let item = CheckMenuItem::with_id(
            &app,
            format!("talkee-cleanup-preset:{}", preset.id),
            preset.name,
            true,
            preset.id == selected_id,
            None::<&str>,
        )
        .map_err(|err| err.to_string())?;
        state
            .cleanup_styles
            .append(&item)
            .map_err(|err| err.to_string())?;
        items.push(item);
    }
    state
        .cleanup_item
        .set_checked(enabled)
        .map_err(|err| err.to_string())
}

#[derive(Clone, Copy, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum CallAction {
    Start,
    Stop,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CallMenuPhase {
    Idle,
    Starting,
    Recording,
    Processing,
    Success,
    Error,
}

fn call_menu_presentation(
    phase: CallMenuPhase,
    available: bool,
) -> (&'static str, Option<CallAction>) {
    match phase {
        CallMenuPhase::Idle if available => ("Начать запись созвона", Some(CallAction::Start)),
        CallMenuPhase::Recording => ("Остановить запись созвона", Some(CallAction::Stop)),
        CallMenuPhase::Starting => ("Начинаем запись созвона…", None),
        CallMenuPhase::Processing => ("Завершаем созвон…", None),
        _ => ("Начать запись созвона", None),
    }
}

#[tauri::command]
pub fn update_call_menu(
    app: AppHandle,
    phase: CallMenuPhase,
    available: bool,
) -> Result<(), String> {
    let state = app.state::<TrayState>();
    let (label, action) = call_menu_presentation(phase, available);
    state
        .call_item
        .set_text(label)
        .map_err(|error| error.to_string())?;
    *state
        .call_action
        .lock()
        .map_err(|error| error.to_string())? = action;
    state
        .call_item
        .set_enabled(action.is_some())
        .map_err(|error| error.to_string())
}
