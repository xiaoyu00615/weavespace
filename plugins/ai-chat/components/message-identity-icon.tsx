import {defaultAiAdapterVisual,parseAiAdapterVisual,type AiModelVisual} from '../../../packages/contracts/ai-adapter-visual.ts';
/** Fixed JSX shapes only. Even validated Host data is checked again at render. */
export function MessageIdentityIcon({role,modelVisual}:{role:'user'|'assistant';modelVisual?:AiModelVisual}){
 if(role==='user')return <svg data-ai-identity-icon="user" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="7.5" r="3.5"/><path d="M4 21 L4 19 C4 11.5 20 11.5 20 19 L20 21"/></svg>;
 const parsed=modelVisual?.source==='plugin'||modelVisual?.source==='builtin'?parseAiAdapterVisual(modelVisual.visual):null;
 const visual=parsed??defaultAiAdapterVisual();
 return <svg data-ai-identity-icon={parsed?modelVisual!.source:'default'} viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" strokeLinecap="round" strokeLinejoin="round">
  {visual.icon.shapes.map((s,i)=>{
   const paint={fill:s.fill,stroke:s.stroke,strokeWidth:s.strokeWidth};
   if(s.kind==='circle')return <circle key={i} {...paint} cx={s.cx} cy={s.cy} r={s.r}/>;
   if(s.kind==='rect')return <rect key={i} {...paint} x={s.x} y={s.y} width={s.width} height={s.height} rx={s.rx}/>;
   return <path key={i} {...paint} d={s.commands.map(c=>c.join(' ')).join(' ')}/>;
  })}
 </svg>;
}
