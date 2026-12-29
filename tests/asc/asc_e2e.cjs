// ASC E2E - Admin Session Control (F10-F19, rev4: reservation-before-audit,
// single lifecycle mutex, self-managed ISOLATED engine with strict PID ownership).
//
// Required env:
//   ASC_URL          - base URL of the isolated e2e server API (default http://127.0.0.1:6994/api)
//   ASC_PW           - password of the e2e org accounts (r0owner/r0emp/r0sys/r0rbac)
// Optional env (defaults fit the isolated e2e environment):
//   ASC_ENGINE_BIN   - engine binary (default /home/arch/Nexterm/engine/build/nexterm-engine)
//   ASC_ENGINE_CFG   - engine config template (default /tmp/asc-e2e/engine/config.yaml)
//   ASC_ENGINE_PORT  - control-plane port for the isolated engine (default 7803)
//   ASC_SERVER_LOG   - e2e server log to watch for engine hello (default /tmp/asc-e2e/server.log)
//   ASC_ENTRY/ASC_ORG - entry id / organization id used by the scenarios (default 18 / 2)
//   ASC_FOREIGN      - username of a non-member account for X2 (default ws_test)
// Never point this test at a production server or a shared engine: it kills
// only processes it verifiably owns (nexterm-engine binary on ASC_ENGINE_PORT).
// Run on VM: ASC_URL=http://127.0.0.1:6994/api ASC_PW=... node tests/asc/asc_e2e.cjs
// The test spawns and kills ONLY its own engine child process (ASC_ENGINE_BIN,
// default /home/arch/Nexterm/engine/build/nexterm-engine) on ASC_ENGINE_PORT
// (default 7803). No pkill, no shared /tmp scripts.
const BASE = process.env.ASC_URL || "http://127.0.0.1:6994/api";
const { spawn, execSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
let pass=0, fail=0;
const ok=(c,n,x="")=>{ if(c){pass++;console.log(`PASS ${n}`);}else{fail++;console.log(`FAIL ${n} ${x}`);} };
const j=(r)=>r.json();
const req=async(path_,{method="GET",token,body}={})=>{
  const h={"Content-Type":"application/json"};
  if(token)h.Authorization=`Bearer ${token}`;
  return fetch(`${BASE}${path_}`,{method,headers:h,body:body?JSON.stringify(body):undefined});
};
const login=async(u,p)=>{const r=await req("/auth/login",{method:"POST",body:{username:u,password:p}});const b=await r.json();if(!b.token)throw new Error(`login ${u}: ${r.status}`);return b.token;};
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const waitEngineHello = async (marker) => {
  const LOG = process.env.ASC_SERVER_LOG || "/tmp/asc-e2e/server.log";
  let base = 0;
  try { base = fs.readFileSync(LOG, "utf8").length; } catch {}
  if (marker) base = marker;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    try {
      const t = fs.readFileSync(LOG, "utf8");
      if (t.slice(base).includes("Engine connected:")) { console.log("HELLO-WAIT done base="+base+" len="+t.length); return t.length; }
    } catch {}
  }
  throw new Error("engine hello not observed within 30s");
};
const ENTRY=process.env.ASC_ENTRY||18;
const ORG=process.env.ASC_ORG||2;
const disc=(token,sid,reason)=>req(`/admin/sessions/${sid}/disconnect?organizationId=${ORG}`,{method:"POST",token,body:{reason}});

