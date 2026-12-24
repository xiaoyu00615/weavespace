import { useEffect, useState } from 'react';
import type { TerminalUiProfileId } from '../../../../packages/contracts/terminal.ts';
import type { TerminalProfileOption } from '../../../../packages/contracts/terminal.ts';
import type { TerminalProject } from '../terminal-client.ts';
import { TERMINAL_COPY } from '../terminal-input.ts';
import { ExternalChangeHint } from './ExternalChangeHint.tsx';

export interface NewSessionPanelProps {
  readonly projects: readonly TerminalProject[];
  readonly profiles: readonly TerminalProfileOption[];
  readonly recommendedProjectId: string;
  readonly recommendedFollowsShellProject: boolean;
  readonly recommendedProfileId: string;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly onCreate: (projectId: string, profileId: TerminalUiProfileId) => void;
  readonly onCancel: () => void;
  readonly onClearError: () => void;
}

export function NewSessionPanel(props: NewSessionPanelProps) {
  const [projectId, setProjectId] = useState('');
  const [projectTouched, setProjectTouched] = useState(false);
  const [profileId, setProfileId] = useState<TerminalUiProfileId | ''>(props.profiles[0]?.profileId ?? '');
  const [profileTouched, setProfileTouched] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        props.onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [props.onCancel]);

  const recommendedProject = props.projects.some((item) => item.projectId === props.recommendedProjectId)
    ? props.recommendedProjectId
    : (props.projects[0]?.projectId ?? '');
  const selectedProject = projectTouched && props.projects.some((item) => item.projectId === projectId)
    ? projectId
    : recommendedProject;
  const recommendedProfile = props.profiles.some((item) => item.profileId === props.recommendedProfileId)
    ? props.recommendedProfileId
    : (props.profiles[0]?.profileId ?? '');
  const selectedProfile = profileTouched && props.profiles.some((item) => item.profileId === profileId)
    ? profileId
    : recommendedProfile;
  const canSubmit = !props.submitting && props.projects.length > 0 && props.profiles.length > 0 &&
    selectedProject.length > 0 && selectedProfile.length > 0;

  return (
    <form
      className="ws-terminal__new-panel"
      data-testid="terminal-new-panel"
      aria-label={TERMINAL_COPY.newPanelTitle}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSubmit) return;
        props.onClearError();
        props.onCreate(selectedProject, selectedProfile as TerminalUiProfileId);
      }}
    >
      <div className="ws-terminal__panel-title">{TERMINAL_COPY.newPanelTitle}</div>
      <div className="ws-terminal__panel-fields">
        <label className="ws-terminal__field">
          <span>{TERMINAL_COPY.projectLabel}</span>
          <select
            data-testid="terminal-project-select"
            value={selectedProject}
            disabled={props.submitting || props.projects.length === 0}
            autoFocus={props.projects.length > 0}
            onChange={(event) => {
              setProjectId(event.target.value);
              setProjectTouched(true);
              props.onClearError();
            }}
          >
            {props.projects.length === 0 ? (
              <option value="">{TERMINAL_COPY.noProjects}</option>
            ) : props.projects.map((project) => (
              <option key={project.projectId} value={project.projectId}>{project.displayName}</option>
            ))}
          </select>
        </label>
        <label className="ws-terminal__field">
          <span>{TERMINAL_COPY.profileLabel}</span>
          <select
            data-testid="terminal-profile-select"
            value={selectedProfile}
            disabled={props.submitting || props.profiles.length === 0}
            onChange={(event) => {
              setProfileId(event.target.value as TerminalUiProfileId);
              setProfileTouched(true);
              props.onClearError();
            }}
          >
            {props.profiles.length === 0 ? (
              <option value="">{TERMINAL_COPY.noProfiles}</option>
            ) : props.profiles.map((profile) => (
              <option key={profile.profileId} value={profile.profileId}>{profile.label}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="ws-terminal__panel-hint" data-testid="terminal-new-project-hint">
        {props.recommendedFollowsShellProject ? TERMINAL_COPY.projectFollowHint : TERMINAL_COPY.projectDefaultHint}
      </div>
      <ExternalChangeHint />
      {props.projects.length === 0 ? (
        <p className="ws-terminal__panel-error" role="status">{TERMINAL_COPY.noProjects}</p>
      ) : null}
      {props.profiles.length === 0 ? (
        <p className="ws-terminal__panel-error" role="status">{TERMINAL_COPY.noProfiles}</p>
      ) : null}
      {props.error ? (
        <p className="ws-terminal__panel-error" role="alert" data-testid="terminal-new-error">{props.error}</p>
      ) : null}
      <div className="ws-terminal__panel-actions">
        <button
          type="submit"
          className="ws-terminal__button ws-terminal__button--primary"
          data-testid="terminal-create-submit"
          disabled={!canSubmit}
        >
          {props.submitting ? TERMINAL_COPY.submitting : TERMINAL_COPY.createButton}
        </button>
        <button
          type="button"
          className="ws-terminal__button"
          data-testid="terminal-new-cancel"
          disabled={props.submitting}
          onClick={props.onCancel}
        >
          {TERMINAL_COPY.cancelButton}
        </button>
      </div>
    </form>
  );
}
