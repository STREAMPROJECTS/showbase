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

## Core and functional tests

- [ ] Host starts on local machine, registers a room by outbound connection, provides join link/code; no central game reducer or authoritative game DB.
- [ ] Two real browser contexts join the same room (separate sessions), see role-appropriate state, and observe correct committed changes. Guest flow does not require account installation.
- [ ] Owner/admin/player/spectator/overlay permissions separated. Wrong room ID, forged role, expired grant, reused single-use invitation, revoked device, unauthorized action rejected.
- [ ] Participant's private value is absent from other participants, public overlay, browser asset bundle, and logs. Test raw serialized responses and WS frames, not merely DOM visibility.
- [ ] Malformed payload, oversized frame, stale revision, invalid phase, wrong version, rate-limit violations have explicit errors and no state mutation.
- [ ] Duplicate command before/after ACK and host process restart has exactly one committed effect; crash between commit and send recovers correct state. Two conflicting commands serialized; failed DB transaction not acknowledged.
- [ ] Browser refresh/reconnect restores same player/card/session; old socket and stale host epoch invalidated. Reconnect sync to actual revision; bounded queue/backoff; no double join.
- [ ] Relay restart, host loss, central outage and owner local offline mode behave as documented; public stale room is marked unavailable; no silent data loss; local state not deleted.
- [ ] Module state, timer intents (when supported), pause/resume and version migration tested; unsupported version fails safely. Backups/restoration tested.
- [ ] Same create/join/control/spectate/overlay code works for two real game modules; game-specific rules not in shared runtime.

## Lotomal parity gate

- [ ] Read-only source audit and behavior matrix created; test existing room lifecycle, card issuance/uniqueness and actual win logic, number selection from IRL draw, correction behavior where present, start/end, repeated join, multiple players, state restore. Do not assume details not observed.
- [ ] Existing visual/interaction behavior and admin flow compared with new module on matching scenarios; differences listed and owner-approved before replacement.
- [ ] Existing production infrastructure/code/state untouched. No replacement or deployment without explicit approval.

## Wheel Show gate

- [ ] Three player slots, presenter/operator separation, IRL physical sector input, online host-determined result, selected mode enforced. Repeated spin/letter rejected as rules require. Turn order, score, special sectors, incorrect answers, round finish and pause/correction validated against agreed rules.
- [ ] Secret word and future questions never appear in player/spectator/overlay payloads; public board opens only allowed letters.
- [ ] Reconnect preserves active player and current round; overlay reflects committed state. Spectator interaction cannot change score or act for active player.

## Network, media, installer

- [ ] Real cross-network test: separate home ISPs, mobile network and CGNAT/restricted networks if available; no manual router config; test TLS and browser permissions on real HTTPS origin. Document ISP/device/browser, not exact personal IP.
- [ ] Public protected mode does not disclose host public IP to participants through page/API/ICE candidates; direct mode warning and opt-in. Test TURN-only path, TURN outage and fallback; no automatic unsafe downgrade.
- [ ] For video: three players + presenter, camera permission denied/allowed, device selection, mute, camera toggle, reconnect, OBS capture and audio; no raw media tracks to ordinary spectators; no recording by default.
- [ ] Windows clean machine install, no Node/Docker requirement, startup/shutdown/tray, runtime crash restore, firewall behavior, signed release/updates, rollback, no update while room active. Linux headless later. If unavailable locally, explicitly BLOCKED, not PASS.
- [ ] E2E on mobile Safari/Chrome and desktop Chrome/Edge/Firefox; layout, focus, keyboard, error/offline states, reduced motion. OBS browser source works in real OBS, not just Chrome.

## Load and economics

- [ ] Reproducible isolated load test: 2 then 100 game-only connections, later 500/1000; realistic join bursts, periodic updates and disconnect churn. Record hardware, RTT, message sizes/rates, p50/p95/p99, host/relay CPU/RAM, network usage, lost/duplicate effects, errors and recovery. Initial target p95 <=300 ms at 100 sessions under explicitly declared conditions; no unbounded memory/queues. Revisit target if evidence requires ADR.
- [ ] Separate media load test and actual relay bandwidth/cost estimates. No claims of zero infrastructure cost or guaranteed capacity. Don't run tests against a public provider without authorization.

## Security / release checklist

- [ ] Secrets absent from git, logs, bundles and shared URLs; auth/WS origin checks, replay resistance, revocation, TLS, CSRF/XSS safeguards, rate and frame limits, no open proxy.
- [ ] Module install validates versions, trusted signature and checksums, archive traversal/symlink/size attacks, no arbitrary scripts. First-party only before independently reviewed sandbox. Test filesystem/network/native bridge access denial for untrusted modules before public release. Dedicated third-party UI origin and capability isolation. A signature alone does not establish safety.
- [ ] No production payment, stake, or real money prize functionality without approval/legal review. No copied TV brands/media without license.
- [ ] CI typecheck, lint, unit/integration/E2E/build; README reproducible; status updated; no mock UI controls presented as working.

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
