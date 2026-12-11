# V0.2-03 REC-05 adaptive toolbar — PRE / RED

Baseline: 384196a881432b82eba252692bb6aa972825daa6 (V0.2-02 editor line numbers accepted; all same-SHA gates green).
V0.1 personal remains 24c15cb9b198a787169127b0cdadcecc31d7288f; main remains b1003e59d5ba7489c3b65898a04fd479fda7be38.

Historical reference: c203de30536e9bbf7c27efe978bb919598eecb01 (DocumentToolbar, ShellLayout, shell.css). Do not cherry-pick or overwrite entire files. Current production code has later save-source guards, theme semantic variables, per-ViewGroup GroupTabStrip, and OpenedDocumentsBar management semantics.

Architecture distinction:
- GroupTabStrip is the real editor tablist scoped to a ViewGroup / ViewInstance.
- OpenedDocumentsBar is a workbench-wide document-management projection (quick select + separate management menu), not another editor tablist.
- This task may move OpenedDocumentsBar into a DocumentToolbar slot, but must not restore the historical global TabStrip or change closeView vs closeTab semantics.

Suite159 is new and first-run RED is expected because the current toolbar is flex-only and ShellLayout renders OpenedDocumentsBar on a separate row. Existing contracts for focused ViewInstance save source, Quick File read-only, and GroupTabStrip must stay green. Preserve original TAP/exit and all failure evidence.
