// Standalone read-only diagnostic using fixed synthetic data, never project files or credentials.
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const fixture=Buffer.from('UklGRjQAAABXRUJQVlA4TCgAAAAvAkAAAC8gEEjaH3qN+RcQFPk/2vwHH0QCg0K2EeDQvQSncBH9j2MF','base64');
const stages=new Set(['com-initialize','factory-create','stream-create','stream-initialize','decoder-create','decoder-initialize','container-format','frame-count','frame-open','frame-size','converter-create','pixel-converter','copy-pixels']);
let report={format:'WebP',platform:process.platform,status:'unavailable',reason:'windows-native-only'};
if(process.platform==='win32'){
 try{
  const native=createRequire(import.meta.url)(fileURLToPath(new URL('../packages/storage/native/windows/build/Release/ai_session_native.node',import.meta.url)));
  if(typeof native.validateImage!=='function')report={...report,reason:'native-export-missing'};
  else{
   if(createHash('sha256').update(fixture).digest('hex')!=='8433db2bacafb2dc13329cf9a1f8cd90d849e9b909dc634c405ff79c8a91899a')throw Error('fixture-integrity');
   const r=native.validateImage('image/webp',fixture);
   if(r?.status==='ready'&&r.width===3&&r.height===2)report={format:'WebP',platform:process.platform,status:'ready',width:3,height:2};
   else{
    const stage=stages.has(r?.stage)?r.stage:undefined;
    const hresult=Number.isInteger(r?.hresult)&&r.hresult>=0&&r.hresult<=0xffffffff?'0x'+r.hresult.toString(16).padStart(8,'0'):undefined;
    report={format:'WebP',platform:process.platform,status:r?.status==='invalid'?'invalid':'unavailable',reason:stage==='decoder-create'?'decoder-creation-failed':'decode-not-confirmed',...(stage?{stage}:{}),...(hresult?{hresult}:{})};
   }
  }
 }catch{report={...report,reason:'native-load-or-probe-failed'};}
}
console.log(JSON.stringify(report));
process.exitCode=report.status==='ready'?0:2;
