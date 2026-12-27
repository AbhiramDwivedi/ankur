Read this when a crew stops, a project manager messages you or posts a product call, the plugin prompts you, the client asks for more work mid-run, or a report arrives: sections 7 and 8.

## 7. Handle messages from project managers

Only project managers message you. Reply with `SendMessage({ to: "<project manager name>", message: "..." })`. Each message starts with a tag, and a stopped Workflow crew's `tag` is handled the same way:

- `QUESTION:` decide it from the plan, the decision log or an earlier client answer, and say which; otherwise decide it yourself and log it. Only a dangerous call, or a reading that changes the work materially, goes to the client.
- `BLOCKED:` unblock it when you can (a missing input, a collision with another crew). Otherwise put it to the client with the crew name and what the project manager tried. A `why` starting `held by admission:` goes to the resource monitor. A crew that depends on an open client action (a `- [ ] ` line under a `Client actions` heading) waits for the client to do it.
- `BLOCKED: rework allowance spent`: a crew gets one re-plan on your word. When the decision log has no `re-planned:` line for the crew yet, read the QC FAILs, re-plan with a successor project manager (`<slug>-<n>`) and log the evidence. On the program manager path the decision is `re-planned: <slug> as <slug>-<n>`, logged before you start the successor: that line starts its fresh count, and any other successor (after a `CHECKPOINT:` or an idle stop) carries on the crew's count. On the Workflow path the decision is `re-planned: <slug> from qc-<k>`, with `<k>` the QC label number the successor starts at. Resolve an open `allowance-spent` item with `--by pm` and the evidence in `--note`. A crew already re-planned once is not re-planned again unless the client approves: a second `re-planned:` line starts no fresh count until then. Escalate a `replan` item naming the crew, with the open findings of its last QC in `--detail` and what a re-plan would change, and resolve the `allowance-spent` item with `--by pm` and a note that names the `replan` item. On the client's approve, log the re-plan line and re-plan; on reject, drop the crew or bring its scope to the client. Never raise the QC engineer's effort to get past it.
- `BLOCKED: UX rework allowance spent`: the crew's UX fix rounds (`uxAllowance`, default 1) are used up; its QC rework allowance is untouched. Read the UX findings, rule on them as a UX `pm-question` would, log the ruling, and resume the crew with it as an answer at `ux-review` (`--resume answers`, `"at": "ux-review"`). That answer reaches only the reviewer: the crew gets one more UX review and no fix round, and a REWORK there stops the crew again. So a ruling at `ux-review` alone fits only when the code can stay as it is. When a finding still needs a code change, also answer at the name of the task whose files change, with what to change; that re-runs the task, and the extra review sees the new code. Put the look to the client when the direction itself is in doubt.
- `PROPOSAL:` it defaults to no ("Who decides"). A design change goes through a mid-run design slice, below.

