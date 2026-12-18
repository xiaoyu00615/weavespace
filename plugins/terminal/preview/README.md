# Dock Shell UI · isolated preview

This is an interactive visual prototype, not the installed client. It is not registered in Shell, opens no processes, reads no project, and does not use the network or persistence. `index.html` is the markup, `dock.css` the neutral visual layer, and `dock.js` the bounded in-memory mock.

Open through a local static server (`python -m http.server 8080 --bind 127.0.0.1` from this directory). Optional: use the browser test with Python Playwright and Chromium:
`python test_preview.py http://127.0.0.1:8080/`.

- [VS Code Integrated Terminal](https://code.visualstudio.com/docs/terminal/basics): explicit shell-profile selection and multiple sessions.
- [Zed terminal](https://zed.dev/docs/terminal): docked placement and reversible panel visibility.
- WeaveSpace adaptation: one title/action row, horizontal session choices, muted gray/white base, preserved editor above, explicit simulation label. Closing a simulated session and collapsing the Dock are distinct.
- Real access, authorizations, PTY, and native process lifetimes are not approximated by this preview. Their existing release gates are unchanged.

Local browser evidence: the modular localhost page and single-file offline build were tested in headless Chromium. Checked profile selection, isolated transcripts/drafts, unrecognized text not executed or interpreted as HTML, collapse/restore, pointer and keyboard sizing, close/empty/new, 390px layout, and no external requests.
