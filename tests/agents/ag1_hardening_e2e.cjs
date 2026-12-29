// AG-1 hardening (review): additional e2e checks A-F + F6/F8 review fixes.
// Requires live isolated server on AG1_URL + sqlite3 CLI access to the instance DB.
const BASE = process.env.AG1_URL || "http://127.0.0.1:6992/api";
const DB = process.env.AG1_DB || "/tmp/ag11-e2e/data/nexterm.db";
const { execSync } = require("child_process");
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
    if (cond) { pass++; console.log(`PASS ${name}`); }
    else { fail++; console.log(`FAIL ${name} ${extra}`); }
};
const req = async (path, { method = "GET", token, body } = {}) => {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    return fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
};
const dbq = (sql) => execSync(`sqlite3 ${DB} "${sql.replace(/"/g, '\\"')}"`).toString().trim();

(async () => {
    const login = async (u) => {
        const pass = require("fs").readFileSync("/tmp/ag11-e2e/.ownerpass.tmp", "utf8").trim();
        const r = await req("/auth/login", { method: "POST", body: { username: u, password: pass } });
        return (await r.json()).token;
    };
    const owner = await login("r0owner");
    const ORG_A = 2;
    ok("H-login", !!owner);

    // ---------- F6. regenerate pending ----------
    const p1 = await req(`/agents?organizationId=${ORG_A}`, { method: "PUT", token: owner, body: { name: "f6-pending" } });
    const pj = await p1.json();
    ok("F6-create pending", p1.status === 200 && pj.enrollCode, JSON.stringify(pj).slice(0,80));
    const oldCode = pj.enrollCode;
    const g1 = await req(`/agents/${pj.id}/regenerate?organizationId=${ORG_A}`, { method: "POST", token: owner });
    const g1b = await g1.json();
    ok("F6-regen-pending 200+new code", g1.status === 200 && g1b.enrollCode && g1b.enrollCode !== oldCode, JSON.stringify(g1b).slice(0,80));
    ok("F6-regen-pending stays pending", g1b.status === "pending", g1b.status);
    ok("F6-regen-pending tokenHash null", dbq(`SELECT tokenHash IS NULL FROM agents WHERE id = ${pj.id}`) === "1");
    // old code must no longer work (replaced)
    const oldTry = await req("/agent/enroll", { method: "POST", body: { code: oldCode, hostname: "f6-old" } });
    ok("F6-old-code rejected after regen", oldTry.status === 400 || oldTry.status === 410, `got ${oldTry.status}`);

    // ---------- F6. regenerate enrolled ----------
    const en = await req("/agent/enroll", { method: "POST", body: { code: g1b.enrollCode, hostname: "f6-enrolled" } });
    const enb = await en.json();
    ok("F6-enroll success", en.status === 200 && enb.token, `got ${en.status}`);
    const tokBefore = dbq(`SELECT tokenHash FROM agents WHERE id = ${pj.id}`);
    const g2 = await req(`/agents/${pj.id}/regenerate?organizationId=${ORG_A}`, { method: "POST", token: owner });
    const g2b = await g2.json();
    ok("F6-regen-enrolled 200+code", g2.status === 200 && g2b.enrollCode, JSON.stringify(g2b).slice(0,80));
    ok("F6-regen-enrolled -> pending", g2b.status === "pending", g2b.status);
    ok("F6-regen-enrolled token voided", dbq(`SELECT tokenHash IS NULL FROM agents WHERE id = ${pj.id}`) === "1");
    const oldTok = await req("/agent/heartbeat", { method: "POST", headers: { Authorization: `Bearer ${enb.token}` } });
    ok("F6-old agent token rejected", oldTok.status === 401, `got ${oldTok.status}`);

    // ---------- F6. regenerate expired pending ----------
    dbq(`UPDATE agents SET codeExpiresAt = datetime('now', '-1 minute') WHERE id = ${pj.id}`);
    const g3 = await req(`/agents/${pj.id}/regenerate?organizationId=${ORG_A}`, { method: "POST", token: owner });
    const g3b = await g3.json();
    ok("F6-regen-expired-pending 200", g3.status === 200 && g3b.enrollCode, `got ${g3.status}`);
    ok("F6-regen-expired fresh TTL", dbq(`SELECT codeExpiresAt > datetime('now') FROM agents WHERE id = ${pj.id}`) === "1");

    // ---------- F6. concurrent enroll vs regenerate: exactly one winner ----------
    // Agent is pending with a valid code (g3b.enrollCode). Race enroll against regenerate.
    const [w1, w2] = await Promise.all([
        req("/agent/enroll", { method: "POST", body: { code: g3b.enrollCode, hostname: "f6-race-enroll" } }),
        req(`/agents/${pj.id}/regenerate?organizationId=${ORG_A}`, { method: "POST", token: owner }),
    ]);
    // Safety invariant (owner semantics): every allowed outcome leaves AT MOST
    // one live token and a consistent final state. "Exactly one 200" is NOT
    // required: a sequential interleave (enroll committed before regenerate
    // reads) yields 200/200 and is still safe - covered by the branch below.
    ok("F6-race safety: at most one live token",
       (dbq(`SELECT COUNT(*) FROM agents WHERE id = ${pj.id} AND tokenHash IS NOT NULL AND status = 'enrolled'`) === "1")
       || (dbq(`SELECT tokenHash IS NULL FROM agents WHERE id = ${pj.id}`) === "1"),
       "dual live token forbidden");
    const w1b = await w1.clone().json().catch(() => ({}));
    const fstatus = dbq(`SELECT status FROM agents WHERE id = ${pj.id}`);
    const ftoken = dbq(`SELECT tokenHash IS NULL FROM agents WHERE id = ${pj.id}`);
    if (w1.status === 200 && w2.status !== 200) {
        // enroll won the race; losing regenerate got 409; live token intact
        ok("F6-race loser regenerate 409", w2.status === 409, `got ${w2.status}`);
        ok("F6-race enrolled + tokenHash kept", fstatus === "enrolled" && ftoken === "0", `${fstatus}/${ftoken}`);
        const hb = await req("/agent/heartbeat", { method: "POST", headers: { Authorization: `Bearer ${w1b.token}` } });
        ok("F6-race single live token works", hb.status === 200, `got ${hb.status}`);
    } else if (w1.status !== 200 && w2.status === 200) {
        // regenerate won: enroll got 4xx; agent pending, no token
        ok("F6-race loser enroll 4xx", w1.status >= 400 && w1.status < 500, `got ${w1.status}`);
        ok("F6-race pending + no token", fstatus === "pending" && ftoken === "1", `${fstatus}/${ftoken}`);
    } else if (w1.status === 200 && w2.status === 200) {
        // Sequential interleave: enroll committed before regenerate read the
        // agent (regen legitimately operates on the fresh enrolled state).
        // Safety invariant still enforced: no window with two live tokens, and
        // the final state is a single pending enrollment with no token.
        ok("F6-race sequential consistent final state", fstatus === "pending" && ftoken === "1", `${fstatus}/${ftoken}`);
        console.log("NOTE F6-race: sequential interleave (enroll completed before regenerate); CAS guarantees no dual live token");
    } else {
        ok("F6-race unexpected both failed", false, `${w1.status}/${w2.status}`);
    }
    // final invariant: exactly one enrollCodeHash, status consistent
    ok("F6-race final single enrollCodeHash", dbq(`SELECT COUNT(enrollCodeHash) FROM agents WHERE id = ${pj.id}`) === "1");
    // cleanup
    await req(`/agents/${pj.id}/revoke?organizationId=${ORG_A}`, { method: "POST", token: owner });
    const delp = await req(`/agents/${pj.id}?organizationId=${ORG_A}`, { method: "DELETE", token: owner });
    ok("F6-cleanup delete", delp.status === 200);

    // ---------- F8. mandatory audit despite enableAgentOperationAudit=false ----------
    dbq(`UPDATE organizations SET auditSettings = '{"requireConnectionReason":false,"enableFileOperationAudit":true,"enableServerConnectionAudit":true,"enableIdentityManagementAudit":true,"enableServerManagementAudit":true,"enableFolderManagementAudit":true,"enableAgentOperationAudit":false}' WHERE id = ${ORG_A}`);
    // count BEFORE (test must be re-runnable on the same DB: assert the delta, not the total)
    const f8Before = parseInt(dbq(`SELECT COUNT(*) FROM audit_logs WHERE action = 'agent.enrollment_create' AND details LIKE '%f8-mandatory%'`), 10);
    const m1 = await req(`/agents?organizationId=${ORG_A}`, { method: "PUT", token: owner, body: { name: "f8-mandatory" } });
    const m1b = await m1.json();
    ok("F8-create with audit disabled", m1.status === 200, `got ${m1.status}`);
    ok("F8-enrollment_create audited despite policy off", parseInt(dbq(`SELECT COUNT(*) FROM audit_logs WHERE action = 'agent.enrollment_create' AND details LIKE '%f8-mandatory%'`), 10) === f8Before + 1);
    const rev = await req(`/agents/${m1b.id}/revoke?organizationId=${ORG_A}`, { method: "POST", token: owner });
    ok("F8-revoke ok", rev.status === 200);
    const cntRevoke = parseInt(dbq(`SELECT COUNT(*) FROM audit_logs WHERE action = 'agent.revoke' AND resourceId = ${m1b.id}`), 10);
    ok("F8-revoke audited despite policy off", cntRevoke === 1, `got ${cntRevoke}`);
    // operational event (not mandatory) must be governed by the setting: verify via an agent.command-style audit absence is out of scope here (needs agent command API); setting is not silently overridden:
    const settingsNow = dbq(`SELECT auditSettings FROM organizations WHERE id = ${ORG_A}`);
    ok("F8-policy setting not silently overridden", /enableAgentOperationAudit"?:\s*false|enableAgentOperationAudit": false/.test(settingsNow), settingsNow.slice(0,120));
    // restore defaults
    dbq(`UPDATE organizations SET auditSettings = NULL WHERE id = ${ORG_A}`);

    // ---------- F8b. technical audit failure rolls back the operation ----------
    // Break audit_logs on the isolated DB, attempt revoke -> 500, agent state unchanged.
    // F8b fix: sqlite_master is not writable on modern SQLite; block audit
    // writes with a BEFORE INSERT trigger that RAISEs ABORT instead.
    dbq(`DROP TRIGGER IF EXISTS audit_block;`);
    dbq(`CREATE TRIGGER audit_block BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit blocked for test'); END;`);
    const agentStill = dbq(`SELECT id FROM agents WHERE name = 'f8-mandatory' AND status = 'revoked'`);
    // create a new agent to attempt revoke while audit writes fail
    const t1 = await req(`/agents?organizationId=${ORG_A}`, { method: "PUT", token: owner, body: { name: "f8-rollback" } });
    ok("F8b-create fails while audit blocked (500)", t1.status === 500, `got ${t1.status}`);
    const t1exists = dbq(`SELECT COUNT(*) FROM agents WHERE name = 'f8-rollback'`);
    ok("F8b-create rolled back (no agent row)", t1exists === "0", t1exists);
    if (agentStill) {
        // attempt another revoke on already-revoked agent: idempotent op+audit in one tx
        const t2 = await req(`/agents/${m1b.id}/revoke?organizationId=${ORG_A}`, { method: "POST", token: owner });
        ok("F8b-revoke fails while audit blocked", t2.status === 500, `got ${t2.status}`);
        ok("F8b-agent state preserved", dbq(`SELECT status FROM agents WHERE id = ${m1b.id}`) === "revoked");
    }
    dbq(`DROP TRIGGER IF EXISTS audit_block;`);
    const t3 = await req(`/agents?organizationId=${ORG_A}`, { method: "PUT", token: owner, body: { name: "f8-rollback-2" } });
    const t3b = await t3.json();
    ok("F8b-after unblock create works", t3.status === 200, `got ${t3.status}`);
    if (t3b.id) {
        const del8 = await req(`/agents/${t3b.id}?organizationId=${ORG_A}`, { method: "DELETE", token: owner });
        ok("F8b-cleanup delete", del8.status === 200);
    }
    if (agentStill) await req(`/agents/${m1b.id}?organizationId=${ORG_A}`, { method: "DELETE", token: owner });

    // ---------- B. Real enrollment code expiration ----------
    const mk = await req(`/agents?organizationId=${ORG_A}`, { method: "PUT", token: owner, body: { name: "hardening-expire" } });
    const m = await mk.json();
    ok("B-create", mk.status === 200 && m.enrollCode, JSON.stringify(m).slice(0,80));
    dbq(`UPDATE agents SET codeExpiresAt = datetime('now', '-1 minute') WHERE id = ${m.id}`);
    const be = await req("/agent/enroll", { method: "POST", body: { code: m.enrollCode, hostname: "hard-b" } });
    ok("B-expired rejected 410/400", be.status === 410 || be.status === 400, `got ${be.status}`);
    const st = dbq(`SELECT status FROM agents WHERE id = ${m.id}`);
    ok("B-expired agent stays pending", st === "pending", st);
    await req(`/agents/${m.id}?organizationId=${ORG_A}`, { method: "DELETE", token: owner });

    // ---------- D. Concurrency: two simultaneous enroll on one code ----------
    const cc = await req(`/agents?organizationId=${ORG_A}`, { method: "PUT", token: owner, body: { name: "hardening-race" } });
    const c = await cc.json();
    const [r1, r2] = await Promise.all([
        req("/agent/enroll", { method: "POST", body: { code: c.enrollCode, hostname: "race-a" } }),
        req("/agent/enroll", { method: "POST", body: { code: c.enrollCode, hostname: "race-b" } }),
    ]);
    const bodies = await Promise.all([r1.json(), r2.json()]);
    const wins = [r1, r2].map(r => r.status === 200).filter(Boolean).length;
    const tokens = bodies.map(b => b.token).filter(Boolean);
    ok("D-concurrent exactly one 200", wins === 1, `wins=${wins} statuses=${r1.status},${r2.status}`);
    ok("D-loser gets 4xx", [r1, r2].every(r => r.status === 200 || (r.status >= 400 && r.status < 500)));
    const th = dbq(`SELECT tokenHash FROM agents WHERE id = ${c.id}`);
    ok("D-one tokenHash in DB", !!th, th);
    ok("D-agent enrolled", dbq(`SELECT status FROM agents WHERE id = ${c.id}`) === "enrolled");

    // ---------- E. concurrent regenerate vs regenerate ----------
    const [gg1, gg2] = await Promise.all([
        req(`/agents/${c.id}/regenerate?organizationId=${ORG_A}`, { method: "POST", token: owner }),
        req(`/agents/${c.id}/regenerate?organizationId=${ORG_A}`, { method: "POST", token: owner }),
    ]);
    ok("E-regen races complete", [gg1.status, gg2.status].every(s => [200, 409].includes(s)), `${gg1.status},${gg2.status}`);
    const rb = await Promise.all([gg1.json(), gg2.json()]);
    const codes = rb.map(b => b.enrollCode).filter(Boolean);
    ok("E-at most one new code", codes.length <= 1, JSON.stringify(codes));
    const eh = dbq(`SELECT COUNT(enrollCodeHash) FROM agents WHERE id = ${c.id}`);
    ok("E-state consistent", eh === "1", eh);
    await req(`/agents/${c.id}/revoke?organizationId=${ORG_A}`, { method: "POST", token: owner });
    const del = await req(`/agents/${c.id}?organizationId=${ORG_A}`, { method: "DELETE", token: owner });
    ok("E-cleanup delete", del.status === 200);

    // ---------- F. Tenant not from body ----------
    const f1 = await req(`/agents?organizationId=${ORG_A}`, { method: "PUT", token: owner, body: { name: "hardening-tenant", organizationId: 1 } });
    ok("F-body org rejected 400", f1.status === 400, `got ${f1.status}`);
    const f2 = await req(`/agents?organizationId=abc`, { method: "PUT", token: owner, body: { name: "x" } });
    ok("F-nonint org 400", f2.status === 400, `got ${f2.status}`);
    const f3 = await req(`/agents?organizationId=1.5`, { method: "PUT", token: owner, body: { name: "x" } });
    ok("F-float org 400", f3.status === 400, `got ${f3.status}`);
    const f4 = await req(`/agents?organizationId=0`, { method: "PUT", token: owner, body: { name: "x" } });
    ok("F-zero org 400", f4.status === 400, `got ${f4.status}`);
    const f5 = await req(`/agents`, { method: "PUT", token: owner, body: { name: "x", organizationId: ORG_A } });
    ok("F-body-only org 400", f5.status === 400, `got ${f5.status}`);
    const f6 = await req(`/agents?organizationId=${ORG_A}`, { method: "PUT", token: owner, body: { name: "hardening-f6" } });
    const f6b = await f6.json();
    ok("F-query org works", f6.status === 200 && f6b.organizationId === ORG_A, JSON.stringify(f6b).slice(0,80));
    if (f6b.id) await req(`/agents/${f6b.id}?organizationId=${ORG_A}`, { method: "DELETE", token: owner });

    // ---------- C. Audit events ----------
    const cnt = (action) => parseInt(dbq(`SELECT COUNT(*) FROM audit_logs WHERE action = '${action}' AND timestamp > datetime('now', '-5 minutes')`), 10);
    ok("C-audit enrollment_create", cnt("agent.enrollment_create") >= 1);
    ok("C-audit revoke", cnt("agent.revoke") >= 1);
    ok("C-audit delete", cnt("agent.delete") >= 1);
    ok("C-audit actor recorded", dbq(`SELECT COUNT(*) FROM audit_logs WHERE action='agent.enrollment_create' AND accountId > 0 AND timestamp > datetime('now','-5 minutes')`) !== "0");
    ok("C-audit organizationId recorded", dbq(`SELECT COUNT(*) FROM audit_logs WHERE action='agent.enrollment_create' AND organizationId=${ORG_A} AND timestamp > datetime('now','-5 minutes')`) !== "0");
    const det = dbq(`SELECT details FROM audit_logs WHERE action LIKE 'agent.%' AND timestamp > datetime('now','-5 minutes')`);
    ok("C-audit no secrets in details", !/(enrollCode|token)("|:)\s*"[A-Za-z0-9]{8,}"/i.test(det), det.slice(-120));

    console.log(`\nRESULT: ${pass} PASS / ${fail} FAIL`);
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("e2e error:", e.message); process.exit(1); });
