import { useEffect, useState } from 'react';
import {
  TERMINAL_SETTINGS_LIMITS, type TerminalProfileOption, type TerminalSettings,
  type TerminalUiProfileId
} from '../../../../packages/contracts/terminal.ts';
import { TERMINAL_COPY } from '../terminal-input.ts';

export interface SettingsPanelProps {
  readonly settings: TerminalSettings;
  readonly profiles: readonly TerminalProfileOption[];
  readonly saving: boolean;
  readonly error: string | null;
  readonly onSave: (settings: TerminalSettings) => void;
  readonly onClose: () => void;
}

export function SettingsPanel(props: SettingsPanelProps) {
  const [defaultProfileId, setDefaultProfileId] = useState<TerminalUiProfileId | null>(props.settings.defaultProfileId);
  const [followActiveProject, setFollowActiveProject] = useState(props.settings.followActiveProject);
  const [fontSizeText, setFontSizeText] = useState(String(props.settings.fontSize));
  const [cursorBlink, setCursorBlink] = useState(props.settings.cursorBlink);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !props.saving) {
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [props.onClose, props.saving]);

  const parsedFontSize = Number(fontSizeText);
  const fontSizeValid = fontSizeText.trim().length > 0 && Number.isInteger(parsedFontSize) &&
    parsedFontSize >= TERMINAL_SETTINGS_LIMITS.fontSizeMin &&
    parsedFontSize <= TERMINAL_SETTINGS_LIMITS.fontSizeMax;
  const canSubmit = !props.saving && fontSizeValid;

  return (
    <form
      className="ws-terminal__settings-panel"
      data-testid="terminal-settings-panel"
      aria-label={TERMINAL_COPY.settingsTitle}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSubmit) return;
        props.onSave({
          defaultProfileId,
          followActiveProject,
          fontSize: parsedFontSize,
          cursorBlink
        });
      }}
    >
      <div className="ws-terminal__panel-title">{TERMINAL_COPY.settingsTitle}</div>
      <div className="ws-terminal__panel-fields">
        <label className="ws-terminal__field">
          <span>{TERMINAL_COPY.settingsDefaultProfileLabel}</span>
          <select
            data-testid="terminal-settings-default-profile"
            value={defaultProfileId ?? ''}
            disabled={props.saving}
            onChange={(event) => {
              const value = event.target.value;
              setDefaultProfileId(value === '' ? null : (value as TerminalUiProfileId));
            }}
          >
            <option value="">{TERMINAL_COPY.settingsProfileAuto}</option>
            {props.profiles.map((profile) => (
              <option key={profile.profileId} value={profile.profileId}>{profile.label}</option>
            ))}
          </select>
        </label>
        <label className="ws-terminal__field ws-terminal__field--check">
          <input
            type="checkbox"
            data-testid="terminal-settings-follow-project"
            checked={followActiveProject}
            disabled={props.saving}
            onChange={(event) => { setFollowActiveProject(event.target.checked); }}
          />
          <span>{TERMINAL_COPY.settingsFollowLabel}</span>
        </label>
        <label className="ws-terminal__field">
          <span>{TERMINAL_COPY.settingsFontSizeLabel}</span>
          <input
            type="number"
            data-testid="terminal-settings-font-size"
            min={TERMINAL_SETTINGS_LIMITS.fontSizeMin}
            max={TERMINAL_SETTINGS_LIMITS.fontSizeMax}
            step={1}
            value={fontSizeText}
            disabled={props.saving}
            onChange={(event) => { setFontSizeText(event.target.value); }}
          />
        </label>
        <label className="ws-terminal__field ws-terminal__field--check">
          <input
            type="checkbox"
            data-testid="terminal-settings-cursor-blink"
            checked={cursorBlink}
            disabled={props.saving}
            onChange={(event) => { setCursorBlink(event.target.checked); }}
          />
          <span>{TERMINAL_COPY.settingsCursorBlinkLabel}</span>
        </label>
      </div>
      {props.error ? (
        <p className="ws-terminal__panel-error" role="alert" data-testid="terminal-settings-error">{props.error}</p>
      ) : null}
      <div className="ws-terminal__panel-actions">
        <button
          type="submit"
          className="ws-terminal__button ws-terminal__button--primary"
          data-testid="terminal-settings-save"
          disabled={!canSubmit}
        >
          {props.saving ? TERMINAL_COPY.settingsSaving : TERMINAL_COPY.settingsSaveButton}
        </button>
        <button
          type="button"
          className="ws-terminal__button"
          data-testid="terminal-settings-close"
          disabled={props.saving}
          onClick={props.onClose}
        >
          {TERMINAL_COPY.settingsCloseButton}
        </button>
      </div>
    </form>
  );
}