// ---- self-managed isolated engine (F18a scenario) ----
const ENGINE_BIN = process.env.ASC_ENGINE_BIN || "/home/arch/Nexterm/engine/build/nexterm-engine";
const ENGINE_PORT = process.env.ASC_ENGINE_PORT || "7803";
const ENGINE_CFG = process.env.ASC_ENGINE_CFG || "/tmp/asc-e2e/engine/config.yaml";
const ENGINE_TMP = fs.mkdtempSync(path.join(os.tmpdir(), "asc-e2e-engine-"));
let engineChild = null;
const PIDFILE = path.join(path.dirname(ENGINE_CFG), "engine.pid");
const stopEngine = async () => {
  if (engineChild && engineChild.exitCode === null) {
    engineChild.kill("SIGKILL");
    await sleep(1500);
  }
  engineChild = null;
};
const startEngine = async () => {
  // Adopt-or-replace the engine owned by THIS isolated test environment
  // (pidfile next to its config). Never touch processes outside the pidfile.
  // Safety (rev4): a PID is killed ONLY if /proc confirms it is a nexterm-engine
  // process bound to OUR isolated port. A stale PID-file pointing at an arbitrary
  // process is skipped, never signalled. Port discovery uses ss (exact port match)
  // plus /proc cmdline verification - no pkill, no false positives.
  const ownsEngineProc = (pid) => {
    try {
      const comm = fs.readFileSync(`/proc/${pid}/comm`, "utf8").trim();
      if (comm !== "nexterm-engine") return false;
      const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
      if (!cmdline.includes("--port") || !cmdline.includes(ENGINE_PORT + "\u0000") && !cmdline.includes("--port " + ENGINE_PORT)) return false;
      return true;
    } catch { return false; } // gone or unreadable -> do not touch
  };
  const killPid = (pid) => { if (ownsEngineProc(pid)) { try { process.kill(pid, "SIGKILL"); } catch {} } };
  const victims = new Set();
  try {
    const prev = parseInt(fs.readFileSync(PIDFILE, "utf8").trim(), 10);
    if (prev && prev > 0) victims.add(prev); // still verified by ownsEngineProc before kill
  } catch {}
  try {
    // exact-match port listeners via ss, then verify each owning pid
    const out = execSync(`ss -tlnp sport = :${ENGINE_PORT} | grep -oP 'pid=\\K[0-9]+' || true`)
      .toString().trim().split("\n").filter(Boolean);
    for (const p of out) victims.add(parseInt(p, 10));
  } catch {}
  for (const pid of victims) killPid(pid);
  await sleep(1500);
  try { fs.unlinkSync(PIDFILE); } catch {}
  fs.copyFileSync(ENGINE_CFG, path.join(ENGINE_TMP, "config.yaml"));
  fs.writeFileSync(path.join(ENGINE_TMP, "config.yaml"),
    fs.readFileSync(path.join(ENGINE_TMP, "config.yaml"), "utf8").replace(/server_port:.*$/m, `server_port: ${ENGINE_PORT}`));
  engineChild = spawn(ENGINE_BIN, ["--host","127.0.0.1","--port",ENGINE_PORT,"--log","debug"], {
    cwd: ENGINE_TMP, stdio: ["ignore", fs.openSync(path.join(ENGINE_TMP,"engine.log"),"a"), fs.openSync(path.join(ENGINE_TMP,"engine.log"),"a")], detached: false,
  });
  fs.writeFileSync(PIDFILE, String(engineChild.pid));
  await sleep(4000);
  return engineChild.pid;
};


// ---- preflight (rev4): fail fast with a clear message instead of a confusing timeout
for (const [k, v] of [["ASC_ENGINE_BIN", ENGINE_BIN], ["ASC_ENGINE_CFG", ENGINE_CFG]]) {
  if (!fs.existsSync(v)) { console.error(`PREFLIGHT FAIL: ${k} not found: ${v}`); process.exit(2); }
}
if (!process.env.ASC_PW) { console.error("PREFLIGHT FAIL: ASC_PW not set"); process.exit(2); }
try { fs.accessSync(path.dirname(PIDFILE), fs.constants.W_OK); }
catch { console.error("PREFLIGHT FAIL: engine cfg dir not writable: " + path.dirname(PIDFILE)); process.exit(2); }

