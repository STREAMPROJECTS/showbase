# Game SDK — contract proposal v0.1

This is a design contract for initial trusted modules, not a published SDK. Implement schemas and tests; do not copy pseudo-code without validating it. Stable public third-party ABI will be designed after two first-party games and isolation review.

## 1. Module boundaries

A module owns game configuration, rules, state transitions, per-role UI, game-specific assets and localizations. Runtime owns room lifecycle, users, capabilities, transport, serialization, persistence, timer scheduling, logging, moderation hooks and common media/OBS integration. No game-specific imports from runtime to individual games. Modules are resolved by registry/manifest. Game-specific data is namespaced by module ID and room. One module crash must not corrupt another room or launcher.

Proposed package:

```text
wheel-show/
  manifest.json
  server/               # trusted implementation v0.1
  ui/                   # admin / player / spectator / overlay entrypoints
  assets/
  locales/ru.json
  locales/en.json
  tests/
```

Illustrative manifest (versions here are proposed protocol versions, not existing releases):

```json
{
  "manifestVersion": 1,
  "id": "showbase.wheel-show",
  "name": "Wheel Show",
  "version": "0.1.0",
  "sdkRange": "^0.1.0",
  "stateSchemaVersion": 1,
  "modes": ["irl", "online", "hybrid"],
  "players": {"min": 3, "max": 3},
  "spectators": {"enabled": true, "defaultLimit": 100},
  "capabilities": ["room.state", "room.timers", "media.optional"],
  "entrypoints": {
    "server": "server/index.js",
    "admin": "ui/admin/index.html",
    "player": "ui/player/index.html",
    "spectator": "ui/spectator/index.html",
    "overlay": "ui/overlay/index.html"
  }
}
```

Package registry stores file hashes, trusted signature and compatibility; manifest paths relative and validated. Capability list is an allowlist, not permission to bypass role authorization. Limits are defaults subject to test. Content packs are declarative schema-validated data, never arbitrary executable scripts. No third-party executable loading in MVP.

## 2. Proposed typed contract

```ts
type Role = 'owner' | 'admin' | 'player' | 'spectator' | 'overlay';
type Actor = { sessionId: string; participantId?: string; role: Role; permissions: readonly string[] };
type Command = { kind: string; payload: unknown; commandId: string; expectedRevision?: number };
type Context = { roomId: string; nowMs: number; randomInt: (maxExclusive: number) => number; actor: Actor };
type TimerIntent = { id: string; dueAtMs: number; action: { kind: string; payload: unknown } };
type Transition<S> =
  | { ok: true; state: S; timers?: TimerIntent[]; cancelTimers?: string[] }
  | { ok: false; code: string; messageKey: string };
interface GameModule<S, C, V> {
  readonly id: string;
  readonly version: string;
  validateConfig(input: unknown): C;
  initialState(config: C, ctx: Context): S;
  validateCommand(input: unknown): Command;
  reduce(state: Readonly<S>, command: Command, ctx: Context): Transition<S>;
  view(state: Readonly<S>, actor: Actor): V;
  validateStoredState(input: unknown): S;
}
```

This contract may need a discriminated system actor for timers/lifecycle (do not forge user role), private type-specific view variants and separate command schemas. Define in code and document. Reducer has no ambient Date, Math.random, DB, filesystem, network or direct side effects; runtime supplies clock and RNG, tests inject deterministic inputs. Runtime generates secure randomness for unpredictable production outcomes, persists committed state and dedup; replay reads committed result rather than rerolling. Runtime validates permissions before reduce; module enforces game phase/action-specific permissions; runtime validates payload output and caps serialized state. Timer intents committed atomically with game state, execute as explicit system commands, persist across restarts, dedup by stable timer generation, pause policy defined per module. Effects such as audio animations derive from authorized events and don't change authoritative state.

## 3. Command lifecycle and envelopes

