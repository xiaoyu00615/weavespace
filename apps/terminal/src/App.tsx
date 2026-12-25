import { useCallback, useEffect, useRef, useState } from 'react';
import {
  TERMINAL_SETTINGS_DEFAULTS,
  type TerminalProfileOption, type TerminalSettings, type TerminalStatusReason, type TerminalUiProfileId
} from '../../../packages/contracts/terminal.ts';
import { parseTerminalProjectHash } from '../../../packages/contracts/terminal-binding.ts';
import {
  createTerminalClient, TerminalClientFailure,
  type TerminalClient, type TerminalCleanup, type TerminalProject, type TerminalSession
} from './terminal-client.ts';
import {
  TERMINAL_COPY, canInterruptPhase, canRequestClose, closeButtonLabel
} from './terminal-input.ts';
import { SessionTabs } from './components/SessionTabs.tsx';
import { NewSessionPanel } from './components/NewSessionPanel.tsx';
import { SettingsPanel } from './components/SettingsPanel.tsx';
import { StatusBar } from './components/StatusBar.tsx';
import { TerminalViewport, SessionTerminal, type SessionUpdate } from './components/TerminalViewport.tsx';

interface UiSession extends TerminalSession {
  gap: boolean;
  cleanup: TerminalCleanup | null;
  reconnecting: boolean;
  everActive: boolean;
  lost: boolean;
}

type Screen =
  | { readonly kind: 'loading' }
  | { readonly kind: 'disabled' }
  | { readonly kind: 'unavailable'; readonly reason: TerminalStatusReason | 'error' }
  | { readonly kind: 'ready'; readonly profiles: readonly TerminalProfileOption[] };

function toUi(session: TerminalSession): UiSession {
  return {
    ...session,
    gap: false,
    cleanup: null,
    reconnecting: false,
    everActive: session.phase !== 'pendingApproval',
    lost: false
  };
}

function unavailableReasonText(reason: TerminalStatusReason | 'error'): string {
  switch (reason) {
    case 'unsupported-platform':
      return '当前系统不支持终端（仅支持 Windows 11 x64）。';
    case 'unsupported-build':
      return '当前 Windows 版本不支持终端（需要 Build 26100 及以上）。';
    case 'native-launcher-missing':
      return '本机终端组件不可用（缺少原生启动器或 PTY 运行库）。';
    default:
      return '终端当前不可用';
  }
}

function newOperationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (item) => item.toString(16).padStart(2, '0')).join('');
}

