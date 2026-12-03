# Roadmap — Showbase

Sequential gates, not calendar promises. Each stage ends with working artifacts, tests and STATUS update. Start with stages 0 and 1. Do not implement later features to hide failures in earlier stages.

| Stage | Deliverables | Gate |
|---|---|---|
| 0. Discovery | repo/environment audit, read-only Lotomal audit if available, parity matrix, threat model, ADRs for transport and module trust, project skeleton | real findings recorded; source blocker explicit; no prod changes |
| 1. Core vertical slice | host CLI, central control/relay, web join, protocol, minimal trusted test-game, local persistence, roles, snapshots, reconnect | real 2-browser E2E, permission/dedup/restart tests, repeatable local launch |
| 2. Networking hardening | authenticated host identity, lease, reconnect/backoff, private invites, safe public relay, rate limits, diagnostics, external networks test, 100-session load target | no exposed host endpoint; measured latency, crash recovery, security failures rejected; external test documented or explicitly blocked |
| 2b. Direct game transport | Browser ↔ Host ordered Data Channel after consent, protected WSS, optional organizer TURN/relay, direct-only mode, private deltas, measured host CPU/RSS/upload at 100/500/1000 | Verify local browser play, recovery after lost ACK, no silent relay, and record central control traffic and cost assumptions. Real home/mobile connectivity remains a separate gate before Lotomal. |
| 3. Desktop launcher | Windows installer, runtime supervision, local admin, install/uninstall first-party module, library, version pinning, rollback, headless mode documented | clean Windows install without Node/Docker/manual ports; create room and join from another device; no destructive update |
| 4. Lotomal | source-based port, IRL operator number entry, lobbies/cards, player parity, overlay where appropriate, parity tests | behavior compared against working Lotomal; user validation before replacing anything; no changes to existing production |
| 5. Wheel Show | separate module, 3 players, IRL/online/hybrid where validated, operator controls, word board and score, spectators, overlay | same runtime with no game-specific core branches; end-to-end completed rounds, private word not leaked |
| 6. Media | small-room cameras/mics, OBS, media consent, TURN/relay-only media privacy, ICE/failover, mobile tests, latency and cost measures | 3 players + presenter on real separate networks, recovery and privacy verified; spectators receive no raw tracks by default |
| 7. Product beta | catalog, accounts, device/library management, real room listing, download/release pipeline, secure first-party packages, UI polish, feedback, onboarding | clean install and show by nontechnical organizer; load/error budgets and support plan; no fake metrics |
| 8. Developer alpha | module templates, test harness, docs, package validator, sandbox prototype, permissions, review process, isolated UI | independently built sample module passes conformance; isolation adversarial tests reviewed; no public executable marketplace until proven |
| 9. Store/Workshop | developer portal, declarative packs first, signed releases, review/rollback, version compatibility, moderation, pricing/payments after approval | legal/payment/security review, revenue/refunds tested, safe distribution, staged launch |

While work is local-only, complete the direct game transport and recovery checks without activating external services. Once authorized, prioritize an approved public HTTPS/WSS stand and the same-room test from a real home ISP and a separate mobile network. Collect RTT, reconnect evidence, privacy observations and relay traffic. The public connectivity result and stable local runtime are gates before the Lotomal port.

## Alpha 0.3 — Community & Design Update

В рабочей ветке собраны новая витрина и нативный Host, добавлены серверная привязка Twitch и каталог эфиров по действующей аренде устройства. Локальный тест с фикстурой провайдера завершает программную часть интеграции. Для продвижения на публичный стенд требуются отдельные origin сайта и relay, применённые на preview миграции, вход в браузере и Host с одним реальным Twitch-аккаунтом, эфир и его исчезновение после отзыва. После этого провести внешний гостевой раунд в реальной сети. Полный статус и измерения приведены в [STATUS.md](STATUS.md).

## Showbase Alpha 0.2 — публичный пилот

Публичные витрина, репозиторий, управляемые аккаунты и отдельный WSS-транспорт проходят собственную приёмку. Для открытия массовой регистрации требуется проверенная доставка писем. До переноса Lotomal необходим подтверждённый полевой раунд с домашнего Host и телефона другого провайдера. [Архитектура и сценарий испытания](adr/0008-public-infrastructure.md)

## Showbase Alpha 0.1 — пользовательский срез этапа 3

