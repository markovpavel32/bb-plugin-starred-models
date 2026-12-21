# Starred Models

Избранные модели прямо внутри штатного меню выбора модели bb (`⇧⌘M` или клик по текущей модели).

## Как пользоваться

1. Открой обычное меню выбора модели в композере (в треде или в новом диалоге).
2. Наведи на любую строку модели (на телефоне звёздочка видна сразу) и нажми ★ справа — модель добавится в избранное.
3. Блок **«Избранные»** появляется прямо сверху списка над разделом «Модель», показывает звёзды всех провайдеров и фильтруется через обычный поиск меню.
4. Клик по избранной модели сразу переключает её: внутри текущего провайдера — штатным выбором bb, у другого провайдера — через смену провайдера в новом диалоге или handoff в треде.

## Избранное v2

- Тяни за ручку слева, чтобы поменять порядок моделей или групп. Чтобы переместить модель без перетаскивания, открой `⋯` или нажми правой кнопкой и выбери группу.
- `⋯` → «Переименовать» задаёт короткое имя только в избранном. Поиск учитывает и псевдоним, и исходное имя. «Сбросить имя» возвращает название из каталога.
- `+` в заголовке создаёт группу. Нажатие на название сворачивает её. Удаление группы не снимает звёзды.
- Измени Reasoning у уже выбранной избранной модели. При следующем выборе из избранного плагин запросит этот уровень у BB. Настройки для одной модели через Pi и Codex независимы. BB может скорректировать неподдерживаемый уровень.
- Процент — остаток общей квоты, не персональный лимит модели. Плагин читает кэш локального форка Usage Tracker, не обращаясь к провайдерам. Пока нет данных или нельзя определить подписку, процент не показывается.

Версия магазина использует отдельное хранилище `pavel-starred-models`. Не включайте её одновременно с другим расширением для звёзд в том же меню. Списки из плагинов с другим ID автоматически не переносятся.

## Как устроено

- `contract.ts`, `state.ts` — схемы и операции над списком и группами.
- `server.ts` — очередь изменений в `bb.storage.kv` (`state`, `toggle`, `edit`).
- `quotas.ts` — чтение снимка квот и сопоставление с моделями.
- `menu-actions.ts`, `menu-drag.ts` — редактирование и перенос строк.
- `app.tsx` — невидимый `experimental_appOverlay` мост (синхронизирует KV, имена провайдеров и `useComposers()`).
- `native-menu.ts` — `contentScripts.register` наблюдатель, который встраивает звёзды в строки нативного меню и секцию «Избранные» поверх списка без вмешательства в DOM-дерево React.
- `app.css` — стили поверх CSS-переменных темы bb.

## Разработка

```bash
bun install --frozen-lockfile
bun run typecheck
bun test                 # DOM regression suite in an isolated headless Chromium
bb plugin build .
bb plugin install path:. --yes
bb plugin reload pavel-starred-models
```

`test/` runs the real `native-menu.ts` against a copy of bb's picker DOM contract
(portaled `[role="dialog"]` → `div.overflow-y-auto.overscroll-contain` → row
buttons with a `svg[data-icon="Check"]` wrapper) and asserts two things at once:
chat/transcript DOM churn must not re-sync the picker, and every picker trigger
(open, star, pick, search, submenu, close, abort) must still work. The heavy gate
is a 2000-message transcript with 60 frames × 8 batched appends: it fails if any
mutation record makes the plugin scan the whole document, the transcript subtree,
or any subtree wider than 200 nodes (counts only — no wall-clock assertions).

`test/compare-baseline.ts <old-entry.ts>` prints before/after scan counts.

Test runner details:

- `bun test` drives an isolated headless Chromium (`chrome-headless-shell`); it is
  never bb itself, so no session, tab or plugin reload is involved.
- `BB_HEADLESS=/path/to/chrome-headless-shell bun test` overrides the browser
  binary (default: the Playwright cache path in `test/harness.ts`). If the binary
  is missing the suite fails with `headless Chromium did not expose
  DevToolsActivePort`; any Chrome/Chromium build works.
- `SM_ENTRY=/path/to/old-native-menu.ts bun test` runs the same gates against an
  older build, which is how the churn gates are proven to still bite.
- `test/` is outside `tsconfig.json` (it needs Bun's test types), so it is
  validated by running it, not by `tsc`.
