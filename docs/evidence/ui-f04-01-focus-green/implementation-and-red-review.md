# UI-F04-01-FOCUS-GREEN candidate / fixed RED evidence

Parent: `6568034f9af38ecc3a7fc05d5fa7ef3e1161790c` (production bytes identical to A11Y GREEN `99701709c7b022e2e6b65ee04a553e815e333c4a`).

## Independent RED verification

Both ZIPs were downloaded and independently hashed, sized and CRC-checked; all matched the GitHub metadata.

| Run / job | Artifact | bytes | SHA256 | Native exits |
|---|---|---:|---|---|
| 47845109572 / 146718711426 | 16070699953 | 124839 | 582fc6edfd436c3c6a257249fe5236d9c36e549a6f5baf505bf39a32a72aab6b | 156=0, 157=2 |
| 47845231533 / 146719144207 | 16070568629 | 111946 | ccb0aea47b2665f4f7e373970296575e6ce83e167a82302b2e94da6f1f642b47 | 156=0, 157=1 |

First run `86ba3d4e...`: F01 delivered Tab from search to BODY, hasFocus=false; F02–F04 opening precondition errors after lost focus. First run retained; not a complete RED. Corrected test `6568034f...`: Chrome 158.0.8127.89, Node 22.23.5, fixed SHA, clean source status, no harness errors; 156 10/10 PASS in both runs. F01 forward boundary FAIL (search -> BODY); F02 reverse boundary FAIL (search -> close passes, close -> BODY fails); F03 repeat cycle FAIL; F04 Escape restore PASS (trigger restored, dialog closed). Several BODY observations had document.hasFocus=true, so do not label every failure browser-chrome focus; DOM focus outside dialog is enough to violate strict cycle. No evidence of focus reaching interactive inert application controls. Scope is actual Shell Demo/CDP, not physical keyboard/IME or managed authorization. R2 C03 raw trace still unavailable; exact equivalence not independently proven.

## Implementation contract

One production file: command-palette.tsx. Explicit refs for the two sequential Tab stops (close then search); dialog-local keydown wraps only forward Tab at search and reverse Shift+Tab at close. All other keys, directions, already handled events, Ctrl/Meta/Alt or composing input remain native/unhandled. No global listener, no new focusable options, no ARIA/click/command state/restore hook/CSS change. Keep native dialog inertness and Escape; do not trap focus after dialog close. The existing two-stop topology is intentionally explicit, not a generic modal framework.

Freeze Browser 156 and 157, Suite 155 and original P0. Full Windows CI now includes focus branch and enables the existing 157 gate on it, preserving NTFS checks, typechecks, build, package and exact P0 verification. Separate focused CI also runs independently; do not hide first failures or claim full pass before reviewing native artifacts. Physical foreground shortcuts, actual Chinese IME, live dirty-buffer regression on final SHA, Managed picker/registration/revocation and dialog priorities remain open. Preserve R2 incident state; no further native picker automation, no main merge, no Dock.
