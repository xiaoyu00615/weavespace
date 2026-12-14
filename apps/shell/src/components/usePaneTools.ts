import {useEffect,useId,useRef,useState} from 'react';
export function usePaneTools(){
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);
  const toolsTrigger = useRef<HTMLButtonElement>(null);
  const toolsId = useId();
  const closeTools = () => {
    setToolsOpen(false);
    toolsTrigger.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!toolsOpen) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !toolsRef.current?.contains(event.target)) setToolsOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [toolsOpen]);

 return {toolsOpen,setToolsOpen,toolsRef,toolsTrigger,toolsId,closeTools};
}
