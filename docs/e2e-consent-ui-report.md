# Nexterm Remote Assist Consent UI — сводный E2E-отчёт (лабораторный контур «Силициум», VM 106)

Дата: 2026-12-28. Ветка: enterprise/remote-assist-consent-ui. Итоговый проверенный HEAD: cf0e15cd (до документационного коммита).
Историческая база первоначального этапа: c1809b06 — отчёт того этапа сохранён ниже в разделе «Исторические результаты этапа c1809b06».

## Этапы реализации

| Этап | Коммит | Содержание |
|---|---|---|
| Consent UI (первый этап) | c1809b06 | Owner Consent Panel (pending-заявки, session-bound grant/deny), Requester Status Widget (AssistStatus), ticket-based WS join |
| Приёмка D-3 сервер | 2a26e250 | Requester status widget, ticket-based WS join fix (принято владельцем) |
| D-2 + viewer cleanup | 2a1f93b2 | Очистка viewer при терминальных исходах: one-time close reporting, терминальные close-коды, без авто-reconnect, per-user assist id store; D-2 restore с серверной верификацией |
| Owner Revoke UI | 5e955f69 | Панель активных assistance-сессий владельца (entry / requester / статус / Revoke); GET /api/assist/active, getActiveForOwner |
| D-3 сервер | e2e2fef5 | Revoke закрывает viewer-WebSocket, ws auth assist binding, participant tracking |
| i18n + документация | cf0e15cd | Локализация consent/assist строк (EN/RU), e2e-отчёт |

## Методика
- Изолированный инстанс: отдельный cwd /tmp/e2e-nexterm с КОПИЕЙ активной БД, отдельный набор портов (6990/6991/5899, CP 7801); активный dev-сервис (6989/7800) не затрагивался.
- Тестовые учётные записи r0owner/r0emp/r0ts — пароли только в копии БД.
- Клиентские проверки — через реальный UI в браузере; серверные — прямыми API/WS-вызовами.

## Итоговые результаты сценариев (приёмка владельцем 28.12)

| # | Сценарий | Результат |
|---|---|---|
| 1 | Request → Approve → Join → Revoke (полный цикл) | PASS |
| 2 | Viewer закрывается после Revoke | PASS |
| 3 | После Revoke новые данные не поступают (сервер завершает WS) | PASS |
| 4 | Owner SSH session продолжает работать после Revoke | PASS |
| 5 | Viewer показывает Ended, очищает локальное состояние | PASS |
| 6 | Повторный join невозможен | PASS |
| 7 | Deny закрывает viewer, отображает Denied | PASS |
| 8 | Expired закрывает viewer, отображает Expired | PASS |
| 9 | Временная потеря сети (SIGSTOP 15с) не отображается как Revoke | PASS |
| 10 | Повторный вход requester восстанавливает заявку через серверный API | PASS |
| 11 | D-2 restore без ручной установки localStorage (реальная заявка + reload) | PASS |

## Компоненты

- **Owner Consent UI**: реализован. Pending-заявки: entry, requester, reason, срок; grant с выбором живой сессии владельца (session-bound); deny.
- **Owner Revoke UI**: реализован. Активные сессии владельца: целевой entry, requester, статус, действие Revoke; после revoke — обновление статуса, удаление из списка, завершение viewer у requester.
- **Requester Status Widget**: реализован (AssistStatus). Статусы pending/approved/active/ended/denied/expired; восстановление после reload через GET /api/assist/:id.
- **Ticket Join Fix**: реализован. One-time ws-ticket (TTL 120с), повторное использование → close 4003; assistId не передаётся при ticket-join.
- **D-1 (устаревшие join-вкладки)**: серверный reject подтверждён (фиктивный sessionId → 403), клиентский фильтр living-session подтверждён. См. ограничения.
- **D-2 (restore)**: реализован, восстановление состояния заявки сервер-верифицировано.
- **D-3 (revoke)**: реализован. Revoke завершает передачу данных по установленному viewer WebSocket; новые подключения блокируются; SSH-сессия владельца не затрагивается.
- **Read-only viewer**: реализован. RESIZE и иные управляющие сообщения не попадают в текст xterm viewer; служебные события отделены от терминального вывода.
- **RBAC R1**: 26 PASS / 0 FAIL (приёмо-сдаточные прогоны, принято 27.12).

## Исторические результаты этапа c1809b06

Сохранено из первоначального прогона (коммит c1809b06, 2026-12-27); часть пунктов с тех пор реализована — см. разделы выше.

| # | Сценарий | Результат |
|---|---|---|
| S1 | Request → Pending | PASS: 201, assistId + consentExpiresIn=120 |
| S2 | Отображение заявки владельцу | PASS: GET /pending отдаёт assistId, requesterId, entryId, reason, consentExpiresAt; чужому юзеру — [] |
| S3 | Approve | PASS: grant без sessionId → 400; с чужой sessionId → 403; с живой сессией владельца → 200, status=active, targetSessionId зафиксирован |
| S4 | WS ticket + Join | PASS: ws-ticket 200 (TTL 120с, path /api/ws/term) |
| S4b | Повторное использование ticket | PASS: close 4003 «Ticket already used or expired» |
| S5 | Deny | PASS: status=denied; ws-ticket после deny → 409 |
| S6 | Revoke (серверная часть) | PASS: revoke → status=ended; join по выданному ticket → 4003 |
| S7 | Expired | PASS: через 125с approve → 410; заявка исчезает из pending |
| N1–N6 | Негативные: чужой pending, неизвестный assist, revoke не-владельцем, request на свой entry, request без доступа к entry, чужой ws-ticket | PASS |

Наблюдения этапа c1809b06 (частично устранены в последующих коммитах):
1. wsAuth assist-ветка требовала sessionToken при assistId в query — устранено ticket-based join (2a26e250).
2. N5: член org может создать заявку на entry своей org без доступа к entry — по дизайну (решение за владельцем); зафиксировано как известное поведение.
3. Пустой HTTP-upgrade «open» у ws-клиента до серверной авторизации — тестовый артефакт.

## Остаточные ограничения

- **D-1 UI-negative-case**: серверный reject и клиентский фильтр подтверждены; полный UI-negative-case («No matching live session» в реальном UI) не покрыт end-to-end — session restore автоматически поднимает owner-сессию в тестовом окружении. Зафиксировано как ограничение тестового покрытия, не блокирующее приёмку.
- **D-4 polling throttling**: AssistStatus polling не троттлится. Отложено как отдельная техническая задача, в объём фазы не входит.

## Неизменность активной среды
- Активная БД /home/arch/Nexterm/data/nexterm.db не содержала тестовых записей (проверено на этапе c1809b06 и повторно на D-3).
- Dev-сервис 6989/7800 не перезапускался, ветка не переключалась; E2E-инстансы останавливались штатно.

## Статус
Ветка опубликована в durdoom/Nexterm-Enterprise; открыт PR #26 (enterprise/remote-assist-consent-ui → main). Merge — только по отдельной приёмке владельца.
