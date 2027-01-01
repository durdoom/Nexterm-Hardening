# Watermark browser E2E (WM-1)

Воспроизводимый Playwright-тест: tests/post-release/watermark.e2e.cjs

Требования окружения:
- Стенд Nexterm (SERVER_PORT/CONTROL_PLANE_PORT), БД-копия с:
  - entry типа ssh c renderer='terminal', organizationId=<org>
  - org.auditSettings.enableWatermark = true/false (через PATCH /api/audit/organizations/:id/settings)
  - SSH-цель достижима, identity назначен
- nexterm-engine, подключённый к CP стенда
- playwright в cwd (npm i playwright), headless chromium

Запуск:
  WM_PASS=<pass> WM_EXPECT=on|off node tests/post-release/watermark.e2e.cjs

Проверки (on): xterm-терминал рендерится; overlay div с pointer-events:none;
tile PNG data-URL; tile-покрытие всей области view и терминала; click-through;
терминал принимает ввод (canvas обновляется). Позитив подтверждает label+timestamp
визуально (скриншот /tmp/prh-wm/wm_e2e_final.png в прогонах 2027-01-01).
Проверки (off): overlay отсутствует, терминал работает.

Lifecycle: trust-prompt → connect → ввод не блокируется overlay.
