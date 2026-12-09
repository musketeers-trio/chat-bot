# Quality, Safety and Knowledge Practices for Production LLM Chatbots (as of Dec 2026)

Context: multi-tenant, API-first TypeScript chatbot platform; tenants bring their own LLM keys (BYOK) and register tool "skills". Purpose: find gaps in an existing phased plan.

## Conversation evaluation / testing (offline datasets, LLM-as-judge, regression suites, tool-call accuracy, simulated users, tooling)

### Takeaway
The current reference practice (Anthropic, Jan 2026) is a mix of code-based, model-based and human graders. Teams start with 20-50 tasks taken from real failures and keep separate capability and regression suites. Conversational agents are graded on end state, transcript constraints and a rubric, usually with an LLM that plays the user. For customer-facing bots, consistency (pass^k) matters more than pass@k. The tooling market consolidated in 2026: OpenAI bought Promptfoo and ClickHouse bought Langfuse, and both stay open source.

### Cited Findings
- Anthropic's "Demystifying evals for AI agents" was published January 9, 2026. — [Anthropic Engineering](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- Three grader types:
  - Code-based: fast, cheap, reproducible, but brittle to valid variations. Includes string match, tests, static analysis, and outcome and tool-call verification.
  - Model-based: flexible, but non-deterministic and needs calibration against humans.
  - Human: the gold standard, but slow and expensive.
  - Recommendation: deterministic graders where possible, LLM graders where needed, humans to validate. — [Anthropic Engineering](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- pass@k "measures the likelihood that an agent gets at least one correct solution in k attempts". pass^k "measures the probability that all k trials succeed". Use pass^k when consistency is essential, such as for customer-facing agents. — [Anthropic Engineering](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- Worked example: a task that succeeds 75% of the time passes three runs in a row only about 42% of the time. — [secondary summary, idlirshkurti.github.io](https://idlirshkurti.github.io/tutorials/agent_evals.html)
- Grade the outcome (the final environment state, e.g. whether the reservation exists in the DB) rather than the exact path. Still read transcripts, which include tool calls, to confirm the graders are fair. — [Anthropic Engineering](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- Capability evals start with a low pass rate. Regression evals should sit near 100%. Saturated capability evals get promoted into the regression suite. — [Anthropic Engineering](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- How to start an eval suite:
  - Begin with about 20-50 tasks drawn from real failures and bug or support reports.
  - Give each task a reference solution.
  - Test both cases where a behavior should occur and cases where it should not.
  - Run trials in isolated, stable environments. — [Anthropic Engineering](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- Conversational agents need multi-dimensional success criteria (end state, transcript constraints, rubric quality) and often a second LLM to simulate the user. — [Anthropic Engineering](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- Evals should be combined with production monitoring, A/B testing, user feedback and periodic human review. — [Anthropic Engineering](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- Tools named by Anthropic:
  - Harbor: containerized agent environments.
  - Braintrust: offline evals plus production observability.
  - LangSmith: tied to the LangChain ecosystem.
  - Langfuse: self-hosted open source.
  - Arize Phoenix/AX. — [Anthropic Engineering](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- Promptfoo is open source. It turns failure modes into adversarial test cases ("plugins"), covering among others harmful content, BOLA (other users' resources) and BFLA (actions beyond role). It supports deterministic and model-graded assertions, runs in CI/CD to catch regressions, and maps to the OWASP LLM Top 10, NIST AI RMF and the EU AI Act. — [Promptfoo docs](https://www.promptfoo.dev/docs/red-team/)
- Promptfoo publishes a mapping to the OWASP Agentic AI Top 10. — [Promptfoo docs](https://www.promptfoo.dev/docs/red-team/owasp-agentic-ai/)
- DeepEval also publishes a mapping to the OWASP Agentic Top 10. — [DeepEval](https://deepeval.com/docs/frameworks-owasp-top-10-for-agentic-applications)
- OpenAI announced on March 9, 2026 that it would acquire Promptfoo, which it says is used by over 25% of the Fortune 500. Its technology goes into OpenAI Frontier, and OpenAI says the current product suite stays open source. — [OpenAI](https://openai.com/blog/openai-to-acquire-promptfoo); [TechCrunch](https://techcrunch.com/2026/03/09/openai-acquires-promptfoo-to-secure-its-ai-agents/embed/); [Promptfoo blog](https://promptfoo.dev/blog/promptfoo-joining-openai)
- ClickHouse acquired Langfuse on January 16, 2026. Langfuse stays MIT-licensed for its core features, and Langfuse Cloud keeps running. Langfuse already ran on ClickHouse. — [Langfuse blog](https://langfuse.com/blog/announcing-acquisition); [InfoWorld](https://www.infoworld.com/article/4118621/clickhouse-buys-langfuse-as-data-platforms-race-to-own-the-ai-feedback-loop.html)

### Inferences
- The platform needs per-tenant eval suites in two forms:
  - Datasets of conversation scenarios with expected outcomes or tool calls.
  - A platform-level regression suite for core orchestration (tool routing, skill invocation, refusal behavior).
- Under BYOK, eval runs bill to the tenant's key, so the plan needs a policy on who pays for evals and judge-model calls.
- Tool-call accuracy is naturally graded with code: check the selected tool name, check the arguments against the schema or expected values, and check the outcome in a sandbox. That points to a "skill sandbox / mock mode" so evals don't fire real tenant webhooks.
- Promptfoo is the de facto OSS for CI red-team regression in TypeScript/Node projects, since promptfoo is itself a Node tool. Its OpenAI ownership may matter for vendor-neutrality decisions.

### Gaps
- OpenAI Evals and Braintrust current feature sets were not fetched directly.
- Specific simulated-user frameworks were not researched. τ-bench-style user simulators are an example.
- No primary source was found for standard "tool-call accuracy" metric definitions (e.g. tool selection precision/recall).

## Observability (OTel GenAI semconv status 2026, tracing agent steps/tool calls, per-tenant token & cost, feedback capture)

### Takeaway
As of late 2026 the OpenTelemetry GenAI semantic conventions are still at "Development" status, not Stable. In June 2026 they moved to a separate repo, `open-telemetry/semantic-conventions-genai`. They define model, agent (`invoke_agent`, `create_agent`, `plan`) and `execute_tool` spans, token and duration metrics, and opt-in content capture. Cost and tenant attribution are not part of the spec, so the platform has to add them itself.

### Cited Findings
- The opentelemetry.io GenAI pages are now stubs: "GenAI semantic conventions have moved to the OpenTelemetry GenAI semantic conventions repository". — [opentelemetry.io](https://opentelemetry.io/docs/specs/semconv/gen-ai/); [GitHub repo](https://github.com/open-telemetry/semantic-conventions-genai)
- The move happened with semconv v1.42.0 (June 12, 2026). The new repo has no tagged release and the schema URL is "TODO". All `gen_ai.*` spans, metrics and attributes are Development. The only Stable attributes on a GenAI span are the inherited `error.type`, `server.address` and `server.port`. — [Dash0, Sep 2026](https://www.dash0.com/knowledge/opentelemetry-genai-semantic-conventions-explained); a consistent account is at [DEV Community](https://dev.to/azena-ai/opentelemetrys-genai-semantic-conventions-are-not-stable-yet-heres-what-actually-shipped-in-2026-3mke)
- The agent span spec is labeled "Development".
  - Span types: `create_agent` (CLIENT) and invoke-agent INTERNAL spans.
  - `gen_ai.operation.name` values: `invoke_agent` for LLM-driven control flow, `invoke_workflow` for app-defined control flow, `invoke_{framework_entrypoint}` for other entrypoints.
  - A `plan` span, emitted only when planning can be reliably identified.
  - `execute_tool` spans, defined in a separate doc. — [semantic-conventions-genai agent spans](https://raw.githubusercontent.com/open-telemetry/semantic-conventions-genai/main/docs/gen-ai/gen-ai-agent-spans.md)
- Key attributes:
  - `gen_ai.agent.id` and `gen_ai.agent.name`. The name must be low cardinality.
  - `gen_ai.conversation.id`. Set it only when a real conversation ID exists; generated UUIDs or trace IDs must not be used as fallbacks.
  - `gen_ai.usage.input_tokens`, which includes cached tokens.
  - `gen_ai.usage.output_tokens`, which includes reasoning tokens.
  - `gen_ai.tool.definitions`. — [agent spans spec](https://raw.githubusercontent.com/open-telemetry/semantic-conventions-genai/main/docs/gen-ai/gen-ai-agent-spans.md)
- Content capture is opt-in: `gen_ai.input.messages`, `gen_ai.output.messages`, `gen_ai.system_instructions`, `gen_ai.tool.definitions`. `_ref` variants point to external storage URIs, and the spec warns against putting credentials in those URIs. — [agent spans spec](https://raw.githubusercontent.com/open-telemetry/semantic-conventions-genai/main/docs/gen-ai/gen-ai-agent-spans.md)
- Metrics:
  - `gen_ai.client.token.usage`, broken down by token type, operation and model.
  - `gen_ai.client.operation.duration`, which carries `error.type`.
  - `gen_ai.client.operation.time_to_first_chunk`.
  - `gen_ai.invoke_agent.tool_calls` and `gen_ai.invoke_agent.inference_calls`.
  - Additional token attributes: `gen_ai.usage.cache_read.input_tokens` and `gen_ai.usage.reasoning.output_tokens`. — [Dash0](https://www.dash0.com/knowledge/opentelemetry-genai-semantic-conventions-explained)
- Prompts and completions go in a `gen_ai.client.inference.operation.details` event. `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT` behavior varies by library (`true`, `span_only`, `event_only`, `span_and_event`). There are no cost attributes, so you apply pricing to the token counts yourself. Advice: pin instrumentation versions, centralize attribute names in one mapping layer, and use a Collector `transform` processor for legacy names. — [Dash0](https://www.dash0.com/knowledge/opentelemetry-genai-semantic-conventions-explained)
- Langfuse prompt A/B testing:
  - Label prompt versions (e.g. `prod-a` and `prod-b`) and pick one at random per request.
  - Link each generation to its prompt version.
  - The per-version Metrics tab shows median latency, input and output tokens, cost, generation count and scores. — [Langfuse docs](https://langfuse.com/docs/prompt-management/features/a-b-testing)
- Anthropic lists user feedback and production monitoring as complements to offline evals. — [Anthropic Engineering](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)

### Inferences
- Instrument with OTel GenAI attribute names behind an internal mapping layer, because the names can still change. Add custom attributes such as `tenant.id`, `skill.id`, `byok.provider` and `pricing.version`, since the spec has no tenant or cost fields.
- Store `gen_ai.conversation.id` = the platform's real conversation ID (the spec forbids fallbacks).
- Cost per tenant has to be computed from the token counts (input, cached, output, reasoning) and a versioned price table per provider/model. Cached and reasoning tokens must be priced separately.
- Message content capture must be opt-in per tenant (PII/GDPR). The `_ref` pattern, which stores content externally and puts a reference in the trace, fits tenant-scoped storage.
- Feedback capture (thumbs up/down, comments) should be attached as scores linked to trace/generation IDs so it can be compared per prompt version.

### Gaps
- I could not confirm a Langfuse primary-source page for scores/feedback APIs, LLM-as-judge or self-host license details. Only the A/B page was fetched.
- The exact `OTEL_SEMCONV_STABILITY_OPT_IN` value syntax for GenAI was not confirmed from the spec.
- The execute_tool span and MCP convention attributes were not fetched in detail.

## Safety (OWASP LLM Top 10 latest, prompt injection, excessive agency, tool output as untrusted, PII, moderation, guardrails)

### Takeaway
There are two OWASP lists to map against:
- The LLM Top 10 2025 (LLM01-LLM10). The site also links a "2026" LLM edition, whose contents I did not verify.
- The Top 10 for Agentic Applications 2026 (ASI01-ASI10), released December 9, 2025.

For a platform where tenants register tool skills, the agentic list matters most: goal hijack, tool misuse, identity/privilege abuse, supply chain, code execution, memory/context poisoning. Architectural defenses beat classifiers. Examples are plan-then-execute, dual LLM / CaMeL and action-selector.

### Cited Findings
- OWASP LLM Top 10 2025:
  - LLM01 Prompt Injection
  - LLM02 Sensitive Information Disclosure
  - LLM03 Supply Chain
  - LLM04 Data and Model Poisoning
  - LLM05 Improper Output Handling
  - LLM06 Excessive Agency
  - LLM07 System Prompt Leakage
  - LLM08 Vector and Embedding Weaknesses
  - LLM09 Misinformation
  - LLM10 Unbounded Consumption
  - The site also links "LLM Top 10 for 2026" and "Agentic Top 10 2026". — [OWASP GenAI](https://genai.owasp.org/llm-top-10/)
- The OWASP Top 10 for Agentic Applications 2026 was released December 9, 2025 at the London Agentic Security Summit. It is peer-reviewed with 100+ contributors. — [OWASP launch post](https://genai.owasp.org/2025-12-09/owasp-top-10-for-agentic-applications-the-benchmark-for-agentic-security-in-the-age-of-autonomous-ai/); [OWASP resource](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications/)
- Agentic entries:
  - ASI01 Agent Goal Hijack
  - ASI02 Tool Misuse & Exploitation
  - ASI03 Identity & Privilege Abuse
  - ASI04 Agentic Supply Chain Vulnerabilities
  - ASI05 Unexpected Code Execution (RCE). Mitigations: ban eval in production, never run agent code as root.
  - ASI06 Memory & Context Poisoning. Covers history, summaries, embeddings and RAG stores, and persists across sessions.
  - ASI07 Insecure Inter-Agent Communication
  - ASI08 Cascading Failures
  - ASI09 Human-Agent Trust Exploitation
  - ASI10 Rogue Agents
  - Sources: [OWASP ASI05 page](https://genai.owasp.org/agentic-applications-2026/asi05-unexpected-code-execution-rce/); [OWASP Agentic 2026 index](https://genai.owasp.org/agentic-applications-2026/); [Palo Alto Networks](https://paloaltonetworks.com/blog/cloud-security/owasp-agentic-ai-security/); [Speakeasy explainer](https://www.speakeasy.com/blog/owasp-agentic-top-10-explained). ASI06-ASI10 descriptions come from secondary sources.
- "Design Patterns for Securing LLM Agents against Prompt Injections" (Beurer-Kellner et al., 2025) proposes six patterns, including action-selector, plan-then-execute, dual LLM and code-then-execute, that constrain what an agent can do after it reads untrusted input. — [arXiv 2506.08837](https://arxiv.org/html/2506.08837v1); [Simon Willison summary](https://simonwillison.net/2025/Jun/13/prompt-injection-design-patterns/)
- Plan-then-execute fixes the plan before untrusted content arrives, but injected data can still alter tool arguments, so it is not a complete fix. — [arXiv 2509.08646](https://arxiv.org/pdf/2509.08646)
- Dual LLM: a privileged model plans and calls tools, while a quarantined model handles untrusted text and returns symbolic variables. CaMeL combines dual LLM with code-then-execute and adds information-flow control. — [arXiv 2511.15203](https://arxiv.org/pdf/2511.15203); [Simon Willison](https://simonwillison.net/2025/Jun/13/prompt-injection-design-patterns/)
- Classifiers and guardrails reduce injection rates without guaranteeing safety. — [practitioner guide, nhimg.org](https://nhimg.org/secure-agent-design-patterns-guide) (secondary)
- Promptfoo red-team plugins cover BOLA and BFLA, the authorization failures relevant to tools acting across users or tenants. It also covers prompt injection, indirect injection, PII leakage and excessive agency. — [Promptfoo docs](https://www.promptfoo.dev/docs/red-team/)

### Inferences
- Every tenant-registered skill output (and every RAG chunk) should be treated as untrusted data (LLM01 indirect, ASI01, ASI06). Concretely:
  - Delimit or mark it as data.
  - Never let it widen the tool set.
  - Require explicit allowlists of which skills a conversation may call.
- Excessive agency (LLM06 / ASI02 / ASI03):
  - Per-skill scopes and least privilege.
  - Human-in-the-loop confirmation for side-effecting skills.
  - Per-tenant rate and spend limits (LLM10 Unbounded Consumption is also a BYOK cost risk for tenants).
  - Skill calls authenticated with tenant-scoped credentials, never platform-wide ones.
- Tenant-registered skills are a supply-chain surface (LLM03/ASI04). The platform needs skill schema validation, outbound URL allowlists/SSRF protection, timeouts, response size limits, and signed webhook requests.
- System prompt leakage (LLM07): never put secrets or tenant API keys in prompts.

### Gaps
- I did not fetch primary-source pages for moderation APIs (OpenAI Moderation, Llama Guard, etc.), PII redaction libraries (Microsoft Presidio etc.), or guardrail libraries (NeMo Guardrails, Guardrails AI, LLM Guard). Their current 2026 status is unverified.
- The contents of the "LLM Top 10 for 2026" edition linked on the OWASP site were not verified. It may supersede the 2025 list.
- The official OWASP wording for ASI06-ASI10 came only from secondary sources.

## Knowledge base / RAG for tenants (ingestion, chunking, embeddings, pgvector, hybrid search, citations, isolation, BYOK embeddings)

### Takeaway
pgvector 1.0.0 (Postgres 15+) supports HNSW and IVFFlat indexes, half-precision, sparse and binary types, iterative index scans for filtered queries, and hybrid search with Postgres full-text plus RRF or a cross-encoder. It explicitly warns that a shared ANN index lets one tenant affect another's recall and speed, and recommends list partitioning or separate tables for isolation.

### Cited Findings
- Latest pgvector is 1.0.0 and supports Postgres 15+. — [pgvector GitHub](https://github.com/pgvector/pgvector)
- Index types:
  - HNSW: better speed/recall, slower builds, more memory, can be built on an empty table.
  - IVFFlat: faster builds and less memory. Build it after data exists and tune `lists`/`probes`. — [pgvector](https://github.com/pgvector/pgvector)
- Indexable dimension limits:
  - `vector`: 2,000 (storage up to 16,000)
  - `halfvec`: 4,000
  - `bit`: 64,000
  - `sparsevec`: 1,000 non-zero elements for HNSW
  - Binary quantization with re-ranking is supported. — [pgvector](https://github.com/pgvector/pgvector)
- Iterative index scans are on by default for HNSW as of 1.0, which fixes too-few-results after filtering. The docs suggest a materialized CTE when applying distance filters. — [pgvector](https://github.com/pgvector/pgvector)
- Hybrid search: combine vector search with Postgres full-text search (`plainto_tsquery`, `ts_rank_cd`) and merge with Reciprocal Rank Fusion or a cross-encoder. — [pgvector](https://github.com/pgvector/pgvector)
- Filtering: B-tree or multicolumn indexes, partial indexes for few filter values, partitioning for many values. For multitenancy, a shared approximate index lets one tenant's vectors affect recall and speed for others; use list partitioning or separate tables for isolation. — [pgvector](https://github.com/pgvector/pgvector)
- OWASP LLM08:2025 "Vector and Embedding Weaknesses" is a dedicated risk category. — [OWASP](https://genai.owasp.org/llm-top-10/)
- ASI06 Memory & Context Poisoning names embeddings and RAG stores as persistent poisoning vectors. — [Speakeasy](https://www.speakeasy.com/blog/owasp-agentic-top-10-explained); [OWASP Agentic index](https://genai.owasp.org/agentic-applications-2026/)

### Inferences
- Isolation:
  - Use `tenant_id` on every chunk row plus Postgres RLS.
  - Use LIST partitioning by tenant (or per-tenant tables) for large tenants, to avoid cross-tenant recall interference.
  - Always filter by tenant before or inside the ANN query, never after.
- BYOK applies to embeddings too. A tenant's corpus must be embedded and queried with the same model, which implies:
  - Store `embedding_model` and dimension per knowledge base.
  - Plan for re-embedding when a tenant changes provider or model.
  - Pick a column type (e.g. `halfvec`) that fits the dimensions of common providers. This is unverified per provider.
- Citations: store source doc ID, chunk offsets and URL per chunk, and return them with answers. This counters LLM09 Misinformation.
- Ingestion is a poisoning surface (LLM04/LLM08/ASI06): scan uploads, track provenance, allow per-document deletion and re-indexing.

### Gaps
- No primary source was fetched on chunking strategies (sizes, semantic/structure-aware chunking, contextual retrieval) or on rerankers.
- No source confirms whether major chatbot platforms let BYOK cover embeddings.
- Citation/grounding evaluation metrics (e.g. faithfulness) were not researched.

## Multi-language handling, prompt/version management, A/B testing of prompts

### Takeaway
Prompt version management uses versions plus labels, with each trace linked to its prompt version so latency, cost and score can be compared per version. Langfuse's documented pattern for A/B testing: randomly pick between labeled versions per request, then compare the metrics for each version. Production A/B testing complements offline evals. It does not replace them.

### Cited Findings
- Langfuse A/B testing:
  - Label versions (e.g. `prod-a` and `prod-b`) and fetch them by label in the app.
  - Pick one at random per request.
  - Link each generation to its prompt via `langfuse_prompt`.
  - Compare per version: median latency, tokens, cost, generation count and scores.
  - Recommended for low-stakes consumer apps and as a canary after dataset testing. Experiments are used for dataset benchmarking. — [Langfuse docs](https://langfuse.com/docs/prompt-management/features/a-b-testing)
- Anthropic recommends combining offline evals with production A/B testing and user feedback. — [Anthropic Engineering](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)

### Inferences
- The platform needs:
  - Immutable, versioned tenant "bot configs" (system prompt, model, skill set, KB binding).
  - Environment labels (draft/staging/production).
  - Deterministic sticky assignment per end-user or conversation for A/B tests, so one conversation doesn't switch variants.
  - The version ID on every trace.
- Multi-language:
  - Detect the user language.
  - Instruct the model to respond in it.
  - Make sure the full-text half of hybrid search uses language-aware configurations (Postgres text-search configs are per language), or rely more on vector search.
  - Eval datasets should include non-English cases.
  - These points are inferences, not sourced.

### Gaps
- No primary sources were found or fetched on multilingual chatbot best practices: language detection, multilingual embeddings, per-language moderation quality.
- Statistical guidance for prompt A/B tests (sample sizes, significance) was not researched.
