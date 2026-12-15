# Release review — v0.4.12

## Release

- Version: 0.4.12
- Release branch: `release/v0.4.12`
- Target tag: `v0.4.12`
- Reviewer: Nikita Dibrov
- Date: 2026-12-15

## Scope

Качественный разбор файлов и автоматические итоги файлов; стабилизация транскриптов созвонов и файлов после `stabilize-transcripts`.

Пользовательские изменения:

- Отдельная настройка качественного разбора файлов и автоматический итог файла через настроенную текстовую модель.
- Исправлено обрезание последнего байта WAV-фрагмента в локальном STT и подробные ошибки runtime.
- Похожие голосовые кластеры объединяются без ограничения числа участников; короткий хвост длинной реплики сохраняется.
- В созвонах подавляется эхо динамиков в рабочей копии микрофонной дорожки до распознавания, а перекрытые реплики убираются без изменения исходных записей.
- Автоматические итоги проверяют точное время и помечают неподтверждённые минуты как требующие проверки.

Рискованные области: локальная обработка аудио (диаризация, эхо-подавление, нарезка реплик), промпты и постобработка автоматических итогов.

## Checks run

- `bun run check:release`: пройдено, 625 pass / 1 skip в Bun-тестах, 295 passed / 1 ignored в Rust-тестах, frontend build успешен.
- `bun run build:release:macos`: пройдено; `Talkee.app` 29.7 МБ при бюджете 40 МБ, DMG пересобран из подписанного бандла, все sidecar-бинарники ARM64.
- GitHub Release Preflight: [успешен](https://github.com/dibrovnik/talkee/actions/runs/49629170849) на коммите `89146ac8e6bc1c95c0347f9ad3c220b55c151bf7`, том же SHA, что и тег `v0.4.12`.
- Native/GitHub Windows build: не поддерживается (проект macOS-only).
- Native/GitHub Linux build: не поддерживается (проект macOS-only).
- Дополнительно: CI-раннер обновлён с `macos-14` на `macos-15`, Rust закреплён на `1.98.1` из-за несовместимости `tauri-build 2.6.3` с новой раскладкой build-каталога в Cargo 1.100.1.

## Manual review

- Hotkey flow: полный ручной сценарий в рамках релиза не выполнялся.
- Onboarding permissions: полный ручной сценарий в рамках релиза не выполнялся.
- Widget position and notice behavior: полный ручной сценарий в рамках релиза не выполнялся.
- Transcription quality and short-utterance handling: полный ручной прогон на реальных записях в рамках релиза не выполнялся; покрыто юнит-тестами.
- README refreshed: не требовалось.

## Distribution

[Release workflow](https://github.com/dibrovnik/talkee/actions/runs/49638183598) прошёл; [v0.4.12](https://github.com/dibrovnik/talkee/releases/tag/v0.4.12) опубликован без draft и prerelease. В релизе опубликованы `Talkee-macos.dmg`, `Talkee-macos.zip`, `SHA256SUMS` и исходные артефакты сборки. Стабильные ссылки на DMG, ZIP и SHA256SUMS доступны без авторизации (HTTP 302 на asset).

Скачанные из Releases DMG и ZIP прошли `SHA256SUMS`; `hdiutil verify` подтвердил целостность DMG, `codesign --verify --deep --strict` — подпись распакованного `Talkee.app`, версия в Info.plist — `0.4.12`, все бинарники (`talkee`, `talkee-stt`, `talkee-diarize`, `talkee-llm`, `talkee-ffmpeg`) — Mach-O ARM64.

Сборка в CI имеет ad-hoc подпись без нотарификации Apple; первый запуск может потребовать «Всё равно открыть». Полный ручной прогон всех сценариев записи/перевода на разных моделях не выполнен.

## Findings

- Blockers: нет.
- Non-blocking issues: полный ручной прогон записи/созвона/файла на реальных моделях не выполнен.
- Follow-ups after release: проверить сценарий качественного файла и созвона через динамики в установленном приложении на реальных записях; обновить `tauri-build`/Cargo-совместимость и вернуть более новый Rust после исправления upstream.

## Decision

- Ready for `main` merge: yes
- Release preflight green on exact tag commit: yes
- Ready for tag publish: yes
