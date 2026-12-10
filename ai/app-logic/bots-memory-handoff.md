# Bots, versions, memory and handoff

How a tenant configures and publishes a bot safely, what the bot remembers and for how long, and how a conversation passes to a human. Phase: F2 (the `bot_version_id` field exists from the start), F6 (versions, aliases, traffic split, memory scopes, handoff, idle timeout). Status tags are defined in `conventions.md`.

## 1. The bot model

| Concept         | Meaning                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Draft**       | The only mutable state of a bot. Edits happen here.                                                                             |
| **Bot version** | An **immutable snapshot**: prompt, model and parameters, skills with pinned versions, tenant policy, knowledge-index reference. |
| **Alias**       | A named pointer (`prod`, `staging`, `test`) to a bot version. Can split traffic. Rollback is repointing an alias.               |

The snapshot must contain **everything that changes behavior**, including the knowledge index. Forgetting one component is a known blind spot of other platforms. (decided)

The `test` alias always points at the draft and has stricter limits. (default)

Per-environment configuration: skill URLs and secrets differ between `test` and `live` (`skills-and-approvals.md`).

## 2. Editing and publishing (step by step)

1. The tenant edits the draft: prompt, model and parameters, allowed skills, policy, knowledge reference.
2. **Validation on save and on publish:**
   - the model and parameters are allowed by the capability matrix (`byok-and-llm.md` section 9);
   - every allowed skill exists, is enabled and has a pinned version;
   - the tenant policy composes with the global policy without relaxing it;
   - the tool count warning (about 20) is shown.
3. Publish: create a new **immutable** bot version from the draft. Numbering is sequential per bot.
4. Write an audit row (publish is a configuration change).
5. Optionally point an alias at the new version in the same call.

Only the draft is ever edited. A published version is never changed.

## 3. Aliases, conversations and rollback

1. A **new conversation** resolves the alias (default `prod`) to a version and **pins** that version id on the conversation. (decided)
2. **Open conversations stay on their version.** Publishing a new version or moving an alias affects only conversations created afterwards. (decided)
3. Moving an alias is an audited action.
4. **Rollback** is moving the alias back to the previous version. It must take effect in under a minute. (default)
5. Versions unused for a long period may be marked inactive. (proposal; Lex uses 6 months)

## 4. Traffic split and variants

- An alias may weight traffic between versions. (default)
- Variant assignment is **stable per conversation**, or per end user if configured, so a person does not flip between versions.
- Every trace and usage record stores the bot version, so latency, tokens, cost and scores can be compared per version. (default)

## 5. Memory scopes

Memory is data, never instructions, and is injected into the context as data. (`run-lifecycle.md` section 11)

| Scope           | Lifetime                                | Key / owner                | Writes                                          |
| --------------- | --------------------------------------- | -------------------------- | ----------------------------------------------- |
| `request`       | One turn only                           | The run                    | Per-turn attributes from the caller.            |
| `conversation`  | The conversation                        | Conversation id            | Skill `state_updates` and explicit bot actions. |
| `user`          | Across conversations                    | Tenant + verified end user | Explicit actions only.                          |
| `bot`           | All users of a bot                      | Bot                        | Tenant configuration or explicit action.        |
| `config/secret` | Configuration                           | Tenant / bot               | Tenant only. **Never visible to the model.**    |
| `skill-local`   | Until the skill's flow ends, then reset | Skill and conversation     | The skill. Persists only if explicitly listed.  |

Rules:

- **Session attributes** persist across turns; **request attributes** live for one turn only. They are kept separate. (default)
- Every write records **provenance**: who wrote it and from which run.
- Cross-session memory (`user`) is a **poisoning surface** (OWASP ASI06). It is written only by explicit actions, never as a side effect of model text.
- End-user attributes from the token are read-only for the bot.
- Memory is personal data: retention and erasure apply (`data-model.md`).
- Sizes are capped. (values open)

## 6. Handoff

Passing a conversation to a human. The platform does not build an inbox: it integrates with the tenant's own desk and an external one (Chatwoot is the first connector in F10). (open, decision 13; recommendation: external desk)

### Conversation statuses

| Status     | Meaning                                            | Bot replies? |
| ---------- | -------------------------------------------------- | ------------ |
| `bot`      | The bot owns the conversation. (Chatwoot: pending) | Yes          |
| `human`    | A human owns it. (Chatwoot: open)                  | **No**       |
| `resolved` | Finished.                                          | No           |
| `snoozed`  | Paused until later.                                | No           |

### Handoff (step by step)

1. A trigger fires: a policy rule, the model asking to hand off, or the tenant calling the API.
2. The conversation status becomes `human`. An audit row is written.
3. We emit `conversation.handoff_requested` as a stream event and as an outbound webhook.
4. We send a **bounded context**: a summary plus selected variables. The size is capped (reference: 28 KB; one platform silently drops context above it, so we cap and verify). (default)
5. From now on, a user message is **stored and emitted as an event, never sent to the model**. No run is created. (`run-lifecycle.md` step 8 of intake)
6. The human works in the tenant's desk. How the human's own replies enter our item log is open; they may be posted back through the API.
7. The tenant returns control with the return-to-bot endpoint, or marks the conversation `resolved` or `snoozed`.
8. Return to bot: status becomes `bot`, a `system_event` item is stored, an audit row is written, and the next user message starts a normal run.

### KPIs

Time to first human response after handoff, and handoff rate per bot version, are reported. (default)

## 7. Session idle timeout (F6)

A conversation with no activity for a period moves to `resolved`, and a later message from the user starts a new conversation (or reopens it). Both the period and the reopen behavior are open.

## 8. Errors in this area

| Code                           | HTTP | When                                                          |
| ------------------------------ | ---- | ------------------------------------------------------------- |
| `VALIDATION_FAILED`            | 422  | Draft invalid on publish (capability, skill, policy).         |
| `MODEL_CAPABILITY_UNSUPPORTED` | 422  | The chosen model cannot run a requested setting (proposal).   |
| `RESOURCE_NOT_FOUND`           | 404  | Unknown bot, version or alias, or outside the caller's scope. |

## 9. Open items

| Item                                     | Status                                                               |
| ---------------------------------------- | -------------------------------------------------------------------- |
| How human replies enter the item log     | open                                                                 |
| Idle timeout period and reopen behavior  | open                                                                 |
| Memory size caps                         | open                                                                 |
| Version inactivity rule                  | proposal                                                             |
| External desk vs own inbox (decision 13) | open (recommendation: external desk, Chatwoot first; confirm at F10) |
