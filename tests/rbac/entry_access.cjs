
const fs=require('fs');
const pass=fs.readFileSync('/tmp/sftp_e2e.cjs','utf8').match(/password:\s*'([^']*)'/)[1];
const base='http://127.0.0.1:6989';
(async()=>{
  const l=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'ws_test',password:pass})}).then(r=>r.json());
  const H={'Authorization':'Bearer '+l.token,'Content-Type':'application/json'};
  // какой identity для entry 2?
  const entries=await fetch(base+'/api/connections',{method:'GET',headers:H}).then(r=>r.json()).catch(()=>null);
  console.log('list entries:',JSON.stringify(entries)?.slice(0,120));
  // identity search
  const idents=await fetch(base+'/api/identities',{method:'GET',headers:H}).then(r=>r.json()).catch(()=>null);
  console.log('identities:',JSON.stringify(idents)?.slice(0,150));
  // собственный entry connect (ssh)
  const own=await fetch(base+'/api/connections',{method:'POST',headers:H,body:JSON.stringify({entryId:2,type:'terminal'})});
  console.log('own entry2 connect ->',own.status);
  // чужой entry (RDP)
  const foreign=await fetch(base+'/api/connections',{method:'POST',headers:H,body:JSON.stringify({entryId:1,identityId:1,type:'display'})});
  console.log('foreign entry1 connect ->',foreign.status);
})();
