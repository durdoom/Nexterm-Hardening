// AG-1: Agents & Enrollment tenant isolation e2e (lab).
// Same convention as tests/rbac: requires a live isolated server, credentials
// are NOT committed - read from env: AG1_URL, AG1_OWNER_USER, AG1_OWNER_PASS,
// AG1_EMP_USER, AG1_EMP_PASS, AG1_ADMIN_USER, AG1_ADMIN_PASS.
// Tenant matrix: org A = owner's org (organizationId 2), org B = admin's org (1).
const BASE = process.env.AG1_URL || "http://127.0.0.1:6992/api";
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
    if (cond) { pass++; console.log(`PASS ${name}`); }
    else { fail++; console.log(`FAIL ${name} ${extra}`); }
};
const j = (r) => r.json();
const req = async (path, { method = "GET", token, body } = {}) => {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    return fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
};
const login = async (user, pass) => {
    const r = await req("/auth/login", { method: "POST", body: { username: user, password: pass } });
    const body = await r.json();
    return body.token;
};

(async () => {
    const owner = await login(process.env.AG1_OWNER_USER, process.env.AG1_OWNER_PASS);
    const emp = await login(process.env.AG1_EMP_USER, process.env.AG1_EMP_PASS);
    const admin = await login(process.env.AG1_ADMIN_USER, process.env.AG1_ADMIN_PASS);
    ok("logins", owner && emp && admin);
    const ORG_A = 2, ORG_B = 1;

    // Positive
    const create = await req(`/agents?organizationId=${ORG_A}`, { method: "PUT", token: owner, body: { name: "ag1-e2e-agent" } });
    const c = await create.json();
    ok("P1 create enrollment", create.status === 200 && c.enrollCode, JSON.stringify(c).slice(0, 120));
    ok("P1b organizationId is server-assigned", c.organizationId === ORG_A);

    const list = await req(`/agents?organizationId=${ORG_A}`, { token: owner });
    const l = await list.json();
    ok("P2 list org A", list.status === 200 && Array.isArray(l) && l.some(a => a.id === c.id));
    ok("P2b boundEntryId not exposed", l.every(a => !("boundEntryId" in a)));

    const enroll = await req("/agent/enroll", { method: "POST", body: { code: c.enrollCode, hostname: "ag1-e2e" } });
    const e = await enroll.json();
    ok("P3 enroll by code", enroll.status === 200 && e.token);

    const hb = await req("/agent/heartbeat", { method: "POST", token: e.token });
    ok("P4 heartbeat", hb.status === 200);

    // Negative: management authz
    const noauth = await req(`/agents?organizationId=${ORG_A}`);
    ok("N1 no auth rejected", noauth.status === 400 || noauth.status === 401);

    const forbidden = await req(`/agents?organizationId=${ORG_A}`, { method: "PUT", token: emp, body: { name: "x" } });
    ok("N2 member without org.manage -> 403", forbidden.status === 403);

    const noOrg = await req(`/agents`, { method: "PUT", token: owner, body: { name: "x" } });
    ok("N3 create without organizationId rejected", noOrg.status === 400 || noOrg.status === 403);

    const spoof = await req(`/agents?organizationId=${ORG_A}`, { method: "PUT", token: owner, body: { name: "ag1-spoof", organizationId: ORG_B } });
    const sp = await spoof.json();
    // AG-1 hardening (FINDING-3): body.organizationId is REJECTED outright -
    // the tenant is provably not taken from the request body.
    ok("N4 body organizationId rejected -> 400", spoof.status === 400);

    const crossList = await req(`/agents?organizationId=${ORG_B}`, { token: owner });
    ok("N5 cross list -> 403", crossList.status === 403);

    // Agent in org B by admin
    const createB = await req(`/agents?organizationId=${ORG_B}`, { method: "PUT", token: admin, body: { name: "ag1-orgB-agent" } });
    const cb = await createB.json();
    ok("P-orgB create", createB.status === 200);

    const crossRevoke = await req(`/agents/${cb.id}/revoke?organizationId=${ORG_A}`, { method: "POST", token: owner });
    ok("N6 cross revoke -> 404", crossRevoke.status === 404);
    const crossRegen = await req(`/agents/${cb.id}/regenerate?organizationId=${ORG_A}`, { method: "POST", token: owner });
    ok("N7 cross regenerate -> 404", crossRegen.status === 404);
    const crossDelete = await req(`/agents/${cb.id}?organizationId=${ORG_A}`, { method: "DELETE", token: owner });
    ok("N8 cross delete -> 404", crossDelete.status === 404);

    const bound = await req(`/agents?organizationId=${ORG_A}`, { method: "PUT", token: owner, body: { name: "ag1-be", boundEntryId: 5 } });
    ok("N9 boundEntryId rejected -> 400", bound.status === 400);

    const wrongCode = await req("/agent/enroll", { method: "POST", body: { code: "ZZZZ-ZZZZ" } });
    ok("N10 wrong code -> 400", wrongCode.status === 400);

    // Expired code: create, expire directly in DB is not possible from e2e;
    // regenerate creates a new code and invalidates the old one.
    const regen = await req(`/agents/${c.id}/regenerate?organizationId=${ORG_A}`, { method: "POST", token: owner });
    const rg = await regen.json();
    ok("P5 regenerate", regen.status === 200 && rg.enrollCode && rg.enrollCode !== c.enrollCode);
    const oldCode = await req("/agent/enroll", { method: "POST", body: { code: c.enrollCode } });
    ok("N11 old code invalid after regenerate -> 400/410", oldCode.status === 400 || oldCode.status === 410);

    // Reuse: enroll with the fresh code once, then again
    const reuse1 = await req("/agent/enroll", { method: "POST", body: { code: rg.enrollCode } });
    const r1 = await reuse1.json();
    const reuse2 = await req("/agent/enroll", { method: "POST", body: { code: rg.enrollCode } });
    ok("N12 code reuse blocked", reuse2.status !== 200);

    const revoke = await req(`/agents/${c.id}/revoke?organizationId=${ORG_A}`, { method: "POST", token: owner });
    ok("P6 revoke", revoke.status === 200);
    const hbRevoked = await req("/agent/heartbeat", { method: "POST", token: r1.token });
    ok("P7 revoked token invalid -> 401", hbRevoked.status === 401);

    const del = await req(`/agents/${c.id}?organizationId=${ORG_A}`, { method: "DELETE", token: owner });
    ok("P8 delete", del.status === 200);
    await req(`/agents/${cb.id}?organizationId=${ORG_B}`, { method: "DELETE", token: admin });

    console.log(`\nRESULT: ${pass} PASS / ${fail} FAIL`);
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("e2e error:", e.message); process.exit(1); });
