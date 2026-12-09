# Agent / tool-calling frameworks and protocols: building blocks (as of 2026-12-09)

Scope: OpenAI Responses API + Agents SDK (JS), Vercel AI SDK, LangGraph JS, Anthropic tool use API, Model Context Protocol (MCP). Purpose: a checklist of the parts these frameworks treat as essential for an agent loop with external tools, to find gaps in a multi-tenant, API-first, BYOK chatbot platform in TypeScript where tenants register "skills" (HTTP webhooks or MCP servers).

Package versions on npm, checked 2026-12-09 with `npm view <pkg> version` (the registry, not a web page):
- `ai` (Vercel AI SDK) **7.1.4**; `@openai/agents` **0.23.2** (still pre-1.0); `@langchain/langgraph` **1.7.7**; `@modelcontextprotocol/sdk` **1.32.2** (last modified 2026-10-23); `@anthropic-ai/sdk` **1.19.0**; `openai` **7.71.0**.
- AI SDK 6 shipped stable on 2025-12-22 and added `ToolLoopAgent` and tool approval. A secondary source says v7.0.0 came out 2026-06-25 and moved `npm install ai` to 7.x. I could not confirm that date from an official source — [Cloudflare changelog](https://developers.cloudflare.com/changelog/post/2025-12-22-agents-sdk-ai-sdk-v6/); [issoh.co.jp (secondary)](https://www.issoh.co.jp/tech/details/10402/)
- Current MCP spec: **2026-07-28** (the fifth spec release, with a stateless core and breaking changes). The previous one was 2025-11-25 — [MCP blog](https://blog.modelcontextprotocol.io/posts/2026-07-28/); [Claude blog](https://claude.com/blog/bringing-mcp-2026-07-28-to-claude)
- The Anthropic docs examples use the header `anthropic-version: 2026-10-21` and model `claude-opus-5-5` — [Claude docs: define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)

## Tool definition contract, parallel calls, stop conditions, tool errors

### Takeaway
Every framework uses the same core tool shape: name, a description in natural language, and a JSON Schema for the input (Zod in TS SDKs, converted to JSON Schema). Each adds an optional **strict** flag for schema-guaranteed arguments. The real differences are in strict-mode schema rules, name regexes, forced-tool support, how results are correlated (`call_id` vs `tool_use_id`), and how errors go back to the model. In every framework, tool *execution* errors go back to the model as data so it can correct itself; they are not thrown.

### Cited Findings
**Vercel AI SDK (docs track the current 7.x line)**
- A tool has a `description` (a string or a function of context), an `inputSchema` (Zod or JSON Schema, used for validation), an optional `execute`, and an optional `strict` for providers that support it — [AI SDK tools](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)
- Multi-step loops use `stopWhen` with built-in conditions `isStepCount(n)`, `hasToolCall(...)` and `isLoopFinished()`. Per-step hooks are `prepareStep` (can override the model, `toolChoice`, `activeTools`, instructions and messages for each step) and `onStepEnd`. Older v5/v6 names were `stepCountIs` and `onStepFinish`, so names have changed across majors — [AI SDK tools](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)
- `toolChoice` takes `auto | required | none | {specific tool}`. `activeTools` limits which tools are callable per call. `toolOrder` fixes the order of tool definitions, mainly for prompt caching — [AI SDK tools](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)
- Errors: a failed `execute` becomes a `tool-error` part. Typed errors are `NoSuchToolError`, `InvalidToolInputError`, `ToolCallRepairError` and `ToolChoiceViolationError`. `generateText` throws on schema problems; `streamText` sends errors in the stream. `repairToolCall` can fix invalid calls without an extra step — [AI SDK tools](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)
- Concurrency is set by `toolCallConcurrency`. `abortSignal` is passed through to tools. `dynamicTool` covers schemas only known at runtime (input typed `unknown`). MCP tools can be loaded as tools. Tools can stream preliminary results through async generators. Per-tool context is passed with `toolsContext` — [AI SDK tools](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)

**OpenAI Responses API**
- A function tool has `type: "function"`, `name`, `description`, `parameters` (JSON Schema) and `strict`. Related tools can be grouped with `type: "namespace"` (for example `crm`, `billing`) — [OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling)
- Strict mode requires `additionalProperties: false` on every object, and every property must appear in `required`. Optional fields are written as a `null` union. A non-compliant schema sent with `strict: true` is rejected. In Responses, omitting `strict` makes the API try to normalize the schema to strict and fall back to non-strict (the tool then shows `strict:false`). Chat Completions defaults to non-strict — [OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling)
- `parallel_tool_calls: false` limits the model to zero or one call per turn. `tool_choice` takes `auto | required | {function} | allowed_tools | none`. `allowed_tools` restricts the callable subset without changing the tools list, which keeps the prompt cache valid — [OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling)
- The model emits `function_call` items (`call_id`, `name`, JSON-string `arguments`). The app replies with `function_call_output` items carrying the same `call_id`. **Reasoning items returned with tool calls must be passed back** alongside the outputs — [OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling)
- Custom tools take free-form text input (`custom_tool_call`), which can be constrained by a Lark or regex grammar. The guide gives a soft limit of fewer than 20 functions per turn. Tool definitions are billed as input tokens. Tool search with `defer_loading: true` is supported only on gpt-5.4 and later — [OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling)

**Anthropic Messages API**
- A tool `name` must match `^[a-zA-Z0-9_-]{1,128}$`. Fields are `description`, `input_schema` (JSON Schema) and optional `input_examples` (about 100–200 tokens each, validated against the schema, otherwise usually a 400). Optional per-tool properties include `cache_control`, `strict`, `defer_loading` and `allowed_callers` — [Claude: define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)
- `tool_choice` takes `auto | any | tool | none`. Forced tool use (`any`/`tool`) **returns a 400 on Claude Opus 5.5, Sonnet 5.5, Fable 5.1/5.2 and Mythos 5.1/5.2**, and also with manual extended thinking. The recommended alternative is `auto` + `strict: true`, or structured outputs. Changing `tool_choice` invalidates cached message blocks — [Claude: define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)
- Anthropic's guidance: detailed descriptions (3–4+ sentences) matter most; consolidate related operations into one tool with an `action` parameter; namespace tool names by service (`github_list_prs`); return high-signal fields and stable IDs — [Claude: define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)
- Loop contract: on `stop_reason: tool_use`, append the assistant content unchanged, then send one user message with one `tool_result` per `tool_use` (even if the tool failed). Results must **immediately follow** the tool use, and `tool_result` blocks must come **first** in the content array (text before them causes a 400). Send the same `tools` array again — [Claude: handle tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls)
- Errors: send `tool_result` with `is_error: true` and an instructive message (for example "Rate limit exceeded. Retry after 60 seconds."). Limit retries, because Claude may re-call the tool. `strict: true` guarantees inputs match the schema. Server tools (for example web search) return errors inside their own result blocks — [Claude: handle tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls)

**MCP**
- MCP tool fields: `name` (SHOULD be 1–128 chars, `[A-Za-z0-9_.-]`, case-sensitive, unique per server), `title`, `description`, `inputSchema` (JSON Schema 2020-12 by default, MUST NOT be null), optional `outputSchema`, `annotations`, `icons`, and `execution.taskSupport` — [MCP tools 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- Two error channels: JSON-RPC protocol errors (unknown tool, malformed request) and tool execution errors (`isError: true`, including input validation errors). Clients SHOULD pass execution errors to the model so it can correct itself (SEP-1303) — [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools); [MCP changelog](https://modelcontextprotocol.io/specification/2025-11-25/changelog)
- Results can be unstructured `content` (text, image, audio, resource_link, embedded resource) and/or `structuredContent`. If an `outputSchema` exists, servers MUST conform to it and clients SHOULD validate against it — [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

### Inferences
- Name rules differ. MCP allows `.` in names; Anthropic's regex does not; the OpenAI regex was not verified. A platform that maps MCP tools or webhook skills to LLM tools needs a **name-sanitizing and namespacing layer** (for example `skillSlug__toolName`) with a reverse map. Collisions across a tenant's skills must also be handled.
- OpenAI strict mode (all fields required, null unions) and Anthropic strict are different schema dialects. A provider-neutral skill schema should be normalized per provider, or validated against the strictest subset when a skill is registered.
- Forced tool calls cannot be relied on with the latest Claude models. Any "force tool X" feature, or structured output implemented through a forced tool, needs a per-provider fallback.
- Treat tool errors as results, never as exceptions. Webhook HTTP failures, timeouts and schema-validation failures should all become `is_error`/`isError`/`tool-error` content with actionable text, plus a per-run retry and step cap.

### Gaps
- I did not fetch the parallel-tool-use page for Anthropic (`disable_parallel_tool_use` semantics) or the full strict tool use page. I did not verify the OpenAI function-name regex or max tool count.
- I did not verify the OpenAI Agents JS `maxTurns` default or the `MaxTurnsExceededError` name.

## Human-in-the-loop / tool approval; interrupts and resumable runs

### Takeaway
All three TS frameworks use **pause-and-persist**, not blocking waits. The run stops at the end of the turn with pending approval items, state is serialized, and a later request resumes with decisions. Security guidance agrees across them: client-supplied approvals and serialized state are untrusted. Sign or store them on the server and consume them exactly once.

### Cited Findings
- **OpenAI Agents JS:** `needsApproval` (boolean, or an async function of the parsed args; malformed input fails closed and still requests approval). The run pauses at the end of the turn and returns `interruptions`. Resolve with `state.approve()` / `state.reject()` (optionally `alwaysApprove`/`alwaysReject`, sticky for the run; a rejection can carry a message), then `run(agent, state)` with the same top-level agent — [Agents JS HITL](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/)
- Long waits: `state.toString()` / `RunState.fromString(agent, str)`; `fromStringWithContext()` injects a fresh context. The agent graph must match the original. `RunState.addInput()` stages new user input while paused. Serialized state is **not authenticated**. Keep snapshots on the server, authorize the reviewer, accept only booleans for stored pending IDs, and atomically consume each pending request to prevent replay. Streaming: await `stream.completed`, read `stream.interruptions`, then rerun with `{stream:true}` — [Agents JS HITL](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/)
- **AI SDK:** `toolApproval` on `ToolLoopAgent` / `generateText` / `streamText` (it replaces the deprecated `needsApproval`). It can be a per-tool map, a per-tool function, or one global function, and can be returned per request from `prepareCall` (for example from tenant policy). Results: `not-applicable | approved | denied | user-approval`. A manual approval emits a `tool-approval-request` (with `approvalId`). The app appends a `tool-approval-response` and calls again. In `useChat` this appears as `state: 'approval-requested'` + `addToolApprovalResponse` — [AI SDK tool approvals](https://ai-sdk.dev/docs/agents/tool-approvals)
- AI SDK security: `experimental_toolApprovalSecret` HMAC-signs approval requests, binding tool name, call ID and input. Unsigned or invalid approvals are rejected, and policy is re-evaluated on replay because client history is untrusted. Every server instance needs the same secret. Provider-executed tools ignore `toolApproval`. `WorkflowAgent` provides durable suspend and resume — [AI SDK tool approvals](https://ai-sdk.dev/docs/agents/tool-approvals); [AI SDK tools](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)
- A secondary source reports that without the secret, forged approval messages could run tools (tested on 6.0.320) — [issoh.co.jp (secondary)](https://www.issoh.co.jp/tech/details/10402/)
- **LangGraph JS:** `interrupt(value)` anywhere in a node. It requires a checkpointer + `thread_id`. Resume with `new Command({ resume })`. **The node re-executes from its start on resume**, so side effects before the interrupt must be idempotent, `interrupt` must not be wrapped in a bare try/catch, and the order of interrupt calls must be deterministic (resume values are matched by index). Parallel interrupts are resumed with a map of interrupt ID to value. A Zod `responseSchema` validates resume values (langgraph 1.4.16+). Static `interruptBefore/After` exist but are recommended only for debugging — [LangGraph interrupts](https://docs.langchain.com/oss/javascript/langgraph/interrupts)
- **MCP:** "there SHOULD always be a human in the loop with the ability to deny tool invocations". Clients SHOULD show tool inputs before calling, to prevent exfiltration — [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools). In 2026-07-28, server-initiated elicitation/sampling is replaced by **Multi Round-Trip Requests**: the server returns `resultType: "input_required"` and the client retries with `inputResponses` — [MCP blog 2026-07-28](https://blog.modelcontextprotocol.io/posts/2026-07-28/)

### Inferences
- An API-first platform needs a first-class **run/approval resource**: `run.status = requires_action`, pending approval IDs, and a `POST /runs/{id}/approvals` endpoint. Pending state lives on the server and is consumed once (idempotency key). Signed approval tokens are needed if approvals travel through tenant clients.
- Approval policy should be per tenant and per skill (always / never / a predicate on arguments). That maps to AI SDK `prepareCall` → `toolApproval`, or Agents `needsApproval` functions.
- MCP MRTR (`input_required`) is a second kind of "pause" that comes from the skill itself. The run state machine should model it alongside human approval.

### Gaps
- I did not verify LangGraph's `HumanInTheLoopMiddleware` or other prebuilt agent helpers in JS.

## Conversation state and memory: threads, checkpointing, long-term memory, context window, prompt caching

### Takeaway
Two layers are standard. **Thread-scoped short-term state**: checkpointer, session, or server-side conversation. **Cross-thread long-term memory**: store, namespaced. Context management works through compaction/summarization hooks plus provider-side state (OpenAI `previous_response_id` / Conversations). Prompt caching depends on keeping tool definitions and their order stable.

### Cited Findings
- LangGraph: **checkpointers** hold thread state (`MemorySaver`/`InMemorySaver` for dev, `PostgresSaver`, `SqliteSaver`), keyed by `configurable.thread_id` (under 255 chars for Postgres). **Stores** (`InMemoryStore`) hold cross-thread key-value memory. Compile with `{checkpointer, store}`. Checkpoints accumulate and need pruning or a retention policy. Subgraphs have their own checkpoint namespaces — [LangGraph persistence](https://docs.langchain.com/oss/javascript/langgraph/persistence)
- OpenAI Agents JS: the `Session` interface (get ID, get items, add items, pop item, clear; optional atomic/idempotent transactions and run-context access for **tenant partitioning**). Implementations: `MemorySession`, `OpenAIConversationsSession`, and `OpenAIResponsesCompactionSession`, which calls `responses.compact` when enough non-user items accumulate (or manually through `runCompaction`). `sessionInputCallback` controls history merging and trimming. If `conversationId`/`previousResponseId` is already used, a session is usually redundant — [Agents JS sessions](https://openai.github.io/openai-agents-js/guides/sessions/)
- AI SDK: `prepareStep` can rewrite messages for each step, and `pruneMessages` is the documented helper for compaction — [AI SDK tools](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)
- Caching: AI SDK `toolOrder`, OpenAI `allowed_tools` (narrow callable tools without changing the list), and Anthropic per-tool `cache_control`. On Anthropic, a `tool_choice` change invalidates the cached message blocks — [AI SDK tools](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling); [OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling); [Claude: define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)
- Tool search / deferred loading reduces context taken up by many tools: OpenAI `defer_loading` (gpt-5.4+), Anthropic `defer_loading` — [OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling); [Claude: define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)

### Inferences
- With BYOK multi-provider, provider-managed state (OpenAI Conversations / `previous_response_id`) cannot be the source of truth. The platform should own a provider-neutral message/item log per thread and translate it for each call. This also matters because OpenAI reasoning items must be round-tripped, and they may be opaque or encrypted.
- Tenants registering many skills will blow up tool-definition tokens. Plan for per-agent tool allowlists, deferred loading / tool search where supported, and a stable tool order for caching.
- The session store needs tenant partitioning, retention policies, and idempotent writes, which is the same concern LangGraph raises about checkpoint growth.

### Gaps
- I did not fetch Anthropic prompt caching docs (TTL options, breakpoint limits, minimum tokens) or Anthropic context-management/compaction features. I did not fetch LangGraph Store semantic search / namespaces, durability modes, or time travel.

## Guardrails and handoffs

### Takeaway
The OpenAI Agents SDK has the most explicit guardrail model: input guardrails, output guardrails, and per-tool input/output guardrails, each with a "tripwire" that halts the run. Its tool guardrails exist because agent-level guardrails don't run in every workflow position.

### Cited Findings
- Input guardrails run only for the **first** agent; output guardrails only for the agent producing the **final** output. Tool guardrails wrap every custom function tool call (before and after execution) — [Agents JS guardrails](https://openai.github.io/openai-agents-js/guides/guardrails/)
- `runInParallel: true` (default) has lower latency, but tokens or tools may already be spent when the guardrail trips. `false` blocks before the model call — [Agents JS guardrails](https://openai.github.io/openai-agents-js/guides/guardrails/)
- Tripwires throw `InputGuardrailTripwireTriggered` / `OutputGuardrailTripwireTriggered` (and `ToolInput…`/`ToolOutputGuardrailTripwireTriggered`). Sibling guardrails settle before the throw. Tool guardrail outcomes: `allow`, `rejectContent` (skip or replace with a message), `throwException`. Tool guardrails do **not** cover handoffs, hosted MCP tools, hosted tools, or `agent.asTool()` — [Agents JS guardrails](https://openai.github.io/openai-agents-js/guides/guardrails/)
- Handoff input filters can change which tool calls and results are saved to a session — [Agents JS sessions](https://openai.github.io/openai-agents-js/guides/sessions/)
- Anthropic: treat tool results as untrusted (indirect prompt injection), and keep that content inside `tool_result` rather than system or user text — [Claude: handle tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls)

### Inferences
- Webhook and MCP skill outputs are tenant-controlled or third-party content. Tool-output guardrails (sanitize, size-cap, injection screening) belong in the platform, not only in the prompt.
- Choosing blocking vs parallel guardrails is a cost/latency trade-off that BYOK tenants pay for. Expose it as configuration.

### Gaps
- I did not fetch the Agents JS handoffs guide (handoff-as-tool mechanics) or the AI SDK / LangGraph equivalents (subagents, supervisor). I did not verify AI SDK guardrail middleware.

## Streaming event models and resumable streams

### Takeaway
Streams carry typed parts: text deltas, tool-input deltas, tool results, step boundaries, approval requests and errors. Resumable streams are an app-level concern: a pub/sub buffer (Redis) plus an `activeStreamId` per chat. Client disconnect is not cancellation; stopping needs a separate stop endpoint.

### Cited Findings
- OpenAI Responses streaming: `response.output_item.added` announces a function call, `response.function_call_arguments.delta` (keyed by `output_index`) carries argument fragments, and `.done` marks the complete call — [OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling)
- AI SDK tool streaming hooks: `onInputStart`, `onInputDelta`, `onInputAvailable`; `onToolExecutionStart/End`; preliminary tool results through generators. `streamText` delivers errors in the stream — [AI SDK tools](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)
- AI SDK resumable streams: `useChat({resume})` does a GET to `/api/chat/[id]/stream` on mount and on visibility change. The server uses the `resumable-stream` package + Redis + an `activeStreamId` in the DB. GET returns 204 when no stream is active. `resumeStreamIsReplay` toggles full replay vs remainder. **Abort is a disconnect; generation continues.** Stop needs its own endpoint that persists the partial message, cancels the work, and clears `activeStreamId` only if it still matches. Streams expire in Redis — [AI SDK resume streams](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams)
- LangGraph: `streamEvents(..., {version: "v3"})` exposes `stream.interrupted` / `stream.interrupts` for HITL — [LangGraph interrupts](https://docs.langchain.com/oss/javascript/langgraph/interrupts)
- MCP Streamable HTTP: SSE streams support polling and resumption through GET. Event IDs should encode stream identity. Servers may disconnect at will (SEP-1699) — [MCP changelog 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/changelog)

### Inferences
- An API-first platform needs a documented, provider-neutral SSE event schema: run/step start and end, text delta, tool-call delta and ready, tool result/error, approval required, usage, error, done. It also needs event IDs so clients can resume with `Last-Event-ID`, and a run-execution model decoupled from the HTTP request (a worker or queue), so disconnects don't kill runs and stop is explicit.

### Gaps
- I did not obtain the full AI SDK UI message stream part list (the page I fetched did not document `text-delta`, `tool-input-*`, `start-step`/`finish-step`, etc.). I did not get the Anthropic SSE event list (`content_block_delta` / `input_json_delta`) or the OpenAI Agents JS `RunStreamEvent` types.

## Tracing/observability; structured outputs

### Takeaway
Only partially researched. Evidence covered here: lifecycle hooks exist in every SDK, and structured output is now commonly achieved by strict schemas rather than forced tools (Anthropic explicitly recommends this for models that reject forced tools).

### Cited Findings
- AI SDK hooks: `onStepEnd`, `onToolExecutionStart/End`, `prepareStep` — [AI SDK tools](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)
- OpenAI Agents JS omits tracing API keys from serialized RunState by default, which implies tracing is integrated into the run — [Agents JS HITL](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/)
- Anthropic recommends `auto` + strict tools, or structured outputs, instead of forced tool calls on Opus/Sonnet 5.5 and similar models — [Claude: define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)
- MCP `structuredContent` is server result data, "unrelated to LLM structured outputs" — [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- MCP servers SHOULD log elevation events with correlation IDs; clients SHOULD log tool usage for audit — [MCP security BP](https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices); [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

### Inferences
- The platform should emit its own traces (run → step → model call → tool call) with tenant ID and correlation IDs, and redact BYOK keys and tool secrets. OpenTelemetry is a likely target, but I did not verify which SDKs emit OTel natively.

### Gaps
- I did not fetch the Agents JS tracing guide (spans, processors, disabling for zero-data-retention), AI SDK telemetry (`experimental_telemetry`/OTel), or LangSmith integration. I did not fetch structured outputs docs for OpenAI/Anthropic.

## Provider differences a multi-provider abstraction must handle

### Takeaway
Differences that matter: message shape (OpenAI items vs Anthropic content blocks in user/assistant), correlation IDs, strict-schema dialects, forced-tool support, reasoning-item round-tripping, result ordering rules, server-side (hosted) tools, and how parallel calls are toggled.

### Cited Findings
- Anthropic puts `tool_use`/`tool_result` inside `assistant`/`user` messages ("Unlike APIs that ... use special roles like `tool` or `function`"). `tool_result` must come first and immediately follow. All results go in one user message — [Claude: handle tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls)
- OpenAI uses separate `function_call` / `function_call_output` items correlated by `call_id`, and reasoning items must be passed back — [OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling)
- A response can mix a client `tool_use` with a pending `server_tool_use`. The user message must then contain only `tool_result` blocks, or the request fails with a 400 — [Claude: handle tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls)
- Some newer OpenAI models (GPT-6 Astra, GPT-6.1 Sol) require the Responses API for tool calling. Built-in tools cannot be part of a parallel function-call batch on GPT-5+ — [OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling)
- Strict defaults differ: Responses auto-normalizes, Chat Completions is non-strict. Anthropic uses per-tool `strict` — [OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling); [Claude: define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)
- Forced tool choice is unsupported on several current Claude models and with manual extended thinking. Forcing a tool also skips thinking — [Claude: define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)
- AI SDK `toolApproval` does not apply to provider-executed tools — [AI SDK tools](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)

### Inferences
- Using the AI SDK as the provider layer covers most message-shape translation. The platform still needs capability flags per model (forced tool support, strict support, parallel toggle, tool search, Responses-only) and must validate tenant config against them. BYOK keys must be per-tenant secrets passed per request, never stored in provider-side state you don't control.

### Gaps
- I did not cover Gemini or other providers, or OpenAI-compatible endpoints (common with BYOK).

## MCP: authorization for remote servers, tool discovery, tool poisoning / security

### Takeaway
Remote MCP auth is OAuth 2.1. The MCP server is a resource server, discovered through RFC 9728 Protected Resource Metadata. PKCE (S256) and RFC 8707 `resource` are mandatory, with strict audience validation and **no token passthrough**. CIMD is preferred over DCR (DCR is deprecated in 2026-07-28). The 2026-07-28 spec removes sessions (stateless), replaces server-initiated requests with MRTR, and makes list results cacheable. Tool metadata (annotations, descriptions) is untrusted unless the server is trusted. A server-side MCP client must guard against SSRF during OAuth discovery.

### Cited Findings
**Authorization (2025-11-25 base, still the auth model)**
- Auth is optional, applies to HTTP transports, and stdio uses environment credentials. It is based on OAuth 2.1 draft-13, RFC 8414, RFC 7591, RFC 9728 and CIMD — [MCP authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)
- Discovery: a 401 with `WWW-Authenticate: Bearer resource_metadata=..., scope=...`, or well-known `/.well-known/oauth-protected-resource[/path]`. The client then tries the AS metadata endpoints (RFC 8414 and OIDC, with path-insertion order) — [MCP authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)
- Registration priority: pre-registered → CIMD (`client_id_metadata_document_supported`; the `client_id` is an HTTPS URL to a JSON document with `client_id`, `client_name`, `redirect_uris`) → DCR → manual entry — [MCP authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)
- MUSTs: PKCE S256, and refuse to proceed if `code_challenge_methods_supported` is absent; the `resource` parameter (canonical server URI) in both authorization and token requests; a Bearer header on every request, never in the query string; servers validate audience; "MCP servers MUST NOT accept or transit any other tokens"; upstream APIs need a separate token. Scope step-up: 403 `insufficient_scope` with `scope=...` → re-authorize, with limited retries. Public clients get refresh-token rotation — [MCP authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)
- 2026-07-28 hardening: the RFC 9207 `iss` parameter must be validated before code redemption; `application_type` in DCR; client credentials are bound to the issuer that minted them; DCR is deprecated in favor of CIMD; Enterprise Managed Authorization is an extension — [MCP blog 2026-07-28](https://blog.modelcontextprotocol.io/posts/2026-07-28/)

**Transport / protocol (2026-07-28)**
- No `initialize` handshake and no `Mcp-Session-Id`. Each request carries the protocol version, client identity and capabilities in `_meta`, and there is an optional `server/discover`. Streamable HTTP requests must include `Mcp-Method` and `Mcp-Name` headers. App state goes through explicit handles returned by tools. Breaking changes; session-ID users have the highest migration cost — [MCP blog 2026-07-28](https://blog.modelcontextprotocol.io/posts/2026-07-28/); [Claude blog](https://claude.com/blog/bringing-mcp-2026-07-28-to-claude)
- `tools/list` etc. return `ttlMs` + `cacheScope` in deterministic order. Change notifications move to a single opt-in `subscriptions/listen` stream. Tasks become the `io.modelcontextprotocol/tasks` extension (`tasks/get`, `tasks/update`). MCP Apps is an extension. Roots, Sampling, Logging and legacy HTTP+SSE are deprecated, with a 12-month minimum window. TS, Python, Go and C# SDKs support 2026-07-28 — [MCP blog 2026-07-28](https://blog.modelcontextprotocol.io/posts/2026-07-28/)
- Earlier (2025-11-25) discovery: `tools/list` paginated with `cursor`/`nextCursor`; `notifications/tools/list_changed` when `listChanged` is declared; tool `execution.taskSupport` — [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

**Security**
- "clients MUST consider tool annotations to be untrusted unless they come from trusted servers". Servers MUST validate inputs, enforce access control, rate-limit and sanitize outputs. Clients SHOULD confirm sensitive operations, show inputs, validate results before passing them to the LLM, apply timeouts and log usage — [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- SSRF: during OAuth discovery, a malicious server can point `resource_metadata`, `authorization_servers` or token endpoints at internal IPs or `169.254.169.254`. Server-side clients SHOULD enforce HTTPS, block private, loopback and link-local ranges (don't hand-roll IP parsing), validate every redirect hop, use an egress proxy (for example Smokescreen), and pin DNS to defeat rebinding — [MCP security BP](https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices)
- Session hijacking (2025-11-25 sessions): servers MUST NOT use sessions for authentication, must use secure random IDs, and should bind them to the user (`<user_id>:<session_id>`). A `tools/list_changed` injected through a hijacked session can surface tools the user didn't know were enabled — [MCP security BP](https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices)
- Authorization URLs from servers: only allow http(s) (http only on loopback), reject `javascript:`/`data:`/`file:`, never open URLs through a shell, and use CSP — [MCP security BP](https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices)
- Confused deputy (MCP proxy with a static third-party client ID + DCR + consent cookie): requires per-client consent, exact `redirect_uri` matching, single-use `state` set only after consent, and `__Host-` cookies. Scope minimization: no wildcard scopes; progressive elevation — [MCP security BP](https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices)
- CIMD gives the AS an SSRF risk (it fetches arbitrary client URLs), and localhost redirect impersonation is possible — [MCP authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)

### Inferences
- The platform is an **MCP client running server-side for many tenants**. It needs: per-tenant, per-server OAuth token storage (encrypted, refresh rotation), a hosted CIMD document (a stable HTTPS `client_id`) plus a DCR fallback, the `resource` parameter, `iss` validation, an SSRF-hardened egress path for discovery and tool calls (webhook skills need the same protection), and a tenant-facing "connect" flow for step-up scopes.
- Tool poisoning: descriptions and annotations from tenant-registered MCP servers flow into the system prompt. Mitigations: pin and hash the tool list when registered, require re-approval when `tools/list` changes (`ttlMs`/list_changed), never trust `readOnlyHint`-style annotations for approval decisions, and isolate each tenant's tool set.
- Target 2026-07-28 (stateless) for new work. A stateless core suits horizontally scaled, multi-tenant gateways. Keep 2025-11-25 compatibility for the 12-month window.

### Gaps
- I did not verify which `@modelcontextprotocol/sdk` version (npm latest 1.32.2) implements 2026-07-28, or whether a separate v2 package exists. A testimonial mentions an "SDK v2", which is unconfirmed for TS.
- I found no MCP spec text named "tool poisoning" in the pages fetched. That guidance comes from the "annotations untrusted" + HITL + output-validation clauses; I did not consult third-party tool-poisoning research.
- I did not fetch the full 2026-07-28 spec text (exact `cacheScope` values, MRTR schema).
