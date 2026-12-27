Read this when `start` lists a crew under `projectManagers`.

**Project-manager-path crews.** Start them by stage, the lowest stage first: start every crew in the current stage at once, in the order of the `crews` array, in one message, never more than `maxParallelCrews` minus the crews already `running`. There is no batch hold inside a stage. Set each one's `status` to `"running"` in `plan.json` before you send it. When a crew merges, start the next queued crew, and start the next stage in the same turn the moment its last crew merges. End every turn by starting any crew the hooks allow. Crews of an added goal (section 7) run their own stage sequence under the same cap.

```
Agent({
  subagent_type: "ankur:project-manager",
  name: "<slug>",
  model: "opus",
  effort: "medium",
  run_in_background: true,
  isolation: "worktree",
  description: "<slug> crew project manager",
  prompt: "<the brief below>"
})
```

The brief carries the shell rules (section 6); the slug, the goal, the acceptance test and the goal-file path; its stage and verdict, the architecture doc and this run's ADRs; its owned files, the files it must not touch, and its high-impact paths; its members, opt-in roles and skills; its resource slice; `deploy` or `writingSkill` when a member needs it; the promptOverrides line when a project-manager file is set; the other crews' slugs, owns and project manager names; the merge mode, target branch and check commands; its approved scope, quoted word for word; that it asks you for an owns extension before QC; and this rule, verbatim: "Be brave: take the hard path, keep going when it gets difficult, don't ask permission for anything in scope. Never be brave with the truth: proof or it didn't happen."

Each Agent result carries a `[ankur]` note with the path where that project manager's report will be saved. Keep it.

### Keep `status` in `plan.json` current

Edit each project-manager-path crew's `status` as it changes, and log each change: `"running"` before the message that starts it (set it back to `"planned"` if a hook refuses the call), `"merged"` only after the merge happened (the hooks trust this field), `"dropped"` when the client drops the crew.

### When a hook refuses to start a project manager

The plugin checks each `ankur:project-manager` call against `plan.json`, and its refusal says what the crew waits for: `stage <n> isn't merged yet: <slugs>` (wait for the crews it names), a free slot under `maxParallelCrews` (start it when a crew merges), the client's approval of the plan or of the crew's goal (get it, section 5), or a crew `clientApproval` of `"pending"` (wait for the client, then set it to `"approved"`). A crew that names a goal missing from the plan, or a goal with the reserved id `run`, means `plan.json` is wrong: fix it first. Never change `plan.json` just to get past a refusal.
