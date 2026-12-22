# Архитектура Showbase

В публичной Alpha авторитет игры находится в Showbase Host на компьютере организатора. Vercel обслуживает витрину и короткие запросы платформы. Supabase хранит профили, права на игры и регистрации устройств. Cloudflare Worker и Durable Objects обеспечивают поиск соединений и разрешённый WSS-транспорт. [Границы публичной инфраструктуры](adr/0008-public-infrastructure.md)

Игрок входит через сервер Showbase (WSS) сразу, а прямой канал WebRTC до компьютера организатора ищется одновременно. Нашёлся — игра переходит на него, не нашёлся — продолжается через сервер ([ADR 0036](adr/0036-everybody-gets-in.md)). Роли, ревизии и повтор команд одинаковы на обоих путях. Режим включён по решению владельца без отдельного окна ([ADR 0030](adr/0030-direct-mode-profile-rewards-quiz.md)). Итоги раундов, места и аккаунты игроков хранит компьютер организатора, и они переживают сбой ([ADR 0039](adr/0039-results-and-seats.md)). Место отлучившегося ждёт его, дневник сбоев остаётся на том же компьютере ([ADR 0040](adr/0040-late-guests-and-failure-report.md)). Локальное управление и OBS получают состояние у Host. Единственный способ входа в аккаунт платформы — Twitch OAuth с PKCE через основной сайт. Игровые роли и гостевые приглашения проверяет Host. [Решение о входе и переходе](adr/0022-twitch-only-accounts.md)

Публичность стримера зависит от его согласия, свежего присутствия Host и данных Twitch Helix. Фактическая доступность провайдера и полевые результаты приведены в [статусе](STATUS.md). [Аккаунт Twitch](adr/0010-twitch-identity-discovery.md) · [Библиотека Host](adr/0011-native-library.md) · [Допуск и выпуск](adr/0012-public-admission-and-release.md)

## Обязательные границы реализации

Обычный Host 0.4.1 устанавливает Lotomal для локальной игры. Закрытый полевой Host использует отдельный профиль, закреплённые адреса сайта и WSS, регистрацию устройства и одноразовые приглашения. Его комнаты исключены из публичного поиска. Оба установщика используют один пакет Lotomal 0.1.1. [Результат регистрации и отзыва](FIELD_TEST.md)

Showbase применяет модель Steam к распространению интерактивных игр. Организатор устанавливает единый Showbase Host, внутри которого устанавливаются и запускаются модули. Участники и зрители используют браузер без установки приложений. Основной сайт должен поддерживать размещение на Vercel. Центру запрещено исполнять основную игровую логику, генерировать карточки, рассчитывать результаты и хранить авторитетное состояние комнат.

Relay заменяется независимо от сайта, runtime и игровых модулей. Допустимы отдельный сервер и Worker с Durable Objects. Контракт транспорта и сессии должен сохранить модуль игры при смене реализации. После согласия организатора Host первым выбирает WebRTC Data Channels. Это сокращает переменные расходы платформы на игровой трафик. Защищённый режим и явно разрешённый резерв используют заменяемый WSS relay. В direct-only отказ ICE показывается игроку. Центральные функции — сайт, авторизация, каталог, обнаружение комнат и signaling. Платный резерв подключается только после согласования. Режим с раскрытием IP требует явного согласия организатора. Камеры и микрофоны передаются через WebRTC вне Vercel. Центральный медиасервер остаётся опциональным.

Локальные управление организатора и OBS Overlay должны продолжать работать при временной недоступности центра. Сетевой этап требует испытаний нескольких одновременных host и комнат, адресации, восстановления соединений и отсутствия утечек между комнатами. Измерения трафика relay используются для расчёта расходов на 100, 500 и 1000 участников с явным описанием нагрузки и допущений.

Широкий публичный допуск Lotomal требует стабильного локального runtime и полевого раунда между домашним Host и физическим телефоном другого оператора. Обычный Host уже устанавливает first-party пакет для локального розыгрыша. Для полевой приёмки предусмотрены отдельные профиль, закрытые приглашения и отзыв устройства. [Закрытый полевой Host](adr/0021-closed-lotomal-field.md) Работающие компоненты сохраняются. Любая существенная переработка требует обоснования и ADR, готовность определяется реальными проверками. Регистрация и локальное управление описаны в [ADR 0002](adr/0002-room-relay-and-local-control.md). Политика затрат, выбор канала и восстановление описаны в [ADR 0003](adr/0003-direct-game-transport.md).

## 1. Components and ownership

