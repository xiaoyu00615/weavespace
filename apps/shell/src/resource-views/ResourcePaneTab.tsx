import type {Ref} from 'react';
import type {MixedPaneTab} from './pane-subject.ts';
import {useResourcePanes} from './ResourcePaneContext';
import {useQuickFile} from '../state/QuickFileContext';
import {useProjectPreview} from '../state/ProjectPreviewContext';

export function ResourcePaneTab({row,activeRef}:{row:Extract<MixedPaneTab,{kind:'readonly-resource'}>;activeRef?:Ref<HTMLDivElement>}){
 const resources=useResourcePanes(),quick=useQuickFile(),preview=useProjectPreview();
 return <div ref={activeRef} className={row.active?'gtab gtab--active':'gtab'} data-resource-tab={row.viewInstanceId}>
  <button type="button" role="tab" aria-selected={row.active} className="gtab__label" title={row.path} onClick={()=>{quick.deactivate();preview.close();resources.activate(row.viewInstanceId);}}>
   <span className="gtab__title">{row.title}</span><span className="tab__mode">只读</span>
  </button>
  <button type="button" className="gtab__close" aria-label={'关闭资源视图 '+row.title} onClick={()=>resources.close(row.viewInstanceId)}>×</button>
 </div>;
}
