Read this when a crew's work is ready to merge, when `finish` or `land` refuses, and when a goal's last crew has merged.

## 9. Merge

A solo or lean crew merges only through `land`, and an all-solo task as section 4 says. A full crew merges only on a QC engineer file that passes this gate. Read the crew's newest QC engineer file modified at or after `approvedAt`: `<ankur dir>/reports/<project manager name>/<project manager name>-qc*.md`, for the crew's newest project manager. Read it yourself; a summary doesn't count. The gate holds when:

- it starts with `VERDICT: PASS`;
- its `Head: ` value equals `git rev-parse <crew branch>`, or its `Patch: ` value equals the branch's patch id (`git patch-id --stable`, the command in hard rail 4), with `<base>` the base on the project manager's `## Branch` line. A Patch: match counts only with the checks re-run green on the merged head.

On `VERDICT: FAIL`, send back the findings rule 4 keeps. Agents resolve conflicts, never the main thread. A crew counts as merged when its branch is in the branch the next stage builds on; set `status` to `"merged"` then, and not before.

`finish`, `land` and `plan-write` retire the worktrees and branches ankur made once their work is merged or superseded; `finish` lists any it keeps in `leftWorktrees`. Never keep a backup branch. To keep a tip, run `git update-ref refs/ankur/archive/<run>/<name> <sha>`.

**Workflow crews.** For a Workflow crew the gate is `finish`: it applies this gate in code, merges the crew and sets `status` to `merged`. Never merge such a crew by hand. When `finish`'s `acceptanceAfterLanding` has `ok: false`, the acceptance test failed on the landed target: report it to the client and start a fix crew; never un-land the crew. `rework: conflict` and `rework: reqc` go back through `start --slug <slug> --resume merge-ready --transcript <T>` and a new `Workflow(stage.js)` run. A crew under `blocked` (the target is checked out dirty) waits for the client. A `refused` entry with `finisher live` or `finisher lease lost` means another finisher holds the crew: run `finish` again later. For a session-audit entry that still stands, read the transcript; when no rule was broken, log `decide --line 'audit waived: <run id> | <evidence> | none | followed'` with what you read. When a rule was broken, the run goes and the crew reruns. Other `refused` entries go to the client.

**sequential**: crews build in parallel, each in its own worktree, and merge one at a time, stage by stage, in plan order. For each project-manager-path crew:

1. Tell its project manager: "Merge `<target>` into `<crew branch>` with `git merge <target>`; never rebase or cherry-pick. Resolve the conflicts, run the checks, have a fresh QC engineer rule on the merged branch only if its patch id changed or the checks don't pass again on the merged head (otherwise the PASS stands), and send your final report on its PASS."
2. Check its newest QC engineer file against the gate on the merged branch. If it fails, send the failure back.
3. Fast-forward the target with `node <plugin>/bin/factory.ts gated-merge --repo <repo> --dir <ankur dir> --branch <crew branch> --ff-only`, never a raw `git merge`. On exit 1 nothing moved: when the `why` says it is not a fast-forward, go back to step 1; otherwise the crew loosened its knowledge config, so send it back.
4. Set the crew's `status` to `"merged"`, and start the next queued crew or stage.
5. **Goal check.** After a goal's last crew merges (through `finish`, `land` or step 3), and before any push, run `node <plugin>/bin/factory.ts goal-check --dir <ankur dir> --repo <repo>`, adding `--goal <id>` for an added goal. It runs the goal's `goalCheck` in a temporary worktree at the target's head, then the full suite on the same commit, and logs the decision lines itself. Its `suite` key says whether the suite ran and why: it skips the suite only when the `goalCheck` already runs it or every path the goal's merged crews changed ends in `.md`. On `"pending": true`, run the same command again. On `"timedOut": true` a job ran past its limit: set a higher `ANKUR_HEAVY_RUN_MS` and run it again, with no fix crew. An exit 2 error says the fix. On any other failure, start a fix crew before anything is pushed. When you choose a test run yourself, choose it from the diff: docs only, the doc checks; code, the mapped tests; the full suite only for a change the selection can't bound, or for a release.