```text
                  Showbase Web (HTTPS)
            catalog / join / game UI / overlay
                       |          |
                 Control API    Relay WSS  <--- outbound WSS --- Host Runtime
                       |          |                                  |
                Central DB     routing only                    SQLite + game module
                  metadata        |                                  |
                                   +--- browser commands/views -------+

 With consent:   Browser <-- WebRTC DataChannel --> Host game transport
                 Later: Browser <-- WebRTC media --> Host/OBS (TURN if necessary)
                 OBS --> Twitch / YouTube / Kick --> mass video audience
```

| Component | Owns | Does not own |
|---|---|---|
| Central control plane | account, device registration, entitlements, catalog, releases, room discovery, short-lived join grants, host presence, limits | game rules, private cards, answers, full event logs, live scores as source of truth |
| Relay | authenticated transient frame routing, connection maps, rate limits, backpressure | rule execution, durable game state, arbitrary HTTP proxy, video by default |
| Host runtime | room authority, commands, module execution, state/revision, player sessions, snapshots, game persistence, role projections | central billing, other hosts' rooms |
| Web | catalog and authorized game UI, local display/cache, reconnect | authoritative outcomes, hidden answers of other roles |
| Host shell | installation, library, process lifecycle, diagnostics, local settings | direct execution of third-party UI with native privileges |
| Media subsystem | device permissions, RTC signaling and media transport, OBS views | spectator broadcast distribution by default |

A host can run one room in MVP, multiple later; a room has exactly one authoritative host process. No distributed consensus or host migration in MVP. Cloud hosting can later use the identical headless runtime on a user VPS. Keep central services independently deployable but begin as modular monolith + long-lived relay process, not dozens of microservices. Standard serverless request functions must not be used as the sole home of long-lived WS connections; verify chosen deployment environment.

## 2. Repo proposal

```text
showbase/
  AGENTS.md
  apps/
    web/                # Next.js or existing justified frontend
    control/            # control API, auth, catalog metadata
    relay/              # long-lived WS router, may be one process with control initially
    host-desktop/       # Tauri shell, introduced after core
    host-cli/           # headless entrypoint for local tests / VPS
  packages/
    protocol/           # schemas, types, versions
    sdk/                # game contracts + test helpers
    host-runtime/       # room execution, permissions, storage, lifecycle
    transport/          # transport interfaces, relay client, later RTC
    storage/            # SQLite host adapter, migrations
    ui/                 # shared player/admin primitives, not game rules
  games/
    test-game/          # minimal vertical slice, private and public state
    lotomal/            # only after source audit / owner-approved behavior spec
    wheel-show/
  tests/                # integration, E2E, load, security
  docs/adr/
  infra/                # local dev, deployment examples; no automatic prod deploy
```

Use pnpm workspace, TypeScript strict, supported Node LTS, lockfile, Vitest (unit/integration), Playwright (web E2E), SQLite on host; PostgreSQL when durable central catalog/auth actually introduced. Next.js for web, Fastify or other small maintained HTTP/WS stack for control/relay. Tauri 2 desktop shell with bundled runtime executable; validate Windows packaging, process supervision and SQLite/native dependency packaging before committing to it. If current repo already has equivalent tools, prefer reuse and ADR. No external paid services needed for local dev. Pin actual current versions at implementation, don't invent versions here.

## 3. Game transport

С версии 0.7 обычное лобби работает так ([ADR 0036](adr/0036-everybody-gets-in.md)): игрок сразу входит через сервер Showbase по WSS, одновременно Host и страница ищут прямой канал WebRTC и переводят на него игру без перерыва. Если прямого пути нет, игрок остаётся на сервере. Правила и карточки в обоих случаях только в Host. Ниже описаны общие требования и режимы, от которых это устройство произошло.

### 3.1 Protected connections and fallback

Public rooms use a TLS WebSocket relay by default to hide host's public IP from participants (relay provider still observes network metadata). Host creates outbound authenticated WSS, no port forwarding. Browser uses HTTPS app + WSS. Relay forwards validated routing envelopes, no game logic. Host processes commands, emits per-recipient views. No arbitrary URL forwarding or open proxy. Baseline can run on a tiny development service, but bandwidth/concurrency still scale with usage; measure before pricing. TLS protects each hop; relay may see payloads. If host-to-browser E2E is needed, design authenticated key agreement and use audited primitives separately, not custom crypto.

