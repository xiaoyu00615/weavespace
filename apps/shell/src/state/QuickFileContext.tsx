/**
 * Quick File 上下文（S11-B）。
 *
 * 只做一件事：把纯状态模型 `state/quick-file.ts` 接到 React 上。
 * 文件内容**只存在于内存**，不进工作区 Reducer、不进 Core、不发 HTTP。
 */
import {
  createContext,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useProjectPreview } from './ProjectPreviewContext.tsx';
import {useCapabilities} from '../capabilities/CapabilityContext';
import {createQuickComparisonController,type QuickComparisonController,type QuickComparisonState} from '../resource-views/quick-comparison-controller.ts';
import {
  type QuickFileSource,
  type QuickFileState,
} from './quick-file';

export interface QuickFileContextValue {
  state: QuickComparisonState;
  compareFiles(files:readonly File[]):Promise<void>;
  /** 用户明确选择/拖入的文件（浏览器 `File`）。 */
  selectFiles(files: readonly File[], options?: { directory?: boolean }): Promise<void>;
  activate(): void;
  deactivate(): void;
  remove(): void;
}

const QuickFileContext = createContext<QuickFileContextValue | null>(null);

/** 浏览器 File → 纯模型的读取源：只暴露 name/size/read，不带任何路径信息。 */
function sourceOf(file: File): QuickFileSource {
  return {
    name: file.name,
    size: file.size,
    read: () => file.arrayBuffer(),
  };
}

export function QuickFileProvider({ children }: { children: ReactNode }) {
  const { close: closeProjectPreview } = useProjectPreview();
  const {registry}=useCapabilities();
  const controllerRef = useRef<QuickComparisonController | null>(null);
  if (!controllerRef.current) controllerRef.current = createQuickComparisonController();
  const controller = controllerRef.current;

  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);

  const value = useMemo<QuickFileContextValue>(
    () => ({
      state,
      async selectFiles(files, options) {
        closeProjectPreview();
        await controller.open(files.map(sourceOf), { directory: options?.directory });
      },
      async compareFiles(files){
        closeProjectPreview();
        await controller.compare(files.map(sourceOf),file=>{
          const v=registry.resolveViewer(file.extension);
          return v.ok&&v.viewer.acceptsBytes===true&&file.bytes?v.viewer.inspectBytes?.(file.name,file.bytes)??null:null;
        });
      },
      activate: () => {
        closeProjectPreview();
        controller.activate();
      },
      deactivate: () => {
        controller.deactivate();
      },
      remove: () => {
        controller.remove();
      },
    }),
    [controller, state, closeProjectPreview,registry],
  );

  return <QuickFileContext.Provider value={value}>{children}</QuickFileContext.Provider>;
}

export function useQuickFile(): QuickFileContextValue {
  const value = useContext(QuickFileContext);
  if (!value) throw new Error('useQuickFile 必须在 QuickFileProvider 内使用');
  return value;
}

/** 当前是否有正在展示的 Quick File 预览（决定工作区显示预览还是文档）。 */
export function isQuickFileVisible(state: QuickFileState): boolean {
  return state.status === 'ready' && state.active && state.file !== null;
}
