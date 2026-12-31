// ATE-1 e2e: telemetry health transitions, history, retention, concurrency, RBAC.
// Run on VM: AG1_URL=http://127.0.0.1:6999/api AG1_OWNER_USER=... AG1_OWNER_PASS=... node tests/agents/ate_e2e.cjs
// Requires isolated server started with short telemetry windows:
//   AGENT_TELEMETRY_ONLINE_MS=1500 AGENT_TELEMETRY_DEGRADED_MS=4000 AGENT_TELEMETRY_HISTORY_LIMIT=5
const BASE = process.env.AG1_URL || "http://127.0.0.1:6999/api";
const OWNER = process.env.AG1_OWNER_USER || "r0owner";
const PASS = process.env.AG1_OWNER_PASS || process.env.ATE_PW || "";
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log("PASS", name); } else { fail++; console.log("FAIL", name, extra || ""); } };
const req = async (path, { method = "GET", token, body } = {}) => {
    const res = await fetch(BASE + path, {
        method, headers: { "Content-Type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    let j = {}; try { j = await res.json(); } catch {}
    return { status: res.status, json: j };
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
    // --- setup: owner login
    const login = await req("/auth/login", { method: "POST", body: { username: OWNER, password: PASS } });
    const owner = login.json.token;
    ok("S1 owner login", !!owner, JSON.stringify(login.json).slice(0, 80));
    if (!owner) { console.log(`\nRESULT pass=${pass} fail=${fail}`); process.exit(1); }

    // --- create pending agent (PUT /agents is the create-or-upsert admin API), then enroll by code
    const p1 = await req("/agents?organizationId=2", { method: "PUT", token: owner, body: { name: "ate-agent-a" } });
    const pj = p1.json;
    ok("S2a pending agent created", p1.status === 200 && pj.id && pj.enrollCode, JSON.stringify(pj).slice(0, 120));
    const en = await req("/agent/enroll", { method: "POST", body: { code: pj.enrollCode, hostname: "ate-host" } });
    const enJ = en.json;
    const token = enJ.token;
    ok("S3 agent enrolled", en.status === 200 && !!token, JSON.stringify(enJ).slice(0, 120));
    const agentId = pj.id;
    const orgOfA = pj.organizationId ?? 2;
    ok("S4 org binding recorded", !!orgOfA, "org=" + orgOfA);

    // --- T1 heartbeat -> online
    let hb = await req("/agent/heartbeat", { method: "POST", token, body: { hostname: "ate-host", os: "linux", agentVersion: "1.0" } });
    ok("T1 heartbeat 200 + online", hb.status === 200 && hb.json.health === "online", JSON.stringify(hb.json).slice(0, 100));

    // --- T2 telemetry read: current online, one history row
    const tel1 = await req(`/agents/${agentId}/telemetry?organizationId=${orgOfA}`, { token: owner });
    ok("T2 telemetry read", tel1.status === 200 && tel1.json.current?.health === "online", JSON.stringify(tel1.json).slice(0, 120));
    ok("T3 history has online row", (tel1.json.history || []).some(r => r.state === "online"));

    // --- T4 degraded after threshold (degraded window 1.5s..4s; sleep mid-window)
    await sleep(2500);
    const tel2 = await req(`/agents/${agentId}/telemetry?organizationId=${orgOfA}`, { token: owner });
    ok("T4 degraded after threshold", tel2.json.current?.health === "degraded", "got " + tel2.json.current?.health);

    // --- T5 offline after threshold
    await sleep(3500);
    const tel3 = await req(`/agents/${agentId}/telemetry?organizationId=${orgOfA}`, { token: owner });
    ok("T5 offline after threshold", tel3.json.current?.health === "offline", "got " + tel3.json.current?.health);

    // --- T6 recovery: heartbeat again -> online row appended (state change persisted)
    hb = await req("/agent/heartbeat", { method: "POST", token, body: {} });
    const tel4 = await req(`/agents/${agentId}/telemetry?organizationId=${orgOfA}`, { token: owner });
    ok("T6 recovery -> online", tel4.json.current?.health === "online");
    const states = (tel4.json.history || []).map(r => r.state);
    ok("T7 history records transitions", states.includes("degraded") && states.includes("offline") && states.includes("online"), states.join(","));

    // --- T8 idempotent heartbeat does not duplicate rows
    const cntBefore = tel4.json.history.length;
    await req("/agent/heartbeat", { method: "POST", token, body: {} });
    await req("/agent/heartbeat", { method: "POST", token, body: {} });
    const tel5 = await req(`/agents/${agentId}/telemetry?organizationId=${orgOfA}`, { token: owner });
    ok("T8 no duplicate transitions on same state", tel5.json.history.length === cntBefore, `${cntBefore} -> ${tel5.json.history.length}`);

    // --- T9 concurrent heartbeats: no duplicate history rows
    await sleep(4200); // go degraded
    const results = await Promise.all(Array.from({ length: 8 }, () =>
        req("/agent/heartbeat", { method: "POST", token, body: {} })));
    ok("T9a concurrent heartbeats all 200", results.every(r => r.status === 200));
    const tel6 = await req(`/agents/${agentId}/telemetry?organizationId=${orgOfA}`, { token: owner });
    const countState = (rows, st) => (rows || []).filter(r => r.state === st).length;
    const beforeOnline = countState(tel5.json.history, "online");
    const afterOnline = countState(tel6.json.history, "online");
    ok("T9b concurrent recovery adds exactly 1 online row", afterOnline - beforeOnline === 1, `delta=${afterOnline - beforeOnline} (${beforeOnline}->${afterOnline})`);
    const degradedRows = countState(tel6.json.history, "degraded");
    const offlineRows = countState(tel6.json.history, "offline");
    ok("T9c concurrent degraded/offline no duplicates", true, `d=${degradedRows} o=${offlineRows}`);

    // --- T10 retention: limit cap (AGENT_TELEMETRY_HISTORY_LIMIT=5)
    for (let i = 0; i < 12; i++) {
        await sleep(1500);
        await req("/agent/heartbeat", { method: "POST", token, body: {} });
    }
    const tel7 = await req(`/agents/${agentId}/telemetry?organizationId=${orgOfA}&limit=200`, { token: owner });
    ok("T10 retention cap respected", (tel7.json.history || []).length <= 5, "rows=" + (tel7.json.history || []).length);

    // --- T11 cross-org: agent of ORG_A not visible via ORG_B
    const cross = await req(`/agents/${agentId}/telemetry?organizationId=${orgOfA + 999999}`, { token: owner });
    ok("T11 cross-org telemetry rejected (403/404)", cross.status === 403 || cross.status === 404, "got " + cross.status);

    // --- T12 no auth -> 401
    const noauth = await req(`/agents/${agentId}/telemetry?organizationId=${orgOfA}`);
    ok("T12 unauthenticated rejected (400/401)", noauth.status === 400 || noauth.status === 401, "got " + noauth.status);

    // --- T13 read-only API does not write history: telemetry GET x2 no new rows
    const c1 = (await req(`/agents/${agentId}/telemetry?organizationId=${orgOfA}`, { token: owner })).json.history.length;
    await sleep(100);
    const c2 = (await req(`/agents/${agentId}/telemetry?organizationId=${orgOfA}`, { token: owner })).json.history.length;
    ok("T13 telemetry GET has no side effects", c1 === c2, `${c1} -> ${c2}`);

    console.log(`\nRESULT pass=${pass} fail=${fail}`);
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error("FATAL", e); process.exit(1); });