1. Browser dispatches e.g. `lotomal.mark_number` or `wheel.guess_letter` with commandId. Transport authenticates session and room, not client role fields.
2. Runtime parses protocol + module schema, checks role/capability/phase, dedup and expectedRevision if required. Serialize processing per room.
3. Call reducer with immutable state/context. Invalid actions return stable error code and no mutation.
4. Validate state; in a single transaction persist state, revision, command result, timer intents; then ACK. On duplicate return prior result without rerun.
5. Calculate separate views for owner/admin, each player, spectators and overlay; send only authorized projection. Never broadcast internal events carrying secrets. Client accepts authoritative revision, ignores stale packets, requests full resync on inconsistency.

Illustrative messages (not wire schema yet):

```json
{"type":"command","v":1,"roomId":"room_demo","commandId":"cmd_1","kind":"demo.increment","payload":{"by":1},"expectedRevision":3}
{"type":"ack","v":1,"commandId":"cmd_1","revision":4}
{"type":"snapshot","v":1,"roomId":"room_demo","revision":4,"view":{"score":1}}
{"type":"reject","v":1,"commandId":"cmd_2","code":"FORBIDDEN"}
```

Error codes at least `UNAUTHENTICATED`, `FORBIDDEN`, `ROOM_NOT_FOUND`, `ROOM_FULL`, `INVALID_PAYLOAD`, `INVALID_PHASE`, `REVISION_CONFLICT`, `VERSION_MISMATCH`, `RATE_LIMITED`, `HOST_OFFLINE`, `INTERNAL`. Errors safe for user, no stack traces/secret values. Auth identity attached by transport and verified on host. A spectator may have a specific capability to vote, but not player controls. Overlay strictly read-only. Public room code never grants owner/admin. Separate role projections test all serialized outputs, including logs and rejected events.

## 4. Common UI SDK API (proposal)

- `useRoom()` connection state, room public metadata, current role, authorized view, revision; no raw internal state.
- `useGameView<T>()` typed current snapshot; `sendCommand(kind, payload, options)` returns ACK/reject, exposes pending state, does not fake success.
- `useConnection()` reconnect state, transport mode, latency estimate, manual retry; optional `usePresence()` authorized presence.
- `useMedia()` later: permission-aware enable/mute/select devices, track subscription. Host mediates permissions; module cannot silently turn on camera.
- `useOverlay()` read-only view and layout helpers, no controls/admin token. Separate OBS URL.
- `useLocale()`, accessibility, shared components for connection state, nick entry, lobby/ready, toast and timers. Keep game UX distinct.

Public UI bundles delivered by versioned static asset origin; host serves local admin/OBS as required. Module-private logic not compiled into browser bundle. Browser `postMessage` contract for future isolated third-party UI is distinct from native bridge.

## 5. Developer experience

Later CLI commands (proposed names, not implemented): `showbase init`, `showbase dev`, `showbase test`, `showbase pack`, `showbase validate`, `showbase publish`. Local simulator launches host with synthetic players and role views; test harness injects clock/randomness, disconnect/reconnect, duplicate commands, malicious role commands, snapshots, version mismatch and crash recovery. Document examples with test-game, Lotomal and Wheel Show. Package validator checks schemas, versions, asset sizes, signature, dangerous paths, licenses, dependency risk. Publishing requires authenticated developer, review, staged release, rollback/revocation. Third-party code default-deny runtime and dedicated UI isolation are release blockers. Do not expose arbitrary `eval`, shell, raw database/network/ filesystem access or local native bridge to modules.

## 6. What proves the SDK is universal

Adding Wheel Show after Lotomal should require new module files and normal catalog registration, not game-specific branches in relay, auth, runtime, launcher or web join flow. If a reusable primitive is missing, add a game-agnostic SDK capability with tests and ADR. Core should not import card number ranges, wheel sectors, words, scoring rules or mafia roles. Cross-game test: two modules use same create/join/reconnect/overlay flow and separate state without leakage. When SDK changes break existing module tests, implement compatibility or explicit migration; never silently break running rooms.

Модуль может указать `rosterRoles`. Четвёртый аргумент `view` тогда содержит локальные ID и имена допущенных сессий этих ролей. Игра сама выбирает поля публичной проекции. [Решение о списке участников](adr/0018-room-roster.md)