Flow: host registers device → host starts local module and persists room → central allocates public code/roomId and binds it to authenticated host connection with lease → browser opens join page → central issues scoped short-lived grant (room, role, audience, expiry, unique jti) → relay validates grant, host validates role/session and accepts or rejects join → host creates participant session/resume proof → snapshot → commands and projected events. Code is discovery only, not admin authorization. Invite grants must be unguessable, expiring, revocable, replay-resistant; administrative invites distinct from public join. Tokens in safe authorization headers/first frame (browser WS limitations) or secure cookies, never query logs; connection limits before auth, short handshake timeout. For OBS, use revocable narrowly scoped overlay credential; if URL-based bootstrap unavoidable, use fragment/one-time exchange and scrub logs, no admin credential.

Host identity key stored in OS secure storage when available; central registration and revocation. Host lease/heartbeat controls public discovery; stale listing removed, but runtime state not deleted. Each reconnect uses epoch/generation to reject stale concurrent host sockets; preserve stable roomId and participant resume identity. Central is allowed to make routing/auth decisions, not authoritative game decisions. Explicit host/relay disconnect messages; stop accepting local changes from disconnected player UI (owner may continue offline IRL). When host reconnects, resync all clients to durable state. Single logical connection per session with replacement semantics. Never require port forwarding.

### 3.2 Consented direct connections

Host and browser adapters use a reliable ordered WebRTC Data Channel. Host authenticates the role before sending SDP. A live signaling lease ties each channel to one host, room and browser. Losing the lease closes its channels and triggers session recovery. The organizer can supply a WSS relay or a host-side TURN/UDP server. Direct-only disables both game-data reserves. [Selection, trust and costs](adr/0003-direct-game-transport.md) Signaling is central, STUN assists discovery, TURN relays blocked paths. Protected rooms use WSS without ICE candidate exchange. Any future protected WebRTC media mode must restrict ICE candidates to relay-only. Direct game connections require explicit consent to IP exposure. Network negotiation and failover must preserve session and revision, not create duplicate effects. For large rooms, per-peer P2P overhead may exceed simple relay; keep relay and fanout options. Transport-neutral SDK; test same command over two adapters. Do not use unauthenticated custom UDP or treat browser as raw TCP client.

Cloudflare Tunnel can be considered for controlled dev/pro deployments; Quick Tunnels are temporary testing, not a production foundation; do not hardcode dependence on third-party free tunnel terms. Managed WebSocket relay is a practical fallback, not free bandwidth. Measure traffic, report direct/relay percentage and egress, cap costs. Public rooms may need rate-limited fanout / cached public view later; never put private views on a shared public channel.

### 3.3 Protocol and recovery

Use explicit version negotiation (supported protocol ranges, game version, SDK version). Commands include roomId, clientCommandId, kind, payload, optional expectedRevision; identity/role derived from authenticated session, never trusted from payload. Server returns ack/reject with command id and revision. Game events carry monotonic revision and per-view stream sequence if filtered; never infer packet loss from hidden events. A new or resumed connection receives its own full snapshot. Negotiated clients receive a smaller revision-based patch computed from their own two authorized projections. A base mismatch triggers reconnection and a full snapshot. Legacy clients receive full snapshots. Heartbeats/timeout/backoff with jitter; bounded queue; resync snapshot on mismatch. ACK after SQLite transaction; replay dedup across host process restarts. Idempotency scoped to room + session + command id, bounded retention aligned with resume policy. No duplicate money/points/game cards after reconnect. No authority changes during fallback.

## 4. Local storage and data

Host SQLite WAL with explicit migrations and transaction boundaries, single writer per room. Store rooms, module ID/version, state/revision, sessions/roles and hashed resume proofs, committed commands/results/dedup, optional event history, timestamps. Version-pinned room; backup/export on owner request; keep secrets off central. Atomic state+revision+dedup commit; after crash between commit and send, next reconnect sees correct state, replay returns prior ACK. Filesystem backups use SQLite-consistent snapshot/backup API, not naive copy of active WAL database. On unsupported version, fail closed; never auto-delete game state. Define retention/deletion controls. Central DB stores catalog, releases, accounts, devices, entitlements, public room metadata, grants/lease data; never use it as game recovery source of truth. Central loss means no new discovery/relay connections; direct connected clients may continue if implementation supports it, local admin/OBS continue locally; don't promise all online sessions survive central outages.

Остановленное лобби снова не открывается. Его папка удаляется через 30 дней или по кнопке в настройках, результаты раундов до этого переносятся в журнал организатора `rounds.jsonl`. Работающее лобби уборка не трогает ([ADR 0037](adr/0037-running-a-show.md)).

## 5. Desktop and content distribution

