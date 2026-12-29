
// ASC special scenarios (rev5):
//   ASC_MODE=audit-fail  - REAL createMandatoryAuditLog DB failure: a SQLite
//     trigger aborts INSERT into audit_logs; cleanup drops it at the end.
//     Requires: server+engine running (ASC_URL), DB path via ASC_DB_PATH.
//   ASC_MODE=timeout-202 - SIGSTOP the engine: sessionClose sent, no sessionClosed,
//     timeout -> HTTP 202; verifies state, state-push consistency and retry status.
const { execSync } = require("child_process");
const BASE = process.env.ASC_URL || "http://127.0.0.1:6995/api";
let pass=0, fail=0;
const ok=(c,n,x="")=>{ if(c){pass++;console.log(`PASS ${n}`);}else{fail++;console.log(`FAIL ${n} ${x}`);} };
const j=(r)=>r.json();
const req=async(p,{method="GET",token,body}={})=>{const h={"Content-Type":"application/json"};if(token)h.Authorization=`Bearer ${token}`;return fetch(`${BASE}${p}`,{method,headers:h,body:body?JSON.stringify(body):undefined});};
const login=async(u,p)=>{const r=await req("/auth/login",{method:"POST",body:{username:u,password:p}});const b=await r.json();if(!b.token)throw new Error(`login ${u}: ${r.status}`);return b.token;};
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const ENTRY=process.env.ASC_ENTRY||18, ORG=process.env.ASC_ORG||2;
const MODE = process.env.ASC_MODE || "audit-fail";
const DB = process.env.ASC_DB_PATH;
const sql=(q)=>execSync(`sqlite3 ${JSON.stringify(DB)} ${JSON.stringify(q)}`).toString();
const disc=(token,sid,reason)=>req(`/admin/sessions/${sid}/disconnect?organizationId=${ORG}`,{method:"POST",token,body:{reason}});
(async()=>{
  const PW=process.env.ASC_PW;
  const owner=await login("r0owner",PW);
  const emp=await login("r0emp",PW);
  const auditor=await login("r0sys",PW);
  const auditLogs=async()=>{const l=await j(await req(`/audit/logs?organizationId=${ORG}&limit=100`,{token:auditor}));return Array.isArray(l)?l:(l.logs||l.auditLogs||l.items||[]);};

  if (MODE==="audit-fail") {
    if (!DB) { console.error("PREFLIGHT FAIL: ASC_DB_PATH not set"); process.exit(2); }
    const conn=await j(await req("/connections",{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal"}}));
    const SID=conn.sessionId; ok(!!SID,"F15f session opened");
    await sleep(3000);
    // REAL DB-level failure: abort any INSERT into audit_logs
    sql("CREATE TRIGGER asc_test_audit_block BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT,'asc-test: audit writes blocked'); END;");
    let restored=false;
    try {
      const d=await disc(owner,SID,"audit fail test");
      ok(d.status===500,"F15f-a disconnect returns 500 (got "+d.status+")");
      await sleep(1500);
      const lst=await j(await req(`/admin/sessions?organizationId=${ORG}`,{token:owner}));
      ok(lst.sessions.some(s=>s.id===SID),"F15f-b session remains active");
      const arr=await auditLogs();
      const reqd=arr.filter(l=>{const dd=typeof l.details==="string"?l.details:JSON.stringify(l.details||{});return String(l.action).includes("disconnect_requested")&&dd.includes(SID);});
      ok(reqd.length===0,"F15f-c no spurious requested record (got "+reqd.length+")");
      // still blocked -> second attempt also 500 (NOT 409): reservation was released
      const d2=await disc(owner,SID,"audit fail test 2");
      ok(d2.status===500,"F15f-d reservation released: second attempt not 409 (got "+d2.status+")");
      ok(d2.status!==409,"F15f-d2 no reservation leak (not 409)");
    } finally {
      sql("DROP TRIGGER IF EXISTS asc_test_audit_block;");
      restored=true;
    }
    ok(restored,"F15f-e audit DB restored (trigger dropped)");
    // retry AFTER the DB failure is removed -> success (same server, same session)
    const d3=await disc(owner,SID,"retry after audit restored");
    ok(d3.status===200,"F15f-f retry after failure removed succeeds 200 (got "+d3.status+")");
    console.log(`RESULT-A1: ${pass} PASS / ${fail} FAIL (mandatory audit DB failure)`);
  }

  if (MODE==="create-fail") {
    if (!DB) { console.error("PREFLIGHT FAIL: ASC_DB_PATH not set"); process.exit(2); }
    // F17-f: tombstone survives a FAILED replacement attempt.
    const conn=await j(await req("/connections",{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal"}}));
    const SID=conn.sessionId, GEN=conn.connectionGeneration??0;
    ok(!!SID,"F17f session opened (gen "+GEN+")");
    await sleep(3000);
    const d=await disc(owner,SID,"f17-f admin disconnect");
    ok(d.status===200,"F17f-a admin disconnect 200 (got "+d.status+")");
    // Force createSession to FAIL: point the entry at a non-existent organization
    sql(`UPDATE entries SET organizationId=99999 WHERE id=${ENTRY};`);
    const rec1=await req(`/connections/${SID}/reconnect`,{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal",connectionGeneration:GEN+1}});
    ok(rec1.status>=400,"F17f-b replacement creation fails (got "+rec1.status+")");
    // Tombstone must survive: reconnect of the ORIGINAL generation is still 410
    const rec2=await req(`/connections/${SID}/reconnect`,{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal",connectionGeneration:GEN}});
    const b2=await j(rec2).catch(()=>({}));
    ok(rec2.status===410&&b2.code==="SESSION_CLOSED","F17f-c tombstone survived failed replacement: original reconnect 410 (got "+rec2.status+" "+b2.code+")");
    // Restore entry, then a successful new-generation reconnect clears the tombstone
    sql(`UPDATE entries SET organizationId=${ORG} WHERE id=${ENTRY};`);
    const rec3=await req(`/connections/${SID}/reconnect`,{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal",connectionGeneration:GEN+1}});
    const b3=await j(rec3).catch(()=>({}));
    ok(rec3.status===200&&b3.sessionId===SID,"F17f-d successful new-generation reconnect 200 (got "+rec3.status+")");
    await sleep(2500);
    const lst=await j(await req("/connections",{token:emp}));
    const list=lst.connections||lst;
    ok(list.some(c=>(c.sessionId===SID||c.id===SID)),"F17f-e replacement session alive");
    await req(`/connections/${SID}`,{method:"DELETE",token:emp});
    console.log(`RESULT-A3: ${pass} PASS / ${fail} FAIL (F17-f tombstone vs failed replacement)`);
  }

  if (MODE==="timeout-202") {
    const EPID=parseInt(process.env.ASC_ENGINE_PID||"0",10);
    if (!EPID) { console.error("PREFLIGHT FAIL: ASC_ENGINE_PID not set"); process.exit(2); }
    const conn=await j(await req("/connections",{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal"}}));
    const SID=conn.sessionId; ok(!!SID,"F18t session opened");
    await sleep(3000);
    execSync(`kill -STOP ${EPID}`);
    let d;
    try {
      const t0=Date.now();
      d=await disc(owner,SID,"timeout test");
      const dt=Date.now()-t0;
      ok(d.status===202,"F18t-a timeout returns 202 (got "+d.status+" in "+dt+"ms)");
    } finally {
      execSync(`kill -CONT ${EPID}`);
    }
    await sleep(2500);
    // after CONT the engine confirms close; local teardown must have completed
    const lst=await j(await req(`/admin/sessions?organizationId=${ORG}`,{token:owner}));
    const stillThere=lst.sessions.some(s=>s.id===SID);
    ok(!stillThere,"F18t-b session removed after close confirmation (present="+stillThere+")");
    // state-push consistency: engine-side session also gone (reconnect must fail)
    const gen=conn.connectionGeneration??0;
    const rec=await req(`/connections/${SID}/reconnect`,{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal",connectionGeneration:gen}});
    ok(rec.status>=400,"F18t-c state consistent: reconnect refused after teardown (got "+rec.status+")");
    // retry disconnect: deterministic expected status - session already torn down -> 404 SESSION_NOT_FOUND
    const d2=await disc(owner,SID,"retry after 202");
    const b2=await d2.json().catch(()=>({}));
    ok(d2.status===404,"F18t-d retry disconnect returns 404 (got "+d2.status+")");
    ok(b2.errorCode==="SESSION_NOT_FOUND","F18t-e retry body errorCode=SESSION_NOT_FOUND (got "+b2.errorCode+")");
    console.log(`RESULT-A2: ${pass} PASS / ${fail} FAIL (timeout -> 202)`);
  }
  process.exit(fail?1:0);
})().catch(e=>{console.error("special error:",e.message);process.exit(2);});
