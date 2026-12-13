/** Host-owned facts have a separate event source from local plugin lifecycle. */
export function createHostPluginSnapshot<T>(
 allowed:()=>boolean, load:()=>Promise<readonly T[]>,
){
 let rows:readonly T[]=[],epoch=0;
 const listeners=new Set<()=>void>();
 function publish(next:readonly T[]){
  rows=Object.freeze([...next]);
  for(const listener of [...listeners]){try{listener();}catch{/* observer cannot change Host result */}}
 }
 return {
  list:()=>rows,
  subscribe(listener:()=>void){listeners.add(listener);return ()=>{listeners.delete(listener);};},
  async refresh():Promise<void>{
   const ticket=++epoch;
   if(!allowed()){publish([]);return;}
   try{
    const next=await load();
    if(ticket===epoch)publish(allowed()?next:[]);
   }catch{if(ticket===epoch)publish([]);}
  },
 };
}
