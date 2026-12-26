
const speakeasy=require('/home/arch/Nexterm/node_modules/speakeasy');
const base='http://127.0.0.1:6989';
const fs=require('fs');
const pw=fs.readFileSync('/tmp/hardeningadmin_newpw','utf8').trim();
(async()=>{
  let login=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'hardeningadmin',password:pw})}).then(r=>r.json());
  const tok=login.token; const H={'Authorization':'Bearer '+tok,'Content-Type':'application/json'};
  const sec=await fetch(base+'/api/accounts/totp/secret',{method:'GET',headers:H}).then(r=>r.json());
  const secret=sec.secret||sec.data?.secret;
  console.log('secret_len',(secret||'').length);
  const code=speakeasy.totp({secret,keyEncoding:'base32',encoding:'base32'});
  const v=await fetch(base+'/api/accounts/totp/enable',{method:'POST',headers:H,body:JSON.stringify({code})}).then(r=>r.json());
  console.log('verify_resp',JSON.stringify(v).slice(0,100));
  const l2=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'hardeningadmin',password:pw,code:speakeasy.totp({secret,keyEncoding:'base32',encoding:'base32'})})}).then(r=>r.json());
  console.log('login_totp token_len',(l2.token||'').length);
  const l3=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'hardeningadmin',password:pw})}).then(r=>r.json());
  console.log('login_no_code ->',l3.code,String(l3.message).slice(0,60));
})();
