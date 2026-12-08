import { useCallback, useEffect, useRef } from 'react';
import { classifyPaletteShortcut } from './workbench-commands';

function visible(node: Element | null): node is HTMLElement {
  return node instanceof HTMLElement && node.isConnected && node.getClientRects().length>0
    && !node.closest('[hidden], [inert]') && getComputedStyle(node).visibility!=='hidden';
}
function blocked(dialog: HTMLDialogElement): boolean {
  return Array.from(document.querySelectorAll('[aria-modal="true"], dialog[open], [role="menu"]'))
    .some(node=>node!==dialog&&visible(node));
}
/** One host listener, native dialog owns focus containment and Escape. */
export function useCommandPalette() {
  const dialogRef=useRef<HTMLDialogElement>(null);
  const origin=useRef<HTMLElement|null>(null);
  const frame=useRef<number|null>(null);
  const openCommands=useCallback(()=>{
    const dialog=dialogRef.current;
    if(!dialog||dialog.open||blocked(dialog))return;
    if(frame.current!==null){cancelAnimationFrame(frame.current);frame.current=null;}
    origin.current=visible(document.activeElement)?document.activeElement:null;
    dialog.showModal();
    dialog.querySelector<HTMLInputElement>('input')?.focus();
  },[]);
  const closeCommands=useCallback(()=>{dialogRef.current?.close();},[]);
  const restoreFocus=useCallback(()=>{
    const previous=origin.current;
    origin.current=null;
    if(frame.current!==null)cancelAnimationFrame(frame.current);
    frame.current=requestAnimationFrame(()=>{
      frame.current=null;
      if(dialogRef.current?.open)return;
      // A newly mounted destination may already have assigned focus.
      if(visible(document.activeElement)&&document.activeElement!==document.body&&document.activeElement!==previous)return;
      if(visible(previous)&&!previous.matches(':disabled'))previous.focus({preventScroll:true});
      else document.getElementById('workbench-command-trigger')?.focus({preventScroll:true});
    });
  },[]);
  useEffect(()=>{
    const onKey=(event: KeyboardEvent)=>{
      const dialog=dialogRef.current;
      if(!dialog)return;
      // Consume the application chord even when another modal owns the UI.
      // Otherwise the browser handles Ctrl+Shift+P (e.g. opening Print Preview).
      const disposition=classifyPaletteShortcut(event,!dialog.open&&!blocked(dialog));
      if(disposition==='ignore')return;
      event.preventDefault();
      if(disposition==='open')openCommands();
    };
    window.addEventListener('keydown',onKey);
    return ()=>{
      window.removeEventListener('keydown',onKey);
      if(frame.current!==null)cancelAnimationFrame(frame.current);
      frame.current=null;
    };
  },[openCommands]);
  return {dialogRef,openCommands,closeCommands,restoreFocus};
}