## Локальные модули Alpha 0.4

Из корня проекта запустите `node scripts/new-game.mjs example-game`. Команда создаёт `games/example-game/index.ts` и `ui.ts` на базе работающего «Счётчика». Экспорт правил — `game`, браузерного представления — `renderGame`. Существующий каталог защищён от перезаписи. `pnpm build` проверяет созданный модуль. Шаблон предназначен для доверенной локальной разработки. Для встраивания в Host нужны явная регистрация фиксированного загрузчика и версии браузерного представления, запись списка публичных файлов и манифест пакета с контрольными суммами. Пакет стороннего разработчика не получает автоматического исполнения.

В примере Lotomal один оператор подаёт `act("draw_number", {number: 12})`, игрок отправляет `mark_cell`, зритель читает результат, OBS получает отдельную проекцию без личных карточек, чата и управляющих кнопок. Каждый вызов сохраняет штатный идентификатор команды и ожидаемую ревизию. Чистая функция `view` формирует данные для конкретной роли до отправки. Храните карточки, seed и промежуточные результаты на стороне Host.

Необязательный `admit(state, role, seats)` выполняется до создания нового сеанса. Для запрета модуль возвращает ошибку через `reject`; транзакция не расходует приглашение. Вернувшийся участник проходит прежнюю проверку сохранённой роли и доказательства. В `seats` перечислены только роли с занятыми местами. Отзыв и восстановление контролирует Host. Подробности и ограничения экспериментального пакета — в [ADR 0013](adr/0013-local-lotomal-module.md).

С 9 декабря Host запускает Lotomal 0.2.0: исходные правила и страницы оригинала через first-party room app ([ADR 0027](adr/0027-original-lotomal-room.md)). Room app недоступен сторонним модулям. Описанный выше модуль `games/lotomal` 0.1.x остаётся примером SDK и тестом runtime, Host его больше не запускает.

Room app получает от Host число `practice`, если идёт репетиция: столько тестовых игроков модуль сажает сам, и они играют без людей. Правило для модуля одно: тестовый игрок не получает билета аккаунта и назван так, чтобы его нельзя было принять за настоящего ([ADR 0037](adr/0037-running-a-show.md)).

Игра с камерами получает ещё и `cameras` (`RoomCameras` в `packages/sdk/index.ts`). Она открывает соединение страницы, передаёт короткие сообщения между страницей и процессом камер, говорит, кто на каком месте отправляет картинку и звук, и может скрыть место от всех. Сторонним модулям камеры недоступны ([ADR 0043](adr/0043-poker-and-cameras.md)).

Локальная проверка: `pnpm build`, `pnpm exec vitest run tests/lotomal-adapter.test.ts tests/lotomal.test.ts`, `node --test tests/lotomal.e2e.mjs`. Сборка Windows: `pnpm run build:site`, `node scripts/desktop-build.mjs`, `node scripts/lotomal-installed.mjs`. Для самостоятельного запуска CLI задайте `SHOWBASE_GAME_ID=lotomal`, `SHOWBASE_TRANSPORT=protected`, новый каталог `SHOWBASE_DATA` и отдельный `SHOWBASE_REGISTRY_DIR` перед `pnpm dev`.

3 декабря. В установленном обычном Windows Host проверен полный закрытый раунд с отдельным пакетом. Браузер получил отказ с неверным паролем, вошёл с верным, отметил 15 вручную объявленных номеров. Владелец увидел победителя и архив. После перезапуска браузер восстановил результат без повторного ввода пароля. Сообщения о местах доступны в чате. `roundEvent` — опциональное событие first-party модуля для атомарного сохранения результата. [Решение по доступу и архиву](adr/0016-room-access-and-results.md).

Модуль может перечислить именованные страницы приватной проекции и разрешённые для них роли в `pages`. Курсор приходит третьим аргументом `view`. Изменение страницы обновляет только представление запросившего соединения. Жизненный цикл архива, семантика курсоров и первые проверенные варианты описаны в ADR 0016–0017. Публичный API таймеров, голосований и запуск стороннего кода требуют следующих этапов.
