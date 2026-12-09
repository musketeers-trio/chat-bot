# Convertir el plan en una plataforma de agentes de producción

**Fecha de corte de la investigación:** 9 de diciembre de 2026. **Alcance:** auditoría del plan de 10 fases (0 a 9) frente a plataformas conversacionales de producción (Rasa, Botpress, Copilot Studio, Dialogflow CX, Amazon Lex V2, Voiceflow, Chatwoot, Typebot) y frameworks y protocolos de agentes (OpenAI Agents SDK, Vercel AI SDK, LangGraph, Anthropic API, MCP).

## 1. Resumen ejecutivo

El plan actual tiene buenos cimientos: arquitectura hexagonal, BYOK con envelope encryption, skills firmadas por HMAC y un motor de políticas que solo permite restringir. Pero diseña la plataforma como un **chatbot de petición y respuesta**, y las plataformas de referencia ya funcionan como **runtimes de agentes con estado durable**. Hay cinco carencias estructurales. Todas son caras de añadir más tarde porque afectan al modelo de datos y al contrato público.

La primera es que falta un **recurso `run` desacoplado de la petición HTTP**. Ese recurso tiene que poder quedar en `requires_action`, esperar una aprobación humana y reanudarse. Así lo hacen el OpenAI Agents SDK, el AI SDK y LangGraph, que pausan, persisten y reanudan sin bloquear la conexión ([Agents JS HITL](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/); [AI SDK tool approvals](https://ai-sdk.dev/docs/agents/tool-approvals)).

La segunda es que falta un **registro de mensajes propio e independiente del proveedor**. Con BYOK y varios proveedores, el estado no puede vivir en OpenAI Conversations ni en `previous_response_id`, y además los items de razonamiento hay que devolverlos al proveedor ([OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling)).

La tercera es que falta el ciclo de vida **Draft → versión inmutable → alias o entorno**, con el que Lex, Dialogflow y Voiceflow publican y hacen rollback ([Lex V2 versions](https://docs.aws.amazon.com/lexv2/latest/dg/versions-aliases.html)).

La cuarta es la **protección SSRF de salida** y una firma con ventana de replay para skills y servidores MCP registrados por tenants ([OWASP SSRF](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)).

La quinta es que **evals y observabilidad llegan demasiado tarde**, en la Fase 7. La práctica de referencia es empezar con 20 a 50 casos reales y medir la consistencia con pass^k ([Anthropic Engineering](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)).

El plan revisado mantiene la secuencia de negocio, pero adelanta el modelo de runs, los eventos, el tracing y los evals a las Fases 1 y 4. Además, mueve versionado, handoff y memoria por ámbitos a una fase propia antes de MCP. También añade como fase opcional la base de conocimiento (RAG), que el plan no contemplaba y que todas las plataformas de referencia ofrecen. El resultado son **12 fases**, agrupadas en tres hitos: **MVP con design partners (F0–F5)**, **Beta (F6–F8)** y **Producción GA (F9)**. Canales, panel de control y facturación quedan después de GA (F10–F11), como ya preveía el plan.

## 2. Qué enseñan las plataformas de referencia y qué le falta al plan

### Todas las plataformas convergen en el mismo contrato de tool y de fallo

Las plataformas usan dos estilos de integración. El primero es un sobre fijo definido por la plataforma: el evento Lambda de Lex, el `WebhookRequest` de Dialogflow o el payload del action server de Rasa. El segundo son tools descritas con un esquema: OpenAPI, MCP o REST connectors. Un LLM las llama con parámetros tipados ([Dialogflow CX webhooks](https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook); [Rasa custom actions](https://rasa.com/docs/reference/primitives/custom-actions/)).

Dialogflow CX publica el contrato operativo más preciso. El timeout se aplica por intento, con **5 s por defecto**. Hay **exactamente un reintento automático**, solo ante errores transitorios. La respuesta tiene un tope de **64 KiB**. Además, cada fallo genera un **evento con nombre** (`webhook.error.timeout`) que el diseño conversacional puede capturar en lugar de romperse ([Dialogflow CX webhooks](https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook)).

Los frameworks de agentes llegan a la misma regla desde el lado del LLM. **Un error de ejecución de una tool vuelve al modelo como dato y no como excepción.** El AI SDK lo representa como `tool-error`, Anthropic como `tool_result` con `is_error: true` y MCP como `isError: true` ([AI SDK tools](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling); [Claude: handle tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls); [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)).

Lex añade una regla que conviene copiar tal cual: el formato de entrada puede ganar campos sin cambiar `messageVersion`, así que el código no debe fallar ante campos nuevos ([Lex V2 input format](https://docs.aws.amazon.com/lexv2/latest/dg/lambda-input-format.html)).

El plan ya cubre timeouts, reintentos y circuit breaker. Le faltan cuatro piezas:

- Una **capa de saneamiento y namespacing de nombres**. Anthropic exige `^[a-zA-Z0-9_-]{1,128}$` y MCP permite `.` ([Claude: define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)).
- La **validación del esquema contra el dialecto estricto más restrictivo**. El modo estricto de OpenAI exige `additionalProperties: false` y que todas las propiedades estén en `required` ([OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling)).
- Una **respuesta de skill más rica**. Además de datos para el LLM, debería poder devolver actualizaciones de estado y mensajes para el usuario. Es el patrón de Lex y Rasa.
- El **mapeo declarativo de la salida a variables** que Rasa aplica a las tools MCP ([Rasa flow steps](https://rasa.com/docs/reference/primitives/flow-steps/)).

### Los runs pausables y la aprobación firmada son el estándar, no un extra

`requires_confirmation` aparece en el plan como un flag, pero las referencias lo tratan como un **estado del run**. En el OpenAI Agents SDK, el run se detiene al final del turno con `interruptions`, el estado se serializa con `state.toString()` y se reanuda con `approve()` o `reject()`. La documentación avisa de que **el estado serializado no está autenticado**: hay que guardarlo en el servidor y consumir cada aprobación pendiente de forma atómica para evitar replays ([Agents JS HITL](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/)).

El AI SDK ofrece `toolApproval`, que se puede calcular por petición desde `prepareCall` (por ejemplo, a partir de la política del tenant). También ofrece `experimental_toolApprovalSecret`, que firma con HMAC el nombre de la tool, el ID de la llamada y el input, y vuelve a evaluar la política en el replay ([AI SDK tool approvals](https://ai-sdk.dev/docs/agents/tool-approvals)). Una fuente secundaria afirma que, sin ese secreto, unos mensajes de aprobación falsificados podían ejecutar tools en la versión 6.0.320. **Esto no está verificado en una fuente primaria** ([issoh.co.jp, secundaria](https://www.issoh.co.jp/tech/details/10402/)).

LangGraph aporta una advertencia de diseño: al reanudar, **el nodo se vuelve a ejecutar desde el principio**. Por eso los efectos laterales anteriores a la interrupción tienen que ser idempotentes ([LangGraph interrupts](https://docs.langchain.com/oss/javascript/langgraph/interrupts)). MCP 2026-07-28 añade otro tipo de pausa que nace en la propia skill: **Multi Round-Trip Requests** (`resultType: "input_required"`) ([MCP blog 2026-07-28](https://blog.modelcontextprotocol.io/posts/2026-07-28/)).

La conclusión es directa: la API pública necesita `run.status = requires_action`, un endpoint `POST /v1/runs/{id}/approvals` y un worker que ejecute el run fuera del ciclo de la petición HTTP.

### El streaming tiene que poder reanudarse, y cancelar no es lo mismo que desconectar

El plan menciona SSE pero no define un esquema de eventos ni la reanudación. El AI SDK documenta el patrón completo. El cliente hace un GET a `/api/chat/[id]/stream` al montar la vista. El servidor usa `resumable-stream` sobre Redis y guarda un `activeStreamId` en la base de datos. El GET devuelve **204** si no hay stream activo. **Abortar es solo desconectarse: la generación continúa.** Por eso parar exige un endpoint propio, que persiste el mensaje parcial y limpia `activeStreamId` solo si todavía coincide ([AI SDK resume streams](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams)). MCP Streamable HTTP sigue la misma lógica: los IDs de evento codifican la identidad del stream para poder reanudarlo ([MCP changelog](https://modelcontextprotocol.io/specification/2025-11-25/changelog)).

### Versiones inmutables, alias y fijación de sesión son la base del ALM

Lex V2 define el modelo canónico. Solo `Draft` es editable. Las versiones son snapshots numerados e inmutables. Los alias apuntan a versiones, y el rollback consiste en volver a apuntar el alias. **Las sesiones en curso siguen en su versión, y solo las nuevas usan la nueva.** Las versiones que no se usan durante 6 meses pasan a inactivas ([Lex V2 versions](https://docs.aws.amazon.com/lexv2/latest/dg/versions-aliases.html)).

Dialogflow versiona flows, playbooks y tools por separado, y admite URL y autenticación de webhook distintas por entorno ([Dialogflow CX versions](https://docs.cloud.google.com/dialogflow/cx/docs/concept/version)). Voiceflow añade el **reparto de tráfico** entre entornos publicados ([Voiceflow traffic split](https://www.voiceflow.com/docs/documentation/deploy/environments/traffic-split)). Copilot Studio muestra el punto ciego habitual: varias fuentes de conocimiento **no tienen soporte de ALM** ([Copilot Studio quotas](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-quotas)).

El plan tiene "skill versioning", pero no tiene versiones del bot: un snapshot que fije el prompt, el modelo, las skills con su versión, la política y el índice de conocimiento.

### La seguridad de salida, BYOK y el aislamiento entre tenants exigen más detalle

La parte de BYOK del plan es sólida y se puede completar con los gateways de referencia. Vercel **prueba la credencial antes de guardarla**. Al reemplazar una clave, conserva la anterior si la prueba falla, y recomienda mantener la vieja unos minutos porque las peticiones en curso la siguen usando ([Vercel BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)). Cloudflare admite **varias claves por proveedor con alias** y muestra el estado de cada una (active, expired o invalid) y su último uso ([Cloudflare BYOK](https://developers.cloudflare.com/ai-gateway/configuration/bring-your-own-keys/)).

Vercel, por defecto, **recurre a sus propias claves** cuando falla el BYOK. Vuestra decisión de no usar nunca claves de la plataforma equivale a desactivar ese fallback, y el error que hay que exponer es del tipo `403` "No usable BYOK credential". Las cuotas de KMS por segundo obligan a cachear en memoria las DEK descifradas, en lugar de llamar a KMS en cada turno ([AWS KMS](https://docs.aws.amazon.com/kms/latest/developerguide/kms-cryptography.html)).

En el aislamiento, PostgreSQL recuerda que **el propietario de la tabla se salta RLS** salvo que se aplique `FORCE ROW LEVEL SECURITY`. También advierte que las comprobaciones de unique, PK y FK ignoran RLS y pueden revelar que existen filas de otros tenants ([PostgreSQL RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).

En la salida, OWASP exige resolver A y AAAA, **conectar a la IP ya validada** (comprobar el DNS por separado no evita el DNS rebinding), desactivar las redirecciones y bloquear como mínimo `169.254.169.254`, `metadata.google.internal`, `fd00:ec2::254`, RFC1918, link-local, ULA y las direcciones IPv4-mapped ([OWASP SSRF](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)). La especificación de buenas prácticas de MCP repite el mismo riesgo durante el descubrimiento OAuth y recomienda un proxy de salida como Smokescreen ([MCP security BP](https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices)).

### Calidad y observabilidad: hay que medir desde el día uno

Anthropic recomienda combinar graders deterministas, graders basados en modelos y revisión humana. Propone empezar con **20 a 50 tareas** sacadas de fallos reales y mantener una suite de capacidad y otra de regresión. Para agentes de cara al cliente, la métrica adecuada es **pass^k** (que todos los intentos salgan bien), no pass@k ([Anthropic Engineering](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)). Como ejemplo, una tarea que sale bien el 75% de las veces solo pasa tres intentos seguidos en torno al 42% de las veces ([resumen secundario](https://idlirshkurti.github.io/tutorials/agent_evals.html)).

Promptfoo cubre el red-teaming en CI, incluidos BOLA y BFLA, que son los fallos de autorización entre usuarios y roles más relevantes para skills que actúan en nombre de un usuario final ([Promptfoo](https://www.promptfoo.dev/docs/red-team/)). OpenAI anunció su compra el 9 de marzo de 2026 y asegura que seguirá siendo open source ([OpenAI](https://openai.com/blog/openai-to-acquire-promptfoo)). Eso importa si se busca neutralidad de proveedor.

En observabilidad, las convenciones semánticas GenAI de OpenTelemetry **siguen en estado "Development"**. Además, se movieron al repositorio `semantic-conventions-genai`, que todavía no tiene release etiquetada. **No definen atributos de coste ni de tenant** ([Dash0](https://www.dash0.com/knowledge/opentelemetry-genai-semantic-conventions-explained); [OTel GenAI repo](https://github.com/open-telemetry/semantic-conventions-genai)). Hay que instrumentar a través de una capa de mapeo propia.

### Tabla de carencias

Severidad: **Crítica** (cambia el modelo de datos o el contrato público, así que hay que resolverla antes del MVP), **Alta** (necesaria para Beta o GA) y **Media** (mejora relevante que se puede diferir).

| # | Carencia | Fuente que la evidencia | Severidad | Fase que la absorbe |
|---|---|---|---|---|
| 1 | Recurso `run` desacoplado del HTTP, ejecutado por un worker, con estados (`queued`, `in_progress`, `requires_action`, `completed`, `failed`, `cancelled`) | Agents JS HITL, AI SDK resume streams, LangGraph interrupts | Crítica | F1 |
| 2 | Registro de items de conversación propio e independiente del proveedor (los items de razonamiento de OpenAI deben volver al proveedor) | OpenAI function calling, Agents JS sessions | Crítica | F1 |
| 3 | Esquema de eventos SSE canónico, con IDs de evento, `Last-Event-ID`, reanudación y endpoint de parada separado | AI SDK resume streams, MCP changelog | Crítica | F1 (modelo), F5 (API) |
| 4 | Los errores de tool vuelven al modelo como resultados, con límite de reintentos por run | AI SDK tools, Claude tool calls, MCP tools | Alta | F1 |
| 5 | Aprobación humana como estado del run: pendientes guardadas en el servidor, consumo único y tokens de aprobación firmados | Agents JS HITL, AI SDK tool approvals | Crítica | F3 |
| 6 | Saneamiento y namespacing de nombres de tool con mapa inverso, y control de colisiones | Claude define tools, MCP tools | Alta | F3 |
| 7 | Normalización y validación del esquema por dialecto estricto (OpenAI frente a Anthropic) | OpenAI function calling, Claude define tools | Alta | F3 |
| 8 | Capacidades por modelo (forced tool, strict, parallel, tool search, solo Responses) y validación de la configuración del tenant contra ellas | Claude define tools (forced tool da 400 en Opus/Sonnet 5.5), OpenAI function calling | Alta | F2 |
| 9 | Protección SSRF de salida: IP fijada, sin redirecciones, lista de bloqueo y proxy de salida para webhooks, MCP y OAuth discovery | OWASP SSRF, MCP security BP, Standard Webhooks | Crítica | F3 |
| 10 | Firma Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`) con ventana de replay y rotación con doble firma | Standard Webhooks, Stripe | Alta | F3 |
| 11 | Respuesta de skill rica (datos, actualizaciones de estado, mensajes) y mapeo declarativo de la salida a variables | Lex V2 response, Rasa flow steps | Media | F3 |
| 12 | Ámbitos de estado y memoria (turno, conversación, usuario, bot, secreto/config, local de la skill) con reglas de reinicio | Botpress variables, Lex V2, Rasa | Alta | F1 (turno/conversación), F6 (resto) |
| 13 | Gestión de la ventana de contexto: compactación, truncado de salidas de tool y presupuesto de tokens | Agents JS sessions, AI SDK `pruneMessages`, Copilot Studio quotas | Alta | F1 |
| 14 | Bots versionados e inmutables, alias o entornos, sesiones fijadas a su versión, reparto de tráfico y rollback | Lex V2, Dialogflow CX, Voiceflow | Crítica | F6 (modelo de datos preparado en F2) |
| 15 | Hooks o middleware de ciclo de vida (before/after incoming, outgoing, LLM y fin de turno) | Botpress hooks | Media | F4 |
| 16 | Guardrails de entrada, salida y por tool, configurables como bloqueantes o en paralelo | Agents JS guardrails | Alta | F4 |
| 17 | Evals y red-team en CI: suites de capacidad y regresión, pass^k, usuario simulado y modo mock de skills | Anthropic evals, Promptfoo, Voiceflow tests | Crítica (adelantar) | F1 (arnés), F4 (suites) |
| 18 | Tracing con atributos OTel GenAI detrás de una capa de mapeo, más `tenant.id` y coste por versión de precios | OTel GenAI repo, Dash0 | Alta (adelantar) | F1 (spans), F2 (coste) |
| 19 | Contabilidad de tokens y coste por turno y por tenant (input, cache, output, reasoning) | Botpress After Turn End (coste en nanodólares), Dash0 | Alta | F2 |
| 20 | RLS con `FORCE`, rol de aplicación que no es propietario, `SET LOCAL app.tenant_id` y claves únicas compuestas | PostgreSQL RLS | Crítica | F2 |
| 21 | `Idempotency-Key` en los POST (no cobrar dos veces el BYOK ni repetir efectos laterales) | Stripe idempotent requests | Crítica | F5 (base en F1) |
| 22 | Errores RFC 9457 `application/problem+json` | RFC 9457 | Alta | F5 |
| 23 | Versionado de API por fecha con fijación por cuenta y por endpoint de webhook | Stripe versioning | Alta | F5 |
| 24 | Separación test/live con secretos distintos | Stripe webhooks | Alta | F5 |
| 25 | Cabeceras `RateLimit-Policy` y `RateLimit` (borrador IETF) más 429 con `Retry-After`; cuotas por coste en tokens | IETF draft-12 | Media | F9 (base en F5) |
| 26 | Endpoints públicos sin autenticar (estilo Typebot `startChat`) con límites por bot e IP para evitar que se gaste el BYOK | Typebot startChat | Alta | F5 / F10 |
| 27 | Estado de handoff en la conversación (bot, humano, resuelta, pospuesta), con el bot callado mientras la tiene un humano, contexto acotado y KPIs | Chatwoot, Copilot Studio (28 KB), Botpress HITL, Rasa | Alta | F6 |
| 28 | Identidad del usuario final verificada (claim firmado por el tenant), separación de atributos de sesión y de petición, y token vault para credenciales delegadas | Lex V2, Copilot Studio OAuth, Dialogflow | Crítica | F3 (claim), F7 (vault OAuth) |
| 29 | MCP 2026-07-28 sin estado: OAuth 2.1 con PKCE S256, `resource`, validación de `iss`, CIMD, sin token passthrough, lista de tools fijada por hash y reaprobación cuando cambia | MCP authorization, MCP blog 2026-07-28 | Crítica para F7 | F7 |
| 30 | Base de conocimiento (RAG) por tenant: pgvector, búsqueda híbrida, citas, aislamiento por partición y embeddings con BYOK | pgvector, OWASP LLM08, ASI06 | Alta (si entra en alcance) | F8 (opcional) |
| 31 | Protección de datos: retención configurable, borrado y exportación por usuario final, offboarding, DPA y lista de subencargados | GDPR Art. 17 y 28 | Crítica para GA | F9 (retención básica en F2) |
| 32 | Gestión de claves BYOK: alias, varias claves por proveedor, prueba en vivo, rotación sin caída, estado de salud y sin fallback a claves de la plataforma | Vercel BYOK, Cloudflare BYOK | Alta | F2 |
| 33 | Catálogos de tools grandes: allowlist por bot, `defer_loading`/tool search y orden estable para el cache de prompts | OpenAI (menos de 20 tools por turno), Claude, AI SDK `toolOrder` | Media | F3 / F6 |
| 34 | Respuesta multicanal tipada (texto, tarjetas, controles) independiente del canal | Lex V2 content types, Voiceflow traces | Media | F1 (tipos), F10 |
| 35 | Patrón asíncrono para skills lentas (acuse inmediato y resultado posterior) | Dialogflow (200 OK y proceso asíncrono), Botpress workflows | Media | F6 |

## 3. Plan revisado, fase por fase

Hay dos principios que ordenan el plan. El primero: **todo lo que cambia el modelo de datos o el contrato público va antes del MVP**. Eso incluye runs, eventos, items, versiones, idempotencia y RLS. El segundo: **todo lo que permite medir va al principio**, es decir, tracing, coste y evals. Los valores por defecto marcados como "propuesta" son recomendaciones de diseño que no salen de una fuente citada.

| Hito | Fases | Significado |
|---|---|---|
| **MVP (design partners)** | F0–F5 | API v1 privada y usable: runs, BYOK, skills HTTP con aprobación, políticas y evals, SSE reanudable y SDK |
| **Beta (pública controlada)** | F6–F8 | Bots versionados, handoff, memoria, MCP y RAG opcional |
| **Producción (GA)** | F9 | Endurecimiento, cumplimiento, rendimiento y despliegue |
| **Post-GA** | F10–F11 | Canales, panel de control, analítica y facturación |

### Fase 0 — Fundamentos y decisiones de arquitectura

**Objetivo.** Dejar el monorepo, la calidad y las decisiones irreversibles documentadas antes de escribir dominio.

**Entregables.**
- Monorepo pnpm con TypeScript estricto. Paquetes `domain`, `application`, `ports`, `adapters-*` y `apps/api` + `apps/worker`.
- CI con lint, typecheck, Vitest y control de dependencias.
- Docker Compose con PostgreSQL, Redis y un collector OTel.
- Glosario del dominio: tenant, bot, bot version, alias, conversation, run, step, item, skill, skill version, approval, end user, credential.
- ADRs mínimos:
  - Modelo de tenancy (tablas compartidas con RLS).
  - Run desacoplado del HTTP y ejecutado por BullMQ.
  - Registro de items propio.
  - Versión objetivo de MCP.
  - Estrategia de versionado de la API.
  - Política de no fallback a claves de la plataforma.
- **Modelo de amenazas mapeado a OWASP LLM Top 10 2025 y OWASP Agentic Top 10 2026** ([OWASP GenAI](https://genai.owasp.org/llm-top-10/); [OWASP Agentic](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications/)).
- Versiones fijadas de las dependencias críticas.

**Decisiones clave.** El AI SDK cambia nombres entre versiones mayores (`stepCountIs` pasó a `isStepCount` y `onStepFinish` pasó a `onStepEnd`) ([AI SDK tools](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)). Por eso tiene que quedar **detrás del puerto `LlmProvider`** y nunca aparecer en `domain` ni en `application`. El `@openai/agents` (0.23.2) sigue en versión anterior a 1.0, así que **no se recomienda como dependencia del núcleo**. Las versiones que consta en las notas, consultadas en npm el 9 de diciembre de 2026, son `ai` 7.1.4, `@modelcontextprotocol/sdk` 1.32.2, `@anthropic-ai/sdk` 1.19.0 y `openai` 7.71.0. La fecha de publicación de AI SDK 7 solo aparece en una fuente secundaria y **no está verificada**.

**Hecha cuando.** Un PR vacío pasa la CI completa. `docker compose up` levanta todo el entorno. Los ADRs están aprobados. El modelo de amenazas asigna cada riesgo OWASP a una fase.

**Riesgos.** Que se sobrediseñe antes de tener código, o que las ADRs queden abiertas y se decidan después por omisión.

### Fase 1 — Núcleo de runs con LLM falso, eventos y medición

**Objetivo.** Construir el bucle agéntico como una máquina de estados durable, con eventos tipados y medible desde el primer día, sin depender de ningún proveedor real.

**Entregables.**
- Entidades `Conversation`, `Run`, `Step` e `Item`. Los items son: mensaje de usuario, mensaje del asistente, llamada a tool, resultado de tool, razonamiento opaco y evento de sistema.
- Caso de uso `HandleMessage`, que crea el run y lo encola. El worker ejecuta el bucle.
- `FakeLlmProvider` determinista, con guiones que incluyen llamadas a tools, errores y respuestas largas.
- Esquema de eventos canónico interno: `run.created`, `run.step.started` y `run.step.completed`, `message.delta`, `tool_call.delta` y `tool_call.ready`, `tool.result` y `tool.error`, `run.requires_action`, `usage`, `error`, `run.completed`, `run.failed` y `run.cancelled`.
- Bus de eventos sobre Redis con IDs secuenciales por run.
- Spans OTel `invoke_agent`, `chat` y `execute_tool` emitidos a través de una capa de mapeo.
- Arnés de evals con el LLM falso, ejecutable en CI.

**Decisiones clave y valores por defecto.**
- Los límites del bucle son configurables por bot y tienen techo global. Propuesta: `maxSteps` 10, presupuesto de tokens por run y timeout total del run de 120 s. La referencia de techo es el timeout de 5 minutos por stream de respuesta del modelo en Copilot Studio ([Copilot Studio quotas](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-quotas)).
- El presupuesto de contexto cuenta historial y salidas de tool. Copilot Studio exige que mensaje, respuestas de tool e historial quepan en la ventana del modelo. La compactación sigue el patrón de `pruneMessages` y `responses.compact` ([Agents JS sessions](https://openai.github.io/openai-agents-js/guides/sessions/)).
- Los errores de tool son resultados para el LLM, con un tope de reintentos por tool y por run.
- **Desconectarse no cancela el run.** La cancelación es una transición explícita.
- `gen_ai.conversation.id` es el ID real de la conversación. La especificación prohíbe usar UUIDs inventados como sustituto ([OTel agent spans](https://raw.githubusercontent.com/open-telemetry/semantic-conventions-genai/main/docs/gen-ai/gen-ai-agent-spans.md)).
- La respuesta del asistente es una lista de **partes tipadas** (texto, tarjeta, opciones), siguiendo el modelo de content types de Lex ([Lex V2 response format](https://docs.aws.amazon.com/lexv2/latest/dg/lambda-response-format.html)).

**Hecha cuando.**
- Un run con 3 llamadas a tools simuladas completa su ciclo de estados.
- Matar el worker a mitad del run y reiniciarlo no duplica efectos.
- Los eventos se pueden volver a reproducir en orden por ID.
- Cada run genera un trace completo.
- La suite del arnés corre en CI.

**Riesgos.** Diseñar el registro de items a imagen de un solo proveedor. Para evitarlo hay que contrastarlo con el formato de OpenAI (`function_call` y `function_call_output` por `call_id`) y con el de Anthropic (`tool_result` primero y en un solo mensaje de usuario) ([Claude: handle tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls)).

### Fase 2 — Tenants, aislamiento, BYOK y proveedores reales

**Objetivo.** Multi-tenancy segura por defecto y llamadas reales a LLMs con claves del tenant, con coste medido.

**Entregables.**
- Tenants y API keys de plataforma, guardadas con hash y con scopes.
- RLS en todas las tablas con `tenant_id`.
- Credenciales LLM del tenant con envelope encryption.
- Adaptadores Anthropic y OpenAI detrás de `LlmProvider`.
- Matriz de capacidades por modelo.
- Tabla de precios versionada y contabilidad de uso por turno.
- Retención básica por tenant.
- Errores tipados que separan los fallos del tenant (clave inválida, cuota del proveedor) de los de la plataforma.

**Decisiones clave y valores por defecto.**

RLS:
- Aplicar `ENABLE` y `FORCE ROW LEVEL SECURITY`.
- La aplicación se conecta con un rol que no es propietario ni tiene `BYPASSRLS`.
- Fijar `SET LOCAL app.tenant_id` en cada transacción.
- Usar claves únicas compuestas `(tenant_id, …)` para cerrar los canales encubiertos de unique y FK.
- Usar `row_security = off` en exportaciones, para que fallen en vez de filtrar en silencio ([PostgreSQL RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).

BYOK:
- Cifrar con AES-256-GCM una DEK envuelta por KMS, con **AAD = `tenant_id` + `credential_id`** para impedir que se intercambien textos cifrados entre tenants.
- Descifrar solo en el worker y cachear la DEK brevemente por las cuotas de KMS ([AWS KMS](https://docs.aws.amazon.com/kms/latest/developerguide/kms-cryptography.html)).
- Permitir varias claves por proveedor con alias, con un `default` ([Cloudflare BYOK](https://developers.cloudflare.com/ai-gateway/configuration/bring-your-own-keys/)).
- **Probar la clave con una llamada en vivo barata al crearla o reemplazarla, y conservar la anterior si la prueba falla** ([Vercel BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)).
- Mostrar solo los últimos 4 caracteres, el último uso y el estado (`active`, `invalid`, `expired`, `rate_limited`).
- **Nunca usar claves de la plataforma como fallback.** Si no hay clave usable, devolver un error explícito.

Capacidades por modelo:
- Registrar flags de forced tool, strict, parallel tool calls, tool search o `defer_loading`, solo Responses API, y ventana de contexto.
- Rechazar al configurar el bot cualquier combinación que el modelo no admita. Por ejemplo, forzar una tool en Claude Opus 5.5 devuelve 400 ([Claude: define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)), y algunos modelos de OpenAI exigen la Responses API para usar tools ([OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling)).

Coste:
- Calcularlo con tokens de input, cache read, output y reasoning, a partir de una tabla de precios versionada, y guardar `pricing.version` en cada turno ([Dash0](https://www.dash0.com/knowledge/opentelemetry-genai-semantic-conventions-explained)).

Redacción:
- Quitar las claves y secretos de los logs de pino y de los atributos OTel.
- Las claves nunca van en prompts (OWASP LLM07).

Modelo de datos preparado para versionado: el run guarda `bot_version_id` desde ahora, aunque en esta fase siempre apunte a la configuración vigente.

**Hecha cuando.**
- Hay tests que demuestran que el tenant A no puede leer ni deducir datos del B, ni siquiera mediante colisiones de unique.
- Rotar una clave no corta los runs en curso.
- Una clave inválida produce un error de tenant tipado.
- Cada turno guarda uso y coste.
- Una búsqueda de patrones de clave en los logs no encuentra nada.

**Riesgos.**
- Que una migración cree tablas sin RLS. Se mitiga con un test de CI que recorre el catálogo de tablas.
- Rendimiento de KMS.
- Tablas de precios desactualizadas.

### Fase 3 — Skills HTTP: contrato, registro, salida segura y aprobaciones

**Objetivo.** Que un tenant registre skills que el bot ejecute de forma segura, tipada y auditable, con aprobación humana cuando proceda.

**Entregables.**
- Registro de skills con versiones: nombre, descripción, JSON Schema de entrada, esquema de salida opcional, política de aprobación y URL por entorno.
- Executor de webhooks firmado.
- Cliente HTTP de salida protegido contra SSRF.
- Capa de saneamiento de nombres.
- Normalizador de esquemas por proveedor.
- Flujo de aprobación con estado `requires_action`.
- Propagación de la identidad del usuario final.
- **Modo mock de skills**, para evals y sandbox.

**Decisiones clave y valores por defecto.**

Contrato de la skill:
- Nombre expuesto al LLM con la forma `skillSlug__toolName`, validado contra `^[a-zA-Z0-9_-]{1,128}$`, con mapa inverso y rechazo de colisiones.
- Esquema validado al registrarlo contra el subconjunto estricto: `additionalProperties: false`, todos los campos en `required` y opcionales como unión con `null` ([OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling)).
- Recomendar descripciones de 3 a 4 frases o más, y avisar cuando sean demasiado breves ([Claude: define tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)).
- La respuesta de la skill acepta `data` (para el LLM), `state_updates` (variables de conversación) y `messages` (para el usuario, opcional), y sigue la regla del **tolerant reader**.

Ejecución síncrona:
- **Timeout de 5 s por intento por defecto, configurable hasta 30 s.**
- **Un solo reintento, y solo ante timeouts, conexiones caídas y 5xx.** Los 4xx fallan de inmediato.
- **Tope de respuesta de 64 KiB por defecto.** Si se supera, se trunca con aviso al LLM ([Dialogflow CX webhooks](https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook)).
- Circuit breaker por skill y por tenant.
- Cada fallo se convierte en un `tool.error` con texto que el modelo pueda usar, y en un evento con nombre: `skill.error.timeout`, `skill.error.http`, `skill.error.schema` (propuesta inspirada en `webhook.error.timeout`).

Firma (Standard Webhooks):
- Cabeceras `webhook-id` (estable entre reintentos, sirve también como clave de idempotencia para el tenant), `webhook-timestamp` y `webhook-signature`.
- HMAC-SHA256 en base64 sobre `msg_id.timestamp.payload` con secretos `whsec_` de 24 a 64 bytes ([Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md)).
- **Tolerancia de 5 minutos**, la de las librerías de Stripe ("no usar tolerancia 0").
- **Rotación firmando con el secreto actual y con el anterior durante un máximo de 7 días** ([Stripe webhooks](https://docs.stripe.com/webhooks)).
- Ed25519 (`v2a`) como opción futura.
- Un helper de verificación en el SDK.

Salida segura:
- Solo `https`. Resolver A y AAAA y conectar a la IP validada manteniendo Host y SNI.
- Sin redirecciones (3xx cuenta como fallo).
- Lista de bloqueo OWASP completa, con canonicalización de IPv4-mapped.
- La misma política se aplica a reintentos.
- Proxy de salida en subred privada ([OWASP SSRF](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)).

Identidad:
- El tenant envía un **claim firmado del usuario final**, no IDs sin verificar.
- Se separan los atributos de sesión (persisten) de los de petición (un turno), como hace Lex ([Lex V2 input format](https://docs.aws.amazon.com/lexv2/latest/dg/lambda-input-format.html)).

Aprobación:
- Política por skill: `always`, `never` o un predicado sobre los argumentos. El predicado se evalúa por petición, como `prepareCall` → `toolApproval`.
- Las aprobaciones pendientes se guardan en el servidor y se consumen una sola vez.
- Los tokens de aprobación se firman con HMAC ligados al nombre de la tool, al `call_id` y al hash del input.
- **La política se vuelve a evaluar al reanudar** ([AI SDK tool approvals](https://ai-sdk.dev/docs/agents/tool-approvals)).
- Si el input no se puede interpretar, el sistema **falla cerrado** y pide aprobación ([Agents JS HITL](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/)).
- Los efectos anteriores a la pausa tienen que ser idempotentes ([LangGraph interrupts](https://docs.langchain.com/oss/javascript/langgraph/interrupts)).

Catálogo:
- Cada bot tiene una allowlist de skills.
- El orden de las tools es estable para no romper el cache de prompts.
- Se avisa cuando un bot pasa de unas 20 tools por turno, el límite blando de OpenAI ([OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling)).

**Hecha cuando.**
- Una skill que apunta a `169.254.169.254`, a una IP privada o a un dominio con rebinding queda bloqueada.
- Una firma con más de 5 minutos de antigüedad se rechaza en el helper.
- Una skill con `requires_confirmation` deja el run en `requires_action` y solo una aprobación válida, usada una vez, lo reanuda.
- Un replay de la aprobación falla.
- Un timeout produce un `tool.error` y el run continúa.

**Riesgos.** Latencia acumulada por reintentos (en el peor caso, cerca del doble del timeout). Que los tenants pidan timeouts largos, lo que lleva al patrón asíncrono de la F6. Que se confíe en el esquema declarado por el tenant sin validar el output.

### Fase 4 — Políticas, guardrails y evals como puerta de calidad

**Objetivo.** Hacer cumplir reglas globales que no se pueden relajar, tratar todo contenido externo como no confiable y bloquear regresiones en CI.

**Entregables.**
- Motor de políticas en dos capas: global, y de tenant que solo puede restringir.
- Guardrails de entrada, salida y por tool.
- Hooks de ciclo de vida.
- Manejo de prompt injection.
- Redacción de PII.
- Señal de handoff.
- Suites de evals de capacidad y de regresión.
- Red-team en CI.

**Decisiones clave y valores por defecto.**

Guardrails en tres puntos, siguiendo el modelo de Agents SDK. Los guardrails de entrada solo se aplican al primer agente y los de salida al agente final, así que **los guardrails por tool son imprescindibles**. El resultado de un guardrail de tool es `allow`, `reject_content` o `throw` ([Agents JS guardrails](https://openai.github.io/openai-agents-js/guides/guardrails/)).

Modo bloqueante o en paralelo, configurable por el tenant. En paralelo hay menos latencia, pero se pueden gastar tokens del BYOK antes de que salte el tripwire.

Las salidas de skills y los fragmentos RAG **son datos y no instrucciones**:
- Van dentro de `tool_result` y nunca en el prompt de sistema ([Claude: handle tool calls](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls)).
- No pueden ampliar el conjunto de tools.
- Se les aplica un tope de tamaño.
- Pasan un cribado de injection.

La plataforma se reserva la opción de patrones arquitectónicos (plan-then-execute o dual LLM) para skills de alto riesgo. Los clasificadores reducen la injection pero no la eliminan ([arXiv 2506.08837](https://arxiv.org/html/2506.08837v1); [arXiv 2509.08646](https://arxiv.org/pdf/2509.08646)).

Hooks propuestos, a partir del catálogo de Botpress ([Botpress hooks](https://botpress.com/docs/studio/concepts/hooks.md)):
- `beforeIncoming` y `afterIncoming`
- `beforeLlm` y `afterLlmStep`
- `beforeToolCall` y `afterToolCall`
- `beforeOutgoing`
- `afterTurnEnd`, con uso y coste

Evals:
- Empezar con 20 a 50 casos por tenant piloto, sacados de fallos reales.
- Mantener una suite de regresión de la plataforma cerca del 100%.
- Medir **pass^k con k=3** como puerta para los cambios del núcleo.
- Graders deterministas para la selección de tool y sus argumentos, y LLM-as-judge calibrado para el tono y la calidad.
- Usar un usuario simulado por LLM en los escenarios multi-turno ([Anthropic Engineering](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)).

Red-team con Promptfoo en CI: plugins de injection, injection indirecta, BOLA, BFLA, fuga de PII y agencia excesiva ([Promptfoo](https://www.promptfoo.dev/docs/red-team/)).

La política de "solo restringir" se verifica con tests de propiedades: para cualquier política de tenant P, el resultado de aplicar global ∘ P nunca es más permisivo que el de aplicar solo la global.

**Hecha cuando.**
- La CI bloquea un PR que baja pass^k en la suite de regresión o que falla algún plugin de red-team.
- Una instrucción escondida en la salida de una skill no consigue invocar otra skill.
- Una política de tenant que intenta relajar una regla global se rechaza al guardarla.

**Riesgos.**
- Coste de los evals bajo BYOK: hay que decidir quién paga (ver decisiones abiertas).
- Falsos positivos de los guardrails.
- Que Promptfoo pertenezca ahora a OpenAI, si se busca neutralidad de proveedor.

### Fase 5 — API pública v1 y experiencia de desarrollador (cierra el MVP)

**Objetivo.** Exponer un contrato estable, documentado y seguro frente a reintentos, que los design partners puedan integrar.

**Entregables.**
- REST `/v1` con conversaciones, mensajes, runs, aprobaciones, skills, credenciales y bots.
- OpenAPI generado desde Zod.
- SSE reanudable.
- Endpoint de cancelación.
- Webhooks salientes de eventos.
- SDK TypeScript con helper de verificación de firmas.
- Modo test/live.
- Documentación y quickstart.

**Decisiones clave y valores por defecto.**

Errores en **RFC 9457** con `application/problem+json`, usando `type`, `title`, `status`, `detail` e `instance`, más extensiones como `code` y `fault: tenant|platform`. Nunca se exponen stack traces ([RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html)).

**`Idempotency-Key`** en todos los POST que crean mensajes o runs:
- Hasta 255 caracteres, UUID v4 recomendado y nunca PII.
- Se guarda el resultado, incluidos los 500, durante 24 h.
- Reutilizar la clave con otros parámetros da error ([Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests)).

SSE:
- Cada evento lleva `id`.
- El cliente reanuda con `Last-Event-ID` mediante `GET /v1/runs/{id}/events`, que devuelve 204 si no hay stream activo.
- `POST /v1/runs/{id}/cancel` persiste el mensaje parcial ([AI SDK resume streams](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams)).
- El evento final es `done`, siguiendo el patrón `end` de Voiceflow ([Voiceflow chat runtime](https://www.voiceflow.com/docs/api-reference/agent-runtime/chat)).

Versionado de API por fecha, con versión por defecto en la cuenta y override por petición. Stripe usa `Stripe-Version`; aquí se propone la cabecera `Api-Version` (propuesta). Cada endpoint de webhook fija su versión y los eventos son inmutables en la versión con la que se generaron ([Stripe versioning](https://docs.stripe.com/api/versioning)).

Webhooks salientes de eventos (asíncronos, distintos de las skills):
- Standard Webhooks con payloads finos de menos de 20 KB.
- Reintentos inmediato, 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 14 h, 20 h y 24 h, con jitter.
- **410 desactiva el endpoint**, 429, 502 y 504 activan throttling y se respeta `Retry-After`.
- Timeout de entre 15 y 30 s ([Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md)).
- Reenvío manual de eventos.

Test/live: claves y secretos de firma distintos por modo, como en Stripe ([Stripe webhooks](https://docs.stripe.com/webhooks)). En modo test las skills pueden apuntar al mock.

Límites básicos por API key y por tenant, con 429 y `Retry-After`. Las cabeceras completas llegan en la F9.

**Hecha cuando.**
- Un design partner integra un bot con 2 skills usando solo la documentación y el SDK.
- Repetir un POST con la misma `Idempotency-Key` no produce una segunda llamada al LLM ni a la skill.
- Cortar la conexión SSE y reanudarla no pierde eventos.
- El OpenAPI publicado coincide con el runtime, comprobado con un test de contrato.

**Riesgos.** Congelar demasiado pronto un contrato público mal diseñado. Se mitiga marcando v1 como "preview" durante la Beta, con versionado por fecha.

### Fase 6 — Ciclo de vida del bot, memoria por ámbitos y handoff

**Objetivo.** Publicar con seguridad, recordar con reglas claras y ceder la conversación a humanos.

**Entregables.**
- Bots con `draft`, versiones inmutables y alias o entornos, con reparto de tráfico y rollback.
- Ámbitos de memoria.
- Estado de handoff con API y eventos.
- Patrón asíncrono de skills.
- Timeout de inactividad de sesión.

**Decisiones clave y valores por defecto.**

La versión del bot es un snapshot de:
- Prompt
- Modelo y parámetros
- Skills con su versión fijada
- Política del tenant
- Referencia al índice de conocimiento

Solo `draft` se edita. El rollback consiste en volver a apuntar el alias. **Las conversaciones en curso siguen en su versión y las nuevas usan la nueva.** El alias `test` siempre apunta al draft y tiene límites más estrictos ([Lex V2 versions](https://docs.aws.amazon.com/lexv2/latest/dg/versions-aliases.html)). Hay URL y secretos de skill por entorno ([Dialogflow CX webhooks](https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook)). El reparto de tráfico asigna la variante de forma estable por conversación o por usuario final, y cada trace guarda la versión ([Langfuse A/B](https://langfuse.com/docs/prompt-management/features/a-b-testing)).

Ámbitos de memoria:
- `request`: un turno.
- `conversation`
- `user`: entre sesiones, con clave `tenant + end_user` verificado.
- `bot`
- `config/secret`: nunca visible para el LLM.
- `skill-local`: se reinicia al terminar, como los slots de Rasa salvo `persisted_slots` ([Rasa flow steps](https://rasa.com/docs/reference/primitives/flow-steps/); [Botpress docs](https://www.botpress.com/docs/llms.txt)).

La memoria entre sesiones es una superficie de envenenamiento (ASI06), así que se escribe solo mediante acciones explícitas y con procedencia registrada.

Handoff con el modelo de estados de Chatwoot ([Chatwoot agent bots](https://www.chatwoot.com/hc/user-guide/articles/1677497472-how-to-use-agent-bots)):
- `bot` (equivale a pending), `human` (open), `resolved` y `snoozed`.
- **El bot no genera respuestas mientras la conversación la tiene un humano.**
- El tenant recibe el evento `conversation.handoff_requested`.
- `POST /v1/conversations/{id}/return-to-bot` devuelve el control al bot.
- El contexto que se transfiere va acotado, con un resumen y variables seleccionadas. La referencia es el límite de 28 KB de ACS, que al superarse transfiere sin variables ([Copilot Studio quotas](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-quotas)).
- KPI de tiempo hasta la primera respuesta del agente humano, como en Botpress.

Skills asíncronas: la skill responde `202` con un handle, el run espera y una callback firmada lo reanuda. Para trabajo lento, Dialogflow recomienda devolver 200 con un mensaje de espera y procesar después ([Dialogflow CX webhooks](https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook)).

**Hecha cuando.**
- Publicar la v2 de un bot no cambia el comportamiento de las conversaciones abiertas en la v1.
- Un rollback se aplica en menos de un minuto.
- Una conversación en `human` ignora los mensajes entrantes en el LLM y los reenvía como evento.

**Riesgos.**
- Que el snapshot se olvide algún componente, como el índice RAG, el punto ciego de Copilot Studio.
- Que la memoria entre sesiones choque con GDPR.

### Fase 7 — MCP como fuente de skills

**Objetivo.** Permitir que un tenant conecte servidores MCP remotos como skills, con el mismo nivel de seguridad que los webhooks.

**Entregables.**
- Cliente MCP del lado del servidor, multi-tenant, sobre `@modelcontextprotocol/sdk`.
- Flujo "conectar servidor" con OAuth 2.1.
- Token vault cifrado por tenant y por servidor.
- Documento CIMD alojado.
- Fijación de la lista de tools y reaprobación cuando cambia.
- Mapeo de `structuredContent` a variables.

**Decisiones clave y valores por defecto.**

Versión objetivo: **MCP 2026-07-28**. Es sin estado: no hay `initialize` ni `Mcp-Session-Id`, y las cabeceras `Mcp-Method` y `Mcp-Name` son obligatorias en Streamable HTTP. Encaja bien con workers que escalan horizontalmente. Se mantiene compatibilidad con 2025-11-25 durante la ventana mínima de 12 meses ([MCP blog 2026-07-28](https://blog.modelcontextprotocol.io/posts/2026-07-28/)). **Las notas no confirman qué versión del SDK de TypeScript implementa 2026-07-28. Hay que verificarlo antes de empezar la fase.**

Solo se admite Streamable HTTP. Copilot Studio retiró SSE en agosto de 2025 ([Copilot Studio MCP](https://learn.microsoft.com/en-us/microsoft-copilot-studio/agent-extend-action-mcp)).

OAuth, todo obligatorio ([MCP authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)):
- PKCE S256, y negarse a continuar si el servidor no anuncia `code_challenge_methods_supported`.
- Parámetro `resource` (RFC 8707).
- Validar `iss` (RFC 9207) antes de canjear el código.
- CIMD por delante de DCR, que está obsoleto.
- Bearer solo en cabecera.
- **Sin token passthrough**.
- Rotación de refresh tokens.
- Step-up ante `403 insufficient_scope`, con un número limitado de reintentos.

El descubrimiento OAuth y las llamadas pasan por el **mismo cliente de salida protegido contra SSRF** de la F3 ([MCP security BP](https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices)).

Tool poisoning:
- Al registrar el servidor, se guarda un hash de `tools/list`.
- Cuando cambia (`ttlMs` o suscripción), las tools nuevas o modificadas quedan desactivadas hasta que el tenant las vuelva a aprobar.
- **Las anotaciones como `readOnlyHint` nunca deciden si se pide aprobación**, porque no son de confianza salvo que el servidor lo sea ([MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)).

MRTR (`input_required`) se modela como otra causa de `requires_action`.

**Hecha cuando.**
- Un servidor MCP de referencia con OAuth se conecta, se listan sus tools y se ejecutan con aprobación.
- Un cambio en la lista de tools no expone nada sin reaprobación.
- Un `resource_metadata` que apunta a una IP interna queda bloqueado.

**Riesgos.**
- Madurez del SDK frente a la especificación 2026-07-28.
- Coste de migración desde sesiones.
- Fricción del flujo OAuth para los tenants.

### Fase 8 — Base de conocimiento por tenant (opcional, decisión abierta)

**Objetivo.** Respuestas fundamentadas en documentos del tenant, con citas y aislamiento fuerte.

**Entregables.**
- Ingesta con procedencia.
- Chunking.
- Embeddings con la clave BYOK del tenant.
- pgvector con búsqueda híbrida.
- Citas en la respuesta.
- Borrado y reindexado por documento.
- Herramienta de recuperación expuesta como skill interna.

**Decisiones clave y valores por defecto.**
- pgvector 1.0.0 sobre Postgres 15 o superior, con índices HNSW. El tipo `vector` indexa hasta 2.000 dimensiones y `halfvec` hasta 4.000 ([pgvector](https://github.com/pgvector/pgvector)). Que `halfvec` encaje con las dimensiones de cada proveedor es **una inferencia no verificada**.
- `tenant_id` en cada chunk, con RLS y **particionado LIST por tenant** para los tenants grandes. pgvector advierte de que un índice ANN compartido deja que un tenant afecte al recall y a la velocidad de otro. El filtrado se aplica antes o dentro de la consulta ANN, nunca después.
- Búsqueda híbrida con full-text de Postgres y RRF. Las configuraciones de texto son por idioma.
- Cada base de conocimiento guarda `embedding_model` y la dimensión, y se planifica el reembedding cuando el tenant cambia de proveedor.
- La ingesta es una superficie de envenenamiento (LLM08 y ASI06): hay que escanear lo que entra y registrar la procedencia.

**Hecha cuando.** Una respuesta cita sus fuentes. Un test demuestra que no hay fugas entre tenants. Borrar un documento lo elimina del índice. Hay una suite de evals de fidelidad a las fuentes.

**Riesgos.** Las notas no aportan fuentes primarias sobre estrategias de chunking, rerankers ni métricas de fidelidad, así que esa parte necesita investigación adicional. También falta confirmar si las plataformas de referencia permiten BYOK para embeddings.

### Fase 9 — Endurecimiento de producción (GA)

**Objetivo.** Operar con SLOs, cumplimiento normativo y defensa frente a abuso.

**Entregables.**
- Rate limits y cuotas por tenant, por bot y por endpoint público.
- Retención configurable y API de borrado y exportación por usuario final.
- Offboarding de tenants.
- Audit log inmutable de las acciones administrativas.
- DPA y lista de subencargados.
- Pruebas de carga y de caos.
- Pentest externo.
- Runbooks.
- Backups y DR.
- Despliegue con rollback.

**Decisiones clave y valores por defecto.**

Cabeceras `RateLimit-Policy` y `RateLimit` del borrador IETF draft-12 (todavía **no es un RFC**), con `Retry-After` como prioridad y el tipo de problema "quota-exceeded" asociado al 429. El parámetro de coste `c` permite expresar cuotas en tokens ([IETF draft](https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/)).

Los endpoints públicos sin autenticar, del tipo `startChat` de Typebot, llevan límites por bot y por IP y detección de abuso, porque **ese abuso gasta el dinero del tenant** ([Typebot startChat](https://docs.typebot.com/api-reference/chat/start-chat)). La referencia de cuotas a escala es Copilot Studio: 8.000 RPM de mensajes por entorno y 50 a 100 RPM de IA generativa, con un aviso visible para el usuario cuando se agota la cuota ([Copilot Studio quotas](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-quotas)).

Para evitar que un tenant degrade a los demás, se proponen colas o concurrencia limitada por tenant en BullMQ y un pool de conexiones justo. Las notas no aportan fuente primaria sobre este punto.

GDPR:
- El borrado se hace "sin dilación indebida" (Art. 17).
- La plataforma actúa como encargado del tenant (Art. 28): sigue instrucciones documentadas, necesita autorización para los subencargados, ayuda con las solicitudes de los interesados y borra o devuelve los datos al terminar el servicio ([GDPR Art. 17](https://gdpr-info.eu/art-17-gdpr/); [GDPR Art. 28](https://gdpr-info.eu/art-28-gdpr/)).
- Bajo BYOK, el proveedor LLM opera con el contrato del propio tenant ([Vercel BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)), y el DPA debe decirlo.
- Las claves de idempotencia y los logs de webhooks no contienen PII.

La captura de contenido en traces es **opcional por tenant**. Se usa el patrón `_ref`, que guarda el contenido en almacenamiento del tenant y deja solo la referencia en el trace ([OTel agent spans](https://raw.githubusercontent.com/open-telemetry/semantic-conventions-genai/main/docs/gen-ai/gen-ai-agent-spans.md)).

Audit log de:
- Alta, reemplazo y borrado de claves.
- Rotación de secretos.
- Publicación y rollback de versiones.
- Aprobaciones de tools.
- Handoffs.
- Cambios de política.

**Hecha cuando.**
- La prueba de carga alcanza el SLO acordado con un tenant ruidoso activo y sin degradar a los demás.
- El pentest no deja hallazgos críticos abiertos.
- Una solicitud de borrado de un usuario final elimina sus datos de mensajes, memoria, traces y RAG.
- Un ensayo de DR cumple el RPO y el RTO definidos.

**Riesgos.** Que las cabeceras RateLimit cambien antes de ser RFC. Que la retención esté dispersa en muchas tablas y almacenes.

### Fase 10 — Canales (post-GA)

**Objetivo.** Llevar los bots a widget web, Telegram y WhatsApp sin tocar el núcleo.

**Entregables.** Puerto `ChannelAdapter` que normaliza la entrada y renderiza las partes tipadas de la F1 según lo que permita cada canal. Widget web con streaming reanudable. Adaptadores de Telegram y WhatsApp. Integración de handoff con un desk externo (por ejemplo, Chatwoot) a través de una interfaz de handoff independiente del proveedor, como la interfaz HITL de Botpress ([Botpress docs](https://www.botpress.com/docs/llms.txt)).

**Decisiones clave.** El modelo de mensajes de Lex (PlainText, SSML, CustomPayload y tarjetas de hasta 3 botones) sirve de guía para degradar el contenido de forma ordenada según el canal ([Lex V2 response format](https://docs.aws.amazon.com/lexv2/latest/dg/lambda-response-format.html)). El widget público hereda los límites anti-abuso de la F9. **No conviene inspirarse en Bot Framework.** El SDK está archivado y Microsoft dejó de atender tickets después del 31 de diciembre de 2025; su sucesor es Microsoft 365 Agents SDK ([Bot Framework support](https://learn.microsoft.com/en-us/bot-framework/resources-support)).

**Hecha cuando.** El mismo bot, en la misma versión, responde en los tres canales con un renderizado correcto, y el handoff funciona de extremo a extremo con un desk.

**Riesgos.** Políticas de plantillas y ventanas de 24 h de WhatsApp. Las notas no las investigan.

### Fase 11 — Panel de control, analítica y facturación (post-GA)

**Objetivo.** Autoservicio del tenant y modelo de negocio.

**Entregables.**
- Consola de bots, versiones, skills, claves (con su estado de salud) y políticas.
- Visor de transcripciones con detalle de ejecución.
- Analítica de volumen, resolución, coste por modelo, handoffs y feedback.
- Editor de suites de evals y simulaciones con usuarios sintéticos, como hace Voiceflow ([Voiceflow docs](https://www.voiceflow.com/docs)).
- Feedback del usuario final enlazado a traces.
- Facturación de la plataforma, separada del gasto en LLM, que el tenant paga directamente con su BYOK. Vercel también mide el gasto BYOK aparte ([Vercel BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)).

**Decisiones clave.** Roles por tenant con una matriz como la de Vercel: Owner y Member gestionan claves y Developer solo las ve. Las comparativas A/B por versión de bot muestran latencia, tokens, coste y puntuaciones ([Langfuse A/B](https://langfuse.com/docs/prompt-management/features/a-b-testing)).

**Hecha cuando.** Un tenant puede darse de alta, configurar un bot, conectar skills, publicar, observar el resultado y pagar sin intervención del equipo.

**Riesgos.** Que el panel crezca hasta convertirse en un constructor visual de flujos. Eso está fuera del enfoque API-first.

## 4. Decisiones abiertas que debe tomar el usuario

| # | Decisión | Por qué importa | Recomendación por defecto |
|---|---|---|---|
| 1 | ¿Entra RAG en el alcance (F8)? | Todas las plataformas de referencia lo ofrecen, pero añade embeddings con BYOK, reembedding y una nueva superficie de envenenamiento | Hacerlo en Beta, pero solo si dos o más design partners lo piden |
| 2 | ¿Quién paga los evals y el juez LLM bajo BYOK? | Los evals consumen tokens. Si se usan claves del tenant, rompe la frontera de "nunca claves de la plataforma" en una dirección y crea costes que el tenant no ve en la otra | Suites del tenant con su clave y aviso de coste. Suite de regresión de la plataforma con el LLM falso y una clave interna separada, solo en CI |
| 3 | ¿Quién aprueba las acciones sensibles: el usuario final (a través del cliente del tenant) o un operador del tenant? | Cambia el modelo de autorización del endpoint de aprobaciones | Las dos opciones, como política por skill. Token de aprobación firmado y ligado al `end_user` |
| 4 | ¿Cómo verifica la plataforma la identidad del usuario final? | Sin un claim verificado, una skill puede actuar en nombre del usuario equivocado (BOLA) | JWT firmado por el tenant, verificado con JWKS registrado por tenant |
| 5 | ¿Skills solo síncronas en el MVP o también asíncronas? | Las asíncronas exigen callbacks firmadas y reanudación del run | Solo síncronas en el MVP. Asíncronas en la F6 |
| 6 | ¿Firma solo HMAC (`v1`) o también Ed25519 (`v2a`)? | Ed25519 evita compartir el secreto y Standard Webhooks la recomienda para integraciones nuevas | `v1` en el MVP y `v2a` opcional en Beta |
| 7 | ¿Se admiten endpoints compatibles con OpenAI y base URL configurable para BYOK? | Es habitual con BYOK, pero convierte la URL del proveedor en otro vector SSRF | Sí, pero solo a través del cliente de salida protegido |
| 8 | ¿Aislamiento solo con RLS o un nivel dedicado (esquema o base de datos) para tenants grandes? | Las notas no aportan benchmarks. pgvector ya recomienda particionar en el caso de RAG | RLS para todos y particionado por tenant en las tablas calientes |
| 9 | ¿Contenido de las conversaciones en los traces: activado o desactivado por defecto? | GDPR frente a capacidad de depuración | Desactivado por defecto, con opción por tenant y `_ref` |
| 10 | ¿Residencia de datos (UE frente a EE. UU.)? | Afecta al despliegue, a KMS y a la lista de subencargados | Decidir antes de la F9 |
| 11 | ¿Construir la máquina de estados propia o adoptar LangGraph o el `WorkflowAgent` del AI SDK para la durabilidad? | Dependencia frente a esfuerzo. LangGraph vuelve a ejecutar el nodo al reanudar | Máquina propia sobre PostgreSQL y BullMQ, con el AI SDK solo como adaptador de proveedor |
| 12 | ¿Esquema de versionado de la API y nombre de la cabecera? | Es un contrato público que no se puede cambiar | Versiones por fecha con `Api-Version` (propuesta) |
| 13 | ¿Desk de handoff propio o integración con un desk externo? | Construir un inbox es un producto en sí mismo | Integrar con un desk externo, con Chatwoot como primer conector, y no construir inbox |

## 5. Afirmaciones no verificadas o con fuente débil

Estas afirmaciones aparecen en las notas con fuentes secundarias o marcadas como no verificadas. El informe las usa con esa salvedad:

- La fecha de publicación de AI SDK 7.0.0 (25 de junio de 2026). La fuente es secundaria.
- La vulnerabilidad de aprobaciones falsificadas en AI SDK 6.0.320. La fuente es secundaria.
- El ejemplo de que el 75% de éxito equivale a un 42% con pass^3. La fuente es secundaria, aunque se puede comprobar aritméticamente (0,75³ ≈ 0,42).
- Las descripciones de ASI06 a ASI10 del OWASP Agentic Top 10, que vienen de fuentes secundarias.
- El contenido de la "LLM Top 10 for 2026" de OWASP, que no se ha verificado y podría sustituir a la lista de 2025.
- La versión de `@modelcontextprotocol/sdk` que implementa la especificación MCP 2026-07-28, que no está confirmada.
- El formato oficial de firma de webhooks de Chatwoot. Las fuentes de terceros se contradicen.
- La recomendación de mantener las respuestas de los conectores de Copilot Studio por debajo de 30 s, que procede de la comunidad y no es oficial.
- Que Azure AI Bot Service no tenga fin de vida previsto. La fuente es una respuesta de la comunidad.
- La regex de nombres de función de OpenAI y su número máximo de tools. Solo está verificado el límite blando de unas 20 tools.
- Que `halfvec` encaje con las dimensiones de los proveedores de embeddings habituales.
- Los límites y timeouts de Voiceflow, Botpress, Lex (code hooks) y Rasa (action server), que no se pudieron obtener.
- Las pautas de multilingüismo (detección de idioma, embeddings multilingües), que son inferencias sin fuente.

## Conclusión

La auditoría no pide ampliar el producto. Pide **cambiar su forma**. El plan original trataba la confirmación, el streaming y el versionado como funciones. Las plataformas de referencia los tratan como **estados y contratos del núcleo**: un run que se pausa y se reanuda, un flujo de eventos que sobrevive a desconexiones y una versión inmutable a la que apunta un alias. Esas tres piezas son baratas en la Fase 1 y muy caras después de publicar `/v1`.

La segunda conclusión es que BYOK no solo afecta a dónde se guardan las claves. **Afecta a cómo se mide todo.** Los guardrails en paralelo, los reintentos, los evals y los endpoints públicos gastan el dinero del tenant. Por eso el coste por turno, las cuotas por tenant y la decisión de quién paga los evals tienen que diseñarse desde el MVP, no tratarse como un detalle de facturación.

## Fuentes

**Plataformas conversacionales**
- Dialogflow CX webhooks: https://docs.cloud.google.com/dialogflow/cx/docs/concept/webhook
- Dialogflow CX versions: https://docs.cloud.google.com/dialogflow/cx/docs/concept/version
- Dialogflow playbook tools: https://docs.cloud.google.com/dialogflow/vertex/docs/concept/tools
- Dialogflow release notes: https://docs.cloud.google.com/dialogflow/docs/release-notes
- Amazon Lex V2 Lambda: https://docs.aws.amazon.com/lexv2/latest/dg/lambda.html
- Amazon Lex V2 input format: https://docs.aws.amazon.com/lexv2/latest/dg/lambda-input-format.html
- Amazon Lex V2 response format: https://docs.aws.amazon.com/lexv2/latest/dg/lambda-response-format.html
- Amazon Lex V2 versions and aliases: https://docs.aws.amazon.com/lexv2/latest/dg/versions-aliases.html
- Rasa custom actions: https://rasa.com/docs/reference/primitives/custom-actions/
- Rasa action server: https://rasa.com/docs/reference/integrations/action-server/
- Rasa action server gRPC API: https://rasa.com/docs/reference/integrations/action-server/action-server-grpc-api/
- Rasa flow steps: https://rasa.com/docs/reference/primitives/flow-steps/
- Botpress docs index: https://www.botpress.com/docs/llms.txt
- Botpress hooks: https://botpress.com/docs/studio/concepts/hooks.md
- Botpress ADK: https://botpress.com/docs/adk-v2/
- Botpress ADK integration actions: https://raw.githubusercontent.com/botpress/skills/master/skills/adk/references/integration-actions.md
- Botpress API authentication: https://botpress.com/docs/api-reference/authentication.md
- Copilot Studio quotas: https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-quotas
- Copilot Studio tools: https://learn.microsoft.com/en-us/microsoft-copilot-studio/add-tools-custom-agent
- Copilot Studio MCP: https://learn.microsoft.com/en-us/microsoft-copilot-studio/agent-extend-action-mcp
- Copilot Studio MCP troubleshooting: https://learn.microsoft.com/microsoft-copilot-studio/mcp-troubleshooting
- Bot Framework support: https://learn.microsoft.com/en-us/bot-framework/resources-support
- Agents SDK migration guidance: https://learn.microsoft.com/en-us/microsoft-365/agents-sdk/bf-migration-guidance
- Voiceflow docs: https://www.voiceflow.com/docs
- Voiceflow chat runtime: https://www.voiceflow.com/docs/api-reference/agent-runtime/chat
- Voiceflow environments: https://www.voiceflow.com/docs/documentation/deploy/environments/overview
- Voiceflow traffic split: https://www.voiceflow.com/docs/documentation/deploy/environments/traffic-split
- Voiceflow handoff: https://www.voiceflow.com/docs/documentation/handoff/overview
- Chatwoot agent bots: https://www.chatwoot.com/hc/user-guide/articles/1677497472-how-to-use-agent-bots
- Chatwoot toggle status API: https://developers.chatwoot.com/api-reference/conversations/toggle-status
- Typebot authentication: https://docs.typebot.com/api-reference/authentication
- Typebot startChat: https://docs.typebot.com/api-reference/chat/start-chat

**Frameworks y protocolos de agentes**
- Vercel AI SDK tools: https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling
- Vercel AI SDK tool approvals: https://ai-sdk.dev/docs/agents/tool-approvals
- Vercel AI SDK resume streams: https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams
- OpenAI function calling: https://developers.openai.com/api/docs/guides/function-calling
- OpenAI Agents JS HITL: https://openai.github.io/openai-agents-js/guides/human-in-the-loop/
- OpenAI Agents JS sessions: https://openai.github.io/openai-agents-js/guides/sessions/
- OpenAI Agents JS guardrails: https://openai.github.io/openai-agents-js/guides/guardrails/
- LangGraph interrupts: https://docs.langchain.com/oss/javascript/langgraph/interrupts
- LangGraph persistence: https://docs.langchain.com/oss/javascript/langgraph/persistence
- Claude: define tools: https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools
- Claude: handle tool calls: https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls
- MCP tools (2025-11-25): https://modelcontextprotocol.io/specification/2025-11-25/server/tools
- MCP authorization: https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization
- MCP security best practices: https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices
- MCP changelog 2025-11-25: https://modelcontextprotocol.io/specification/2025-11-25/changelog
- MCP blog 2026-07-28: https://blog.modelcontextprotocol.io/posts/2026-07-28/
- Claude blog MCP 2026-07-28: https://claude.com/blog/bringing-mcp-2026-07-28-to-claude
- Cloudflare changelog AI SDK v6: https://developers.cloudflare.com/changelog/post/2025-12-22-agents-sdk-ai-sdk-v6/
- issoh.co.jp (secundaria): https://www.issoh.co.jp/tech/details/10402/

**Calidad, seguridad y conocimiento**
- Anthropic, Demystifying evals for AI agents: https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
- Resumen secundario de evals: https://idlirshkurti.github.io/tutorials/agent_evals.html
- Promptfoo red team: https://www.promptfoo.dev/docs/red-team/
- Promptfoo OWASP Agentic: https://www.promptfoo.dev/docs/red-team/owasp-agentic-ai/
- DeepEval OWASP Agentic: https://deepeval.com/docs/frameworks-owasp-top-10-for-agentic-applications
- OpenAI adquiere Promptfoo: https://openai.com/blog/openai-to-acquire-promptfoo
- TechCrunch sobre Promptfoo: https://techcrunch.com/2026/03/09/openai-acquires-promptfoo-to-secure-its-ai-agents/embed/
- Langfuse acquisition: https://langfuse.com/blog/announcing-acquisition
- InfoWorld sobre Langfuse: https://www.infoworld.com/article/4118621/clickhouse-buys-langfuse-as-data-platforms-race-to-own-the-ai-feedback-loop.html
- Langfuse A/B testing: https://langfuse.com/docs/prompt-management/features/a-b-testing
- OpenTelemetry GenAI (stub): https://opentelemetry.io/docs/specs/semconv/gen-ai/
- OTel semantic-conventions-genai: https://github.com/open-telemetry/semantic-conventions-genai
- OTel agent spans: https://raw.githubusercontent.com/open-telemetry/semantic-conventions-genai/main/docs/gen-ai/gen-ai-agent-spans.md
- Dash0 sobre OTel GenAI: https://www.dash0.com/knowledge/opentelemetry-genai-semantic-conventions-explained
- DEV Community sobre OTel GenAI: https://dev.to/azena-ai/opentelemetrys-genai-semantic-conventions-are-not-stable-yet-heres-what-actually-shipped-in-2026-3mke
- OWASP LLM Top 10: https://genai.owasp.org/llm-top-10/
- OWASP Agentic Top 10 (recurso): https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications/
- OWASP Agentic Top 10 (anuncio): https://genai.owasp.org/2025-12-09/owasp-top-10-for-agentic-applications-the-benchmark-for-agentic-security-in-the-age-of-autonomous-ai/
- OWASP Agentic 2026 index: https://genai.owasp.org/agentic-applications-2026/
- OWASP ASI05: https://genai.owasp.org/agentic-applications-2026/asi05-unexpected-code-execution-rce/
- Palo Alto Networks sobre OWASP Agentic: https://paloaltonetworks.com/blog/cloud-security/owasp-agentic-ai-security/
- Speakeasy sobre OWASP Agentic: https://www.speakeasy.com/blog/owasp-agentic-top-10-explained
- arXiv 2506.08837: https://arxiv.org/html/2506.08837v1
- arXiv 2509.08646: https://arxiv.org/pdf/2509.08646
- arXiv 2511.15203: https://arxiv.org/pdf/2511.15203
- Simon Willison sobre patrones contra prompt injection: https://simonwillison.net/2025/Jun/13/prompt-injection-design-patterns/
- pgvector: https://github.com/pgvector/pgvector

**Operación SaaS**
- Cloudflare AI Gateway BYOK: https://developers.cloudflare.com/ai-gateway/configuration/bring-your-own-keys/
- Vercel AI Gateway BYOK: https://vercel.com/docs/ai-gateway/authentication-and-byok/byok
- Langfuse self-hosting configuration: https://langfuse.com/self-hosting/configuration
- AWS KMS cryptography essentials: https://docs.aws.amazon.com/kms/latest/developerguide/kms-cryptography.html
- Standard Webhooks spec: https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
- Stripe webhooks: https://docs.stripe.com/webhooks
- Stripe idempotent requests: https://docs.stripe.com/api/idempotent_requests
- Stripe versioning: https://docs.stripe.com/api/versioning
- GitHub validating webhook deliveries: https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
- OWASP SSRF Prevention Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html
- PostgreSQL row security: https://www.postgresql.org/docs/current/ddl-rowsecurity.html
- IETF RateLimit headers draft: https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/
- RFC 9457: https://www.rfc-editor.org/rfc/rfc9457.html
- GDPR Art. 17: https://gdpr-info.eu/art-17-gdpr/
- GDPR Art. 28: https://gdpr-info.eu/art-28-gdpr/
