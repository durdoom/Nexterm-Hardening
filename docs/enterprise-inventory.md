# Phase 7 — инвентаризация Enterprise-разработки (VM 106, ~/Nexterm, ветка enterprise/remote-assist-consent-ui @3fd4d3eb)

| # | Направление | Реализовано | Коммиты/файлы | Тесты | Осталось | Критерии завершения |
|---|---|---|---|---|---|---|
| 1 | Corporate RBAC R1 | Полностью (принято владельцем): managed roles, R1 API, single-primary, structural isAdmin | 8aad90f5, 3cc02304, 3fd4d3eb; server/controllers/role.js, permission.js, migrations 0060/0061 | T1–T8b engine+runtime, приёмо-сдаточные | — | Принято 27.12 |
| 2 | D4/D5 | Полностью (принято) | 73cf2197 и др.; routes/users.js, organization.js | runtime-прогоны | — | Принято |
| 3 | Agents + Enrollment | Каркас: routes/agent.js, agentEnroll.js, migration 0058, lib enrollment | agent.js, agentEnroll.js | частичные | lifecycle-управление, отзыв регистрации (Phase 9) | по критериям E-этапа |
| 4 | Remote Assist API/WS | Полный сервер: request/pending/decision/revoke/state/ws-ticket; TTL 120с/120с/2h/15m; one-time ticket, session-binding; audit | server/lib/remoteAssist.js, routes/remoteAssist.js, middlewares/wsAuth.js (authenticateAssistJoin, assist-scoped ticket), routes/ticket.js | серверные unit/e2e частично | UI (Phase 8), e2e-тесты потока | см. Phase 8 критерии |
| 5 | Remote Assist Consent UI | ОТСУТСТВУЕТ (grep client: только AIAssistant, не RA) | — | — | OwnerConsentPanel + requester AssistStatus + join-viewer | Фаза 8 задания |
| 6 | E1.1 | Требует сверки с планом (документы State/plan в workspace Hermes, не в репо) | — | — | инвентаризация пробелов | — |
| 7 | E3.1 | Частично: scoped one-time ticket готов (принят E3), остальное по плану E3.1 | wsAuth assist-ветки | частичные | сверить acceptance criteria E3.1 | — |
| 8 | Прочие | Remote Browser, Tunnel, Share — вне объёма | — | — | — | — |

Расхождений документов с кодом не найдено: docs/remote-assist.md соответствует реализации (Consent через GET /pending + POST /:id/decision заявлен как следующий шаг).
