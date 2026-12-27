Read this when every crew is merged or dropped, before anything leaves the machine.

## 10. Report to the client

Stop every subagent, Workflow run and background shell the run left open with TaskStop, then delete the stop job with CronDelete. Check `finish`'s `leftWorktrees` for any worktree it kept.

Always run the scripted retro counts on this run, which start no agent, then ask `due` whether the full retro is due:

```bash
node <plugin>/retro/cli.ts problems <ankur dir>
node <plugin>/retro/cli.ts recur <ankur dir>
node <plugin>/retro/cli.ts due <repo>
# go on only when due printed due: true; the judges and triage then read every run in its runs list
node <plugin>/retro/cli.ts problems <each dir in the runs list>
```

Each `RECURRED:` line from recur is a problem a merged fix was meant to end. `due` prints one JSON line, for example `{"due":true,"why":"count","every":5,"runs":[...]}`: `why` is `count` when `fullRetroEvery` runs (5 when unset) have finished since the last full retro, `recurred` when fewer have but one of them holds a `RECURRED:` line, and `not due` otherwise.

What happens next depends on `runEndRetro` in `.claude/ankur.json`:

- Unset: on `due: true`, the last `problems` call is the `extract` step of the full retro, over every dir in `runs`. Follow the retro skill, section 6 (The full retro), from there for the state calls, the judges, the triage and the skipped marks. On `due: false`, skip the last line and mark `judges`, `triage`, `fixGoal` and `applied` as `skipped` with the detail `not due`.
- `pm`: `due` prints `{"due":null,"why":"pm decides"}` and you decide whether to start the retro judges and triage. Start them when any trigger holds: a `RECURRED:` line; a blocked crew or a spent rework allowance; cost or wall-clock clearly above the previous run; a problem type that `retro/catalog.json` has not seen. Without a trigger, or when skipping despite one, you need a stated reason. Follow the retro skill, section 6, for the steps and the skipped marks.
- `off`: `due` prints `{"due":false,"why":"off"}`. With `runEndRetro` set to `off`, stop after the scripted counts.

Log the retro call with `node <plugin>/bin/factory.ts decide`, whether the retro runs or is skipped, with the evidence for it: the `due` line, or the trigger that held.

The fix goal never starts at run end, and waits for `/ankur:retro` or the client's yes. List the fix-now findings in the report.

Mark the requirements met: for each id in `brief.json`'s `requirements` whose crews all merged, set `Status: met` in `requirements.md`; an id whose crew was dropped stays `open`. Run `node <plugin>/brief/cli.ts check <requirements path>` until it prints `OK:`, then commit the file alone on the target as `docs(req): met <ids>`, with `-m "Ankur-Housekeeping: true"`.

Report exactly these, before anything leaves the machine:

- the plan: each crew's stage, status and agents, and whether the run started on `approval: "auto"` or the client's approval;
- the merge mode and target, and where each came from;
- the requirements marked met, and any left open or filled by default;
- what merged where;
- the checks and their results, and each QC engineer's verdict;
- the real defects and risks still open: FAIL causes left unfixed, `LONG-TERM-COST` items, and the high-impact files that changed;
- the follow-ups, with their count: each crew result's `followUps` list, the QC findings that went to no fix round (a later round found them in code the fix did not touch, and they were not cause 2 or 3 or a trust path) and each `- FOLLOW-UP:` note a QC wrote. A finding that missed the finding form is never a follow-up: it is asked again, then fixed. Each is a candidate for a later goal, never fixed in this run;
- the retro counts, each `RECURRED:` line, the `due` line, and your retro call with its reason.

Surface a suggestion only when it bears on these risks, with its evidence and an honest size. Every other suggestion and note is logged as dropped in `decisions.md`, and never listed in the report.

Ask the client before every push and before opening a PR, unless the project grants you merge or push ownership in its CLAUDE.md or memory. Then you push, open the PR and merge it once the integration QC engineer passes, or in sequential mode once the last crew has merged and its checks pass. In `single` mode, before the one PR, run `node <plugin>/bin/factory.ts knowledge-config-gate --repo <repo> --branch <integration branch>`; on exit 1 open no PR and take the `why` to the client. Production deploys always go to the client.

ankur's own files (`.claude/ankur.json`, the requirements, new personas) stay out of the PR unless its base already holds them. Except in `single` mode, run `node <plugin>/bin/factory.ts pr-branch --repo <repo> --branch <name> --base origin/<target>`, push that branch and open the PR from it. Give the client its `leftOut` list; `--keep <path>` puts a file back. The target itself is never pushed for a PR.

After a PR merges with `gh pr merge`, fast-forward the main checkout yourself: in `<repo>`, with the target checked out, run `git fetch origin <target>`, then `git merge --ff-only origin/<target>`, or `git merge origin/<target>` when the PR came from `pr-branch`. In `single` mode, then run `goal-check` on the target.