First test headless host CLI, then Tauri 2 launcher with bundled sidecar/runtime (no user-installed Node/Docker). Native bridge limited to explicit allowlisted calls. Local admin API loopback only, random capability token, Origin checks; never expose raw local service to public internet or unauthenticated pages. Use HTTPS-origin web for remote players; local OBS origin/permissions tested. Show process status, room status, connection mode, participants, health, logs with redaction. Graceful stop and restart with data restore. Windows firewall/Defender/SmartScreen compatibility tested; signed installers/updater for release. Update game/client only when no active room; version pin, atomic install, checksum + trusted signature, rollback. Production keys kept out of repo.

Web may serve first-party game bundles centrally to avoid host asset egress; module package installed locally includes matching runtime and UI version manifest. Public frontend assets are not secrets. For third-party UI later: dedicated isolated origin, sandboxed iframe with reviewed permissions/CSP, narrow postMessage schema + origin/source checks, no ambient platform cookies/secrets or native bridge; mediate camera access via SDK. Don't combine allow-scripts and allow-same-origin on same privileged origin. Signed artifacts attest provenance, not safety. Verify licenses, zip-slip, symlinks, unpack limits, dependency vulnerabilities and review pipeline. No arbitrary install scripts.

## 6. Media subsystem (not required for Lotomal)

Сделано в 1.1 для «Покера»: камеры и микрофоны идут через отдельный процесс на компьютере ведущего (`apps/host-cli/camera-process.ts`), без перекодирования и записи. Страница соединена только с этим компьютером. Игра получает `RoomCameras` из SDK и сама решает, кто смотрит. Причины и измерения — [ADR 0043](adr/0043-poker-and-cameras.md). Ниже исходный план.

HTTPS browser camera/mic permissions; support device choice, mute, camera off, permission denial, reconnect. First small room: 3 players + presenter, separate media from game transport. Host/OBS subscribes to cameras; participant discussion may require small mesh or selective forwarding; prototype actual topology and measure upload/download/CPU. For larger rooms evaluate host-side SFU (e.g. LiveKit) only after networking test; may need public reachable media or TURN. Public rooms relay-only media if IP privacy required (relay costs); direct mode optional. ICE negotiation and TURN credentials short-lived, bandwidth caps. Avoid blanket recording; consent and explicit enablement. OBS Browser Source: separate game overlay and optional camera sources; optional OBS WebSocket control local, scoped, credentials never in public UI. Spectators watch Twitch/YouTube/Kick video; Showbase delivers game data/interactive controls. Respect stream delay, no early answers; viewer voting windows configurable.

## 7. Security and threat model

- Browser players and spectators are untrusted. Validate auth, role, action schema, phase, size, frequency, dedup, room membership on host. Rate-limit joins, commands and signaling on relay/control. Separate read-only overlay role. Protect public code from brute-force abuse; short code not credential.
- Organizers control their own host and can manipulate results. Platform cannot promise independent fairness; no monetary stakes. Developers and modules are untrusted after public SDK release. MVP first-party only; separate process is reliability isolation, not security sandbox. Later evaluate Wasmtime/WASI capability sandbox or verified OS isolation; deny filesystem/network by default, memory/CPU/time/IO quotas; narrow host imports; security review and exploit tests before enabling third-party execution. Separate UI origins. Signing alone insufficient.
- Protect secrets, cameras, session identifiers, admin invites. No remote execution commands from relay, no arbitrary path reads, no shell commands from player data, no auto-execute downloaded code beyond explicitly approved modules. Sanitize names/content and prevent XSS/CSRF/WS hijacking. Audit privileged changes without private data leakage. Rate-limit and revoke compromised devices/keys. Threat model and incident/rollback plan before beta.

## 8. Operational targets and measurements

Initial goals (not guarantees): real 2-browser E2E first, then 100 game-only sessions per room with chosen payload; p95 command-to-view latency <=300ms under declared test conditions, no duplicated committed effects, bounded memory, restore after runtime kill. Then measure 500/1000 in isolated tests; do not advertise capacity without results. Separate media load test. Report host hardware, network, transport, message size/rate, latency p50/p95/p99, CPU/RAM, egress, failure rate, recovery time. Test real different networks including mobile/CGNAT before public beta. Relay costs estimate = measured bytes out per room-hour × expected room-hours × provider egress rate, plus baseline infrastructure; do not assume zero.

Подтверждение прямого канала освобождает гостевой WSS. Устройство организатора сохраняет управляющую связь с relay, которая обеспечивает отзыв. Отдельный проверяемый first-party пакет может быть импортирован из локального файла в обычный Host. Пароль, история и согласованные профили статистики локального Lotomal остаются у организатора. [Установка](adr/0014-local-package-import.md) · [Signaling](adr/0015-release-rtc-signaling.md) · [Пароль и результаты](adr/0016-room-access-and-results.md) · [Статистика и история](adr/0017-local-profile-history.md).