export function App() {
  const clientRef = useRef<TerminalClient | null>(null);
  if (clientRef.current === null) clientRef.current = createTerminalClient();
  const client = clientRef.current;

  const [screen, setScreen] = useState<Screen>({ kind: 'loading' });
  const [shellProjectHint, setShellProjectHint] = useState<string | null>(
    () => (typeof window === 'undefined' ? null : parseTerminalProjectHash(window.location.hash))
  );
  const [projects, setProjects] = useState<readonly TerminalProject[]>([]);
  const [sessions, setSessions] = useState<readonly UiSession[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [settings, setSettings] = useState<TerminalSettings>(TERMINAL_SETTINGS_DEFAULTS);
  const [settingsReadWarning, setSettingsReadWarning] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<'interrupt' | 'close' | null>(null);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const showNotice = useCallback((message: string | null) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setNotice(message);
    if (message !== null) {
      noticeTimerRef.current = window.setTimeout(() => {
        noticeTimerRef.current = null;
        setNotice(null);
      }, 6000);
    }
  }, []);

  useEffect(() => () => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const updateShellProjectHint = () => {
      setShellProjectHint(parseTerminalProjectHash(window.location.hash));
    };
    updateShellProjectHint();
    window.addEventListener('hashchange', updateShellProjectHint);
    return () => window.removeEventListener('hashchange', updateShellProjectHint);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await client.bootstrap();
        const availability = await client.status();
        if (cancelled) return;
        if (!availability.available) {
          setScreen({ kind: 'unavailable', reason: availability.reason });
          return;
        }
        const [projectList, sessionList] = await Promise.all([client.projects(), client.sessions()]);
        if (cancelled) return;
        let loadedSettings: TerminalSettings | null = null;
        let readWarning = false;
        try {
          loadedSettings = await client.settings();
        } catch (error) {
          if (cancelled) return;
          if (error instanceof TerminalClientFailure &&
              (error.code === 'ERR_TERMINAL_DISABLED' || error.code === 'ERR_TERMINAL_FORBIDDEN')) {
            throw error;
          }
          readWarning = true;
        }
        if (cancelled) return;
        // Ended sessions stay visible as read-only tabs only in the current page;
        // a fresh page must not resurrect closed/failed history from the Host.
        const initial = sessionList
          .filter((item) => item.phase !== 'closed' && item.phase !== 'failed')
          .map(toUi);
        setProjects(projectList);
        setSessions(initial);
        if (loadedSettings) setSettings(loadedSettings);
        setSettingsReadWarning(readWarning);
        setActiveId((current) => current !== null && initial.some((item) => item.sessionId === current)
          ? current
          : (initial[0]?.sessionId ?? null));
        setScreen({ kind: 'ready', profiles: availability.profiles });
      } catch (error) {
        if (cancelled) return;
        if (error instanceof TerminalClientFailure && error.code === 'ERR_TERMINAL_DISABLED') {
          setScreen({ kind: 'disabled' });
        } else {
          setScreen({ kind: 'unavailable', reason: 'error' });
        }
      }
    })();
    return () => { cancelled = true; };
  }, [client]);

  const updateSession = useCallback((sessionId: string, update: SessionUpdate) => {
    setSessions((previous) => previous.map((item) => {
      if (item.sessionId !== sessionId) return item;
      let next: UiSession = { ...item };
      if (update.snapshot) next = { ...next, ...update.snapshot };
      if (update.phase !== undefined) next = { ...next, phase: update.phase };
      if (update.faulted !== undefined) next = { ...next, faulted: update.faulted };
      if (update.generation !== undefined) next = { ...next, generation: update.generation };
      if (update.gap !== undefined) next = { ...next, gap: update.gap };
      if (update.cleanup !== undefined) next = { ...next, cleanup: update.cleanup };
      if (update.reconnecting !== undefined) next = { ...next, reconnecting: update.reconnecting };
      if (update.everActive === true) next = { ...next, everActive: true };
      if (update.lost !== undefined) next = { ...next, lost: update.lost };
      return next;
    }));
  }, []);

  const activeSession = sessions.find((item) => item.sessionId === activeId) ?? null;

  const handleRemove = (sessionId: string) => {
    const remaining = sessions.filter((item) => item.sessionId !== sessionId);
    setSessions(remaining);
    if (activeId === sessionId) setActiveId(remaining[0]?.sessionId ?? null);
  };

  const requestClose = async (session: TerminalSession): Promise<void> => {
    if (!canRequestClose(session.phase)) {
      if (session.phase === 'closed' || session.phase === 'failed') handleRemove(session.sessionId);
      return;
    }
    setActionBusy('close');
    setBusySessionId(session.sessionId);
    showNotice(null);
    try {
      const cleanup = await client.close(session.sessionId);
      setSessions((previous) => previous.map((item) => item.sessionId === session.sessionId
        ? { ...item, phase: 'closed' as const, cleanup, reconnecting: false }
        : item));
    } catch (error) {
      showNotice(error instanceof TerminalClientFailure ? error.message : TERMINAL_COPY.defaultOperationError);
    } finally {
      setActionBusy(null);
      setBusySessionId(null);
    }
  };

  const handleInterrupt = async (): Promise<void> => {
    if (!activeSession || !canInterruptPhase(activeSession.phase)) return;
    setActionBusy('interrupt');
    showNotice(null);
    try {
      const accepted = await client.interrupt({
        sessionId: activeSession.sessionId,
        generation: activeSession.generation
      });
      if (!accepted) showNotice(TERMINAL_COPY.backpressureNotice);
    } catch (error) {
      showNotice(error instanceof TerminalClientFailure ? error.message : TERMINAL_COPY.defaultOperationError);
    } finally {
      setActionBusy(null);
    }
  };

  const handleCreate = async (projectId: string, profileId: TerminalUiProfileId): Promise<void> => {
    if (creating) return;
    setCreating(true);
    setPanelError(null);
    showNotice(null);
    try {
      const result = await client.create({ projectId, profileId, operationId: newOperationId() });
      const created = toUi(result.session);
      setSessions((previous) => previous.some((item) => item.sessionId === created.sessionId)
        ? previous.map((item) => item.sessionId === created.sessionId ? created : item)
        : [...previous, created]);
      setActiveId(created.sessionId);
      setPanelOpen(false);
    } catch (error) {
      setPanelError(error instanceof TerminalClientFailure ? error.message : TERMINAL_COPY.defaultOperationError);
    } finally {
      setCreating(false);
    }
  };

  const handleSaveSettings = async (next: TerminalSettings): Promise<void> => {
    if (settingsSaving) return;
    setSettingsSaving(true);
    setSettingsError(null);
    try {
      const saved = await client.saveSettings(next);
      setSettings(saved);
      setSettingsOpen(false);
    } catch (error) {
      setSettingsError(error instanceof TerminalClientFailure ? error.message : TERMINAL_COPY.defaultOperationError);
    } finally {
      setSettingsSaving(false);
    }
  };

  if (screen.kind === 'loading') {
    return (
      <main className="ws-terminal" data-testid="terminal-root">
        <section className="ws-terminal__screen" role="status">正在连接终端服务…</section>
      </main>
    );
  }

  if (screen.kind === 'disabled' || screen.kind === 'unavailable') {
    return (
      <main className="ws-terminal" data-testid="terminal-root">
        <section
          className="ws-terminal__screen ws-terminal__screen--unavailable"
          data-testid="terminal-unavailable"
          role="status"
        >
          <p className="ws-terminal__screen-title">
            {screen.kind === 'disabled' ? TERMINAL_COPY.disabledNotice : unavailableReasonText(screen.reason)}
          </p>
        </section>
      </main>
    );
  }

  const effectiveNotice = notice ?? (activeSession?.phase === 'pendingApproval' ? TERMINAL_COPY.pendingNotice : null);
  const canInterrupt = activeSession !== null && canInterruptPhase(activeSession.phase) && actionBusy === null;
  const canClose = activeSession !== null && canRequestClose(activeSession.phase) && actionBusy === null;
  const matchedShellProject = settings.followActiveProject && shellProjectHint !== null &&
    projects.some((item) => item.projectId === shellProjectHint) ? shellProjectHint : null;
  const recommendedProjectId = matchedShellProject ?? (projects[0]?.projectId ?? '');
  const recommendedProfileId = settings.defaultProfileId !== null &&
    screen.profiles.some((item) => item.profileId === settings.defaultProfileId)
    ? settings.defaultProfileId
    : (screen.profiles[0]?.profileId ?? '');

  return (
    <main className="ws-terminal" data-testid="terminal-root">
      <header className="ws-terminal__header">
        <div className="ws-terminal__heading">
          <h1 className="ws-terminal__title">终端</h1>
          {activeSession ? (
            <span className="ws-terminal__active-summary">
              {activeSession.profileLabel} · {activeSession.projectLabel}
            </span>
          ) : null}
        </div>
        <div className="ws-terminal__actions">
          <button
            type="button"
            className="ws-terminal__button"
            data-testid="terminal-settings"
            disabled={creating}
            onClick={() => {
              setSettingsError(null);
              setPanelError(null);
              setPanelOpen(false);
              setSettingsOpen(true);
            }}
          >
            {TERMINAL_COPY.settingsButton}
          </button>
          <button
            type="button"
            className="ws-terminal__button ws-terminal__button--primary"
            data-testid="terminal-new"
            title={TERMINAL_COPY.shortcutsHint}
            onClick={() => {
              setPanelError(null);
              setSettingsOpen(false);
              setSettingsError(null);
              setPanelOpen(true);
            }}
          >
            {TERMINAL_COPY.newButton}
          </button>
          <button
            type="button"
            className="ws-terminal__button"
            data-testid="terminal-toolbar-interrupt"
            disabled={!canInterrupt}
            onClick={() => { void handleInterrupt(); }}
          >
            {TERMINAL_COPY.interruptButton}
          </button>
          <button
            type="button"
            className="ws-terminal__button"
            data-testid="terminal-toolbar-close"
            disabled={!canClose}
            onClick={() => { if (activeSession) void requestClose(activeSession); }}
          >
            {closeButtonLabel(activeSession?.phase ?? 'closed')}
          </button>
        </div>
      </header>

      {settingsReadWarning ? (
        <p className="ws-terminal__panel-error" role="status" data-testid="terminal-settings-read-warning">
          {TERMINAL_COPY.settingsReadWarning}
        </p>
      ) : null}

      <SessionTabs
        sessions={sessions}
        activeSessionId={activeId}
        busySessionId={busySessionId}
        onSelect={(sessionId) => {
          setActiveId(sessionId);
          showNotice(null);
        }}
        onClose={(session) => {
          if (session.phase === 'closed' || session.phase === 'failed') {
            handleRemove(session.sessionId);
          } else {
            void requestClose(session);
          }
        }}
      />

      {panelOpen ? (
        <NewSessionPanel
          projects={projects}
          profiles={screen.profiles}
          recommendedProjectId={recommendedProjectId}
          recommendedFollowsShellProject={matchedShellProject !== null}
          recommendedProfileId={recommendedProfileId}
          submitting={creating}
          error={panelError}
          onCreate={(projectId, profileId) => { void handleCreate(projectId, profileId); }}
          onCancel={() => {
            if (creating) return;
            setPanelOpen(false);
            setPanelError(null);
          }}
          onClearError={() => setPanelError(null)}
        />
      ) : null}

      {settingsOpen ? (
        <SettingsPanel
          settings={settings}
          profiles={screen.profiles}
          saving={settingsSaving}
          error={settingsError}
          onSave={(next) => { void handleSaveSettings(next); }}
          onClose={() => {
            if (settingsSaving) return;
            setSettingsOpen(false);
            setSettingsError(null);
          }}
        />
      ) : null}

      <TerminalViewport empty={sessions.length === 0}>
        {sessions.map((session) => (
          <SessionTerminal
            key={session.sessionId}
            client={client}
            session={session}
            active={session.sessionId === activeId}
            fontSize={settings.fontSize}
            cursorBlink={settings.cursorBlink}
            onUpdate={updateSession}
            onNotice={showNotice}
          />
        ))}
      </TerminalViewport>

      <StatusBar
        notice={effectiveNotice}
        phase={activeSession?.phase ?? null}
        faulted={activeSession?.faulted ?? false}
        gap={activeSession?.gap === true}
        cleanupUnconfirmed={activeSession?.cleanup?.status === 'unconfirmed'}
        reconnecting={activeSession?.reconnecting === true}
        approvalClosed={activeSession?.phase === 'closed' && activeSession.everActive === false}
        projectRevoked={activeSession !== null && activeSession.projectLabel === '项目已不可用' &&
          (activeSession.phase === 'closed' || activeSession.phase === 'failed')}
        sessionLost={activeSession?.lost === true}
      />
    </main>
  );
}
