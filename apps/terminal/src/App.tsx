export function App() {
  return (
    <main className="ws-terminal" data-testid="terminal-root">
      <header className="ws-terminal__header">
        <h1>终端</h1>
        <span className="ws-terminal__badge">骨架</span>
      </header>
      <section className="ws-terminal__body" aria-live="polite">
        <p className="ws-terminal__title">终端界面（骨架）</p>
        <p className="ws-terminal__hint">独立安全表面已就绪，会话与终端渲染将在后续切片接入。</p>
      </section>
    </main>
  );
}
