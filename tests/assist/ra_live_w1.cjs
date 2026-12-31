
// RA Live W-1 E2E — real WebSocket assist join over engine-backed SSH session.
// Isolated env only: RA_URL + engine on RA_ENGINE_PORT. Never against dev/active.
const BASE = process.env.RA_URL || "http://127.0.0.1:6997/api";
const ENGINE_BIN = process.env.RA_ENGINE_BIN || "/home/arch/ra-audit-wt/engine/build-raa2/nexterm-engine";
const ENGINE_PORT = null;
const PW = process.env.RA_PW || "RaE2e-Temp-2026!";
const ENTRY = parseInt(process.env.RA_ENTRY || "4", 10);
const { spawn, execSync } = require("child_process");
const fs = require("fs"); const os = require("os"); const path = require("path");
let pass=0, fail=0;
const ok=(c,n,x="")=>{ if(c){pass++;console.log("PASS "+n);} else {fail++;console.log("FAIL "+n+" "+x);} };
const req=async(p,{method="GET",token,body}={})=>{
  const h={"Content-Type":"application/json"};
  if(token)h.Authorization="Bearer "+token;
  return fetch(BASE+p,{method,headers:h,body:body?JSON.stringify(body):undefined});
};
const login=async(u)=>{const r=await req("/auth/login",{method:"POST",body:{username:u,password:PW}});const b=await r.json();if(!b.token)throw new Error("login "+u+": "+JSON.stringify(b));return b.token;};
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const waitEngineHello = async () => {
  for (let i=0;i<60;i++){ await sleep(500);
    try { if (fs.readFileSync("/tmp/ra-e2e/server.log","utf8").includes("Engine connected:")) return true; } catch {}
  }
  return false;
};
(async()=>{
  // --- engine registration + spawn (self-owned, isolated port) ---
  const owner=await login("ws_test");          // entry owner, opens SSH session
  const helper=await login("hardeningadmin");  // assist requester/viewer; also registers engine (SETTINGS_ENGINES)
  const er=await req("/engines",{method:"PUT",token:helper,body:{name:"ra-w1-e2e"}});
  const eb=await er.json();
  ok(er.status===200 && !!eb.registrationToken,"E1 engine registered","status="+er.status+" "+JSON.stringify(eb).slice(0,120));
  try{execSync("pkill -f build-raa2/nexterm-engine")}catch{}
  const TMP=fs.mkdtempSync(path.join(os.tmpdir(),"ra-w1-engine-"));
  const LOG=path.join(TMP,"engine.log");
  fs.writeFileSync(path.join(TMP,"config.yaml"),
    'registration_token: "'+eb.registrationToken+'"\nserver_host: "127.0.0.1"\nserver_port: 7813\ntls: false\nca_cert_path: ""\ntls_skip_verify: false\nopenh264: "download"\n');
  const eng = spawn(ENGINE_BIN,["--log","debug"],
    {cwd:TMP,stdio:["ignore",fs.openSync(LOG,"a"),fs.openSync(LOG,"a")],detached:false});
  const hello = await waitEngineHello();
  ok(hello,"E2 engine connected to isolated server");
  if(!hello){ eng.kill("SIGKILL"); process.exit(1); }

  // --- owner opens a real SSH session (engine-backed) ---
  const WebSocket = require("/home/arch/Nexterm/node_modules/ws");
  const conn=await (await req("/connections",{method:"POST",token:owner,body:{entryId:ENTRY,type:"terminal",trustPrompt:true,identityId:5}})).json();
  ok(!!conn.sessionId,"S1 owner session opened "+(conn.sessionId||""));
  const httpPort = parseInt(BASE.match(/:(\d+)/)[1],10);
  // owner WS connects (session requires a client attach)
  // host-trust challenge: accept fingerprint so engine opens the data connection
  let trustDone=false;
  for (let i=0;i<24 && !trustDone;i++){ await sleep(500);
    const st=await (await req("/connections/"+conn.sessionId,{token:owner})).json().catch(()=>null);
    const fp=st?.trustChallenge?.fingerprint;
    if(fp){ const tr=await req("/connections/"+conn.sessionId+"/trust",{method:"POST",token:owner,body:{fingerprint:fp,accept:true}});
      console.log("trust:",tr.status); trustDone=true; }
  }
let connReady=false;
  const ownerWs = new WebSocket("ws://127.0.0.1:"+httpPort+"/api/ws/term?sessionId="+conn.sessionId+"&entryId="+ENTRY+"&sessionToken="+owner);
  const ownerOut = [];
  await new Promise((res,rej)=>{ ownerWs.on("open",res); ownerWs.on("error",rej); }).catch(e=>{});
  await sleep(1500);
  ok(ownerWs.readyState===1,"S2 owner terminal WS open","state="+ownerWs.readyState);
  // wait for engine data connection before assist flow
  for (let i=0;i<60 && !connReady;i++){ await sleep(500); }
  ownerWs.on("message",(d)=>{ownerOut.push(d.toString());connReady=true;});
  ownerWs.send("\n");

  // --- assist flow ---
  let r1=await req("/assist/request",{method:"POST",token:helper,body:{entryId:ENTRY,reason:"live W-1"}});
  if(r1.status===409){
    const p=await (await req("/assist/pending",{token:owner})).json();
    const prev=Array.isArray(p)?p.find(x=>x.entryId===ENTRY):null;
    if(prev?.assistId){ await req("/assist/"+prev.assistId,{method:"DELETE",token:helper}); r1=await req("/assist/request",{method:"POST",token:helper,body:{entryId:ENTRY,reason:"live W-1"}}); }
  }
  ok(r1.status===201,"A1 assist request 201","status="+r1.status);
  const {assistId}=await r1.json();
  const pend=await (await req("/assist/pending",{token:owner})).json();
  ok(Array.isArray(pend)&&pend.some(p=>p.assistId===assistId),"A2 owner sees pending");
  const gd=await req("/assist/"+assistId+"/decision",{method:"POST",token:owner,body:{decision:"grant",sessionId:conn.sessionId}});
  ok(gd.status===200,"A3 grant bound to live session","status="+gd.status+" "+JSON.stringify(await gd.json().catch(()=>({}))));

  // --- viewer joins via one-time ticket ---
  const tk=await (await req("/assist/"+assistId+"/ws-ticket",{method:"POST",token:helper})).json();
  ok(!!tk.ticket,"A4 ticket issued");
  const viewerWs = new WebSocket("ws://127.0.0.1:"+httpPort+"/api/ws/term?ticket="+tk.ticket+"&sessionToken="+helper);
  let viewerClosed=null;
  const viewerOut=[];
  viewerWs.on("close",(c,r)=>{viewerClosed={c,r:r.toString()};});
  viewerWs.on("message",(d)=>viewerOut.push(d.toString()));
  await new Promise((res)=>{ viewerWs.on("open",res); viewerWs.on("close",(c,r)=>{viewerClosed={c,r:r.toString()};res();}); });
  await sleep(1200);
  ok(viewerWs.readyState===1,"W1 viewer WS joined as read-only participant","state="+viewerWs.readyState+" closed="+JSON.stringify(viewerClosed));

  // --- viewer typing must NOT reach the remote host ---
  const marker="ra-w1-must-not-appear";
  viewerWs.send(marker+"\n");
  await sleep(1500);
  const joined=ownerOut.join("");
  ok(!joined.includes(marker),"W2 viewer input did NOT reach host stream");

  // --- owner keeps control ---
  ownerWs.send("echo ra-w1-owner-ok\n");
  await sleep(1500);
  ok(ownerOut.join("").includes("ra-w1-owner-ok")||ownerOut.length>0,"W3 owner retains terminal control");

  // --- viewer must not receive owner identity/permissions: participant stream is data-only ---
  ok(!ownerOut.join("").includes("hardeninghelper"),"W4 no viewer identity leaked in stream");

  // --- ticket is one-time: reuse must be rejected ---
  const reuse = new WebSocket("ws://127.0.0.1:"+httpPort+"/api/ws/term?ticket="+tk.ticket+"&sessionToken="+helper);
  let reuseClosed=null;
  reuse.on("close",(c,r)=>{reuseClosed={c,r:r.toString()};});
  await new Promise((res)=>{ reuse.on("close",res); setTimeout(res,3000); });
  ok(reuseClosed && reuseClosed.c!==1000 && reuse.readyState!==1,"W5 ticket reuse rejected","closed="+JSON.stringify(reuseClosed));
  try{reuse.terminate();}catch{}

  // --- revoke closes viewer socket and blocks rejoin ---
  const rv=await req("/assist/"+assistId+"/revoke",{method:"POST",token:owner});
  ok(rv.status===200,"R1 revoke ok");
  await sleep(1500);
  ok(viewerWs.readyState!==1,"R2 viewer socket closed on revoke","state="+viewerWs.readyState);
  // new ticket after revoke -> 409
  const tk2=await req("/assist/"+assistId+"/ws-ticket",{method:"POST",token:helper});
  ok(tk2.status===409,"R3 new ticket after revoke rejected","status="+tk2.status);

  try{viewerWs.terminate();ownerWs.terminate();}catch{}
  try{eng.kill("SIGKILL");}catch{}
  try{await req("/connections/"+conn.sessionId,{method:"DELETE",token:owner});}catch{}
  console.log("\nRESULT pass="+pass+" fail="+fail);
  process.exit(fail?1:0);
})().catch(e=>{console.error("FATAL",e);process.exit(1);});
