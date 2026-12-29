
const fs=require('fs');
const pass=process.env.RBAC_PASS || fs.readFileSync('/tmp/sftp_e2e.cjs','utf8').match(/password:\s*'([^']*)'/)[1];
const base=process.env.RBAC_BASE || 'http://127.0.0.1:6989';
(async()=>{
  const l=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'ws_test',password:pass})}).then(r=>r.json());
  const H={'Authorization':'Bearer '+l.token,'Content-Type':'application/json'};
  const tests=[
    ['/api/audit/logs','GET',null,'audit.view'],
    ['/api/permissions/groups','GET',null,'permissions.manage'],
    ['/api/engines','GET',null,'settings.engines'],
    ['/api/accounts','GET',null,'users.view'],
    ['/api/snippets','GET',null,'snippets.manage'],
    ['/api/scripts','GET',null,'scripts.manage'],
  ];
  for(const [p,m,b,label] of tests){
    const r=await fetch(base+p,{method:m,headers:H,body:b?JSON.stringify(b):undefined});
    console.log(label.padEnd(20),p,'->',r.status);
  }
})();
