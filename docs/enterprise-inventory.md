# Инвентаризация Enterprise-разработки (VM 106, ~/Nexterm, ветка enterprise/remote-assist-consent-ui)

Обновлено: 2026-12-28 (после D-3 и публикации PR #26). Актуальный HEAD: cf0e15cd + документационный коммит.

| # | Направление | Состояние | Коммиты/файлы | Тесты | Осталось | Примечание |
|---|---|---|---|---|---|---|
| 1 | Corporate RBAC R1 | ЗАВЕРШЕНО, принято владельцем 27.12 | 8aad90f5, 3cc02304, 3fd4d3eb; server/controllers/role.js, permission.js, migrations 0060/0061 | приёмо-сдаточные 26 PASS / 0 FAIL | — | Принято |
| 2 | D4/D5 | ЗАВЕРШЕНО, принято | 73cf2197 и др.; routes/users.js, organization.js | runtime-прогоны | — | Принято |
| 3 | Agents + Enrollment | AG-1: tenant-aware MVP (не завершено полностью) | routes/agent.js, agentEnroll.js, migration 0062, controllers/agent.js | tests/agents/agents_e2e.cjs (24 PASS), lifecycle-частично | org-binding, tenant isolation, rate limit (429), audit-события; deviceLink/mTLS/Entry-binding отложены (AG-1) | Не объявлять закрытым |
| 4 | Remote Assist API/WS | ЗАВЕРШЕНО | request/pending/decision/revoke/state/ws-ticket; TTL 120с/120с/2h/15m; one-time ticket, session-binding; participant tracking; audit; server/lib/remoteAssist.js, routes/remoteAssist.js, middlewares/wsAuth.js, utils/sessionParticipant.js | серверные e2e пройдены | — | См. docs/e2e-consent-ui-report.md |
| 5 | Owner Consent UI | ЗАВЕРШЕНО | AssistConsentPanel (pending: grant session-bound / deny); панель активных сессий с Revoke (5e955f69) | UI e2e пройдены | — | Принято 28.12 |
| 6 | Requester Status Widget | ЗАВЕРШЕНО | AssistStatus (pending/approved/active/ended/denied/expired; восстановление через GET /api/assist/:id) | UI e2e пройдены | — | Принято 28.12 |
| 7 | Viewer cleanup + Revoke (D-3) | ЗАВЕРШЕНО | 2a1f93b2, e2e2fef5: терминальные close-коды, без авто-reconnect; revoke закрывает viewer WS, новые подключения блокируются, SSH владельца не затронут | e2e 11 PASS | — | Принято 28.12 |
| 8 | D-2 restore | ЗАВЕРШЕНО | 2a1f93b2: восстановление заявки после reload, серверная верификация | e2e PASS | — | Принято 28.12 |
| 9 | D-1 stale join-вкладки | ЧАСТИЧНО (ограничение покрытия) | серверный reject (403) + клиентский фильтр living-session подтверждены | полный UI-negative-case не покрыт e2e | UI-negative-case покрытие | Ограничение тестового покрытия, не блокирующее |
| 10 | D-4 polling throttling | НЕ РЕАЛИЗОВАНО (отложено) | — | — | throttling AssistStatus | Отдельная техническая задача |
| 11 | E1.1 | Требует сверки с планом | — | — | сверить scope (документы State/plan в workspace Hermes) | Не завершено |
| 12 | E3.1 | ЧАСТИЧНО: scoped one-time ticket готов (E3 принят), остальное по плану | wsAuth assist-ветки | частичные | сверить acceptance criteria E3.1 | Не завершено |
| 13 | Прочие | ВНЕ ОБЪЁМА | Remote Browser, Tunnel, Share | — | — | — |

PR: #26 (enterprise/remote-assist-consent-ui → main, durdoom/Nexterm-Enterprise) — открыт, merge по приёмке владельца.
