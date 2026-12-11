# V0.2-02 Editor line-number PRE / RED

Baseline: edad539804eb876c0cb2b359f1894a35b097af58 (theme task final, seven workflows green).
Current V0.1 personal release remains 24c15cb9b198a787169127b0cdadcecc31d7288f; main remains b1003e59d5ba7489c3b65898a04fd479fda7be38.

Historical design reference: wip/ui-f04-04-editor-line-numbers-plan @ 1ca668bb22410afa213974803ce4db01e2cff097.
Historical implementation branch is heavily diverged and must not be merged or cherry-picked wholesale: wip/ui-f04-04-line-numbers-green @ 5e91c455c9fb7c2be2e07a49d08277963377adac (405 commits behind current V0.1 baseline).
Historical RED: wip/ui-f04-04-line-numbers-red @ d051ccaa724f83dda06f762f3e4897dfaa46e002; run 48001529303/job 147257549599; five native contract tests failed as expected.

Current suite is restored without behavior changes as tests/suites/158-ui-f04-04-line-numbers.test.ts. Suite 157 remains occupied by the completed theme contract. This first pass intentionally contains no production code. The contract workflow verifies fixed SHA, runs only Suite 158, records native TAP/exit and uploads the first RED artifact.

Historical full browser failure run 48001898020/job 147258773945/Artifact 16142380176 recorded L01 wrap attribute, L03 collapsed-caret update, and L04 resize/mirror geometry/timing issues. These must be fixed and independently re-tested, not removed or weakened.

Implementation boundary: native controlled textarea; explicit wrap=soft; visual-only aria-hidden gutter; hidden layout mirror with correct box-sizing and content width; caret updates on real keyboard/pointer selection; scroll and ResizeObserver synchronization; cap at 10,000 logical lines / 1,000,000 UTF-16 units and hide gutter gracefully above cap. Do not change buffer, edit/save/dirty semantics, preview, Quick File, Host, Store, persistence, plugin registry or V0.1.
