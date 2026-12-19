// Synthetic PTY test output matching only, not a terminal parser or runtime policy.
export const plain=text=>text.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g,'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r/g,'');
export const hasPowerShellPrompt=text=>/PS [^\n]*>\s*$/.test(plain(text));
