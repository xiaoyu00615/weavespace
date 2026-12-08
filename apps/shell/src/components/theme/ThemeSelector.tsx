import { useCapabilities } from '../../capabilities/CapabilityContext';
import './theme-selector.css';

/** Generic explicit opt-in; registration/activation alone never changes appearance. */
export function ThemeSelector(){
  const {ready,themes,selectedTheme,selectTheme}=useCapabilities();
  return <div className="ws-theme-selector">
    <label htmlFor="ws-theme-select">工作台配色</label>
    <select id="ws-theme-select" value={selectedTheme?.key??''} disabled={!ready}
      onChange={event=>selectTheme(event.target.value||null)}>
      <option value="">默认灰白</option>
      {themes.map(theme=><option key={theme.key} value={theme.key}>{theme.title}</option>)}
    </select>
    <span>仅本次页面生效，停用主题恢复默认。</span>
  </div>;
}
