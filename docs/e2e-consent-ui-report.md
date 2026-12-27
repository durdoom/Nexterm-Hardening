# Nexterm Remote Assist Consent UI — E2E-отчёт (лабораторный контур «Силициум», VM 106)
Дата: 2026-12-27. Проверенный коммит: c1809b0660f9f17c15787485b22d12e48c7c800e (ветка enterprise/remote-assist-consent-ui).

## Методика
- Изолированный инстанс: отдельный cwd /tmp/e2e-nexterm с КОПИЕЙ активной БД (data/nexterm.db), порты 6990/5899/CP 7801; активный dev-сервис 6989 не затрагивался.
- Тестовые учётные записи r0owner/r0emp/r0ts — пароли установлены только в копии БД.
- Авторизация проверялась независимо от UI (прямые API/WS-вызовы).

## Результаты сценариев
| # | Сценарий | Результат |
|---|---|---|
| S1 | Request → Pending | PASS: 201, assistId + consentExpiresIn=120 |
| S2 | Отображение заявки владельцу | PASS: GET /pending отдаёт assistId, requesterId, entryId, reason, consentExpiresAt; чужому юзеру — [] |
| S3 | Approve | PASS: grant без sessionId → 400; с чужой/несуществующей sessionId → 403 «Session does not belong to the consent owner»; с живой сессией владельца на этой же entry → 200, status=active, targetSessionId зафиксирован |
| S4 | WS ticket + Join | PASS: ws-ticket 200 (TTL 120с, path /api/ws/term); join по ticket — авторизация пройдена (term-контекст создан) |
| S4b | Повторное использование ticket | PASS: второй join тем же ticket → close 4003 «Ticket already used or expired» (one-time работает; HTTP-open событие клиента до серверной авторизации — не индикатор) |
| S5 | Deny | PASS: status=denied; ws-ticket после deny → 409 |
| S6 | Revoke | PASS: revoke владельцем → status=ended; join по ранее выданному ticket → 4003 «Assist session is not active» |
| S7 | Expired | PASS: через 125с approve → 410 «Consent window expired»; заявка исчезает из pending |
| N1 | Чужой владелец не видит pending | PASS: [] |
| N2 | decision несуществующего assist | PASS: 404 |
| N3 | revoke не-владельцем/несуществующего | PASS: 404 |
| N4 | request на собственный entry | PASS: 400 «Own entry does not need assistance» |
| N5 | request юзером без доступа к entry | PASS (по дизайну): r0ts — член org R0-CORP-TTEST, entry в той же org → 201. Заявка безвредна: grant только владельцем |
| N6 | ws-ticket чужим юзером | PASS: 400/404 |

## Интерфейсы
- Owner Consent UI: реализован (AssistConsentPanel, входит в коммит c1809b06, сборка проходит).
- Requester Status Widget: ОТСУТСТВУЕТ в клиенте (grep по client/src — только AssistConsentPanel). Зафиксировано как незавершённый элемент фазы.

## Обнаруженные ошибки/наблюдения (не блокирующие)
1. authenticateAssistJoin ветка wsAuth срабатывает при наличии assistId в query и требует sessionToken — выдаёт неочевидный 4001, если клиент шлёт assistId вместе с ticket-путём. Минимальное исправление: в клиенте не передавать assistId при ticket-joinе, либо в wsAuth проверять ticket до assist-ветки.
2. Негативный тест N5: член организации может создать заявку на любой entry своей организации без доступа к самому entry — по дизайну допустимо (решение всё равно за владельцем), но стоит зафиксировать как известное поведение.
3. Пустой HTTP-upgrade «open» у ws-клиента до серверной авторизации — тестовый артефакт, не баг сервера.

## Восстановление состояния
- Dev-сервис nexterm-dev: active, uptime непрерывный с 2026-12-26 14:31 (не перезапускался), ветка enterprise/remote-assist-consent-ui @ c1809b06, порт 6989 отвечает (401 без токена — норма). Переключений ветки/конфигурации не было.
- Изолированный инстанс остановлен, /tmp-артефакты (копия БД, токены, ticket) удалены.

## Неизменность активной БД
- Активная БД /home/arch/Nexterm/data/nexterm.db: в неё не внесено ни одной тестовой записи. Проверки: entry 18 и identity «e2e-assist-ident» в активной БД отсутствуют; bcrypt-хэши r0owner/r0emp/r0ts в активной БД отличаются от тестовых (тестовые только в копии); тестовых audit-записей (reason «E2E ...») в активной БД нет (54 старых из прежних разработок vs 59 в копии, +5 — наши, только в копии).
- SHA256 меняется во времени самим работающим dev-сервисом (heartbeat/sessions) — это штатная активность, не результат E2E.

## Статус
Push и PR не выполнялись. Ожидается отдельное разрешение на push в durdoom/Nexterm-Enterprise. Оставшийся объём фазы: Requester Status Widget.
