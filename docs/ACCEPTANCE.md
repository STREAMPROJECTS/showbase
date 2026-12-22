# Приёмка Showbase

Отчёт связывает **PASS**, **PARTIAL**, **BLOCKED** или **NOT TESTED** с SHA, командой, фактической средой и наблюдаемым результатом. Публичный адрес служит испытательным стендом владельца. [Фактические результаты](STATUS.md)

Для закрытого Lotomal отдельно фиксируются участники, которые действительно находились в другой сети. В декабрьском испытании внешний Chrome наблюдал завершённый раунд и восстановил результат, два игрока вводили ходы в разных браузерных контекстах на компьютере организатора. Физический розыгрыш с игроком в мобильной сети имеет [собственный сценарий](LOTOMAL_FIELD.md).

| Сценарий | Достаточное подтверждение |
| --- | --- |
| Стенды в CI | Прогон «Field stands» зелёный на том же SHA: сети, шесть браузеров, OBS, вечер. Это стенд: настоящую домашнюю и мобильную сеть он не заменяет, в отчёте такие результаты указываются отдельно. |
| Сайт и клиент | Открыть основной домен, сверить SHA с публичным EXE, установить скачанный модуль, создать лобби и довести раунд. Для интерфейса приложить снимки реальных экранов до и после. |
| Изоляция и релиз | Windows CI обязателен на интегрируемом SHA. Сверить ограничения main, происхождение байтов, подписанный манифест, отсутствие распознанных секретов и локальных данных в поставке. |
| Авторизация и эфиры | Новые аккаунты и новые сессии открываются только через Twitch. При выключенном провайдере сайт и Host объясняют недоступность, устаревшие формы и API не выдают сессию. Реальный согласившийся Twitch-аккаунт входит на сайте и в Host. Канал появляется при активном Host и подтверждённом LIVE, исчезает при окончании эфира, потере присутствия или отзыве согласия. |
| Домашняя и мобильная сеть | Физический телефон, выключенный Wi-Fi, подтверждённый ход, обрыв, повтор входа, прежние роль и результат. Отметить фактический транспорт и отдельно согласие организатора на прямую связь. |
| Lotomal | Ведущий тянет физический бочонок, оператор вводит и исправляет число, два игрока видят только свои карточки. После восстановления подтверждаются победа, журнал, зритель и OBS. |
| Wheel Show | Владелец принимает спецификацию и критерии для трёх режимов. Секретное слово доступно только разрешённым ролям. |

Отметки ниже сверены 22 декабря 2026 года, версия 0.9.2. PASS означает, что проверка идёт сама на GitHub при каждом изменении.

## Core and functional tests

- [x] Host starts on local machine, registers a room by outbound connection, provides join link/code; no central game reducer or authoritative game DB.
  **PASS:** `browser.e2e`, `alpha.e2e`, стенд Cloudflare.
- [x] Two real browser contexts join the same room (separate sessions), see role-appropriate state, and observe correct committed changes. Guest flow does not require account installation.
  **PASS:** `browser.e2e`, `engines` в шести браузерах.
- [x] Owner/admin/player/spectator/overlay permissions separated. Wrong room ID, forged role, expired grant, reused single-use invitation, revoked device, unauthorized action rejected.
  **PASS:** `runtime.test`, `network`, `browser.e2e`.
- [x] Participant's private value is absent from other participants, public overlay, browser asset bundle, and logs. Test raw serialized responses and WS frames, not merely DOM visibility.
  **PASS:** `runtime.test`, `lotomal-original.e2e`, `wheel-room.test`: кадры WS и ответы, не только экран.
- [x] Malformed payload, oversized frame, stale revision, invalid phase, wrong version, rate-limit violations have explicit errors and no state mutation.
  **PASS:** `runtime.test`, `relay-checks`, `wheel-room.test`.
- [x] Duplicate command before/after ACK and host process restart has exactly one committed effect; crash between commit and send recovers correct state. Two conflicting commands serialized; failed DB transaction not acknowledged.
  **PASS:** `rtc.e2e`, `runtime.test`, `review-regressions`.
- [x] Browser refresh/reconnect restores same player/card/session; old socket and stale host epoch invalidated. Reconnect sync to actual revision; bounded queue/backoff; no double join.
  **PASS:** `long-lobby`, `engines`, `refusal`.
- [x] Relay restart, host loss, central outage and owner local offline mode behave as documented; public stale room is marked unavailable; no silent data loss; local state not deleted.
  **PASS:** `wheel.e2e`, `rtc.e2e`, `long-lobby`.
- [ ] Module state, timer intents (when supported), pause/resume and version migration tested; unsupported version fails safely. Backups/restoration tested.
  **PARTIAL:** пауза, таймеры и отказ от чужой версии проверены; копию папки данных организатор делает сам.
- [x] Same create/join/control/spectate/overlay code works for two real game modules; game-specific rules not in shared runtime.
  **PASS:** Lotomal, «Своя игра», «Поле чудес» на одном runtime.

## Lotomal parity gate

- [x] Read-only source audit and behavior matrix created; test existing room lifecycle, card issuance/uniqueness and actual win logic, number selection from IRL draw, correction behavior where present, start/end, repeated join, multiple players, state restore. Do not assume details not observed.
  **PASS:** [LOTOMAL_AUDIT](LOTOMAL_AUDIT.md), `lotomal.test`, `lotomal-original.e2e`.
