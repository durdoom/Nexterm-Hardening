#!/bin/bash
# D1 integration: backup/export on NON-STANDARD DATA_DIR + DB_STORAGE_PATH
set -e
WT=/home/arch/prh-wt
D=/tmp/prh-d1; rm -rf $D; mkdir -p $D/data/custom $D/logs
DB=$D/data/custom/nexterm.db
ENC=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
cd $WT
DB_STORAGE_PATH=$DB DATA_DIR=$D/data LOG_DIR=$D/logs ENCRYPTION_KEY=$ENC \
  SERVER_PORT=7052 CONTROL_PLANE_PORT=7952 NODE_ENV=production BOOTSTRAP_ALLOW_CREATE=1 \
  nohup node server/index.js > $D/server.log 2>&1 &
PID=$!; echo $PID > $D/server.pid
for i in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:7052/ && break; sleep 1; done
sqlite3 $DB "SELECT COUNT(*) FROM SequelizeMeta;" > /dev/null 2>&1 || { echo "FAIL server db"; exit 1; }
TOK=$(curl -s -X POST http://127.0.0.1:7052/api/accounts/register -H 'Content-Type: application/json' -d '{"firstName":"D","lastName":"One","username":"d1admin","password":"D1Int-2027!"}' >/dev/null; curl -s -X POST http://127.0.0.1:7052/api/auth/login -H 'Content-Type: application/json' -d '{"username":"d1admin","password":"D1Int-2027!"}' | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>console.log(JSON.parse(d).token||''))")
[ ${#TOK} -gt 50 ] && echo "PASS login (custom paths)" || { echo "FAIL login"; exit 1; }
# изменить данные после старта, чтобы export был "свежим"
curl -s -X PUT http://127.0.0.1:7052/api/folders -H "Authorization: Bearer $TOK" -H 'Content-Type: application/json' -d '{"name":"d1-probe"}' >/dev/null
T=$(curl -s -X POST http://127.0.0.1:7052/api/tickets -H "Authorization: Bearer $TOK" -H 'Content-Type: application/json' -d '{"path":"/api/backup/export/database"}' | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>console.log(JSON.parse(d).ticket||''))")
curl -s -o $D/export.db "http://127.0.0.1:7052/api/backup/export/database?ticket=$T"
EXP_SHA=$(sqlite3 $D/export.db ".dump" | grep -v "INSERT INTO sessions" | sha256sum | cut -d' ' -f1)
kill $PID 2>/dev/null; sleep 2
SRC_SHA=$(sqlite3 $DB ".dump" | grep -v "INSERT INTO sessions" | sha256sum | cut -d' ' -f1)
[ "$SRC_SHA" = "$EXP_SHA" ] && echo "PASS export SHA-256 == source DB (custom paths)" || echo "FAIL export SHA mismatch: src=$SRC_SHA exp=$EXP_SHA"
[ "$(file -b $D/export.db | grep -c SQLite)" = "1" ] && echo "PASS export is SQLite" || echo "FAIL export not SQLite"
FOLDERS=$(sqlite3 $D/export.db "SELECT COUNT(*) FROM folders WHERE name='d1-probe';")
[ "$FOLDERS" = "1" ] && echo "PASS export contains latest data (fresh, not stale)" || echo "FAIL export stale"
INTEG=$(sqlite3 $D/export.db "PRAGMA integrity_check;")
[ "$INTEG" = "ok" ] && echo "PASS export integrity_check ok" || echo "FAIL integrity: $INTEG"
# restore: поднять на копии export
rm -rf /tmp/prh-d1-r; mkdir -p /tmp/prh-d1-r/data /tmp/prh-d1-r/logs; cp $D/export.db /tmp/prh-d1-r/data/nexterm.db
cd $WT
DB_STORAGE_PATH=/tmp/prh-d1-r/data/nexterm.db DATA_DIR=/tmp/prh-d1-r/data LOG_DIR=/tmp/prh-d1-r/logs ENCRYPTION_KEY=$ENC \
  SERVER_PORT=7053 CONTROL_PLANE_PORT=7953 NODE_ENV=production \
  nohup node server/index.js > /tmp/prh-d1-r/server.log 2>&1 &
PID2=$!
for i in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:7053/ && break; sleep 1; done
TOK2=$(curl -s -X POST http://127.0.0.1:7053/api/auth/login -H 'Content-Type: application/json' -d '{"username":"d1admin","password":"D1Int-2027!"}' | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>console.log(JSON.parse(d).token||''))")
[ ${#TOK2} -gt 50 ] && echo "PASS restore -> login" || echo "FAIL restore login"
R_INTEG=$(sqlite3 /tmp/prh-d1-r/data/nexterm.db "PRAGMA integrity_check;")
[ "$R_INTEG" = "ok" ] && echo "PASS restored DB integrity ok" || echo "FAIL restored integrity"
R_SHA=$(sqlite3 /tmp/prh-d1-r/data/nexterm.db ".dump" | grep -v "INSERT INTO sessions" | sha256sum | cut -d' ' -f1)
[ "$R_SHA" = "$EXP_SHA" ] && echo "PASS restored DB SHA == export SHA" || echo "FAIL restored SHA mismatch"
kill $PID2 2>/dev/null || true
echo "RESULT-D1-INT done"
