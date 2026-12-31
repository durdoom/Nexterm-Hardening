
// Remote Assist E2E (API lifecycle, isolated server :6997, DB copy /tmp/ra-e2e).
// Run: RA_URL=http://127.0.0.1:6997/api node tests/assist/ra_e2e.cjs
const BASE = process.env.RA_URL || "http://127.0.0.1:6997/api";
let pass=0, fail=0;
const ok=(c,n,x="")=>{ if(c){pass++;console.log("PASS "+n);} else {fail++;console.log("FAIL "+n+" "+x);} };
const req=async(p,{method="GET",token,body}={})=>{
  const h={"Content-Type":"application/json"};
  if(token)h.Authorization="Bearer "+token;
  return fetch(BASE+p,{method,headers:h,body:body?JSON.stringify(body):undefined});
};
const login=async(u,pw)=>{
  const r=await req("/auth/login",{method:"POST",body:{username:u,password:pw}});
  const b=await r.json();
  if(!b.token) throw new Error("login "+u+": "+JSON.stringify(b));
  return b.token;
};
(async()=>{
  let admin, owner, foreign;
  try {
    admin = await login("hardeningadmin","RaE2e-Temp-2026!");
    owner = await login("ws_test","RaE2e-Temp-2026!");
    foreign = await login("r0owner","RaE2e-Temp-2026!");
  } catch(e){ console.log("SETUP-FAIL "+e.message); process.exit(1); }

  // Cleanup: cancel leftover pending requests from previous runs (idempotent re-run)
  {
    const mine = await req("/assist/pending",{token:owner});
    const arr = await mine.json().catch(()=>[]);
    for (const p0 of arr) await req("/assist/"+p0.assistId,{method:"DELETE",token:admin});
  }

  // R1: member of org1 requests assist on entry 4 (owned by ws_test, org1)
  let r = await req("/assist/request",{method:"POST",token:admin,body:{entryId:4,reason:"e2e R1"}});
  ok(r.status===201,"R1 request created","status="+r.status);
  const b1=await r.json().catch(()=>({}));
  const aid = b1.assistId;
  ok(!!aid,"R1 assistId returned");

  // R2: duplicate concurrent request from the same requester
  r = await req("/assist/request",{method:"POST",token:admin,body:{entryId:4,reason:"e2e R2"}});
  ok(r.status>=400,"R2 duplicate/concurrent rejected","status="+r.status);

  // R3: requester cannot self-decide (owner-only)
  r = await req("/assist/"+aid+"/decision",{method:"POST",token:admin,body:{decision:"grant"}});
  ok(r.status===404,"R3 non-owner decision denied (IDOR)","status="+r.status);

  // R4: foreign org user cannot see owner pending list
  r = await req("/assist/pending",{token:foreign});
  const pendF=await r.json();
  ok(Array.isArray(pendF) && !pendF.some(p=>p.assistId===aid),"R4 foreign org pending isolation");

  // R5: owner sees pending request
  r = await req("/assist/pending",{token:owner});
  const pend=await r.json();
  ok(Array.isArray(pend) && pend.some(p=>p.assistId===aid),"R5 owner sees pending");

  // R6: grant without sessionId rejected (400)
  r = await req("/assist/"+aid+"/decision",{method:"POST",token:owner,body:{decision:"grant"}});
  ok(r.status===400,"R6 grant requires sessionId","status="+r.status);

  // R7: grant with foreign session id -> 403/404
  r = await req("/assist/"+aid+"/decision",{method:"POST",token:owner,body:{decision:"grant",sessionId:"nonexistent-session"}});
  ok(r.status>=400,"R7 grant with invalid session rejected","status="+r.status);

  // R8: ws-ticket on non-active assist -> 409
  r = await req("/assist/"+aid+"/ws-ticket",{method:"POST",token:admin});
  ok(r.status===409,"R8 ticket on non-active assist rejected","status="+r.status);

  // R9: deny -> status denied; then grant -> 409
  r = await req("/assist/"+aid+"/decision",{method:"POST",token:owner,body:{decision:"deny"}});
  ok(r.status===200,"R9 deny ok","status="+r.status);
  r = await req("/assist/"+aid+"/decision",{method:"POST",token:owner,body:{decision:"grant",sessionId:"s"}});
  ok(r.status===409,"R9 grant after deny rejected","status="+r.status);

  // R10: ticket after deny -> 409
  r = await req("/assist/"+aid+"/ws-ticket",{method:"POST",token:admin});
  ok(r.status===409,"R10 ticket after deny rejected","status="+r.status);

  // R11: full grant lifecycle with a real SessionManager binding is exercised by
  // the write-bypass regression (W-1) in ra_w1_writeguard.cjs (needs live session).
  // Here: new request after terminal state -> new assistId allowed
  r = await req("/assist/request",{method:"POST",token:admin,body:{entryId:4,reason:"e2e R11 re-request"}});
  ok(r.status===201,"R11 re-request after deny allowed","status="+r.status);
  const aid2=(await r.json()).assistId;

  // R12: revoke by non-owner -> 404
  r = await req("/assist/"+aid2+"/revoke",{method:"POST",token:foreign});
  ok(r.status===404,"R12 foreign revoke denied (IDOR)","status="+r.status);

  // R13: revoke by owner on pending -> 409 (only active can revoke)
  r = await req("/assist/"+aid2+"/revoke",{method:"POST",token:owner});
  ok(r.status===409,"R13 revoke pending rejected","status="+r.status);

  // R14: requester's own entry -> 400 (no assist needed)
  r = await req("/assist/request",{method:"POST",token:owner,body:{entryId:4,reason:"self"}});
  ok(r.status===400,"R14 own entry rejected","status="+r.status);

  console.log("\\nRESULT pass="+pass+" fail="+fail);
  process.exit(fail?1:0);
})().catch(e=>{console.error("FATAL",e);process.exit(1);});
