// Chat workspace: sessions, context and composer.
export const chat = {
  "chatExtra.sessions": { ru: "Сессии", en: "Sessions" },

  "chat.sessionsTitle": { ru: "Сессии чата", en: "Chat sessions" },
  "chat.newSession": { ru: "Новая сессия", en: "New session" },
  "chat.renameSession": { ru: "Переименовать сессию", en: "Rename session" },
  "chat.deleteSession": { ru: "Удалить сессию", en: "Delete session" },
  "chat.sessionDeleted": { ru: "Сессия удалена", en: "Session deleted" },
  "chat.undo": { ru: "Вернуть", en: "Undo" },
  "chat.close": { ru: "Закрыть", en: "Close" },
  "chat.messageCount": { ru: "{count} сообщ.", en: "{count} messages" },
  "chat.subtitle": { ru: "Вопросы по записям и тексту", en: "Questions about records and text" },

  "chat.emptyTitle": { ru: "О чём спросить?", en: "What should we look at?" },
  "chat.emptyDesc": {
    ru: "Модель работает с историей транскрибаций и вашим текстом. Прикрепите записи или начните с подсказки.",
    en: "The model works with transcription history and your own text. Attach records or start with a suggestion.",
  },
  "chat.suggestionLabel": { ru: "Начать с", en: "Start with" },

  "chat.attachRecord": { ru: "Добавить запись", en: "Add record" },
  "chat.attachRecordDesc": {
    ru: "До {count} записей из истории станут контекстом ответа.",
    en: "Up to {count} history records become answer context.",
  },
  "chat.attachSearch": { ru: "Поиск записей", en: "Search records" },
  "chat.attachSearchPlaceholder": { ru: "Дата, источник или текст", en: "Date, source or text" },
  "chat.loadingRecords": { ru: "Загружаем записи…", en: "Loading records…" },
  "chat.attachNoResults": { ru: "Ничего не найдено", en: "Nothing found" },
  "chat.attachEmptyHistory": { ru: "История пока пуста", en: "History is still empty" },
  "chat.recordNoText": { ru: "Без текста", en: "No text" },
  "chat.attachFailed": { ru: "Не удалось добавить запись", en: "Could not add the record" },
  "chat.attached": { ru: "Запись добавлена в контекст", en: "Record added to context" },
  "chat.detached": { ru: "Запись убрана из контекста", en: "Record removed from context" },
  "chat.attachLimit": {
    ru: "Можно добавить не больше {count} записей",
    en: "You can attach up to {count} records",
  },
  "chat.attachedCount": {
    ru: "{count} из {limit} в контексте",
    en: "{count} of {limit} in context",
  },
  "chat.removeAttachment": { ru: "Убрать запись {title}", en: "Remove record {title}" },
  "chat.recordAttached": { ru: "В контексте", en: "In context" },

  "chat.context": { ru: "Контекст", en: "Context" },
  "chat.inputPlaceholder": {
    ru: "Спросите о записях или вставьте текст",
    en: "Ask about records or paste text",
  },
  "chat.contextValue": { ru: "Использование контекста", en: "Context usage" },
  "chat.sources": { ru: "Источники", en: "Sources" },
  "chat.composerHint": {
    ru: "Enter — отправить, Shift+Enter — новая строка",
    en: "Enter to send, Shift+Enter for a new line",
  },
  "chat.retry": { ru: "Повторить", en: "Retry" },
  "chat.copyError": { ru: "Не удалось скопировать текст", en: "Could not copy the text" },
  "chat.loadFailed": {
    ru: "Не удалось загрузить сессии чата",
    en: "Could not load chat sessions",
  },
  "chat.saveFailed": { ru: "Не удалось сохранить сессию", en: "Could not save the session" },
} as const;
