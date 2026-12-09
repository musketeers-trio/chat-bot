# AI guidelines

General files apply to any project and live at this level. Anything specific to this application lives in `app-logic/`, and wins over the general files.

| Task touches | Read |
| --- | --- |
| Any task | `rules.md` |
| Designing, new code, data, performance or contracts | `engineering.md` |
| External input, authentication, permissions, secrets, uploads or dependencies | `security.md` |
| Large tasks, delegation, memory or independent verification | `workflow.md` |
| Proposing a commit message or a PR / merge request description | `commits.md` |
| This application | `app-logic/README.md` |

Protected: agents must not edit `CLAUDE.md` or anything in `ai/`. The only exception is `app-logic/`, and only when the user asks to record or change an application-specific rule (see rule 11 in `rules.md`).

Keep this table current: every new file needs one row saying when to read it.