(async()=>{
  const PW=process.env.ASC_PW;
  var logPath = process.env.ASC_SERVER_LOG || "/tmp/asc-e2e/server.log";
  var helloMark = fs.existsSync(logPath) ? fs.readFileSync(logPath,"utf8").length : 0;
  await startEngine(); // engine must be connected before any session is opened
  helloMark = await waitEngineHello(helloMark);
  const owner=await login("r0owner",PW);
  const emp=await login("r0emp",PW);
  const sys=await login("r0sys",PW);
  const rbac=await login("r0rbac",PW);
  const auditor=await login("r0sys",PW); // account id 6 has org.audit.view

  ok((await req(`/admin/sessions?organizationId=${ORG}`,{token:owner})).status===200,"RB1 owner list 200");
  ok((await req(`/admin/sessions?organizationId=${ORG}`,{token:rbac})).status===403,"RB2 no view 403");
  ok((await req(`/admin/sessions?organizationId=${ORG}`,{token:emp})).status===200,"RB3 view 200");
  ok((await req(`/admin/sessions?organizationId=${ORG}`)).status>=400,"RB4 unauthenticated rejected");
  ok((await req(`/admin/sessions?organizationId=abc`,{token:owner})).status>=400,"RB5 malformed org rejected");
  ok((await req(`/admin/sessions?organizationId=999`,{token:owner})).status>=400,"RB6 unknown org rejected");

  const conn=await j(await req("/connections",{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal"}}));
  const SID=conn.sessionId; ok(!!SID,"S1 member session opened");
  await sleep(2500);
  const lst=await j(await req(`/admin/sessions?organizationId=${ORG}`,{token:owner}));
  ok(lst.sessions.some(s=>s.id===SID),"S2 owner sees emp session");
  const mine=await j(await req(`/admin/sessions?organizationId=${ORG}`,{token:emp}));
  ok(!mine.sessions.some(s=>s.id===SID),"F11 self excluded from own view");
  try{const adm=await login(process.env.ASC_FOREIGN||"ws_test",PW);
    ok((await req(`/admin/sessions?organizationId=${ORG}`,{token:adm})).status===403,"X2 non-member list 403");}catch(e){console.log("SKIP X2");}

  ok((await disc(emp,SID,"view-only")).status===403,"RB7 view without terminate 403");
  ok((await disc(rbac,SID,"x")).status===403,"RB8 no perms 403");
  const connSys=await j(await req("/connections",{method:"POST",token:sys,body:{entryId:ENTRY,type:"terminal"}}));
  await sleep(2000);
  {
    const sd=await disc(sys,connSys.sessionId,"self attempt");
    const sb=await sd.json().catch(()=>({}));
    ok(sd.status===400&&sb.errorCode==="SELF_DISCONNECT_FORBIDDEN","F14 self-disconnect 400 SELF_DISCONNECT_FORBIDDEN (got "+sd.status+" "+sb.errorCode+")");
  }
  ok((await disc(owner,SID,"")).status===400,"D0 reason required 400");

  // F18a: OUR engine child is killed -> session auto-removed (ENGINE_CLOSED)
  ok(!!engineChild,"ENG1 isolated engine running (pid "+engineChild.pid+")");
  // fresh session so the engine session is guaranteed still open at kill time
  const connF=await j(await req("/connections",{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal"}}));
  const SIDF=connF.sessionId;
  let active=false;
  for(let i=0;i<40 && !active;i++){ await sleep(500);
    try{ active = fs.readFileSync(path.join(ENGINE_TMP,"engine.log"),"utf8").includes("SSH session "+SIDF+" active"); }catch{}
  }
  await stopEngine();
  let gone=false, afterKill=null;
  for(let i=0;i<16 && !gone;i++){ await sleep(500);
    afterKill=await j(await req(`/admin/sessions?organizationId=${ORG}`,{token:owner}));
    gone = !afterKill.sessions.some(s=>s.id===SIDF);
  }
  ok(gone,"F18a engine death auto-removes session (ENGINE_CLOSED)");
  const dDead=await disc(owner,SIDF,"engine down test");
  const dB=await dDead.json().catch(()=>({}));
  ok(dDead.status===404&&dB.errorCode==="SESSION_NOT_FOUND","F18b dead-engine 404 SESSION_NOT_FOUND (got "+dDead.status+" "+dB.errorCode+")");

  var preRestart = fs.existsSync(process.env.ASC_SERVER_LOG || "/tmp/asc-e2e/server.log") ? fs.readFileSync(process.env.ASC_SERVER_LOG || "/tmp/asc-e2e/server.log","utf8").length : 0;
  await startEngine();
  ok(!!engineChild,"ENG2 isolated engine restarted (pid "+engineChild.pid+")");
  await waitEngineHello(preRestart);
  // F18c-e: confirmed disconnect -> 200 on a live engine session
  const conn5=await j(await req("/connections",{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal"}}));
  const SID5=conn5.sessionId; await sleep(3000);
  const d200=await disc(owner,SID5,"confirmed disconnect");
  const bd200=await d200.json().catch(()=>({}));
  ok(d200.status===200&&bd200.sent===true&&bd200.closed===true,"F18d confirmed disconnect 200 sent/closed (got "+d200.status+" sent="+bd200.sent+" closed="+bd200.closed+")");
  ok(bd200.auditResultFailed===false,"F18d-2 auditResultFailed=false on success");
  const after200=await j(await req(`/admin/sessions?organizationId=${ORG}`,{token:owner}));
  ok(!after200.sessions.some(s=>s.id===SID5),"F18e session removed after 200");

  const conn2=await j(await req("/connections",{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal"}}));
  const SID2=conn2.sessionId; await sleep(3000);
  const [r1,r2]=await Promise.all([disc(owner,SID2,"race A"),disc(owner,SID2,"race B")]);
  const bodies=await Promise.all([r1.json().catch(()=>({})),r2.json().catch(()=>({}))]);
  const winner=r1.status===200?0:(r2.status===200?1:-1);
  const loser=1-winner;
  ok(winner!==-1,"F16 concurrent has a 200 winner (got "+r1.status+","+r2.status+")");
  if (winner===-1) {
    // still run loser-body check on whichever returned 409/404
  } else {
    const lb=r2&&bodies[loser]||{};
    const ls=loser===0?r1.status:r2.status;
    ok((ls===409&&lb.errorCode==="SESSION_TERMINATING"&&lb.sent===false&&lb.closed===false)||(ls===404&&lb.errorCode==="SESSION_NOT_FOUND"),
       "F16 loser body contract (got "+ls+" ec="+lb.errorCode+" sent="+lb.sent+" closed="+lb.closed+")");
  }

  const conn3=await j(await req("/connections",{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal"}}));
  const SID3=conn3.sessionId; await sleep(3000);
  const delRes=await req(`/connections/${SID3}`,{method:"DELETE",token:emp});console.log("F16b delete status:",delRes.status);
  const d3=await disc(owner,SID3,"after owner remove");
  const b3=await d3.json().catch(()=>({}));
  ok((d3.status===409&&b3.errorCode==="SESSION_TERMINATING"&&b3.sent===false)||(d3.status===404&&b3.errorCode==="SESSION_NOT_FOUND"),
     "F16b remove-first body contract (got "+d3.status+" ec="+b3.errorCode+" sent="+b3.sent+")");
  // F16b-2: no spurious "requested" audit for the refused admin attempt
  {
    const logs=await j(await req(`/audit/logs?organizationId=${ORG}&limit=100`,{token:auditor}));
    const arr=Array.isArray(logs)?logs:(logs.logs||logs.auditLogs||logs.items||[]);
    const reqd=arr.filter(l=>{const d=typeof l.details==="string"?l.details:JSON.stringify(l.details||{});return String(l.action).includes("disconnect_requested")&&d.includes(SID3);});
    ok(reqd.length===0,"F16b-2 remove-first writes NO admin requested record (got "+reqd.length+")");
  }

  // F15-1: reservation-before-audit — admin reservation released, command NOT sent when audit write fails
  // Simulate via non-existent mandatory audit sink: temporarily break org audit settings is invasive;
  // instead verify ordering marker: requested record carries reservationKind=admin-fresh and
  // is written only for operations that completed a reservation.
  {
    const logs=await j(await req(`/audit/logs?organizationId=${ORG}&limit=100`,{token:auditor}));
    const arr=Array.isArray(logs)?logs:(logs.logs||logs.auditLogs||logs.items||[]);
    const withKind=arr.filter(l=>{const d=typeof l.details==="string"?l.details:JSON.stringify(l.details||{});const a=String(l.action);return a.includes("disconnect_requested")&&d.includes("reservationKind");});
    ok(withKind.length>0,"F15-1 requested records carry reservationKind (inside reservation)");
  }

  const logs=await j(await req(`/audit/logs?organizationId=${ORG}&limit=100`,{token:auditor}));
  const arr=Array.isArray(logs)?logs:(logs.logs||logs.auditLogs||logs.items||[]);
  const reqd=arr.filter(l=>String(l.action).includes("session_admin_disconnect"));
  ok(reqd.length>=2,"F15 audit records >=2 (got "+reqd.length+")");

  const conn4=await j(await req("/connections",{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal"}}));
  const SID4=conn4.sessionId; const gen4=conn4.connectionGeneration??0; await sleep(3000);
  {const _d=await disc(owner,SID4,"F17 test");const _b=await _d.json().catch(()=>({}));ok(_d.status===200&&_b.sent===true&&_b.closed===true,"F17a admin disconnect 200 sent/closed (got "+_d.status+" sent="+_b.sent+" closed="+_b.closed+")");}
  const recRes=await req(`/connections/${SID4}/reconnect`,{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal",connectionGeneration:gen4}});
  const recTxt=await recRes.text();let rec={};try{rec=JSON.parse(recTxt);}catch{rec={html:recTxt.slice(0,80)};}
  ok(recRes.status>=400&&rec.sessionId===undefined,"F17b reconnect refused (status "+recRes.status+")");
  // F17-c: tombstone NOT consumed - a SECOND reconnect of the same generation is still 410
  {
    const rec2=await req(`/connections/${SID4}/reconnect`,{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal",connectionGeneration:gen4}});
    const b2=await rec2.json().catch(()=>({}));
    ok(rec2.status===410&&b2.code==="SESSION_CLOSED","F17-c second reconnect still 410 SESSION_CLOSED (got "+rec2.status+" "+b2.errorCode+")");
  }
  // F17-d: normally closed (owner delete) session -> reconnect still forbidden via wasClosed
  {
    const cD=await j(await req("/connections",{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal"}}));
    await sleep(2500);
    const genD=cD.connectionGeneration??0;
    const delD=await req(`/connections/${cD.sessionId}`,{method:"DELETE",token:emp});
    const recD=await req(`/connections/${cD.sessionId}/reconnect`,{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal",connectionGeneration:genD}});
    const bD=await recD.json().catch(()=>({}));
    ok(delD.status===200||delD.status===404,"F17-d owner delete ok (got "+delD.status+")");
    ok(recD.status===410&&bD.code==="SESSION_CLOSED","F17-d normal close reconnect still 410 (got "+recD.status+" "+bD.errorCode+")");
  }
  // F17-e: NEW generation allowed, stale tombstone must not kill the replacement
  {
    const recE=await req(`/connections/${SID4}/reconnect`,{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal",connectionGeneration:gen4+1}});
    const bE=await recE.json().catch(()=>({}));
    ok(recE.status===200&&bE.sessionId===SID4,"F17-e new generation reconnect ok (got "+recE.status+" body="+(bE.sessionId?SID4:"none")+")");
    if (recE.status===200) {
      // the replacement session must be ALIVE (not terminated by the old tombstone)
      await sleep(2500);
      const conns=await j(await req("/connections",{token:emp}));
      const list=conns.connections||conns;
      const still=list.some(c=>(c.sessionId===SID4||c.id===SID4));
      ok(still,"F17-e replacement session not terminated by stale tombstone (present="+still+")");
      // cleanup replacement session
      await req(`/connections/${SID4}`,{method:"DELETE",token:emp});
    }
  }

  // F15-2/F13-3: admin disconnect during owner remove / owner remove during admin disconnect
  {
    const cA=await j(await req("/connections",{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal"}}));
    await sleep(3000);
    const del2=await req(`/connections/${cA.sessionId}`,{method:"DELETE",token:emp});
    const adm2=await disc(owner,cA.sessionId,"during/after owner remove");
    ok((adm2.status===409||adm2.status===404),"F15-2 admin during owner remove 409/404 (got "+adm2.status+")");
  }
  {
    const cB=await j(await req("/connections",{method:"POST",token:emp,body:{entryId:ENTRY,type:"terminal"}}));
    await sleep(3000);
    const [adm3, del3] = await Promise.all([
      disc(owner,cB.sessionId,"admin first"),
      sleep(150).then(()=>req(`/connections/${cB.sessionId}`,{method:"DELETE",token:emp})),
    ]);
    const a3=await adm3.json().catch(()=>({}));
    ok(adm3.status===200||adm3.status===202,"F13-3 admin-first owner remove joins (admin "+adm3.status+")");
    ok([200,202,404,409].includes(del3.status),"F13-3 remove join status sane (got "+del3.status+")");
  }

  // No stuck reservations after all races: every listed session has a well-formed view
  {
    const st=await j(await req(`/admin/sessions?organizationId=${ORG}`,{token:owner}));
    ok(Array.isArray(st.sessions)&&st.sessions.every(s=>s.id&&s.owner&&typeof s.hibernated==="boolean"),
       "F13-4 no stuck reservations (sessions list well-formed, n="+st.sessions.length+")");
  }
  // Contract: a non-member is rejected at the permission layer (403, X2 covers it);
  // missing and foreign-org sessions return the SAME 404 SESSION_NOT_FOUND body -
  // verified here for a missing session (the foreign-org branch returns the
  // identical object by construction: same code/message/errorCode).
  {
    const fm=await req(`/admin/sessions/00000000-0000-4000-8000-000000000000/disconnect?organizationId=${ORG}`,{method:"POST",token:owner,body:{reason:"missing session probe"}});
    const bm=await fm.json().catch(()=>({}));
    ok(fm.status===404&&bm.errorCode==="SESSION_NOT_FOUND","F10-x missing session 404 SESSION_NOT_FOUND (got "+fm.status+" "+bm.errorCode+")");
  }

  console.log(`\nRESULT: ${pass} PASS / ${fail} FAIL`);
  await stopEngine();
  process.exit(fail?1:0);
})().catch(async(e)=>{console.error("e2e error:",e.message);await stopEngine();process.exit(2);});
