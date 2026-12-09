// In-app toast messages.
export const toasts = {
  "toast.saved": { ru: "Сохранено", en: "Saved" },
  "toast.undo": { ru: "Отменить", en: "Undo" },
  "toast.notifications": { ru: "Уведомления", en: "Notifications" },
  "toast.close": { ru: "Закрыть уведомление", en: "Close notification" },

  // Settings saves, one short title per user action.
  "toast.settings.theme": { ru: "Тема сохранена", en: "Theme saved" },
  "toast.settings.language": { ru: "Язык сохранён", en: "Language saved" },
  "toast.settings.recognitionLanguage": {
    ru: "Язык распознавания сохранён",
    en: "Recognition language saved",
  },
  "toast.settings.microphone": { ru: "Микрофон сохранён", en: "Microphone saved" },
  "toast.settings.diarization": {
    ru: "Разделение голосов сохранено",
    en: "Speaker diarization saved",
  },
  "toast.settings.hotkeyMode": { ru: "Режим хоткея сохранён", en: "Hotkey mode saved" },
  "toast.settings.hotkey": { ru: "Горячая клавиша сохранена", en: "Hotkey saved" },
  "toast.settings.presentation": { ru: "Вид виджета сохранён", en: "Widget presentation saved" },
  "toast.settings.textDisplay": { ru: "Отображение текста сохранено", en: "Text display saved" },
  "toast.settings.widgetScale": { ru: "Масштаб виджета сохранён", en: "Widget size saved" },
  "toast.settings.autostartOn": { ru: "Автозапуск включён", en: "Launch at login on" },
  "toast.settings.autostartOff": { ru: "Автозапуск выключен", en: "Launch at login off" },
  "toast.settings.autostartFailed": {
    ru: "Не удалось изменить автозапуск",
    en: "Could not change launch at login",
  },
  "toast.settings.dockOn": { ru: "Иконка в Dock включена", en: "Dock icon shown" },
  "toast.settings.dockOff": { ru: "Иконка в Dock выключена", en: "Dock icon hidden" },
  "toast.settings.dockFailed": {
    ru: "Не удалось изменить иконку в Dock",
    en: "Could not change the Dock icon",
  },
  "toast.settings.realtimeOn": { ru: "Живая расшифровка включена", en: "Live transcription on" },
  "toast.settings.realtimeOff": { ru: "Живая расшифровка выключена", en: "Live transcription off" },
  "toast.settings.saveAudioOn": { ru: "Запись аудио включена", en: "Audio recording on" },
  "toast.settings.saveAudioOff": { ru: "Запись аудио выключена", en: "Audio recording off" },
  "toast.settings.openAppData": { ru: "Папка с данными открыта", en: "Data folder opened" },
  "toast.settings.openAppDataFailed": {
    ru: "Не удалось открыть папку",
    en: "Could not open the folder",
  },
  "toast.settings.supportOpened": { ru: "Почтовый клиент открыт", en: "Mail app opened" },
  "toast.settings.supportCopied": { ru: "Адрес скопирован", en: "Address copied" },
  "toast.settings.supportFailed": { ru: "Не удалось открыть почту", en: "Could not open mail" },
  "toast.settings.saveFailed": {
    ru: "Не удалось сохранить настройки",
    en: "Could not save settings",
  },
  "toast.settings.loadFailed": {
    ru: "Не удалось загрузить настройки",
    en: "Could not load settings",
  },

  // Permissions onboarding.
  "toast.permission.micGranted": {
    ru: "Доступ к микрофону выдан",
    en: "Microphone access granted",
  },
  "toast.permission.micDenied": { ru: "Нет доступа к микрофону", en: "Microphone access needed" },
  "toast.permission.systemAudioGranted": {
    ru: "Доступ к системному звуку выдан",
    en: "System audio access granted",
  },
  "toast.permission.systemAudioDenied": {
    ru: "Нет доступа к системному звуку",
    en: "System audio access needed",
  },
  "toast.permission.accessibilityGranted": {
    ru: "Доступ к управлению компьютером выдан",
    en: "Accessibility access granted",
  },
  "toast.permission.accessibilityFailed": {
    ru: "Не удалось открыть настройки доступа",
    en: "Could not open access settings",
  },
  "toast.permission.restartFailed": {
    ru: "Не удалось перезапустить Talkee",
    en: "Could not restart Talkee",
  },
  "toast.permission.missing": { ru: "Не хватает разрешений", en: "Permissions missing" },
} as const;
