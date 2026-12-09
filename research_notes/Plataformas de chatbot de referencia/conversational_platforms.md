# Reference conversational bot platforms: how third-party business logic is connected (as of Dec 2026)

Scope: Rasa (Pro/CALM), Botpress (Studio, ADK, Cloud API), Microsoft Bot Framework / Copilot Studio, Voiceflow, Google Dialogflow CX / Conversational Agents, Amazon Lex V2. Goal: find gaps in a plan for a multi-tenant, API-first TypeScript chatbot platform where tenants bring their own LLM keys and register "skills" (HTTP webhooks and MCP tools).

Research note: ~19 tool calls. Primary docs were fetched for Dialogflow CX webhooks, Lex V2 Lambda input/response/versioning, Rasa custom actions/action server/flow steps, Botpress hooks and doc index, Copilot Studio quotas, and Voiceflow chat runtime. Some areas (Voiceflow Function/API tool internals, Botpress integration definition schema, Copilot Studio connector timeouts) were not fetched in detail and are listed as gaps.

## 1. Contract for defining an action/tool/webhook (name, description, parameter schema, response format, timeouts, retries, error handling)

### Takeaway
Every platform has converged on two coexisting styles: (a) a fixed platform-defined envelope (Lex Lambda event, Dialogflow "standard" WebhookRequest, Rasa action server payload) where the backend reads/writes session state and dialog directives, and (b) schema-described tools (OpenAPI, MCP, REST connectors) that an LLM orchestrator calls with typed parameters. Dialogflow CX publishes the most precise operational contract: per-attempt timeout (5 s default), exactly one automatic non-disableable retry on transient errors, 64 KiB response cap, and named error events that route the conversation.

### Cited Findings

