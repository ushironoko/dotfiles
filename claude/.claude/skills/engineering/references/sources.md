# Sources and adaptation boundary

This skill adapts engineering methods from [pstack by Lauren Tan](https://github.com/cursor/plugins/tree/43fc4fd50d73f4f32cca95cf8563a4c7b24b80c9/pstack), version 0.15.50, inspected on 2026-12-01. The upstream MIT notice is preserved in `../LICENSE`.

Primary material used:

- `skills/poteto-mode/SKILL.md`, its `worker.md` and 22 playbooks.
- The 24 `skills/principle-*/SKILL.md` principles.
- `architect`, `arena`, `swarm`, `interrogate`, `blast-radius`, `tdd` and `benchmark-checklist`.
- `how`, `why`, `figure-it-out`, `show-me-your-work`, `correct`, `reflect` and `technical-writing`.
- The create/maintain verification and formal-verification skills.

Local mapping:

| Upstream                                                             | Local home                                     |
| -------------------------------------------------------------------- | ---------------------------------------------- |
| Task routing, principles, worker brief                               | `SKILL.md`                                     |
| How/why, technology comparison, reframe                              | `references/investigation.md`                  |
| Feature/bug/refactor/prototype, architect, arena                     | `references/build.md`                          |
| Perf/hillclimb, forensics, benchmark checklist, eval                 | `references/measurement.md`                    |
| Interrogate/blast radius, verification, visual parity, formal checks | `references/verification.md`                   |
| Pickup/pause, decision trail, recall/reflect                         | Existing session/task and project-memory tools |
| PR creation/shipping                                                 | Existing `create-pr` and authorization policy  |

This is a local, compact adaptation, not the upstream plugin or a complete Cursor runtime port. It does not install Cursor's cloud agents, model routing, Bugbot, automations, control-ui/control-cli, statechart renderer or video tooling. Formal verification recipes still require a project-specific model/tool and an actual run. No new speed or success-rate claim follows from installing these instructions.

Deliberate differences include no automatic commits/PRs, no polling, no mandatory delegation for every implementation, no repeated principle-file loading, no separate decision-log service, and no dropping unexecuted security concerns. Existing host safety and the user's model policy take precedence.