Этап 2b принят на локальном стенде. По запросу владельца витрина, аккаунты и библиотека из продуктового этапа развиваются параллельно с Windows-клиентом и сетевыми испытаниями. Готовность фиксируется для конкретного способа запуска.

| Направление | Ворота |
|---|---|
| Сайт и локальная платформа | Каталог и поиск, честные статусы выпуска, рабочее скачивание, аккаунт и библиотека, гостевой вход в запущенное лобби, мобильный Playwright |
| Showbase Host | Установка без отдельного Node, установка и удаление доверенного модуля, лобби из UI, игра и восстановление, фактические снимки нативного окна |
| Экономия трафика | Свой TURN с исключённым прямым путём, авторизованный HTTPS rendezvous, короткая подписка Broadcast только на signaling, сохранение отзывов и изоляции |
| Публичное испытание | Разрешение владельца на бесплатный стенд, HTTPS/WSS с домашнего и мобильного интернета, измерение ICE, трафика и reconnect. После этого — согласование переноса Lotomal |
| Доставка выпусков | До публичного релиза проверяем чистую Windows, подпись, восстановление при обновлении с предыдущего выпуска и полный цикл загрузки реального пакета из GitHub Releases |

Состояние браузерных, нативных и сетевых проверок приведено в [STATUS.md](STATUS.md).

## Stage 1 tasks in order

- Workspace scripts, strict types and shared protocol schemas; write ADR for host authority and relay-first path.
- Minimal test-game: score/counter plus a private per-player value, owner start, player action, spectator/overlay read-only. No fake Lotomal.
- Host runtime: room lifecycle, serialized command processing, local SQLite transaction, session resume and separate projections.
- Control/relay: device authentication (development credentials only for local mode), room registration/lease, join grants, outbound host socket, browser relay routing. Public deployment disabled until hardened.
- Web: enter code, nickname, connect, see view, issue permitted command, reconnect state. Admin/test role through separate authorized invite.
- Integration/E2E: two real browser contexts, action updates, role denial, secret view test, duplicates, disconnect and process restart.
- Document commands, run CI checks, record actual outcomes and the first remaining blocker.

## MVP definition

MVP for invited testers = secure central directory/relay + installable Windows host + browser clients + source-compatible Lotomal and Wheel Show as independent games, usable IRL, optional spectators and OBS overlay. Game Data Channels are a pre-Lotomal gate. Cameras have their own later beta gate. Minimize platform egress per room-hour, keep site, catalog, identity, discovery and signaling central, and require approval before any paid service. Paid store and third-party executable modules are not MVP requirements. First engineering milestone is Stage 1, not the whole MVP.

## Decisions to revisit with owner

Exact Lotomal rules and source path, original game branding, wheel-show rules/final/prizes, public vs private rooms and moderation, domain and relay provider/budget, desktop targets beyond Windows, public SDK license/business terms, payment jurisdictions. Do not invent these or block independent development. Make reversible defaults and label them.

## 3 декабря 2026 · ворота Alpha 0.3 и локальная Alpha 0.4

1. Тестовая витрина Vercel развернута. Для полноценного OAuth-preview нужны изолированные конфигурации аккаунтов и relay. Подтвердить реальный вход на сайте и в установленном Host, перезапуск, выход, отзыв и сохранение библиотеки при связывании. Провести эфир с согласившимся владельцем канала.
2. Выполнить [полевую проверку](FIELD_TEST.md), проверить сортировку по действующему открытому лобби и исчезновение офлайн-канала. Отдельно сверить биллинг и опубликованный подписанный манифест обновления. Только после приёмки разрешается разместить 0.3 в main и проверить фактическое обновление с 0.2 через публичный канал.
3. Локальный Lotomal доступен в изолированной ветке. Завершить [матрицу паритета](LOTOMAL_AUDIT.md), включая пароль, архив результатов и пользовательские сценарии на физических устройствах. До этого публичный магазин сообщает о разработке.

3 декабря 2026. В рабочей ветке достигнут локальный рубеж — переносимость отдельного пакета, полный ручной раунд, восстановление и освобождение гостевых WebSocket при прямой игре. Следующая внешняя проверка: открытая HTTPS/WSS-комната между домашней и мобильной сетью. Проверка Twitch требует выделенного preview и аккаунта с согласием. Принятие дизайна, публичный выпуск Lotomal, публичный SDK и Showbase Media учитываются отдельно. [Измерения](STATUS.md) · [Варианты интерфейса](DESIGN_SYSTEM.md).
