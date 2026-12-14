import type {createResourceController} from './resource-controller.ts';
import type {ComparisonItem} from './compare-plan.ts';
type Controller=ReturnType<typeof createResourceController>;
export type ComparisonResult='opened'|'denied'|'cancelled'|'resource-failed';
/** No layout is published until every staged reference passes the existing controller.
 * Failure closes only references owned by this attempt, not existing viewer instances. */
export async function stageResourceComparison(controller:Controller,items:readonly ComparisonItem[],allowed:()=>boolean,signal:AbortSignal,commit:()=>boolean):Promise<ComparisonResult>{
 if(items.length<2||items.length>4)return 'denied';
 return stageResourceSet(controller,items,allowed,signal,commit);
}
export async function stageResourceSet(controller:Controller,items:readonly ComparisonItem[],allowed:()=>boolean,signal:AbortSignal,commit:()=>boolean):Promise<ComparisonResult>{
 const owned:string[]=[];
 let committed=false;
 const permitted=()=>!signal.aborted&&allowed();
 if(items.length<1||items.length>16||new Set(items.map(i=>i.id)).size!==items.length)return 'denied';
 try{
  for(const item of items){
   if(!permitted())return 'cancelled';
   if(controller.open(item.id,item.reference)!=='opened')return 'resource-failed';
   owned.push(item.id);
  }
  const ready=await new Promise<ComparisonResult>(resolve=>{
   let done=false;
   let unsubscribe=()=>{};
   const finish=(value:ComparisonResult)=>{if(done)return;done=true;clearTimeout(timer);unsubscribe();signal.removeEventListener('abort',check);resolve(value);};
   const check=()=>{
    if(!permitted()){finish('cancelled');return;}
    const views=owned.map(id=>controller.getView(id));
    if(views.some(v=>!v||v.status==='error')){finish('resource-failed');return;}
    if(views.every(v=>v?.status==='ready'))finish('opened');
   };
   const timer=setTimeout(()=>finish('resource-failed'),45000);
   unsubscribe=controller.subscribe(check);signal.addEventListener('abort',check,{once:true});check();
  });
  if(ready!=='opened')return ready;
  if(!permitted())return 'cancelled';
  if(!owned.every(id=>controller.getView(id)?.status==='ready'))return 'resource-failed';
  committed=commit();
  return committed?'opened':'denied';
 }finally{if(!committed)for(const id of owned)controller.close(id);}
}
