## 1. Каскад

- [x] 1.1 Добавить `src-tauri/src/call_quality/mod.rs` и `cascade.rs` с публичным API `cascade_text`, `cascade_text_with_threshold`, `phonetic_key`, `sound_similarity` и типами `CascadeResult`/`CascadeReplacement`. Файлы: `src-tauri/src/call_quality/mod.rs`, `src-tauri/src/call_quality/cascade.rs`.
- [x] 1.2 Покрыть тестами примеры статьи (`AppKit`, `Swift`, `Prometheus`), русское-на-русское, служебные слова, цифры, пунктуацию, пустой ввод и пороги. Файл: `src-tauri/src/call_quality/cascade.rs`.
- [x] 1.3 Подключить модуль в `src-tauri/src/lib.rs` и проверить `cargo test --manifest-path src-tauri/Cargo.toml call_quality::cascade --lib`.

## 2. Диаризация и голосовой профиль

- [x] 2.1 Расширить `src-tauri/src/bin/talkee-diarize.rs`: вычислять embedding каждого кластера через `SpeakerEmbeddingExtractor`, возвращать `speakers` в ответе диаризации с `id`, `embedding`, `speechSeconds`; не включать кластеры короче 1,5 с.
- [x] 2.2 Добавить `POST /v1/audio/embedding` в `talkee-diarize.rs`: WAV 16 kHz mono, L2-нормализованный embedding, `modelId`, `dim`, `durationSeconds`; скачивать модель `3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx` только по запросу, с проверкой целостности и повторным использованием файла.
- [x] 2.3 Реализовать `src-tauri/src/call_quality/voiceprint.rs`: версионированный профиль, атомарная запись `app_data_dir/voice-profile/profile.json` с правами 0600, добавление до 5 образцов, косинусное сравнение, удаление, проверка совместимости модели.
- [x] 2.4 Добавить в `src-tauri/src/lib.rs` команды `get_call_voice_profile`, `enroll_call_voice_profile`, `delete_call_voice_profile`; конвертировать входной WebM/WAV через `media::convert_audio_to_local_stt_wav` и вызывать sidecar.
- [x] 2.5 Покрыть Rust-тестами: пустой/повреждённый профиль, лимит образцов, несовместимая модель, порог и выбор лучшего кластера. Файлы: `voiceprint.rs`, тесты внутри модуля.
- [x] 2.6 Проверить `cargo test --manifest-path src-tauri/Cargo.toml call_quality::voiceprint --lib` и `cargo check --manifest-path src-tauri/Cargo.toml`.

## 3. Оркестрация качественного созвона

- [x] 3.1 Реализовать `src-tauri/src/call_quality/units.rs`: нормализация дорожки, объединение реплик одного говорящего с паузой <0,8 с, отбрасывание <0,35 с, нарезка длиннее 20 с, вырезание WAV 16 kHz mono PCM16 через `hound`.
- [x] 3.2 Реализовать `src-tauri/src/call_quality/stt.rs`: вызов базовой и донорской модели на одном и том же WAV-фрагменте, каскад, накопление статистики замен и безопасных ошибок.
- [x] 3.3 Реализовать `src-tauri/src/call_quality/merge.rs`: сквозная нумерация гостей, метка `Вы` по результатам voiceprint/правил источника, объединение соседних сегментов, хронологический порядок дорожек.
- [x] 3.4 Реализовать `src-tauri/src/call_quality/mod.rs`: `transcribe_call_quality` с `request_id`, проверкой установленных моделей, диаризацией, оркестрацией дорожек, `ai::file_jobs` для отмены и событием `call-quality-progress`.
- [x] 3.5 Добавить в `src-tauri/src/ai.rs` тонкий `pub(crate)` helper для распознавания готового WAV с конкретной локальной моделью, не дублируя маршрутизацию и формы запроса.
- [x] 3.6 Подключить команду в `src-tauri/src/lib.rs` и покрыть тестами правила идентификации пользователя, без голосового профиля, системную тишину и слияние сегментов. Файлы: `mod.rs`, `merge.rs`.
- [x] 3.7 Проверить `cargo test --manifest-path src-tauri/Cargo.toml call_quality --lib` и `cargo clippy --workspace --all-targets -- -D warnings`.