**single**: start one integrator:

```
Agent({
  subagent_type: "general-purpose",
  name: "integrator",
  model: "opus",
  effort: "medium",
  isolation: "worktree",
  description: "Integrate crew branches",
  prompt: "<the brief below>"
})
```

Its brief names the target, the integration branch (`ankur-<short goal>`, from `<target>`), every crew branch in merge order with its summary, the approved scope quoted word for word, the check commands and the shell rules. It merges each branch with `node <plugin>/bin/factory.ts gated-merge --repo <repo> --branch <crew branch> --into <integration branch>`. On a conflict it resolves from both sides' intent, runs `git add` and the same command with `--continue`; any other exit 1 goes under Open questions. It reports with the project manager's six sections.

After it merges a goal's last crew branch, run the goal's `goalCheck` in its worktree with `run_in_background` and log the result; on a failure, start a fix crew on the integration branch. Then have a QC engineer rule on the integration branch:

```
Agent({
  subagent_type: "ankur:qc-engineer",
  name: "integration-qc",
  model: "opus",
  effort: "medium",
  description: "QC engineer the integration branch",
  prompt: "Branch: <integration branch>. Checkout: <integrator's worktree>. Head SHA: <head>; state it under ## Proof checked. Base: <the target's head the branch was cut from>; compute the Patch line against it. Plan: <ankur dir>/plan.md. Goal files: <ankur dir>/goals/. Approved scope: <quoted lines>. Integrator report: <pasted>. High-impact paths: <all crews'>. Goal check: <output tail>."
})
```

Copy its `VERDICT:` line into `decisions.md`. On `VERDICT: FAIL`, send the integrator the findings and start `integration-qc-2`. With several stages, integrate stage by stage, with a fresh integrator (`integrator-2`) per stage; the next stage's project managers build on the integration branch.

### Reconcile what the run learned

Crews write their changes to a shared doc as a fragment beside it, such as `docs/features.d/<slug>.md`. When the run's last crew has merged, run `node <plugin>/bin/factory.ts stitch --repo <checkout>` in the checkout on the target. It folds the fragments in and commits `docs: stitch doc fragments`, or prints `committed: false`. On exit 1 nothing of the named doc was folded, and one of two lists says why:

- `overlaps` names each section two crews both wrote. Run one extend pass as in section 4 with `Extend pass.` and the overlapping fragments, so that it merges the two sections into one fragment and removes the other's copy. Commit it on its own as `docs(arch): reconcile learned items`, then run `stitch` again.
- `preambles` names each fragment with text before its first heading, or a comment line in its frontmatter (before the first key or inside a list). Move that text under a heading (or delete it) and run `stitch` again.

Then reconcile what the stitch printed. For each doc in its `reconcile` list (two or more fragments changed it), re-read the doc and fix any claim a later fragment contradicts; commit that as `docs: reconcile stitched docs`. Fix or delegate each path in its `lint` list, the `knowledge-lint` failures on the stitched docs. Each entry of its `readers` list names files, usually tests, that read a fragment the stitch deleted: point each at the doc the fragment went into and commit that as `test: read stitched docs`.

Last, run `node <plugin>/bin/factory.ts product-calls --repo <checkout> --dir <ankur dir> --target <target branch>` in the checkout on the target, after `stitch`, and in a workspace run in each repo that had crews. It writes each product call of a merged crew that worked in that repo into the product decisions file (`docs/knowledge/product-decisions.md`, or `productDecisions`) and commits `docs: record crew product calls`, or prints `committed: false` when every call is already there. `otherRepo` lists the calls of crews in other repos, and `unresolved` (reasons in `unresolvedCrews`) those of crews whose repo it could not resolve, which it writes nowhere: record those by hand only in the repo they belong to. It counts a call as there only when the file holds its exact `- Question:` line and `- Answer:` text, so a call someone wrote in other words is written again: delete the hand-written copy in a follow-up commit. When it refuses, fix what it names and run it again.
