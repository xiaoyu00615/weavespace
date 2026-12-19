// Synthetic byte counter only. No process, shell, real project, or production endpoint.
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';

const secret=()=>randomBytes(32).toString('hex');
const send=(res,status,body,type='application/json')=>{
  res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store',
    'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'});
  res.end(body);
};
const listen=server=>new Promise((resolve,reject)=>{
  server.once('error',reject);
  server.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+server.address().port));
});
const close=server=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});

export async function createContextFixture(){
  const token=secret(), capability=secret();
  let approval=null, created=false, writes=0, origin, shellOrigin;
  const events=[];
  const server=createServer(async(req,res)=>{
    try{
      if(req.headers.host!==new URL(origin).host)return send(res,403,'{}');
      // Test-only, permissionless cross-origin frame control; no tokens or API bridge.
      if(req.method==='GET'&&req.url==='/frame-control'){
        events.push({path:req.url,dest:req.headers['sec-fetch-dest']??null});
        return send(res,200,'<!doctype html><title>Frame control</title><script src="/frame-control.js"></script>','text/html');
      }
      if(req.method==='GET'&&req.url==='/frame-control.js'){
        events.push({path:req.url,dest:req.headers['sec-fetch-dest']??null});
        return send(res,200,'window.frameControlReady=true;','application/javascript');
      }
      if(req.method==='GET'&&(req.url==='/'||req.url==='/?frame-probe=1')){
        const probe=req.url==='/?frame-probe=1';
        if(probe)events.push({path:req.url,dest:req.headers['sec-fetch-dest']??null});
        res.writeHead(200,{
          'Content-Type':'text/html','Cache-Control':'no-store',
          'Content-Security-Policy':"default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Resource-Policy':'same-origin',
          'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'});
        const script=probe?'/client.js?frame-probe=1':'/client.js';
        return res.end('<!doctype html><title>Trusted terminal fixture</title><main id="status">fixture</main><script src="'+script+'"></script>');
      }
      if(req.method==='GET'&&(req.url==='/client.js'||req.url==='/client.js?frame-probe=1')){
        if(req.url.includes('frame-probe'))events.push({path:req.url,dest:req.headers['sec-fetch-dest']??null});
        if(req.headers['sec-fetch-site']!=='same-origin')return send(res,403,'{}');
        return send(res,200,"window.fixtureReady=true; window.callFixture=async(path,body,token)=>{const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','x-fixture-token':token},body:JSON.stringify(body)});return {status:r.status,data:await r.json()}};",'application/javascript');
      }
      if(req.method==='GET'&&req.url==='/bootstrap'){
        if(req.headers['sec-fetch-site']!=='same-origin')return send(res,403,'{}');
        return send(res,200,JSON.stringify({token}));
      }
      const deny=()=>{events.push({path:req.url,origin:req.headers.origin??null,accepted:false});return send(res,403,'{}')};
      if(req.method!=='POST'||req.headers.origin!==origin||
        req.headers['sec-fetch-site']!=='same-origin'||
        req.headers['x-fixture-token']!==token||
        req.headers['content-type']!=='application/json')return deny();
      let raw='';
      for await(const chunk of req){raw+=chunk;if(raw.length>2048)return deny()}
      const data=JSON.parse(raw);
      if(req.url==='/create'){
        if(created||!approval||approval.client!==token||approval.project!==data.project||
          approval.expires<Date.now()||data.project!=='fixture-project')return deny();
        approval=null;created=true;
        events.push({path:req.url,accepted:true});
        return send(res,200,JSON.stringify({capability}));
      }
      if(req.url==='/write'&&created&&data.project==='fixture-project'&&
        data.capability===capability&&data.bytes==='fixture-byte'){
        writes++;events.push({path:req.url,accepted:true});
        return send(res,200,JSON.stringify({writes}));
      }
      return deny();
    }catch{return send(res,400,'{}')}
  });
  origin=await listen(server);
  const shell=createServer((req,res)=>{
    if(req.headers.host!==new URL(shellOrigin).host)return send(res,403,'{}');
    send(res,200,'<!doctype html><title>Untrusted Shell fixture</title><main id="shell">shell</main>','text/html');
  });
  try{shellOrigin=await listen(shell)}catch(e){await close(server);throw e}
  return {origin,shellOrigin,events,token,
    // Direct Node-side stand-in for trusted parent approval; not reachable by HTTP.
    approve(project,ttl=60000){approval={project,client:token,expires:Date.now()+ttl}},
    count:()=>writes,
    async close(){await Promise.all([close(shell),close(server)])}
  };
}
