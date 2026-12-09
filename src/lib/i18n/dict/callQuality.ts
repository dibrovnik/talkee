// Strings for quality call transcription and the local voice profile.
export const callQuality = {
  "settings.callQuality.title": {
    ru: "Качественный разбор созвонов",
    en: "High-quality call transcription",
  },
  "settings.callQuality.desc": {
    ru: "Отдельный режим для завершённых созвонов: диаризация, две локальные модели и проверка терминов. На диктовку не влияет.",
    en: "A separate mode for finished calls: diarization, two local models and term checks. It does not affect dictation.",
  },
  "settings.callQuality.toggle.title": {
    ru: "Включить качественный разбор",
    en: "Enable high-quality transcription",
  },
  "settings.callQuality.toggle.desc": {
    ru: "GigaAM даёт основу текста, Parakeet исправляет англицизмы и термины. Обработка занимает больше времени, чем обычная расшифровка.",
    en: "GigaAM provides the base text and Parakeet corrects anglicisms and terms. Processing takes longer than regular transcription.",
  },
  "settings.callQuality.micMode.title": {
    ru: "Кто говорит в микрофон",
    en: "Who speaks into the microphone",
  },
  "settings.callQuality.micMode.desc": {
    ru: "Подсказывает, как трактовать микрофонную дорожку. Записанный голос важнее этой настройки.",
    en: "Hints how to treat the microphone track. An enrolled voice profile takes precedence.",
  },
  "settings.callQuality.micMode.auto": { ru: "Авто", en: "Auto" },
  "settings.callQuality.micMode.onlyMe": { ru: "Только я", en: "Only me" },
  "settings.callQuality.micMode.several": { ru: "Несколько человек", en: "Several people" },
  "settings.callQuality.models.title": {
    ru: "Локальные компоненты",
    en: "Local components",
  },
  "settings.callQuality.models.gigaam": { ru: "GigaAM v3 — основа", en: "GigaAM v3 — base" },
  "settings.callQuality.models.parakeet": {
    ru: "Parakeet v3 — термины",
    en: "Parakeet v3 — terms",
  },
  "settings.callQuality.models.diarization": {
    ru: "Разделение говорящих",
    en: "Speaker diarization",
  },
  "settings.callQuality.models.installed": { ru: "Установлено", en: "Installed" },
  "settings.callQuality.models.missing": { ru: "Не установлено", en: "Not installed" },
  "settings.callQuality.models.install": { ru: "Установить", en: "Install" },
  "settings.callQuality.models.installing": { ru: "Установка…", en: "Installing…" },
  "settings.callQuality.models.open": { ru: "Открыть модели", en: "Open models" },
  "settings.callQuality.models.hint": {
    ru: "Без всех компонентов качественный разбор не запустится. Диктовка продолжит работать с выбранной одной моделью.",
    en: "Quality transcription cannot start without all components. Dictation keeps working with the selected single model.",
  },
  "settings.callQuality.voice.title": { ru: "Мой голос", en: "My voice" },
  "settings.callQuality.voice.desc": {
    ru: "Запишите 15–30 секунд своей речи. Приложение сохранит только голосовой отпечаток и отметит вас как «Вы» в созвонах. При первой записи скачается локальная модель голоса (28 МБ).",
    en: "Record 15–30 seconds of your speech. The app stores only a voice embedding and labels you as “You” in calls. The first recording downloads the local voice model (28 MB).",
  },
  "settings.callQuality.voice.notRecorded": { ru: "Не записан", en: "Not recorded" },
  "settings.callQuality.voice.recorded": { ru: "Записан", en: "Recorded" },
  "settings.callQuality.voice.sampleCount": {
    ru: "Образцов: {count}",
    en: "Samples: {count}",
  },
  "settings.callQuality.voice.record": { ru: "Записать голос", en: "Record voice" },
  "settings.callQuality.voice.addSample": { ru: "Добавить образец", en: "Add sample" },
  "settings.callQuality.voice.stop": { ru: "Остановить запись", en: "Stop recording" },
  "settings.callQuality.voice.recording": {
    ru: "Говорите обычным голосом… {seconds} с",
    en: "Speak in your normal voice… {seconds} s",
  },
  "settings.callQuality.voice.processing": {
    ru: "Обрабатываем голосовой отпечаток…",
    en: "Processing the voice embedding…",
  },
  "settings.callQuality.voice.delete": { ru: "Удалить профиль", en: "Delete profile" },
  "settings.callQuality.voice.deleteTitle": {
    ru: "Удалить голосовой профиль?",
    en: "Delete the voice profile?",
  },
  "settings.callQuality.voice.deleteDesc": {
    ru: "Голосовой отпечаток будет удалён. История и аудио созвонов останутся на месте.",
    en: "The voice embedding will be deleted. Call history and audio stay in place.",
  },
  "settings.callQuality.voice.tooShort": {
    ru: "Слишком коротко. Говорите не меньше 15 секунд.",
    en: "Too short. Speak for at least 15 seconds.",
  },
  "settings.callQuality.voice.saved": {
    ru: "Голосовой профиль сохранён",
    en: "Voice profile saved",
  },
  "settings.callQuality.voice.deleted": {
    ru: "Голосовой профиль удалён",
    en: "Voice profile deleted",
  },
  "settings.callQuality.voice.error": {
    ru: "Не удалось обработать голосовой профиль",
    en: "Could not process the voice profile",
  },
  "settings.callQuality.voice.unavailable": {
    ru: "Голосовой профиль недоступен",
    en: "Voice profile unavailable",
  },

  "callQuality.progress.preparing": {
    ru: "Готовим дорожки созвона",
    en: "Preparing call tracks",
  },
  "callQuality.progress.diarizing": {
    ru: "Размечаем говорящих",
    en: "Detecting speakers",
  },
  "callQuality.progress.transcribing": {
    ru: "Распознаём реплики",
    en: "Transcribing speech turns",
  },
  "callQuality.progress.assembling": {
    ru: "Собираем протокол",
    en: "Assembling the transcript",
  },
  "callQuality.progress.done": { ru: "Готово", en: "Done" },
  "callQuality.error.missingModel": {
    ru: "Для качественного разбора не установлена локальная модель",
    en: "A local model required for high-quality transcription is missing",
  },
  "callQuality.error.localOnly": {
    ru: "Качественный разбор работает только с локальными моделями. Переключите распознавание в режим «Локально».",
    en: "High-quality transcription works only with local models. Switch recognition to Local mode.",
  },
  "callQuality.error.russianOnly": {
    ru: "Качественный разбор рассчитан на русскую речь с англицизмами. Выберите русский язык или «Авто».",
    en: "High-quality transcription is designed for Russian speech with anglicisms. Choose Russian or Auto.",
  },
  "callQuality.error.fallback": {
    ru: "Качественный разбор не удался — аудио сохранено, доступен повтор",
    en: "High-quality transcription failed — audio is saved and retry is available",
  },
  "mainTab.callQuality.summary": {
    ru: "Качественный разбор",
    en: "High-quality transcription",
  },
  "mainTab.callQuality.replacements": {
    ru: "Исправлено терминов: {count}",
    en: "Term corrections: {count}",
  },
  "mainTab.callQuality.voiceprintMatched": {
    ru: "Голос пользователя найден",
    en: "User voice matched",
  },
  "mainTab.callQuality.voiceprintNotMatched": {
    ru: "Голос пользователя не найден",
    en: "User voice not matched",
  },

  "toast.callQuality.enabled": {
    ru: "Качественный разбор созвонов включён",
    en: "High-quality call transcription enabled",
  },
  "toast.callQuality.disabled": {
    ru: "Качественный разбор созвонов выключен",
    en: "High-quality call transcription disabled",
  },
} as const;
