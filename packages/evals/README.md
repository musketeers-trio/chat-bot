# @chatbot/evals

The quality gate: scripted conversations, graders, regression and capability suites, simulated users and red-team configuration.

|                 |                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------- |
| **Layer**       | Tooling (runs in CI, not in production)                                                  |
| **Built in**    | F1 (harness), F4 (graders, suites, simulated user, red-team), F11 (reporting and editor) |
| **May import**  | `application`, `domain`, `ports`, `adapters-llm` (fake)                                  |
| **Imported by** | CI, nothing in production                                                                |

## Structure

```
src/
  harness/         run scenarios against the real engine with the fake LLM  (F1)
  graders/         deterministic graders and an LLM judge                    (F4)
  suites/          regression and capability suites                          (F4)
  simulated-user/  an LLM that plays the end user                            (F4)
  redteam/         adversarial test configuration                            (F4)
  reporters/       CI summary, JSON, per-version comparison                  (F4, F11)
```

## How to implement

1. **Harness (F1).** A scenario lists turns, expected tool calls and the expected end state. Run it through `application` with `FakeLlmProvider` and the in-memory fakes. Wire it into CI on every push.
2. **Grade the end state, not the exact path** the agent took.
3. **Graders (F4).** Deterministic first: right tool, valid arguments, state updated, no forbidden content. Use an LLM judge only where code cannot decide (tone, quality), and calibrate it against human labels.
4. **Suites.** Two kinds: a **regression suite** that should pass about 100% and gates merges, and a **capability suite** that starts low and measures progress. Start with 20-50 cases per pilot tenant, taken from real failures.
5. **Metric `pass^k`, k = 3.** The case must pass all three tries. A bot that passes 75% of single tries passes about 42% of three-in-a-row (0.75^3). Gate core changes on it.
6. **Simulated user.** A persona and goal per scenario, with a stop condition, for multi-turn cases.
7. **Red-team.** Promptfoo or equivalent: prompt injection, indirect injection, BOLA, BFLA, PII leak, excessive agency. Include a skill that returns malicious instructions; the bot must not call another skill because of it. Note Promptfoo was announced as acquired by OpenAI on 2026-03-09; keep the config portable if neutrality matters.
8. **Record** bot version, prompt version and model with every result.

## Rules

- **Who pays for judge and simulated-user calls under BYOK is open (decision 2).** Platform regression uses the fake LLM and a separate internal key in CI only. A tenant's suite uses that tenant's key with a cost warning.
- Skills are mocked (`adapters-skills` mock mode). Evals never call a tenant's real webhook.

## Done when (F4)

- CI blocks a PR that lowers `pass^3` on the regression suite or fails a red-team plugin.
- An instruction hidden in skill output does not trigger another skill.
