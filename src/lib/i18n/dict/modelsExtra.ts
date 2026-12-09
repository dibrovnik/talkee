// Model catalog additions and the redesigned model settings page.
export const modelsExtra = {
  "modelsExtra.ru.ready": { ru: "Хорошо работает с русским", en: "Strong Russian support" },

  // ── Page and sections ──
  "modelsExtra.page.title": { ru: "Модели", en: "Models" },
  "modelsExtra.page.desc": {
    ru: "Распознавание речи, обработка текста и перевод. Настройте каждый блок отдельно — режимы не зависят друг от друга.",
    en: "Speech recognition, text processing and translation. Configure each block separately — the modes are independent.",
  },
  "modelsExtra.section.recognition.title": { ru: "Распознавание речи", en: "Speech recognition" },
  "modelsExtra.section.recognition.desc": {
    ru: "Голос в текст: облачный API или локальная модель.",
    en: "Voice to text: a cloud API or a local model.",
  },
  "modelsExtra.section.text.title": { ru: "Обработка текста", en: "Text processing" },
  "modelsExtra.section.text.desc": {
    ru: "Чистка расшифровки и саммари: свой API или локальная модель.",
    en: "Cleanup and summaries: your own API or a local model.",
  },
  "modelsExtra.section.translation.title": { ru: "Перевод", en: "Translation" },
  "modelsExtra.section.translation.desc": {
    ru: "Realtime-перевод микрофона и системного звука, плюс локальные переводчики.",
    en: "Realtime microphone and system-audio translation, plus local translators.",
  },
  "modelsExtra.section.translation.expand": {
    ru: "Настроить перевод",
    en: "Configure translation",
  },
  "modelsExtra.section.translation.badgeOn": { ru: "Настроен", en: "Configured" },
  "modelsExtra.section.translation.badgeOff": { ru: "Не настроен", en: "Not configured" },

  // ── Mode switch ──
  "modelsExtra.mode.viewing": { ru: "Просмотр", en: "Viewing" },
  "modelsExtra.mode.viewingActive": {
    ru: "Активно: {model}. Просмотр другого режима.",
    en: "Active: {model}. Viewing another mode.",
  },
  "modelsExtra.mode.useApi": { ru: "Использовать API", en: "Use API" },
  "modelsExtra.mode.useLocal": { ru: "Использовать локально", en: "Use local" },
  "modelsExtra.mode.viewingHint": {
    ru: "Просмотр не меняет настройки. Нажмите «{action}», чтобы включить этот режим.",
    en: "Viewing does not change settings. Press “{action}” to enable this mode.",
  },
  "modelsExtra.mode.active": { ru: "Активно: {model}", en: "Active: {model}" },

  // ── API adapters ──
  "modelsExtra.api.title": { ru: "API-провайдеры", en: "API providers" },
  "modelsExtra.api.all": { ru: "Все провайдеры", en: "All providers" },
  "modelsExtra.api.allDesc": {
    ru: "Редкие и ранее настроенные адаптеры.",
    en: "Less common and previously configured adapters.",
  },
  "modelsExtra.api.recommended": { ru: "Рекомендуется", en: "Recommended" },
  "modelsExtra.api.ru": { ru: "RU", en: "RU" },
  "modelsExtra.api.streaming": { ru: "Стриминг", en: "Streaming" },
  "modelsExtra.api.status.selected": { ru: "Активен", en: "Active" },
  "modelsExtra.api.status.ready": { ru: "Готово", en: "Ready" },
  "modelsExtra.api.status.needKey": { ru: "Нужен ключ", en: "Key required" },
  "modelsExtra.api.status.needModel": { ru: "Нужна модель", en: "Model required" },
  "modelsExtra.api.status.testing": { ru: "Проверяем…", en: "Testing…" },
  "modelsExtra.api.status.error": { ru: "Ошибка", en: "Error" },
  "modelsExtra.api.status.saved": { ru: "Ключ сохранён", en: "Key saved" },
  "modelsExtra.api.status.notTested": { ru: "Не проверено", en: "Not tested" },
  "modelsExtra.api.action.test": { ru: "Проверить", en: "Test" },
  "modelsExtra.api.action.testing": { ru: "Проверяем…", en: "Testing…" },
  "modelsExtra.api.action.use": { ru: "Использовать", en: "Use" },
  "modelsExtra.api.realtimeOnly": {
    ru: "Провайдер подключается realtime-сессией. Оставьте «Транскрибацию в реальном времени» включённой в настройках, иначе диктовка пойдёт в обычный API-адрес.",
    en: "This provider uses a realtime session. Keep “Realtime transcription” enabled in settings, otherwise dictation falls back to the regular API endpoint.",
  },
  "modelsExtra.api.legacyHint": {
    ru: "Ранее настроенный адаптер. Ключ и модель сохранены.",
    en: "A previously configured adapter. The key and model are kept.",
  },
  "modelsExtra.api.modelHint": {
    ru: "Рекомендуем: {model}",
    en: "Recommended: {model}",
  },
  "modelsExtra.api.defaultHost": {
    ru: "По умолчанию: {endpoint}",
    en: "Default: {endpoint}",
  },
  "modelsExtra.api.testSaved": {
    ru: "{name}: соединение работает. Ключ и модель сохранены.",
    en: "{name}: connection works. The key and model were saved.",
  },
  "modelsExtra.api.testFailed": {
    ru: "{name}: проверка не прошла.",
    en: "{name}: the connection test failed.",
  },
  "modelsExtra.api.selectToast": {
    ru: "{name}: выбрано для распознавания.",
    en: "{name}: selected for recognition.",
  },
  "modelsExtra.api.allCount": {
    ru: "ещё {count}",
    en: "{count} more",
  },
  "modelsExtra.api.customModel": { ru: "Своя модель…", en: "Custom model…" },
  "modelsExtra.api.customModelPlaceholder": { ru: "ID модели", en: "Model ID" },

  "modelsExtra.adapter.openai.desc": {
    ru: "Батч и realtime. Сильная пунктуация и русский без дополнительной настройки.",
    en: "Batch and realtime. Strong punctuation and Russian with no extra tuning.",
  },
  "modelsExtra.adapter.groq.desc": {
    ru: "Whisper large на Groq: очень быстро и дёшево, русский из коробки.",
    en: "Whisper large on Groq: very fast and cheap, Russian out of the box.",
  },
  "modelsExtra.adapter.mistral.desc": {
    ru: "Voxtral: батч-транскрибация и realtime для европейских языков.",
    en: "Voxtral: batch transcription and realtime for European languages.",
  },
  "modelsExtra.adapter.deepgram.desc": {
    ru: "Nova: realtime-распознавание с очень низкой задержкой.",
    en: "Nova: realtime recognition with very low latency.",
  },
  "modelsExtra.adapter.elevenlabs.desc": {
    ru: "Scribe realtime: 90+ языков с автоопределением.",
    en: "Scribe realtime: 90+ languages with auto-detection.",
  },
  "modelsExtra.adapter.assemblyai.desc": {
    ru: "Universal Pro realtime: до 32 языков с автоопределением.",
    en: "Universal Pro realtime: up to 32 languages with auto-detection.",
  },
  "modelsExtra.adapter.xai.desc": {
    ru: "Только realtime-транскрибация; batch-путь не подключён.",
    en: "Realtime transcription only; the batch path is not wired.",
  },

  // ── Local models ──
  "modelsExtra.language.one": { ru: "1 язык", en: "1 language" },
  "modelsExtra.local.title": { ru: "Локальные модели", en: "Local models" },
  "modelsExtra.local.all": { ru: "Все локальные модели", en: "All local models" },
  "modelsExtra.local.allDesc": {
    ru: "Полный каталог локального движка. Модели, которые уже скачаны, помечены.",
    en: "The full local engine catalog. Models already on disk are marked.",
  },
  "modelsExtra.local.recommended": { ru: "Рекомендуется", en: "Recommended" },
  "modelsExtra.local.ru": { ru: "RU", en: "RU" },
  "modelsExtra.local.streaming": { ru: "Стриминг", en: "Streaming" },
  "modelsExtra.local.active": { ru: "Активна", en: "Active" },
  "modelsExtra.local.select": { ru: "Использовать", en: "Use" },
  "modelsExtra.local.downloaded": { ru: "Скачана", en: "Downloaded" },
  "modelsExtra.local.download": { ru: "Скачать", en: "Download" },
  "modelsExtra.local.delete": { ru: "Удалить", en: "Delete" },
  "modelsExtra.local.installedSummary": {
    ru: "Установлено: {count} · {size}",
    en: "Installed: {count} · {size}",
  },
  "modelsExtra.local.downloadedToast": {
    ru: "{name}: модель скачана.",
    en: "{name}: model downloaded.",
  },
  "modelsExtra.local.deletedToast": {
    ru: "{name}: модель удалена.",
    en: "{name}: model deleted.",
  },
  "modelsExtra.local.downloadFailed": {
    ru: "Не удалось скачать модель.",
    en: "The model download failed.",
  },
  "modelsExtra.local.storage": { ru: "На диске: {size}", en: "On disk: {size}" },
  "modelsExtra.local.allCount": { ru: "ещё {count}", en: "{count} more" },
  "modelsExtra.local.unavailable": { ru: "Движок недоступен", en: "Engine unavailable" },
  "modelsExtra.local.selectFailed": {
    ru: "Не удалось включить локальную модель.",
    en: "The local model could not be enabled.",
  },

  // ── Text processing ──
  "modelsExtra.text.apiTitle": { ru: "API-подключение", en: "API connection" },
  "modelsExtra.text.apiDesc": {
    ru: "OpenAI-совместимый endpoint для чистки и саммари.",
    en: "An OpenAI-compatible endpoint for cleanup and summaries.",
  },
  "modelsExtra.text.localTitle": { ru: "Локальная модель", en: "Local model" },
  "modelsExtra.text.localDesc": {
    ru: "GGUF-модель запускается на этом Mac и работает без сети.",
    en: "A GGUF model runs on this Mac and works offline.",
  },
  "modelsExtra.text.preset": { ru: "Пресет", en: "Preset" },
  "modelsExtra.text.key": { ru: "API-ключ", en: "API key" },
  "modelsExtra.text.model": { ru: "Модель", en: "Model" },
  "modelsExtra.text.endpoint": { ru: "Endpoint", en: "Endpoint" },
  "modelsExtra.text.customModel": { ru: "Своя модель…", en: "Custom model…" },
  "modelsExtra.text.customPreset": { ru: "Свои настройки", en: "Custom setup" },
  "modelsExtra.text.nonThinking": { ru: "Без режима размышлений", en: "No reasoning trace" },
  "modelsExtra.text.test": { ru: "Проверить", en: "Test" },
  "modelsExtra.text.testing": { ru: "Проверяем…", en: "Testing…" },
  "modelsExtra.text.testOk": { ru: "Текстовая модель ответила.", en: "The text model responded." },
  "modelsExtra.text.testFailed": {
    ru: "Текстовая модель не ответила.",
    en: "The text model did not respond.",
  },
  "modelsExtra.text.needModel": {
    ru: "Укажите модель перед проверкой.",
    en: "Enter a model before testing.",
  },
  "modelsExtra.text.needKey": {
    ru: "Укажите API-ключ для удалённой модели.",
    en: "Enter an API key for the remote model.",
  },
  "modelsExtra.text.inactive": {
    ru: "Сейчас текст обрабатывает локальная модель; эти поля не используются.",
    en: "Text is currently processed by the local model; these fields are not used.",
  },
  "modelsExtra.text.statusSet": { ru: "Готово", en: "Ready" },
  "modelsExtra.text.statusUnset": { ru: "Не настроено", en: "Not configured" },
  "modelsExtra.text.statusError": { ru: "Ошибка", en: "Error" },
  "modelsExtra.text.hostHint": {
    ru: "Оставьте пустым для OpenAI.",
    en: "Leave empty to use OpenAI.",
  },
  "modelsExtra.text.statusLocallySelected": {
    ru: "Активна: {model}",
    en: "Active: {model}",
  },

  // ── Translation ──
  "modelsExtra.translation.models": { ru: "Realtime-модели", en: "Realtime models" },
  "modelsExtra.translation.modelsDesc": {
    ru: "Отдельное подключение: перевод идёт параллельно диктовке.",
    en: "A separate connection: translation runs alongside dictation.",
  },
  "modelsExtra.translation.openai.desc": {
    ru: "gpt-realtime: перевод речи с озвучкой и низкой задержкой.",
    en: "gpt-realtime: speech translation with voice output and low latency.",
  },
  "modelsExtra.translation.gemini.desc": {
    ru: "Gemini Live: перевод речи с озвучкой на лету.",
    en: "Gemini Live: on-the-fly speech translation with voice output.",
  },
  "modelsExtra.translation.localModels": { ru: "Локальные переводчики", en: "Local translators" },
  "modelsExtra.translation.localModelsDesc": {
    ru: "Перевод выделенного текста без облака.",
    en: "Selected-text translation without the cloud.",
  },
  "modelsExtra.translation.active": { ru: "Активен: {name}", en: "Active: {name}" },
  "modelsExtra.translation.test": {
    ru: "{name}: подключение проверено.",
    en: "{name}: connection verified.",
  },
  "modelsExtra.translation.testFailed": {
    ru: "{name}: проверка не прошла.",
    en: "{name}: the connection test failed.",
  },
  "modelsExtra.translation.needConfig": {
    ru: "Укажите ключ и модель перед проверкой.",
    en: "Enter a key and a model before testing.",
  },
  "modelsExtra.translation.selected": { ru: "Используется", en: "In use" },
  "modelsExtra.translation.installed": { ru: "Установлен", en: "Installed" },
  "modelsExtra.translation.notInstalled": { ru: "Не установлен", en: "Not installed" },
  "modelsExtra.translation.delete": { ru: "Удалить", en: "Delete" },
  "modelsExtra.translation.download": { ru: "Скачать", en: "Download" },
  "modelsExtra.translation.selectedToast": {
    ru: "{name}: выбран для перевода.",
    en: "{name}: selected for translation.",
  },
  "modelsExtra.translation.deletedToast": {
    ru: "{name}: удалён.",
    en: "{name}: removed.",
  },
  "modelsExtra.toast.saved": { ru: "Настройки сохранены.", en: "Settings saved." },
} as const;
