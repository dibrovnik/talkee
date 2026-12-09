## 1. Настройка и файловый режим

- [x] 1.1 Добавить `fileQualityMode` в `AppSettings`, `DEFAULT_SETTINGS` и `normalizeSavedSettings` в `src/lib/store.ts`; расширить `callQuality.tracks.kind` значением `file`.
- [x] 1.2 Добавить `TrackKind::File`, `transcribe_file_quality` и файловую оркестрацию в `src-tauri/src/call_quality/mod.rs`/`merge.rs`, используя `file-transcription-progress` и `file_jobs` для отмены.
- [x] 1.3 Зарегистрировать команду в `src-tauri/src/lib.rs`, покрыть тестами правило «профиль / первый говорящий / все гости» и слияние файла.

## 2. Frontend

- [x] 2.1 Создать `src/lib/fileQuality.ts`: вызов команды, подписка на прогресс, локализация спикеров и возврат `FileTranscriptionResult`.
- [x] 2.2 В `src/lib/fileTranscriptionJobs.ts` выбрать качественную ветку при `fileQualityMode`, сохранить `callQuality`-метаданные и вызвать автоматический итог после `finishProcessing`.
- [x] 2.3 Добавить переключатель и предупреждения о моделях, локальном endpoint и языке в `src/windows/settings/tabs/FileTranscriptionTab.tsx`; при включённом качестве запускать job в режиме `speakers`.
- [x] 2.4 Добавить автоматический итог файла в `src/lib/callBrief.ts`, `HistoryListEntry.fileBrief`, `MainTab.tsx` и панель результата `FileTranscriptionTab.tsx`; обновить i18n.
- [x] 2.5 Обновить `callBrief.test.ts`, `fileTranscriptionJobs.test.ts`, `callCapture.test.ts`, `callQualitySettings.test.ts` и добавить `fileQuality.test.ts`.

## 3. Проверка и документы

- [x] 3.1 Обновить `docs/audio-pipeline-principles.md`, `docs/architecture/overview.md`, `docs/privacy.md` и `CHANGELOG.md`.
- [x] 3.2 Выполнить `openspec validate extend-quality-transcription-to-files --strict`, `bunx tsc --noEmit`, `cargo clippy --workspace --all-targets -- -D warnings`.
- [x] 3.3 Выполнить `bun run gate`.
- [ ] 3.4 Вне scope изменения: выпустить версию по `rules/release.rule.md` и собрать `bun run build:release:macos`.
