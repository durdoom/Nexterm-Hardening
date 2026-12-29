
const fs=require('fs');
const src=fs.readFileSync('/tmp/sftp_e2e.cjs','utf8');
const pass=process.env.RBAC_PASS || src.match(/password:\s*'([^']*)'/)[1];
const base=process.env.RBAC_BASE || 'http://127.0.0.1:6989';
(async()=>{
  const l=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'ws_test',password:pass})}).then(r=>r.json());
  const H={'Authorization':'Bearer '+l.token,'Content-Type':'application/json'};
  const tests=[
    ['GET','/api/accounts',            'users.view?'],
    ['GET','/api/audit',               'audit.view?'],
    ['GET','/api/permissions/groups',  'permissions.manage?'],
    ['GET','/api/engines',             'settings.engines?'],
    ['GET','/api/connections/1',       'entry read (not owner)'],
    ['POST','/api/connections',        'connect (not owner entry1)'],
  ];
  for(const [m,p,label] of tests){
    try{
      const r=await fetch(base+p,{method:m,headers:H,body:m==='POST'?JSON.stringify({entryId:1,identityId:1,type:'display'}):undefined});
      console.log(label.padEnd(28), m, p, '->', r.status);
    }catch(e){console.log(label,'ERR',String(e).slice(0,40));}
  }
})();