A product question inside a crew is not a `QUESTION:` to you: the crew runs the `product-owner` persona with a brief whose first line is `Product call: crew <slug>`. It replies `PO: DECIDE` (answer and reason), `PO: ESCALATE` (the question is not a product question, touches another crew's area, or nothing on file settles it) or `PO: SCOPE-CHANGE` (the answer would contradict approved scope or a client ruling). Each decision is logged as `PO crew <slug>: <question> | <answer> | product-owner | decided`. A `PO: ESCALATE` opens a `pm-question` and stops the crew with `awaiting program manager: <item>`: answer it with `node <plugin>/bin/factory.ts resolve <item> --decision answer --by pm --code <code> --note=<answer> --repo <repo> --dir <ankur dir>` (`factory.ts inbox --recover-codes --repo <repo>` prints the code), then resume the crew. A `PO: SCOPE-CHANGE` opens a client-only `scope-change` item: never decide it yourself. Show it to the client, resolve their reply with `resolve <item> --reply` (**Client replies** in section 5), then resume the crew.

**Watch crew decisions.** A project manager posts each product call with `node <plugin>/bin/factory.ts crew-decision --crew <slug> --task <id> --question=<q> --answer=<a> --by=<who>` and never waits for you. Each `Product call:` brief carries every crew decision of the run so far (`factory.ts decisions`), so crews stay consistent. Start a Monitor on `node <plugin>/bin/factory.ts decisions --open` and answer each call with `factory.ts decision-reply <id> ack`, or `factory.ts decision-reply <id> change --note=<text>`. A call you never answer counts as accepted. The crew applies replies at one checkpoint only: after every member has integrated and green has passed, and before QC. There it reads `factory.ts decision-replies --crew <slug>`, applies them, runs `factory.ts decision-ack --crew <slug> --ids <ids>`, then `factory.ts decision-checkpoint --crew <slug>`. On `change` it re-runs the asking task once with your note. A reply after the checkpoint returns `crewPastCheckpoint: true` and lands in the crew result's `late` list, which becomes a fix at merge that you decide; on `lateUnknown: true`, check `factory.ts decisions --crew <slug>` by hand. Stop the Monitor when `decisions --open` is empty and no crew is running.

### Run a mid-run design slice

Crews never edit the architecture doc or ADRs, except a `design` crew and a `change` crew whose `owns` names the ADR it writes. When you accept a design change:

1. Add a design crew to `plan.json` (`verdict: "design"`, `status: "planned"`, slug, modules, owned paths, acceptance test, `estAgents`), first in the earliest stage whose crews it doesn't depend on. A running crew isn't moved.
2. Move one stage later only the unstarted crews that depend on it.
3. Leave the run's `approval` and `approvedAt` as they are. If a client trigger applies, set the crew's `clientApproval` to `"pending"` and put the slice to the client.
4. Write its goal file and decide its members as in sections 4 and 6, and tell the affected project managers.

When a project manager asks, never approve a permission, a push or a destructive step on the client's behalf.

### Take a new goal mid-run

After `approvedAt` is set, a client request for work no crew covers is a new goal in the same run. A change to an in-flight crew's work is not; it takes the `PROPOSAL:` path. A project manager can't start a goal. Before `approvedAt` is set, fold the request into the plan with a fresh plan design engineer. Never tell the client to open another session.

1. Tell the client in one line that you take it as goal `<id>` and that running crews continue. Log `factory.ts decide --line '[<id>] goal added: <goal on one line> | client request mid-run | none | followed'`. Pick `<id>` from the goal's words, in the crew-slug pattern, never `run`.
2. Start `designer-amend-<id>` (Opus, `medium`, foreground) with first line `Mode: amend`, the goal id and text, the ankur dir, the schema path, `approval: auto`, and the in-flight crews (slug, goal, `owns`, `status`). Check `plan.json` and `plan-<id>.md` with a marker, as in section 4.
3. Check the amendment against section 4's send-back list. When the new goal has a `change` or `design` verdict, a fresh checking engineer reviews its verdicts and collisions; when a client trigger applies, set that goal's `approval` to `"client"`.
4. For an `auto` goal, set `goals[i].approvedAt` to your log time and start. For a `client` goal, show its crews in section 5's table, wait for the client's yes, then set `goals[i].approvedAt`. Never edit the top-level `approval` and `approvedAt`, or another goal's entry.
5. Start its crews by section 6; each brief names the goal id.

### Prompts from the plugin

- `[ankur] stalled:` ask the agent's project manager for its state.
- `[ankur] idle project manager:` it stopped without a final report. Resume it with a message, or start its successor from its report.
- `[ankur] limit reset:` tell each project manager without a final report: "Usage limit reset. Resume from where you stopped."

Read the agent's transcript tail before any TaskStop: a resumed agent may be compacting. When a subagent, Workflow run or background shell this session started has finished and its work is merged, recorded or dropped, stop it with TaskStop, which stops the processes it left too. Ankur stops no process itself.

**The stop job.** When the first crew starts, create a session-scoped recurring job with CronCreate, every 30 minutes, whose prompt is: "ankur stop job: list this session's agents, Workflow runs and background shells. For each that has finished and whose work is merged, recorded or dropped, read its transcript tail if it may be compacting, then stop it with TaskStop." Delete it with CronDelete at run end.

## 8. Collect the reports

A project manager's final report has `## Summary`, `## Branch`, `## Changes`, `## Proof`, `## Checks run` and `## Open questions`, in order. A first line of `QUESTION:`, `BLOCKED:` or `PROPOSAL:` is handled as in section 7. If a report never reached you, read it from its `[ankur]` note path under `<ankur dir>/reports/<project manager name>/`.

A report that starts with `CHECKPOINT:` means work is left. Start a successor `<slug>-2` (then `-3`) with the remaining items, the original goal file `<ankur dir>/goals/<slug>.md`, the predecessor's branch and commit, and the crew's original base. Its members and reports carry its own name; tell the other project managers the new name.
