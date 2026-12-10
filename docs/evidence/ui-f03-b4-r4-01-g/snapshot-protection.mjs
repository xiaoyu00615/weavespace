/**
 * G 项旧快照保护：直接的字节级证据（不依赖测试框架的断言文案）。
 * 用真实 createWorkspaceAutosave + MemoryStorage 跑一遍，打印前后记录与 SHA-256。
 */
import { createHash } from 'node:crypto';
import {
  LAST_KEY,
  createWorkspaceAutosave,
  createWorkspaceStore,
  isLegacySnapshotWritable,
  serializeWorkspace,
  serializeWorkspaceForWrite,
  storageKeyFor,
} from 'file:///D:/Workspace/projects/weavespace/apps/shell/src/state/workspace-persistence.ts';
import { viewInstanceIdOf } from 'file:///D:/Workspace/projects/weavespace/apps/shell/src/state/workspace-view-instances.ts';
import { INITIAL_STATE, workspaceReducer } from 'file:///D:/Workspace/projects/weavespace/apps/shell/src/state/workspace-reducer.ts';
import { MemoryStorage } from 'file:///D:/Workspace/projects/weavespace/tests/helpers/s11c-harness.ts';

const KEY = 'ws-b4r401g-fixture-key';
const PRIMARY = 'legacy-group:primary';
const sha = (text) => createHash('sha256').update(text).digest('hex');

const tab = (docId, path) => ({
  docId,
  path,
  projectId: null,
  title: path,
  extension: '.md',
  buffer: `# ${path}\n`,
  dirty: false,
  mode: 'live',
  sessionId: `session-${docId}`,
  viewId: `view-${docId}`,
  baseVersion: 'sha256:aaa',
  revision: 0,
  documentState: 'CLEAN',
  saving: false,
  lastStatus: null,
  errorCode: null,
});

const open = (state, docId) =>
  workspaceReducer(state, {
    type: 'OPEN_VIEW_INSTANCE',
    tab: tab(docId, `${docId}.md`),
    groupId: PRIMARY,
    viewInstanceId: viewInstanceIdOf(PRIMARY, docId),
    hostViewId: `view-${PRIMARY}-${docId}`,
  });

const live = workspaceReducer(
  workspaceReducer(INITIAL_STATE, { type: 'SET_MODE', mode: 'live' }),
  { type: 'SET_WORKSPACE_KEY', workspaceKey: KEY },
);

const storage = new MemoryStorage();
const store = createWorkspaceStore(storage);

/* 1) 旧快照：单窗格、一份文档。 */
const single = open(live, 'a');
const snapshot = serializeWorkspace(single, { workspaceKey: KEY });
store.write(snapshot);
const before = storage.getItem(storageKeyFor(KEY));
const pointerBefore = storage.getItem(LAST_KEY);

/* 2) 同格三份文档 → 成员关系写不下。 */
const crowded = open(open(single, 'b'), 'c');

const autosave = createWorkspaceAutosave({
  store,
  snapshot: () => serializeWorkspaceForWrite(crowded, { workspaceKey: KEY }),
});
const outcome1 = autosave.flush();
const outcome2 = autosave.flush();
const after = storage.getItem(storageKeyFor(KEY));
const pointerAfter = storage.getItem(LAST_KEY);

const out = {
  at: new Date().toISOString(),
  state: {
    tabs: crowded.tabs.map((item) => item.path),
    groupInstances: crowded.viewGroups[PRIMARY].viewInstanceIds.length,
  },
  predicate: { isLegacySnapshotWritable: isLegacySnapshotWritable(crowded) },
  serializationAbility: {
    producesV1: serializeWorkspace(crowded, { workspaceKey: KEY }) !== null,
    tabsInRecord: serializeWorkspace(crowded, { workspaceKey: KEY })?.tabs.length ?? null,
  },
  flush: { first: outcome1, second: outcome2 },
  record: {
    before: { sha256: sha(before), bytes: before.length, sample: before.slice(0, 160) },
    after: { sha256: sha(after), bytes: after.length, sample: after.slice(0, 160) },
    identical: before === after,
    shaEqual: sha(before) === sha(after),
  },
  pointer: { before: pointerBefore, after: pointerAfter, identical: pointerBefore === pointerAfter },
};
console.log(JSON.stringify(out, null, 2));
