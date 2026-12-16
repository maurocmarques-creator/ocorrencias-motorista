const U={porto:['https://azportoex.brudam.com.br/api/v1','80f260dcd0a7764a0e1b32e4c6595730','74bd7c5a2b5c62de4e333264dd69e2a46f4b7f4e3ebfb4adf91ad56972622d63'],ptx:['https://ptxtransporte.brudam.com.br/api/v1','b45831041f9926f61af06e982cd70e63','55f13643587f0f9762df795d7cd1f81ef13faec2f789abac62fb77f7a3df1537'],pex:['https://pexlogistica.brudam.com.br/api/v1','19657d11bf9e3384271a8e455631ee4e','7546b7457a2c0f2efb39524eb00fa5e858f3b4d8b03ecbf182687e8b4a93a5ba']};
export default async function handler(req,res){
  res.setHeader('Access-Control-Allow-Origin','*');
  const {base,path}=req.query; const u=U[base];
  if(!u||!path||!String(path).startsWith('/tracking/')) return res.status(400).json({error:'bad'});
  try{
    const l=await (await fetch(u[0]+'/acesso/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({usuario:u[1],senha:u[2]})})).json();
    const r=await fetch(u[0]+path,{headers:{Authorization:'Bearer '+l.data.access_key}});
    const t=await r.text();
    return res.status(200).json({status:r.status,body:t.substring(0,1200)});
  }catch(e){return res.status(500).json({error:e.message});}
}