- [ ] Existing visual/interaction behavior and admin flow compared with new module on matching scenarios; differences listed and owner-approved before replacement.
  **PARTIAL:** страницы оригинала играются как есть; отдельного согласования списка отличий не было.
- [x] Existing production infrastructure/code/state untouched. No replacement or deployment without explicit approval.
  **PASS:** рабочий Lotomal не изменялся.

## Wheel Show gate

- [x] Three player slots, presenter/operator separation, IRL physical sector input, online host-determined result, selected mode enforced. Repeated spin/letter rejected as rules require. Turn order, score, special sectors, incorrect answers, round finish and pause/correction validated against agreed rules.
  **PASS:** `wheel-rules.test`, `wheel-room.test`, `wheel.e2e`.
- [x] Secret word and future questions never appear in player/spectator/overlay payloads; public board opens only allowed letters.
  **PASS:** `wheel-room.test`, `wheel.e2e`.
- [x] Reconnect preserves active player and current round; overlay reflects committed state. Spectator interaction cannot change score or act for active player.
  **PASS:** `wheel.e2e`, `wheel-room.test`.

## Network, media, installer

- [ ] Real cross-network test: separate home ISPs, mobile network and CGNAT/restricted networks if available; no manual router config; test TLS and browser permissions on real HTTPS origin. Document ISP/device/browser, not exact personal IP.
  **PARTIAL:** живые вечера 22 декабря 2026: ведущий за домашним роутером без настройки, действующий HTTPS-сайт, гости Chrome, Firefox, Edge и Chrome на Android из сетей GitHub, напрямую и через сервер. Мобильные операторы, вторая домашняя сеть и физические телефоны не проверены, для них есть стенд `field-net`.
- [ ] Public protected mode does not disclose host public IP to participants through page/API/ICE candidates; direct mode warning and opt-in. Test TURN-only path, TURN outage and fallback; no automatic unsafe downgrade.
  **PARTIAL:** защищённый режим и TURN: `turn.e2e`, `browser.e2e`. По [решению владельца](adr/0030-direct-mode-profile-rewards-quiz.md) основной путь прямой.
- [ ] For video: three players + presenter, camera permission denied/allowed, device selection, mute, camera toggle, reconnect, OBS capture and audio; no raw media tracks to ordinary spectators; no recording by default.
  **ВНЕ ПЛАНА:** по решению владельца общение только голосом.
- [ ] Windows clean machine install, no Node/Docker requirement, startup/shutdown/tray, runtime crash restore, firewall behavior, signed release/updates, rollback, no update while room active. Linux headless later. If unavailable locally, explicitly BLOCKED, not PASS.
  **PARTIAL:** установка на чистую Windows GitHub без Node, сбой, откат, обновление: CI. Брандмауэр обычного компьютера не проверен.
- [ ] E2E on mobile Safari/Chrome and desktop Chrome/Edge/Firefox; layout, focus, keyboard, error/offline states, reduced motion. OBS browser source works in real OBS, not just Chrome.
  **PARTIAL:** `Field stands`: Android, WebKit на Linux, Firefox, Edge, OBS 32 и 33. Телефоны эмулированные. Safari и iPhone прошли на 0.9.2, для 1.0.0 не проверены: машины Mac не используются по решению владельца.

## Load and economics

- [ ] Reproducible isolated load test: 2 then 100 game-only connections, later 500/1000; realistic join bursts, periodic updates and disconnect churn. Record hardware, RTT, message sizes/rates, p50/p95/p99, host/relay CPU/RAM, network usage, lost/duplicate effects, errors and recovery. Initial target p95 <=300 ms at 100 sessions under explicitly declared conditions; no unbounded memory/queues. Revisit target if evidence requires ADR.
  **PARTIAL:** [прямой канал](DIRECT_LOAD.md), [сервер](RELAY_LOAD.md), `worker-capacity`: 500 гостей в одной комнате.
- [ ] Separate media load test and actual relay bandwidth/cost estimates. No claims of zero infrastructure cost or guaranteed capacity. Don't run tests against a public provider without authorization.
  **NOT TESTED:** не проверено.

## Security / release checklist

- [x] Secrets absent from git, logs, bundles and shared URLs; auth/WS origin checks, replay resistance, revocation, TLS, CSRF/XSS safeguards, rate and frame limits, no open proxy.
  **PASS:** проверка секретов в CI, `network`, `worker-rotation`, `platform-api`.
- [ ] Module install validates versions, trusted signature and checksums, archive traversal/symlink/size attacks, no arbitrary scripts. First-party only before independently reviewed sandbox. Test filesystem/network/native bridge access denial for untrusted modules before public release. Dedicated third-party UI origin and capability isolation. A signature alone does not establish safety.
  **PARTIAL:** подпись, суммы и состав пакета проверяются; сторонние модули запрещены до изоляции.
- [x] No production payment, stake, or real money prize functionality without approval/legal review. No copied TV brands/media without license.
  **PASS:** платежей и призов нет.
- [x] CI typecheck, lint, unit/integration/E2E/build; README reproducible; status updated; no mock UI controls presented as working.
  **PASS:** `Showbase`, `Field stands`; каждая кнопка нажимается стендом `every control`.

## Report template

```
Stage / commit:
Working features:
Commands run and results:
Real environment/network tested:
Not run / blockers:
Known limitations / assumptions:
Next action:
```