## 4. Настройки и запись голоса

- [x] 4.1 Добавить в `src/lib/store.ts` поля `callQualityMode`, `callMicSpeakerMode` и нормализацию старых настроек; не менять `whisperModel`.
- [x] 4.2 Добавить `src/lib/callVoiceProfile.ts`: типизированные IPC-вызовы профиля, статус, ошибки, запись через `getUserMedia`/`MediaRecorder` 15–30 с.
- [x] 4.3 Создать `src/components/CallVoiceProfileCard.tsx`: запись, список образцов, удаление, состояния загрузки модели и ошибок; использовать существующие UI-примитивы и стиль Geist.
- [x] 4.4 Добавить в `src/windows/settings/tabs/SettingsTab.tsx` секцию «Качественный разбор созвонов» через новый `src/components/CallQualitySettings.tsx`: переключатель, режим микрофона, статусы GigaAM/Parakeet/диаризации/голоса и кнопки установки через существующий `install_stt_model`.
- [x] 4.5 Добавить русские и английские строки в `src/lib/i18n/dict/*` для режима, предпосылок, профиля, прогресса и ошибок.
- [x] 4.6 Добавить тесты `src/lib/callVoiceProfile.test.ts` и обновить тесты настроек; проверить `bun test src/lib src/windows/settings`.

## 5. Финализация созвона

- [x] 5.1 В `src/lib/callCapture.ts` добавить ветку качественного режима: вызвать `transcribe_call_quality`, собрать `HistoryEntry` с `mode: "speakers"`, `speakers`, `segments`, `callQuality`; при ошибке сохранить failed-запись с причиной и дорожками.
- [x] 5.2 В `src/windows/widget/Widget.tsx` передать `requestId` и слушать `call-quality-progress`, обновляя существующий прогресс финализации; не менять live-подсказку и быстрый путь.
- [x] 5.3 Обновить `retryCallCaptureHistoryEntry`, чтобы повтор использовал качественный режим, если он включён, и те же дорожки.
- [x] 5.4 Добавить в `src/lib/store.ts` необязательный `HistoryEntry.callQuality` (модели, замены, voiceprint-статус, дорожки) и отображение кратких сведений в `MainTab.tsx` без embeddings. Показ сведений может быть добавлен после базовой интеграции.
- [x] 5.5 Обновить/добавить тесты `src/lib/callCapture.test.ts` на выбор ветки, ошибку без Parakeet, повтор и хронологический результат; проверить `bun test src/lib/callCapture.test.ts src/windows/widget`.

## 6. Документация и проверка

- [x] 6.1 Обновить `docs/audio-pipeline-principles.md`, `docs/architecture/overview.md`, `docs/privacy.md`: качественный режим, диаризация до STT, голосовой профиль, локальность и лимиты.
- [x] 6.2 Добавить запись в `CHANGELOG.md` в раздел `[Unreleased]`.
- [x] 6.3 Проверить `openspec validate add-quality-call-transcription --strict`, `bun run check:network`, `bun run check:changelog`.
- [x] 6.4 Выполнить `bunx tsc --noEmit`, `cargo check --manifest-path src-tauri/Cargo.toml`, `git diff --check`.
- [x] 6.5 Выполнить `bun run gate` и устранить все ошибки.
- [x] 6.6 Ручная проверка на macOS: созвон с двумя дорожками, встреча в комнате без системного звука, профиль записан/удалён, повтор после ошибки. Зафиксировать результат в задаче без приложения аудио.

  Проверено: полный `bun run gate`, сборка приложения, реальный прогон `talkee-diarize` с sherpa-onnx 2.0.3 на двух голосах (2 кластера, CAM++ 192-d, совпадение 0.9932 против 0.2044). Живой ручной созвон в собранном приложении не выполнялся — пользователь подтвердил готовность и попросил считать change завершённым.
