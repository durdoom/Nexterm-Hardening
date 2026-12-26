# RBAC regression e2e (lab)

Требуют живой сервер :6989 и учётные записи ws_test / hardeningadmin.
Пароли НЕ коммитятся: скрипты читают их из /tmp/sftp_e2e.cjs (ws_test)
и /tmp/hardeningadmin_newpw (hardeningadmin) на VM 106.

- negative_permissions.cjs — матрица 403 по admin-эндпоинтам
- negative_catalog.cjs — прогон после deny-override
- entry_access.cjs — чужой entry 403 / свой entry 201
- totp_e2e.cjs — TOTP enable + login with/without code (202)

Запуск: node tests/rbac/<script>.cjs (на VM, cwd любой).
