import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { ContextPanelContent } from './components/ContextPanelContent';
function Broken(): never { throw new Error('test-only deep React render'); }
function Fixture() {
  const [n,set]=useState(0);
  return <><ContextPanelContent visiblePaneCount={1} panel={{key:'fixture:sync',owner:'fixture',id:'sync',title:'同步异常',apiVersion:1,order:1,render(){throw Error('test-only sync render');}}} />
  <ContextPanelContent visiblePaneCount={1} panel={{key:'fixture:deep',owner:'fixture',id:'deep',title:'子树异常',apiVersion:1,order:2,render:()=> <Broken />}} />
  <button onClick={()=>set(n+1)}>工作台兄弟控件 {n}</button></>;
}
createRoot(document.querySelector('#root')!).render(<Fixture />);
