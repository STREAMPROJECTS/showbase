# Showbase · этапы развития

## Дорога до 1.0.0

Одобрена владельцем 18 декабря 2026 года («Начинай 0.6»). Ручная проверка владельца не является условием следующей версии.

| Версия | Содержание |
| --- | --- |
| 0.6, надёжность | Стенды в CI: раздельные сети, другие браузеры и телефоны, OBS, длинное лобби. Связь каждого игрока. Готовность к эфиру. [ADR 0035](adr/0035-field-stands-and-readiness.md) |
| 0.7, проведение шоу | Репетиция без публикации, операторы, общая сцена OBS, уборка старых комнат, вход из любой сети. Отдельно не выпускалась, вошла в 0.8.0. [ADR 0036](adr/0036-everybody-gets-in.md), [ADR 0037](adr/0037-running-a-show.md) |
| 0.8, «Поле чудес» | [Правила](WHEEL_SHOW.md), [ADR 0038](adr/0038-wheel-show.md). Спорные места решены по умолчанию и показываются владельцу. |
| 0.9 | Только исправления: вход и игра за провайдером, который замораживает соединения, сохранность результатов и мест, находки двух независимых ревью. [ADR 0039](adr/0039-results-and-seats.md) |
| 0.9.1 | Ошибки 0.6–0.9, найденные повторной проверкой, и отчёт о сбое одной кнопкой. [ADR 0040](adr/0040-late-guests-and-failure-report.md) |
| 0.9.2 | Библиотека работает на сайте и в программе одной кнопкой. Все игры проверяются на том самом коде сервера, который опубликован |
| 1.0.0 | Стенды зелёные, настоящие комнаты на действующем сайте доиграны до конца, в том числе с падением программы посреди каждой игры. Комнаты провели сценарии и один настоящий аккаунт, без зрителей. [ADR 0041](adr/0041-live-evenings.md). Пройден путь новичка: сайт, установка, первый запуск, удаление. [ADR 0042](adr/0042-first-visit.md) Опубликована 23 декабря 2026 года. |
| 1.1.0 | «Покер» с веб-камерами, четвёртая игра: [правила](POKER.md), [ADR 0043](adr/0043-poker-and-cameras.md). Настройки программы одним списком. Неудобные места всех экранов. Опубликована 23 декабря 2026 года |
| 1.1.1 | Короткая заминка сети не выбрасывает игрока. [ADR 0044](adr/0044-short-silence.md). Опубликована 23 декабря 2026 года |

SDK, обновление игр отдельно от клиента и Workshop — после 1.0.

## Рабочая Alpha и ближайшая приёмка

Основной сайт служит испытательной площадкой владельца. Готовность каждой функции подтверждается на указанном в отчёте коммите и в конкретной сети. [Работающий сайт](https://showbase-swart.vercel.app/) · [Результаты](STATUS.md)

Для допуска Alpha 0.5 нужен полный вход через Twitch на сайте и в Windows Host, переход подтверждённого эфира LIVE → offline, закрытый полевой раунд финальной сборки и физический телефон. Политику единственного провайдера, гостевой вход и техническую приёмку установщика можно выпускать независимо. [Критерии](ACCEPTANCE.md)

Для Alpha 0.4.1 пройдены выпуск Windows-клиента и программная репетиция закрытого Lotomal. Ближайший полевой шаг владельца — [ручной раунд с телефона через мобильного оператора](LOTOMAL_FIELD.md). Согласование Wheel Show и восстановление настроек приложения Twitch можно вести параллельно.

| Очередь | Результат, позволяющий перейти дальше |
| --- | --- |
| 1. Безопасность и выпуск | Обязательный Windows CI в main, защита истории, проверка происхождения и подписи скачанного обновления. Смена Worker допускается после окончания действующих аренд с готовым откатом. |
| 2. Twitch | Один согласившийся организатор входит с сайта и из Host, связывает и отзывает аккаунт. Публичный эфир появляется только при согласии, свежем Host и LIVE от Helix, затем исчезает. |
| 3. Реальные сети | Домашний Host и физический телефон проводят ход, теряют связь и восстанавливают состояние. Отдельно проверяются WSS, прямой режим с согласием, разрешённый резерв и собственный TURN. |
| 4. Lotomal | Закрытый пилот подтверждает ручной розыгрыш, отмену и победу, отдельные карточки, восстановление, зрителя и OBS. После этого можно решать вопрос публичного допуска. |
| 5. Интерфейс | Владелец получает действующий сайт и обычный установщик. Реальные снимки, доступность и проверка пути от установки до лобби сопровождают выпуск. |
| 6. «Поле чудес» | Сделано в 0.8: [правила](WHEEL_SHOW.md). Осталось настоящее шоу с людьми. |

Работы в независимых областях идут параллельно. Расширение каталога сторонним исполняемым кодом, медиасервер и платежи имеют собственные последующие этапы.

## Долгосрочная последовательность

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

## MVP definition

MVP for invited testers = secure central directory/relay + installable Windows host + browser clients + source-compatible Lotomal and Wheel Show as independent games, usable IRL, optional spectators and OBS overlay. Game Data Channels are a pre-Lotomal gate. Cameras have their own later beta gate. Minimize platform egress per room-hour, keep site, catalog, identity, discovery and signaling central, and require approval before any paid service. Paid store and third-party executable modules are not MVP requirements.

## Decisions to revisit with owner

Exact Lotomal rules and source path, original game branding, wheel-show rules/final/prizes, public vs private rooms and moderation, domain and relay provider/budget, desktop targets beyond Windows, public SDK license/business terms, payment jurisdictions. Do not invent these or block independent development. Make reversible defaults and label them.


[Архив решений предыдущих Alpha](STATUS-ARCHIVE.md)