**Google Dialogflow CX / Conversational Agents**
- Two webhook types: *standard* (Dialogflow defines request/response fields; request is a `WebhookRequest` JSON) and *flexible* (you define HTTP method, URL, body; responses can only provide parameter override values) — [Dialogflow CX webhooks](https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook)
- Flexible responses map fields with JSONPath-like `$.fully.qualified.path.to.field` (e.g., `$.routes[0].legs[0].distance.value`); parameter references in flexible request bodies must be quoted and lose quotes at runtime for numeric/list/composite values to keep type — [Dialogflow CX webhooks](https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook)
- Webhook response must be 64 KiB or smaller (both types); no request size limit stated — [Dialogflow CX webhooks](https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook)
- Timeout is configured in seconds and applies per attempt; the doc example uses a default of 5 s; Dialogflow retries once on transient failures (timeouts, dropped connections, 5xx), terminal errors like 404 fail immediately; worst case ≈ 2x timeout (~10 s); retries are "enabled by default and cannot be disabled"; for a 10 s IVR window it recommends a 2.5–4 s timeout — [Dialogflow CX webhooks](https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook)
- On timeout/error status/invalid response, Dialogflow fires a built-in event (e.g., `webhook.error.timeout`) that a handler can catch and continue; `queryResult.webhookStatuses` and `$request.webhook_status_code` expose status; best practice: idempotent handlers, and for slow work return `200 OK` with a fallback message and process asynchronously — [Dialogflow CX webhooks](https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook)
- Playbook "tools" connect generative playbooks to external systems; OpenAPI tools take an OpenAPI schema; parameters support string, number, integer, boolean, array but not object; request/response bodies must be empty or JSON; auth via Dialogflow service agent token or bearer token — [Playbook tools](https://docs.cloud.google.com/dialogflow/vertex/docs/concept/tools)
- Release notes: multiple tool versions supported alongside playbooks and flows; data store tools no longer require a playbook; playbooks gained task and routine types (routine playbooks GA July 2025); service account authorization for tools and webhooks added — [Dialogflow release notes](https://docs.cloud.google.com/dialogflow/docs/release-notes)

**Amazon Lex V2**
- One Lambda function per bot alias per language (not per intent); you select at which conversation stages it is invoked — [Lex V2 Lambda](https://docs.aws.amazon.com/lexv2/latest/dg/lambda.html)
- Input event: `messageVersion` (only "1.0"), `invocationSource` (`DialogCodeHook` after user input, `FulfillmentCodeHook` once required slots are filled), `inputMode` (DTMF/Speech/Text), `sessionId`, `inputTranscript`, `invocationLabel`, `bot` {id,name,localeId,version,aliasId,aliasName}, `interpretations[]` (intent, `nluConfidence`, sentiment, `interpretationSource`: Bedrock|Lex), `proposedNextState`, `requestAttributes`, `sessionState`, `transcriptions[]` — [Lex V2 input format](https://docs.aws.amazon.com/lexv2/latest/dg/lambda-input-format.html)
- "The input format may change without a corresponding change to the messageVersion. Your code shouldn't throw an error if new fields are present." (tolerant-reader contract) — [Lex V2 input format](https://docs.aws.amazon.com/lexv2/latest/dg/lambda-input-format.html)
- Response: required `sessionState.dialogAction.type` ∈ {Close, ConfirmIntent, Delegate, ElicitIntent, ElicitSlot}; optional `messages[]` with `contentType` ∈ {PlainText, SSML, CustomPayload, ImageResponseCard} (cards up to 3 buttons); `messages` required for ElicitIntent/ConfirmIntent; Close needs intent `state` ∈ {Failed, Fulfilled, InProgress}; if no messages are returned Lex uses the messages defined in the bot — [Lex V2 response format](https://docs.aws.amazon.com/lexv2/latest/dg/lambda-response-format.html)
- Slot values carry `originalValue`, `interpretedValue`, `resolvedValues[]` — [Lex V2 response format](https://docs.aws.amazon.com/lexv2/latest/dg/lambda-response-format.html)
- Retry prompts are tracked as `prompt.attempt` = Initial, Retry1…Retry5 — [Lex V2 input format](https://docs.aws.amazon.com/lexv2/latest/dg/lambda-input-format.html)

**Rasa (Pro / CALM)**
- Custom actions must be listed in the domain `actions` section; when predicted, Rasa POSTs a payload with `next_action`, `tracker`, `domain`, `version` to the action server; the server responds with `events` and `responses` lists — [Rasa custom actions](https://rasa.com/docs/reference/primitives/custom-actions/)
- Any language can implement the action server: only a `/webhook` POST endpoint returning events and responses is required; Rasa SDK is the Python implementation. To save bandwidth Rasa first sends only a domain digest; if not cached the server replies HTTP 449 (gRPC: NOT_FOUND) and Rasa resends with the full domain — [Rasa action server](https://rasa.com/docs/reference/integrations/action-server/)
- `endpoints.yml` `action_endpoint`: `url` (HTTP or `grpc://`) or `actions_module` to run Python actions in-process (mutually exclusive; `actions_module` wins). In-process removes a hop but the assistant then holds the same credentials as the actions — [Rasa custom actions](https://rasa.com/docs/reference/primitives/custom-actions/)
- Streaming actions (Rasa Pro/SDK 3.17): `stream_start/stream_chunk/stream_end`; real streaming only via direct execution or gRPC, HTTP falls back to full response; voice barge-in cancels the stream — [Rasa custom actions](https://rasa.com/docs/reference/primitives/custom-actions/); gRPC barge-in window default 30 s (`ACTION_SERVER_STREAM_BARGE_IN_TIMEOUT_SECONDS`) — [Rasa action server gRPC API](https://rasa.com/docs/reference/integrations/action-server/action-server-grpc-api/)
- CALM flow step types: `action`, `collect`, `link`, `call`, `set_slots`, `noop`; MCP tools callable directly from a `call` step with `mcp_server` (beta, 3.14.0+) defined in `endpoints.yml`; input mapping tool `param` → slot; output mapping slot ← Jinja2 expression over `result.structuredContent.<field>`; without output schema the full result is a string at `result.content`; runtime failure cancels the flow and triggers `pattern_internal_error` with `error_source: "mcp_tool"` — [Rasa flow steps](https://rasa.com/docs/reference/primitives/flow-steps/)
- Autonomous sub-agent `call` steps (beta, 3.14.0+) run until completion or `exit_if` conditions — [Rasa flow steps](https://rasa.com/docs/reference/primitives/flow-steps/)

**Botpress**
- Integration actions are called as `actions.{integration}.{actionName}(params)` from actions, tools, workflows, conversations, triggers; custom integrations declare actions in `integration.definition.ts`; added via `adk add slack@2.5.5` (version-pinned, optional `--alias`) — [Botpress ADK integration actions](https://raw.githubusercontent.com/botpress/skills/master/skills/adk/references/integration-actions.md)
- Runtime API exposes `callAction`, `setState`/`patchState`, `cancelScheduledEvent`; separate Chat, Admin, Files, Tables, Runtime APIs — [Botpress docs index](https://www.botpress.com/docs/llms.txt)
- ADK workflows: long-running background processes, split into persisted, resumable checkpoints via `step()`; CLI `adk workflows run <name> [payload] --wait` — [Botpress ADK](https://botpress.com/docs/adk-v2/)

**Microsoft Copilot Studio**
- Tool types include Custom connector (Power Platform connector) and REST API (select endpoints/methods as tools), plus MCP — [Add tools to custom agents](https://learn.microsoft.com/en-us/microsoft-copilot-studio/add-tools-custom-agent)
- Connector payload limit 5 MB (public cloud; GCC 450 KB); message and tool response content limited by the model context window; each model response stream has a non-configurable 5-minute timeout, which does not cover tool/connector execution — [Copilot Studio quotas](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-quotas)
- MCP: SSE transport no longer supported since August 2025 (streamable HTTP only); new/renamed MCP tools may take ~12–24 h to appear after republishing the connector — [Copilot Studio MCP / search summary](https://learn.microsoft.com/en-us/microsoft-copilot-studio/agent-extend-action-mcp); [MCP troubleshooting](https://learn.microsoft.com/microsoft-copilot-studio/mcp-troubleshooting)

**Voiceflow**
- Tools are API tool, Function tool, MCP tool — [Voiceflow docs](https://www.voiceflow.com/docs) ([API tool](https://www.voiceflow.com/docs/documentation/build/tools/api-tool), [Function tool](https://www.voiceflow.com/docs/documentation/build/tools/function-tool), [MCP tool](https://www.voiceflow.com/docs/documentation/build/tools/mcp-tool))

### Inferences
- A good skill contract = JSON Schema params (Dialogflow's "no object params" restriction shows simpler schemas are a practical LLM-tool constraint, but the new platform need not inherit it) + a response that can return (1) data for the LLM, (2) state/slot updates, (3) optional user-facing messages, (4) optional dialog directives (Lex's Delegate/Elicit/Close; Rasa events).
- Copy Dialogflow's failure model: per-attempt timeout, at most 1 retry on transient errors only, idempotency guidance (send an idempotency key), and a named error event the bot designer/LLM can handle instead of a crash.
- Adopt Lex's tolerant-reader rule explicitly in the skill contract: payloads gain fields without version bumps.
- Rasa's domain-digest + 449 pattern is a cheap way to avoid resending large static context (tool catalogs, bot config) per call.
- Rasa mapping MCP output into slots via expressions is a useful pattern: let tenants declare output→variable mappings rather than forcing the LLM to re-extract.

### Gaps
- Exact Voiceflow Function tool contract (inputs/outputs/paths, runtime limits) and API tool timeout were not fetched.
- Botpress `integration.definition.ts` schema (Zod-based input/output) and action execution timeout not verified.
- Lex V2 Lambda timeout for dialog code hooks and Copilot Studio connector/REST tool timeout were not found in fetched pages (a community answer suggests keeping responses under 30 s, not official).
- Rasa action server request timeout default not found in current CALM docs.

## 2. Authentication/signing of webhook calls and propagation of end-user identity/session/context

### Takeaway
Big clouds authenticate outbound calls with platform identity (Google service-agent ID tokens, IAM-invoked Lambda) plus optional static headers/basic auth/OAuth client credentials/mTLS; none of the fetched docs describe HMAC payload signing as the primary mechanism. Identity/context is propagated by passing session id plus two buckets of attributes: persistent session attributes and per-request attributes.

### Cited Findings
- Dialogflow CX webhook auth options: custom auth headers, basic auth, third-party OAuth (client-credentials only; form-encoded POST, creds in body), service account, service agent ID token (audience = webhook URL without query), mTLS; service agent access tokens discontinued; precedence headers > basic > OAuth > service agent; Secret Manager recommended; advises against IP-range allow-listing; HTTPS mandatory; custom CA certs supported; per-environment webhook URL and auth supported; Service Directory for private VPC access (90 s cache) — [Dialogflow CX webhooks](https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook)
- Some Dialogflow integrations populate `WebhookRequest.payload` with channel data (e.g., Phone Gateway caller ID) — [Dialogflow CX webhooks](https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook)
- Lex V2 passes `sessionId`, `sessionState` (incl. session attributes) and `requestAttributes` ("request-specific attributes that the client sends… information that doesn't need to persist for the entire session") to Lambda; Lambda can return `requestAttributes` — [Lex V2 input format](https://docs.aws.amazon.com/lexv2/latest/dg/lambda-input-format.html); [Lex V2 response format](https://docs.aws.amazon.com/lexv2/latest/dg/lambda-response-format.html)
- Rasa sends the full `tracker` (conversation, slots, sender) to the action server — [Rasa custom actions](https://rasa.com/docs/reference/primitives/custom-actions/)
- Copilot Studio manual authentication uses the Bot Framework OAuth flow via `token.botframework.com`; unstructured knowledge sources require user-level sign-in at runtime ("single credential sign-in isn't supported") — [Copilot Studio quotas](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-quotas)
- Voiceflow chat runtime: project API credential must stay server-side; creating a session returns a `sessionKey` that authenticates later requests; session variables can be set on streaming requests — [Voiceflow chat runtime](https://www.voiceflow.com/docs/api-reference/agent-runtime/chat)
- Botpress Cloud API has an authentication page (PAT/bot tokens) — [Botpress API authentication](https://botpress.com/docs/api-reference/authentication.md)

### Inferences
- For a multi-tenant BYO-webhook platform, missing from the big clouds is per-tenant HMAC signing with timestamp + replay window (Stripe/GitHub style); the plan should add it alongside optional static header / OAuth client-credentials / mTLS, with secrets in a vault and per-environment overrides (Dialogflow pattern).
- Separate "session attributes" (persist across turns) from "request attributes" (one turn, e.g., channel metadata, end-user auth token) as Lex does; forward a verified end-user identity claim (e.g., signed JWT from the tenant's front end) rather than raw user-supplied ids.
- Copilot Studio's per-user OAuth for tools is the model for "act on behalf of the end user" skills; the plan likely needs a token-vault for end-user delegated credentials if skills call user-scoped APIs.
- SSRF/private-network access: Dialogflow forbids plain HTTP and offers private connectivity; a multi-tenant platform must block internal IP ranges for tenant-registered URLs.

### Gaps
- No primary source confirming HMAC request signing in any of the six platforms was fetched; Botpress webhook integration secret handling not verified.
- Voiceflow exact auth header name not on the fetched page.

## 3. Conversation state, slots/variables and memory: storage and scoping

### Takeaway
All platforms scope state in layers: per-turn/request, per-session/conversation, per-user (cross-session), per-bot/config, plus flow/workflow-local scopes that reset when the flow ends. Botpress has the clearest explicit taxonomy (workflow, conversation, user, bot, configuration variables).

### Cited Findings
- Botpress variable scopes: workflow, user, conversation, bot, configuration, plus built-in variables; ADK has a "Manage state" page — [Botpress docs index](https://www.botpress.com/docs/llms.txt)
- Botpress Runtime API `setState`/`patchState` for programmatic state — [Botpress docs index](https://www.botpress.com/docs/llms.txt)
- Rasa CALM: slots filled by `collect` reset to null/initial when the flow completes; flow-level `persisted_slots` keeps values (`reset_after_flow_ends` deprecated 3.11, removed 4.0); child flows' slots reset with the parent — [Rasa flow steps](https://rasa.com/docs/reference/primitives/flow-steps/)
- Lex V2: `sessionState` (session attributes, active contexts, intent with slots/state/confirmationState) vs `requestAttributes` (non-persistent) — [Lex V2 input format](https://docs.aws.amazon.com/lexv2/latest/dg/lambda-input-format.html)
- Dialogflow CX: webhook receives session parameter values, current page and last matched intent; responses override parameters — [Dialogflow CX webhooks](https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook)
- Voiceflow: conversations bound to a `sessionKey`; session variables settable per request — [Voiceflow chat runtime](https://www.voiceflow.com/docs/api-reference/agent-runtime/chat)
- Botpress has a configurable retention period and an inactivity-timeout card — [Botpress docs index](https://www.botpress.com/docs/llms.txt)
- Copilot Studio: combined message + tool responses + history must fit the model context window — [Copilot Studio quotas](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-quotas)

### Inferences
- Plan should define at least: `turn` (request attrs), `conversation/session`, `user` (cross-session, keyed by tenant + verified end-user id), `bot` (global per bot), `secret/config` (env-specific, never exposed to LLM), and `flow/skill-local` with explicit reset rules.
- Data retention policy and session inactivity timeout are first-class settings in production platforms; include them per tenant.
- Context-window budgeting (truncation/summarization of history and tool outputs) is a platform concern since tool outputs count against it.

### Gaps
- Exact Botpress/Voiceflow storage limits per variable and retention defaults not fetched.
- Dialogflow session TTL not fetched in this pass.

## 4. Versioning, environments (draft/staging/prod), publishing, rollback

### Takeaway
The dominant pattern is: mutable Draft → immutable numbered Versions → named pointers (alias/environment) that clients target; rollback = repoint the alias. Voiceflow adds traffic splits across environments; Dialogflow versions flows, playbooks and tools independently.

### Cited Findings
- Lex V2: only `Draft` is editable; versions are immutable numbered snapshots, can mix locales from different versions; aliases point to versions; `TestBotAlias` always on Draft and rate-limited; rollback by repointing alias; when an alias is updated, in-progress sessions keep using the current version and new sessions use the new one; versions unused for 6 months become inactive — [Lex V2 versions and aliases](https://docs.aws.amazon.com/lexv2/latest/dg/versions-aliases.html)
- Lex V2 Lambda is associated per alias per locale — [Lex V2 Lambda](https://docs.aws.amazon.com/lexv2/latest/dg/lambda.html)
- Dialogflow CX: edits change a draft; saved versions are frozen snapshots; drafts serve the default environment; specific versions deploy to custom environments (test/dev/prod); versions recommended for production; flow version comparison exists, not for playbooks; tools have versions — [Dialogflow CX versions](https://docs.cloud.google.com/dialogflow/cx/docs/concept/version); environment-specific webhook URLs/auth — [Dialogflow CX webhooks](https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook)
- Voiceflow: Environments (prepare changes separately from live), Version history (publish, review, restore earlier release), Traffic splits across published environments — [Voiceflow docs](https://www.voiceflow.com/docs) ([environments](https://www.voiceflow.com/docs/documentation/deploy/environments/overview), [traffic split](https://www.voiceflow.com/docs/documentation/deploy/environments/traffic-split))
- Botpress: Studio Versions, import/export, bots-as-code, ADK profiles; integrations are version-pinned (`slack@2.5.5`) and published to Botpress Hub — [Botpress docs index](https://www.botpress.com/docs/llms.txt); [Botpress ADK integration actions](https://raw.githubusercontent.com/botpress/skills/master/skills/adk/references/integration-actions.md)
- Copilot Studio: ALM via Dataverse solutions; several knowledge sources explicitly have "No support for Application Lifecycle Management (ALM)" (importing doesn't reprocess them) — [Copilot Studio quotas](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-quotas)

### Inferences
- Plan needs: immutable bot versions that snapshot prompt, model config, skill bindings (with skill versions pinned), and knowledge index reference; environment = alias pointer + env-specific secrets/webhook URLs; session pinning to version during rollout (Lex behavior); optional percentage traffic split for A/B (Voiceflow).
- Skills themselves need versions (Dialogflow tool versions, Botpress pinned integrations) so a tenant's webhook schema change does not silently break published bots.
- Knowledge/RAG indexes are a common ALM blind spot (Copilot Studio); decide whether indexes are versioned with the bot.

### Gaps
- Rasa Pro model/assistant versioning (Rasa Studio) not researched.

## 5. Human handoff / live-agent escalation

### Takeaway
Handoff is modelled as a first-class conversation pattern plus a connector interface to an agent desk, passing conversation context; size limits on the transferred context are real.

### Cited Findings
- Rasa CALM: a flow can `link` to the built-in Human Handoff pattern (link must be the last step) — [Rasa flow steps](https://rasa.com/docs/reference/primitives/flow-steps/)
- Botpress: HITL configuration, HITL agent, HITL integration interface ("Implementing HITL in an integration"), a time-to-first-agent-response metric, ADK HITL and Botpress Desk — [Botpress docs index](https://www.botpress.com/docs/llms.txt)
- Copilot Studio → Omnichannel transfer passes all variables as context over ACS with a 28 KB channel-data limit; exceeding it fails with `MessageSizeExceeded` and the transfer completes without variables — [Copilot Studio quotas](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-quotas)
- Voiceflow: Human handoff docs; the chat runtime page links "human agent hand-off" handling — [Voiceflow handoff](https://www.voiceflow.com/docs/documentation/handoff/overview); [Voiceflow chat runtime](https://www.voiceflow.com/docs/api-reference/agent-runtime/chat)

### Inferences
- Define a handoff interface (provider-agnostic, like Botpress's HITL interface): start handoff, relay messages both ways, agent-ended event, bot resume; plus conversation summary and bounded context payload.
- Track handoff KPIs (time to first agent response) from day one.

### Gaps
- Dialogflow CX live-agent handoff fulfillment and Lex/Amazon Connect handoff were not fetched.

## 6. Multi-language, channel abstraction, analytics/logs, testing

### Takeaway
Production platforms ship: per-locale configuration (Lex locales, translation agents), a channel/integration abstraction normalizing message types, transcripts + analytics + cost/token metrics, and a testing stack ranging from regression test cases to LLM-simulated users and evals.

### Cited Findings
- Lex V2 is configured per locale (`localeId`; Lambda per alias per locale; versions can pick locales) — [Lex V2 Lambda](https://docs.aws.amazon.com/lexv2/latest/dg/lambda.html); [Lex V2 versions](https://docs.aws.amazon.com/lexv2/latest/dg/versions-aliases.html)
- Botpress: Translator Agent for multi-language; messaging-channel integrations via the integration SDK; webchat — [Botpress docs index](https://www.botpress.com/docs/llms.txt)
- Botpress hooks: Before Incoming, After Incoming, Before Outgoing, Before/After LLMz Execution, After LLMz Iteration, After Conversation End, After Turn End (receives turn metadata including token usage and cost in nanodollars) — [Botpress hooks](https://botpress.com/docs/studio/concepts/hooks.md)
- Botpress analytics: debugger/logs, monitor, analytics agent, streaming analytics with hooks, ADK logs/traces, evals — [Botpress docs index](https://www.botpress.com/docs/llms.txt)
- Voiceflow: transcripts with execution details, analytics (volume, resolution, cost), evaluations (score against criteria), tests (saved conversations checking responses and routing), simulations with AI-driven customer turns, personas, batch runs, regression tests — [Voiceflow docs](https://www.voiceflow.com/docs)
- Voiceflow runtime streams responses via SSE with an `end` event; traces (messages, cards, choices, controls) dispatched to interface handlers — [Voiceflow chat runtime](https://www.voiceflow.com/docs/api-reference/agent-runtime/chat)
- Lex response content types abstract channels: PlainText, SSML, CustomPayload, ImageResponseCard — [Lex V2 response format](https://docs.aws.amazon.com/lexv2/latest/dg/lambda-response-format.html)
- Rasa streaming responses through custom connectors — [Rasa custom actions](https://rasa.com/docs/reference/primitives/custom-actions/)

### Inferences
- Gap candidates for the plan: (1) lifecycle hooks/middleware around inbound, outbound, LLM call and turn-end; (2) per-turn token/cost accounting per tenant (essential with BYO LLM keys); (3) a "trace" output model (typed message parts + controls) independent of channel; (4) test suites with saved conversations, LLM-simulated users and regression runs gating publish.

### Gaps
- Dialogflow CX test cases and multi-language agent features not fetched in this pass.

## 7. Notable limits that suggest defaults

### Takeaway
Useful defaults from primary sources: webhook timeout ~5 s with 1 retry (Dialogflow), 64 KiB webhook response (Dialogflow), 5 MB connector payload (Copilot Studio), 28 KB handoff context (ACS), 5-minute LLM stream timeout (Copilot Studio), RPM quotas per environment.

### Cited Findings
- Dialogflow: 5 s default timeout example, 1 retry, 64 KiB response — [Dialogflow CX webhooks](https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook)
- Copilot Studio: 8,000 RPM messages per Dataverse environment; generative AI quota 50 RPM/1,000 RPH (1–10 message packs) up to 100 RPM/2,000 RPH; 10 RPM/200 RPH trial; 1,000 topics/agent, 200 trigger phrases/topic, 500 knowledge sources, 100 skills per agent, connector payload 5 MB, model stream timeout 5 min, quota exhaustion shows a failure notice to the user — [Copilot Studio quotas](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-quotas)
- Lex: response cards up to 3 buttons; up to 5 retry prompts (Retry1–Retry5); TestBotAlias rate limited; versions inactive after 6 months unused — [Lex V2 response format](https://docs.aws.amazon.com/lexv2/latest/dg/lambda-response-format.html); [Lex V2 input format](https://docs.aws.amazon.com/lexv2/latest/dg/lambda-input-format.html); [Lex V2 versions](https://docs.aws.amazon.com/lexv2/latest/dg/versions-aliases.html)
- Rasa gRPC streaming barge-in window 30 s default — [Rasa gRPC API](https://rasa.com/docs/reference/integrations/action-server/action-server-grpc-api/)
- Copilot Studio Omnichannel channel data limit 28 KB — [Copilot Studio quotas](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-quotas)

### Inferences
- Reasonable starting defaults for tenant skills: 5 s per-attempt timeout (configurable to maybe 30 s for chat, lower for voice), 1 retry on transient errors only, response cap 64 KiB–1 MB before truncation for LLM context, async pattern (ack + later push) for long jobs, per-tenant RPM quotas with a user-visible degraded message.

### Gaps
- Botpress rate-limit numbers and Voiceflow limits not fetched.

## Product status / deprecations (late 2026)

### Cited Findings
- Bot Framework SDK and Emulator are archived on GitHub and no longer maintained; support tickets not serviced after December 31, 2025; successor is Microsoft 365 Agents SDK (C#, JS, Python), e.g. `Microsoft.Bot.Builder` → `Microsoft.Agents.Builder`; Adaptive Dialogs are not migrated; BotFrameworkAdapter removed in favour of CloudAdapter; Bot Framework CLI deprecated — [Bot Framework support](https://learn.microsoft.com/en-us/bot-framework/resources-support); [Agents SDK migration guidance](https://learn.microsoft.com/en-us/microsoft-365/agents-sdk/bf-migration-guidance)
- TeamsFx SDK in deprecation mode, community-only support until September 2026 — [Teams tool SDK overview](https://learn.microsoft.com/en-sg/MicrosoftTeams/platform/concepts/build-and-test/tool-sdk-overview)
- Azure AI Bot Service reportedly continues to run V3/V4 bots with no planned end of life (community Q&A answer, not official doc) — [Microsoft Q&A](https://learn.microsoft.com/en-us/answers/a/12777003)
- Copilot Studio now distinguishes "standard harness" agents from GitHub Copilot / Customer Conversation harness agents with instruction-based "agent skills" (page updated 2026-12-04) — [Copilot Studio quotas](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-quotas)
- Dialogflow CX docs moved to docs.cloud.google.com; product branded together with Conversational Agents/playbooks — [Dialogflow CX webhooks](https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook)
- Botpress docs are versioned (ADK v1.17 vs v2) and v12/self-hosted is a separate legacy line — [Botpress docs index](https://www.botpress.com/docs/llms.txt)
- Rasa: `reset_after_flow_ends` deprecated 3.11, removed 4.0 — [Rasa flow steps](https://rasa.com/docs/reference/primitives/flow-steps/)
