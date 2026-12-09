(function () {
  var W = 180, H = 64;
  var NODES = {
    user:     { x: 20,  y: 50,  name: "Usuario final", sub: "cliente de la empresa", phases: ["F10"],
      desc: "La persona que conversa. En el MVP no habla con tu plataforma directamente: lo hace a través de la app de la empresa.",
      defs: ["Su identidad llega como JWT firmado por la empresa (recomendado)"] },
    channels: { x: 250, y: 50,  name: "Canales", sub: "widget · Telegram · WhatsApp", future: true, phases: ["F10"],
      desc: "Después de GA. Un ChannelAdapter traduce cada canal a mensajes del núcleo y adapta las partes de la respuesta (texto, tarjetas, botones) a lo que permite cada canal.",
      defs: ["El widget público hereda los límites anti-abuso de la F9"] },
    app:      { x: 20,  y: 265, name: "App de la empresa", sub: "tu cliente (tenant)", phases: ["F2", "F5"],
      desc: "Llama a la API con su key de plataforma, firma la identidad del usuario final, escucha el stream y los eventos, y aprueba las acciones sensibles.",
      defs: ["API key de plataforma con scopes", "Identidad del usuario verificada con el JWKS de la empresa"] },
    skills:   { x: 20,  y: 440, name: "Endpoints de skills", sub: "lógica de la empresa · HTTP", phases: ["F3"],
      desc: "Donde vive la lógica real: consultar un pedido, agendar una cita… La empresa registra cada skill con nombre, descripción y JSON Schema, y verifica la firma de cada llamada.",
      defs: ["Responde data, state_updates y messages", "Verifica webhook-signature con el SDK"] },
    mcp:      { x: 20,  y: 535, name: "Servidor MCP", sub: "alternativa a HTTP", phases: ["F7"],
      desc: "Si la empresa ya expone sus herramientas por MCP, se conectan sin código. OAuth 2.1 y lista de tools fijada por hash: si cambia, se vuelve a aprobar.",
      defs: ["Solo Streamable HTTP", "Sin token passthrough"] },
    api:      { x: 250, y: 155, name: "API pública /v1", sub: "Fastify · REST", phases: ["F5", "F9"],
      desc: "La puerta de entrada. Autentica, valida con Zod, aplica límites y crea runs. Nunca ejecuta el LLM dentro de la petición HTTP.",
      defs: ["Idempotency-Key hasta 255 caracteres, guardada 24 h", "Errores RFC 9457 con fault: tenant | platform", "Versión por fecha, cabecera Api-Version (propuesta)"] },
    sse:      { x: 250, y: 265, name: "Stream de eventos", sub: "SSE reanudable", phases: ["F1", "F5"],
      desc: "La app recibe en vivo los tokens y los eventos del run. Cada evento lleva id: si la conexión se corta, se reanuda con Last-Event-ID sin perder nada. Desconectarse no cancela el run.",
      defs: ["GET /v1/runs/{id}/events", "POST /v1/runs/{id}/cancel", "Evento final: done"] },
    outwh:    { x: 250, y: 375, name: "Webhooks salientes", sub: "eventos firmados", phases: ["F5"],
      desc: "Avisan a la empresa de lo que pasa aunque no esté escuchando el stream: run.completed, conversation.handoff_requested, skill.failed.",
      defs: ["Standard Webhooks, payload menor a 20 KB", "Reintentos durante 24 h con jitter", "Un 410 desactiva el endpoint"] },
    executor: { x: 250, y: 485, name: "Ejecutor de skills", sub: "salida segura anti-SSRF", phases: ["F3", "F7"],
      desc: "Llama a las skills de la empresa. Resuelve la IP, bloquea redes internas y redirecciones, firma la petición y convierte cualquier fallo en un tool.error que el LLM puede usar.",
      defs: ["Timeout 5 s por intento (máximo 30 s)", "1 reintento, solo en timeout, conexión caída o 5xx", "Respuesta de hasta 64 KiB", "Firma válida durante 5 min"] },
    queue:    { x: 500, y: 155, name: "Cola de runs", sub: "BullMQ", phases: ["F1"],
      desc: "Separa la petición HTTP de la ejecución. Si un worker muere a mitad de un run, otro lo retoma sin duplicar efectos.",
      defs: ["Concurrencia limitada por empresa (F9)"] },
    worker:   { x: 500, y: 285, name: "Motor de runs", sub: "worker · máquina de estados", phases: ["F1", "F6"],
      desc: "El corazón. Ejecuta el bucle LLM → skill → LLM como una máquina de estados durable, con límites de pasos, tiempo y tokens. Carga la versión fijada del bot.",
      defs: ["maxSteps 10 (propuesta)", "Timeout del run 120 s (propuesta)", "Los errores de tool vuelven al LLM como datos"] },
    policy:   { x: 500, y: 415, name: "Políticas y guardrails", sub: "global + empresa", phases: ["F3", "F4"],
      desc: "Reglas generales que la empresa puede restringir pero nunca relajar. Guardrails de entrada, de salida y por tool, aprobación humana y defensa ante prompt injection.",
      defs: ["Salidas de skills = datos, nunca instrucciones", "Aprobaciones de un solo uso, ligadas al input", "Test: global + empresa nunca es más permisivo"] },
    llm:      { x: 790, y: 50,  name: "LLM de la empresa", sub: "Anthropic · OpenAI · …", phases: ["F2"],
      desc: "El modelo lo paga la empresa con su propia key. El núcleo solo conoce el puerto LlmProvider; el AI SDK queda como adaptador intercambiable.",
      defs: ["Matriz de capacidades por modelo", "Nunca se usan keys de la plataforma como respaldo"] },
    vault:    { x: 790, y: 155, name: "Bóveda de keys", sub: "BYOK · KMS", phases: ["F2", "F7"],
      desc: "Guarda cifradas las keys de LLM de cada empresa (AES-256-GCM con una clave de datos envuelta por KMS). Solo el worker las descifra.",
      defs: ["AAD = tenant_id + credential_id", "Se prueban en vivo al guardarlas", "Solo se muestran los últimos 4 caracteres"] },
    pg:       { x: 790, y: 260, name: "PostgreSQL", sub: "RLS por empresa", phases: ["F1", "F2", "F6", "F8"],
      desc: "Conversaciones, runs, items, versiones de bots, skills y uso. Cada fila lleva tenant_id con RLS forzado. En la F8 también guarda los vectores (pgvector).",
      defs: ["ENABLE + FORCE ROW LEVEL SECURITY", "La app se conecta sin BYPASSRLS", "Claves únicas (tenant_id, …)"] },
    redis:    { x: 790, y: 365, name: "Redis", sub: "eventos · límites", phases: ["F1", "F9"],
      desc: "Bus de eventos con IDs secuenciales por run (alimenta el stream), base de la cola y contador de límites de uso.",
      defs: [] },
    obs:      { x: 790, y: 470, name: "Observabilidad y evals", sub: "OTel · coste · pass^k", phases: ["F1", "F4", "F11"],
      desc: "Cada run deja un trace (invoke_agent, chat, execute_tool) con uso y coste por turno. Los evals bloquean en CI cualquier regresión.",
      defs: ["Coste con tabla de precios versionada", "Contenido en traces: opcional por empresa", "Puerta de calidad: pass^k con k = 3"] }
  };
  var EDGES = [
    ["user","app"],["user","channels",1],["channels","api",1],["app","api"],["api","queue"],["queue","worker"],
    ["worker","policy"],["worker","vault"],["worker","llm"],["worker","pg"],["worker","redis"],["worker","sse"],
    ["sse","app"],["policy","executor"],["executor","skills"],["executor","mcp"],["worker","obs"],["worker","outwh"],["outwh","app"]
  ];
  var BANDS = [[10,"Empresa y usuarios"],[240,"Borde de la plataforma"],[490,"Núcleo"],[780,"Proveedores y datos"]];
  var STATES = [["queued",""],["in_progress",""],["requires_action","warn"],["completed","ok"]];
  var STEPS = [
    { t: "El usuario escribe", d: "El usuario final escribe en la app de la empresa: su web, su app móvil o su sistema interno.", n: ["user","app"], e: [["user","app"]] },
    { t: "La app llama a tu API", d: "POST /v1/conversations/{id}/messages con la key de plataforma, el JWT del usuario final y una Idempotency-Key para que un reintento no duplique nada.", n: ["app","api"], e: [["app","api"]] },
    { t: "Se crea el run y se encola", d: "La API valida, crea el run en estado queued, lo pone en la cola y responde al instante con su id. El LLM no corre dentro de la petición HTTP.", n: ["api","queue"], e: [["api","queue"]], s: "queued" },
    { t: "La app abre el stream", d: "La app se suscribe a GET /v1/runs/{id}/events. Si la conexión se cae, se reconecta con Last-Event-ID y no pierde eventos.", n: ["app","sse"], e: [["sse","app"]], s: "queued" },
    { t: "El worker toma el run", d: "Carga la versión fijada del bot: prompt, modelo, skills con su versión y política. Las conversaciones abiertas siguen en su versión aunque publiques otra.", n: ["queue","worker","pg"], e: [["queue","worker"],["worker","pg"]], s: "in_progress" },
    { t: "Guardrails de entrada", d: "Primero las reglas globales y luego las de la empresa, que solo pueden restringir. Se revisa el mensaje en busca de prompt injection.", n: ["worker","policy"], e: [["worker","policy"]], s: "in_progress" },
    { t: "Se descifra la key de la empresa", d: "Solo dentro del worker y solo para esta llamada. Nunca aparece en logs, prompts ni respuestas.", n: ["worker","vault"], e: [["worker","vault"]], s: "in_progress" },
    { t: "Llamada al LLM de la empresa", d: "Los tokens salen como eventos message.delta: el worker los publica en Redis y el stream los entrega a la app en vivo.", n: ["worker","llm","redis","sse","app"], e: [["worker","llm"],["worker","redis"],["worker","sse"],["sse","app"]], s: "in_progress" },
    { t: "El LLM pide una skill", d: "Se aplica el guardrail de esa tool. Si la skill exige confirmación (por ejemplo, un pago), el run se pausa en requires_action y la app recibe el evento para pedir la aprobación.", n: ["worker","policy","sse","app"], e: [["worker","policy"],["worker","sse"],["sse","app"]], s: "requires_action" },
    { t: "Se ejecuta la skill", d: "Con una aprobación válida, que se usa una sola vez, el ejecutor llama al endpoint de la empresa: IP validada, firma Standard Webhooks, timeout de 5 s y un reintento si hay un fallo transitorio.", n: ["policy","executor","skills"], e: [["policy","executor"],["executor","skills"]], s: "in_progress" },
    { t: "El resultado vuelve como dato", d: "La respuesta de la skill entra como tool_result, nunca como instrucción. El LLM redacta la respuesta final y pasa el guardrail de salida.", n: ["executor","policy","worker","llm"], e: [["policy","executor"],["worker","policy"],["worker","llm"]], s: "in_progress" },
    { t: "Se guarda y se mide", d: "Se guardan los items, el uso y el coste del turno, y se cierra el trace en OpenTelemetry.", n: ["worker","pg","obs"], e: [["worker","pg"],["worker","obs"]], s: "in_progress" },
    { t: "Fin del run", d: "El stream entrega run.completed y done. Además sale un webhook firmado a la empresa, por si no estaba escuchando.", n: ["worker","sse","outwh","app"], e: [["worker","sse"],["sse","app"],["worker","outwh"],["outwh","app"]], s: "completed" }
  ];
  var MILESTONES = [
    { id: "mvp", name: "MVP", range: "F0–F5", color: "var(--mvp)", note: "API v1 privada para design partners" },
    { id: "beta", name: "Beta", range: "F6–F8", color: "var(--beta)", note: "Pública controlada" },
    { id: "ga", name: "GA", range: "F9", color: "var(--ga)", note: "Producción" },
    { id: "post", name: "Post-GA", range: "F10–F11", color: "var(--post)", note: "Canales y negocio" }
  ];
  var PHASES = [
    { id: "F0", ms: "mvp", name: "Fundamentos y decisiones de arquitectura", obj: "Dejar el monorepo, la calidad y las decisiones irreversibles documentadas antes de escribir dominio.",
      del: ["Monorepo pnpm con TypeScript estricto: domain, application, ports, adapters-*, apps/api y apps/worker", "CI con lint, typecheck, Vitest y control de dependencias", "Docker Compose con PostgreSQL, Redis y un collector OTel", "Glosario: tenant, bot, bot version, alias, conversation, run, step, item, skill, approval, end user, credential", "ADRs: tenancy con RLS, run desacoplado con BullMQ, registro de items propio, versión de MCP, versionado de API, sin respaldo con keys de la plataforma", "Modelo de amenazas mapeado a OWASP LLM Top 10 2025 y OWASP Agentic Top 10 2026"],
      key: ["El AI SDK va detrás del puerto LlmProvider, nunca en domain ni application", "@openai/agents (0.23.2) es pre-1.0: no va en el núcleo", "Versiones en npm al 9 dic 2026: ai 7.1.4, @modelcontextprotocol/sdk 1.32.2, @anthropic-ai/sdk 1.19.0, openai 7.71.0"],
      done: ["Un PR vacío pasa la CI completa", "docker compose up levanta todo el entorno", "ADRs aprobados", "Cada riesgo OWASP asignado a una fase"],
      risk: ["Sobrediseñar antes de tener código", "ADRs abiertas que se deciden por omisión"], nodes: ["obs"] },
    { id: "F1", ms: "mvp", name: "Núcleo de runs con LLM falso", obj: "El bucle agéntico como máquina de estados durable, con eventos tipados y medible desde el día uno, sin proveedor real.",
      del: ["Entidades Conversation, Run, Step e Item (mensajes, llamadas a tool, resultados, razonamiento opaco)", "HandleMessage crea el run y lo encola; el worker ejecuta el bucle", "FakeLlmProvider determinista con guiones de tools, errores y respuestas largas", "Eventos canónicos: run.created, message.delta, tool_call.ready, tool.result, run.requires_action, usage, run.completed…", "Bus de eventos en Redis con IDs secuenciales por run", "Spans OTel invoke_agent, chat y execute_tool", "Arnés de evals con el LLM falso en CI"],
      key: ["Límites configurables con techo global: maxSteps 10 y timeout de 120 s (propuesta)", "Los errores de tool son resultados para el LLM, con tope de reintentos", "Desconectarse no cancela el run: cancelar es una transición explícita", "La respuesta es una lista de partes tipadas (texto, tarjeta, opciones)"],
      done: ["Un run con 3 tools simuladas completa su ciclo de estados", "Matar el worker a mitad del run no duplica efectos", "Los eventos se reproducen en orden por ID", "Cada run genera un trace completo"],
      risk: ["Diseñar el registro de items a imagen de un solo proveedor: contrastarlo con OpenAI y Anthropic"], nodes: ["queue","worker","redis","pg","sse","obs"] },
    { id: "F2", ms: "mvp", name: "Empresas, aislamiento y BYOK", obj: "Multiempresa segura por defecto y llamadas reales al LLM con la key de cada empresa, con el coste medido.",
      del: ["Tenants y API keys de plataforma con hash y scopes", "RLS en todas las tablas con tenant_id", "Keys de LLM con envelope encryption", "Adaptadores Anthropic y OpenAI detrás de LlmProvider", "Matriz de capacidades por modelo", "Tabla de precios versionada y uso por turno", "Errores tipados: fallo de la empresa vs. fallo de la plataforma"],
      key: ["RLS con ENABLE + FORCE, rol de app sin BYPASSRLS, SET LOCAL app.tenant_id por transacción", "AES-256-GCM con clave de datos envuelta por KMS y AAD = tenant_id + credential_id", "Probar la key en vivo al guardarla; si falla, se conserva la anterior", "Mostrar solo los últimos 4 caracteres y el estado (active, invalid, expired, rate_limited)", "Nunca usar keys de la plataforma como respaldo", "El run guarda bot_version_id desde ya"],
      done: ["La empresa A no puede leer ni deducir datos de la B", "Rotar una key no corta los runs en curso", "Una key inválida da un error tipado de la empresa", "Cada turno guarda uso y coste", "Buscar patrones de key en los logs no encuentra nada"],
      risk: ["Una migración que cree tablas sin RLS (test de CI que recorre el catálogo)", "Rendimiento de KMS", "Tablas de precios desactualizadas"], nodes: ["api","vault","llm","pg","app"] },
    { id: "F3", ms: "mvp", name: "Skills HTTP con aprobaciones", obj: "Que una empresa registre skills que el bot ejecute de forma segura, tipada y auditable, con aprobación humana cuando haga falta.",
      del: ["Registro de skills con versiones, JSON Schema y política de aprobación", "Ejecutor de webhooks firmado", "Cliente de salida protegido contra SSRF", "Saneamiento de nombres y normalizador de esquemas por proveedor", "Flujo de aprobación con estado requires_action", "Propagación de la identidad del usuario final", "Modo mock de skills para evals y sandbox"],
      key: ["Nombre expuesto skillSlug__toolName, validado con ^[a-zA-Z0-9_-]{1,128}$", "Esquema estricto: additionalProperties false y todos los campos en required", "Timeout 5 s (hasta 30 s), 1 reintento solo en timeout, conexión o 5xx, respuesta hasta 64 KiB", "Standard Webhooks: HMAC-SHA256, tolerancia de 5 min, rotación de secretos de 7 días", "Solo https, conexión a la IP validada, sin redirecciones", "Aprobaciones de un solo uso, ligadas a call_id y hash del input; la política se reevalúa al reanudar", "Aviso cuando un bot pasa de unas 20 tools por turno"],
      done: ["169.254.169.254, IPs privadas y DNS rebinding quedan bloqueados", "Una firma de más de 5 minutos se rechaza", "requires_confirmation pausa el run y solo una aprobación válida, usada una vez, lo reanuda", "Un timeout produce tool.error y el run continúa"],
      risk: ["Latencia acumulada por reintentos", "Empresas que piden timeouts largos (se resuelve con skills asíncronas en F6)", "Confiar en el esquema sin validar la salida"], nodes: ["executor","skills","policy","app"] },
    { id: "F4", ms: "mvp", name: "Políticas, guardrails y evals", obj: "Reglas globales que no se pueden relajar, todo contenido externo tratado como no confiable y regresiones bloqueadas en CI.",
      del: ["Motor de políticas en dos capas: global y de empresa (solo restringe)", "Guardrails de entrada, de salida y por tool", "Hooks de ciclo de vida", "Defensa ante prompt injection y redacción de PII", "Señal de handoff", "Suites de evals de capacidad y de regresión", "Red-team en CI"],
      key: ["Los guardrails por tool son imprescindibles", "Modo bloqueante o en paralelo por empresa (en paralelo puede gastar tokens del BYOK)", "Salidas de skills y RAG van en tool_result y no pueden ampliar las tools", "Hooks: beforeIncoming, beforeLlm, beforeToolCall, afterToolCall, beforeOutgoing, afterTurnEnd", "20–50 casos reales por empresa piloto; pass^k con k = 3 como puerta", "Red-team con Promptfoo: injection, BOLA, BFLA, fuga de PII, agencia excesiva"],
      done: ["La CI bloquea un PR que baja pass^k o falla el red-team", "Una instrucción escondida en una skill no invoca otra skill", "Una política que relaja una regla global se rechaza al guardarla"],
      risk: ["Quién paga los evals con BYOK (decisión 2)", "Falsos positivos de los guardrails", "Promptfoo ahora pertenece a OpenAI"], nodes: ["policy","obs","worker"] },
    { id: "F5", ms: "mvp", name: "API pública v1 y experiencia del desarrollador", obj: "Un contrato estable, documentado y seguro ante reintentos, que los design partners puedan integrar solos. Cierra el MVP.",
      del: ["REST /v1: conversaciones, mensajes, runs, aprobaciones, skills, credenciales y bots", "OpenAPI generado desde Zod", "SSE reanudable y endpoint de cancelación", "Webhooks salientes de eventos", "SDK TypeScript con verificación de firmas", "Modo test y modo live", "Documentación y quickstart"],
      key: ["Errores RFC 9457 con fault: tenant | platform, sin stack traces", "Idempotency-Key hasta 255 caracteres, resultado guardado 24 h", "SSE con id por evento, Last-Event-ID y evento final done", "Versionado por fecha con cabecera Api-Version (propuesta)", "Webhooks salientes: payload menor a 20 KB, reintentos hasta 24 h, 410 desactiva", "Keys y secretos de firma distintos en test y live"],
      done: ["Un design partner integra un bot con 2 skills solo con la documentación y el SDK", "Repetir un POST con la misma Idempotency-Key no llama dos veces al LLM", "Cortar y reanudar el SSE no pierde eventos", "El OpenAPI coincide con el runtime (test de contrato)"],
      risk: ["Congelar pronto un contrato mal diseñado: v1 como preview durante la Beta"], nodes: ["api","sse","outwh","app"] },
    { id: "F6", ms: "beta", name: "Versiones del bot, memoria y handoff", obj: "Publicar con seguridad, recordar con reglas claras y ceder la conversación a un humano.",
      del: ["Draft → versiones inmutables → alias, con reparto de tráfico y rollback", "Ámbitos de memoria", "Handoff con API y eventos", "Skills asíncronas (202 + callback firmado)", "Timeout de inactividad de sesión"],
      key: ["La versión es un snapshot de prompt, modelo, skills fijadas, política e índice de conocimiento", "Las conversaciones abiertas siguen en su versión; rollback = mover el alias", "Memoria: request, conversation, user, bot, config/secret y skill-local", "La memoria entre sesiones solo se escribe con acciones explícitas (riesgo ASI06)", "Handoff: bot, human, resolved, snoozed; el bot calla cuando la tiene un humano", "POST /v1/conversations/{id}/return-to-bot y contexto transferido acotado"],
      done: ["Publicar la v2 no cambia las conversaciones abiertas en la v1", "Un rollback tarda menos de un minuto", "En estado human los mensajes no llegan al LLM"],
      risk: ["Que el snapshot olvide algún componente", "Memoria entre sesiones vs. protección de datos"], nodes: ["worker","pg","app","outwh"] },
    { id: "F7", ms: "beta", name: "MCP como fuente de skills", obj: "Conectar servidores MCP remotos como skills con la misma seguridad que los webhooks.",
      del: ["Cliente MCP multiempresa sobre @modelcontextprotocol/sdk", "Conexión con OAuth 2.1", "Bóveda de tokens por empresa y servidor", "Documento CIMD alojado", "Lista de tools fijada y reaprobación al cambiar"],
      key: ["Objetivo MCP 2026-07-28: sin estado, sin initialize ni Mcp-Session-Id", "Compatibilidad con 2025-11-25 durante 12 meses", "PKCE S256, parámetro resource, validación de iss, sin token passthrough", "El descubrimiento OAuth pasa por el mismo cliente anti-SSRF", "readOnlyHint y otras anotaciones nunca deciden la aprobación"],
      done: ["Un servidor MCP con OAuth se conecta, lista y ejecuta con aprobación", "Un cambio de tools no expone nada sin reaprobación", "Un resource_metadata hacia una IP interna queda bloqueado"],
      risk: ["Madurez del SDK frente a la especificación 2026-07-28", "Fricción del flujo OAuth para las empresas"], warn: "Antes de empezar: verificar qué versión del SDK de TypeScript implementa MCP 2026-07-28.", nodes: ["mcp","executor","vault"] },
    { id: "F8", ms: "beta", name: "Base de conocimiento (opcional)", obj: "Respuestas basadas en los documentos de cada empresa, con citas y aislamiento fuerte.",
      del: ["Ingesta con procedencia y chunking", "Embeddings con la key de la empresa", "pgvector con búsqueda híbrida", "Citas en la respuesta", "Borrado y reindexado por documento", "Recuperación expuesta como skill interna"],
      key: ["pgvector 1.0.0 sobre Postgres 15+ con índices HNSW", "tenant_id con RLS y partición por empresa para las grandes", "Filtrar dentro de la consulta vectorial, nunca después", "Guardar embedding_model y dimensión; plan de reembedding al cambiar de proveedor", "La ingesta es superficie de envenenamiento: escanear y registrar procedencia"],
      done: ["Las respuestas citan sus fuentes", "Ninguna fuga entre empresas", "Borrar un documento lo saca del índice", "Suite de evals de fidelidad"],
      risk: ["Falta investigar chunking, rerankers y métricas de fidelidad"], warn: "Fase opcional: depende de la decisión 1.", nodes: ["pg","llm","policy"] },
    { id: "F9", ms: "ga", name: "Endurecimiento de producción", obj: "Operar con SLOs, cumplimiento normativo y defensa ante abuso.",
      del: ["Límites y cuotas por empresa, por bot y por endpoint público", "Retención configurable; borrado y exportación por usuario final", "Audit log inmutable", "DPA y lista de subencargados", "Pruebas de carga y de caos", "Pentest externo", "Runbooks, backups, DR y despliegue con rollback"],
      key: ["Cabeceras RateLimit-Policy y RateLimit (borrador IETF, aún no RFC) más Retry-After", "Endpoints públicos con límites por bot e IP: el abuso gasta el dinero de la empresa", "Concurrencia por empresa en BullMQ para evitar vecinos ruidosos", "GDPR Art. 17 y 28; el DPA aclara que el LLM opera con el contrato de la empresa", "Contenido en traces opcional por empresa (patrón _ref)"],
      done: ["La prueba de carga cumple el SLO con una empresa ruidosa activa", "El pentest no deja hallazgos críticos", "Borrar un usuario final limpia mensajes, memoria, traces y RAG", "El ensayo de DR cumple RPO y RTO"],
      risk: ["Que las cabeceras RateLimit cambien antes de ser RFC", "Retención dispersa en muchos almacenes"], nodes: ["api","redis","obs","pg","vault"] },
    { id: "F10", ms: "post", name: "Canales", obj: "Llevar los bots al widget web, Telegram y WhatsApp sin tocar el núcleo.",
      del: ["Puerto ChannelAdapter", "Widget web con streaming reanudable", "Adaptadores de Telegram y WhatsApp", "Handoff con un desk externo (por ejemplo, Chatwoot)"],
      key: ["Adaptar las partes tipadas a cada canal (texto, tarjetas de hasta 3 botones…)", "El widget hereda los límites anti-abuso de la F9", "No inspirarse en Bot Framework: está archivado"],
      done: ["La misma versión del bot responde bien en los tres canales", "El handoff funciona de extremo a extremo con un desk"],
      risk: ["Plantillas y ventana de 24 h de WhatsApp: sin investigar aún"], nodes: ["channels","user"] },
    { id: "F11", ms: "post", name: "Panel, analítica y facturación", obj: "Autoservicio para las empresas y modelo de negocio.",
      del: ["Consola de bots, versiones, skills, keys y políticas", "Visor de conversaciones con detalle de ejecución", "Analítica de volumen, resolución, coste, handoffs y feedback", "Editor de evals y simulaciones", "Facturación de la plataforma, separada del gasto en LLM"],
      key: ["Roles por empresa: Owner y Member gestionan keys, Developer solo las ve", "Comparativas A/B por versión: latencia, tokens, coste y puntuaciones"],
      done: ["Una empresa se da de alta, configura, publica, observa y paga sin ayuda del equipo"],
      risk: ["Que el panel se convierta en un constructor visual de flujos, fuera del enfoque API-first"], nodes: ["obs","pg","api"] }
  ];
  var DECISIONS = [
    ["¿Entra la base de conocimiento (RAG) en el alcance?", "Todas las plataformas de referencia la ofrecen, pero suma embeddings con BYOK, reembedding y una nueva superficie de envenenamiento.", "Hacerla en Beta, solo si dos o más design partners la piden."],
    ["¿Quién paga los evals y el LLM juez con BYOK?", "Los evals consumen tokens. Usar la key de la empresa crea costos que no ve; usar una de la plataforma rompe la regla de no usar keys propias.", "Suites de la empresa con su key y aviso de costo. Regresión de la plataforma con el LLM falso y una key interna solo en CI."],
    ["¿Quién aprueba las acciones sensibles?", "Usuario final (desde la app de la empresa) u operador de la empresa: cambia la autorización del endpoint de aprobaciones.", "Las dos, como política por skill. Token de aprobación firmado y ligado al usuario final."],
    ["¿Cómo se verifica la identidad del usuario final?", "Sin un claim verificado, una skill puede actuar en nombre del usuario equivocado (BOLA).", "JWT firmado por la empresa y verificado con el JWKS que registra cada empresa."],
    ["¿Skills solo síncronas en el MVP?", "Las asíncronas exigen callbacks firmados y reanudar el run.", "Solo síncronas en el MVP; asíncronas en la F6."],
    ["¿Firma solo HMAC o también Ed25519?", "Ed25519 evita compartir el secreto y Standard Webhooks la recomienda para integraciones nuevas.", "HMAC (v1) en el MVP y Ed25519 (v2a) opcional en Beta."],
    ["¿Se aceptan endpoints compatibles con OpenAI con URL configurable?", "Es habitual con BYOK, pero la URL del proveedor se vuelve otro vector SSRF.", "Sí, pero siempre a través del cliente de salida protegido."],
    ["¿Solo RLS o aislamiento dedicado para empresas grandes?", "No hay benchmarks en la investigación; pgvector ya recomienda particionar para RAG.", "RLS para todos y partición por empresa en las tablas más cargadas."],
    ["¿Contenido de las conversaciones en los traces por defecto?", "Protección de datos frente a capacidad de depuración.", "Desactivado por defecto, opcional por empresa con el patrón _ref."],
    ["¿Dónde residen los datos (UE, EE. UU., otro)?", "Afecta al despliegue, al KMS y a la lista de subencargados.", "Decidirlo antes de la F9."],
    ["¿Máquina de estados propia o LangGraph / WorkflowAgent del AI SDK?", "Dependencia frente a esfuerzo. LangGraph vuelve a ejecutar el nodo al reanudar.", "Máquina propia sobre PostgreSQL y BullMQ; el AI SDK solo como adaptador de proveedor."],
    ["¿Esquema de versionado de la API y nombre de la cabecera?", "Es un contrato público que no se puede cambiar después.", "Versiones por fecha con la cabecera Api-Version (propuesta)."],
    ["¿Inbox de handoff propio o desk externo?", "Construir un inbox es un producto en sí mismo.", "Integrar un desk externo, con Chatwoot como primer conector."]
  ];

  // ---------- helpers ----------
  var SVGNS = "http://www.w3.org/2000/svg";
  function el(tag, attrs, parent, ns) {
    var e = ns ? document.createElementNS(SVGNS, tag) : document.createElement(tag);
    for (var k in attrs || {}) {
      if (k === "text") e.textContent = attrs[k];
      else if (k === "html") e.innerHTML = attrs[k];
      else e.setAttribute(k, attrs[k]);
    }
    if (parent) parent.appendChild(e);
    return e;
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function key(a, b) { return a + "|" + b; }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }

  // ---------- diagram ----------
  var svg = document.getElementById("diagram");
  BANDS.forEach(function (b) {
    el("rect", { x: b[0], y: 34, width: 200, height: 578, rx: 12, "class": "band" }, svg, 1);
    el("text", { x: b[0] + 12, y: 24, "class": "band-label", text: b[1] }, svg, 1);
  });
  var edgeEls = {};
  var gEdges = el("g", {}, svg, 1);
  EDGES.forEach(function (ed) {
    var a = NODES[ed[0]], b = NODES[ed[1]], d;
    if (a.x === b.x) {
      var top = a.y < b.y ? a : b, bot = a.y < b.y ? b : a;
      var x1 = top.x + W / 2, y1 = top.y + H, x2 = bot.x + W / 2, y2 = bot.y, my = (y1 + y2) / 2;
      d = "M" + x1 + " " + y1 + " C" + x1 + " " + my + "," + x2 + " " + my + "," + x2 + " " + y2;
      if (a !== top) d = "M" + x2 + " " + y2 + " C" + x2 + " " + my + "," + x1 + " " + my + "," + x1 + " " + y1;
    } else {
      var L = a.x < b.x ? a : b, R = a.x < b.x ? b : a;
      var lx = L.x + W, ly = L.y + H / 2, rx = R.x, ry = R.y + H / 2, mx = (lx + rx) / 2;
      d = a === L ? "M" + lx + " " + ly + " C" + mx + " " + ly + "," + mx + " " + ry + "," + rx + " " + ry
                  : "M" + rx + " " + ry + " C" + mx + " " + ry + "," + mx + " " + ly + "," + lx + " " + ly;
    }
    edgeEls[key(ed[0], ed[1])] = el("path", { d: d, "class": "edge" + (ed[2] ? " dashed" : "") }, gEdges, 1);
  });
  var nodeEls = {};
  Object.keys(NODES).forEach(function (id) {
    var n = NODES[id];
    var g = el("g", { "class": "node" + (n.future ? " future" : ""), tabindex: 0, role: "button", "aria-label": n.name + ": " + n.sub, transform: "translate(" + n.x + " " + n.y + ")" }, svg, 1);
    el("rect", { width: W, height: H, rx: 10 }, g, 1);
    el("text", { x: 14, y: 27, "class": "n-title", text: n.name }, g, 1);
    el("text", { x: 14, y: 47, "class": "n-sub", text: n.sub + (n.future ? " · futuro" : "") }, g, 1);
    g.addEventListener("click", function () { selectNode(id); });
    g.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectNode(id); } });
    nodeEls[id] = g;
  });
  function edgeFor(a, b) { return edgeEls[key(a, b)] || edgeEls[key(b, a)]; }
  function neighbors(id) {
    var out = [];
    EDGES.forEach(function (e) { if (e[0] === id) out.push(e[1]); else if (e[1] === id) out.push(e[0]); });
    return out;
  }
  function paint(onNodes, onEdges, selected) {
    var focus = onNodes && onNodes.length;
    Object.keys(nodeEls).forEach(function (id) {
      var c = nodeEls[id].classList;
      c.toggle("on", !!focus && onNodes.indexOf(id) >= 0 && id !== selected);
      c.toggle("sel", id === selected);
      c.toggle("dim", !!focus && onNodes.indexOf(id) < 0);
    });
    var onSet = {};
    (onEdges || []).forEach(function (p) { var e = edgeFor(p[0], p[1]); if (e) onSet[e.getAttribute("d")] = 1; });
    Object.keys(edgeEls).forEach(function (k) {
      var e = edgeEls[k], on = !!onSet[e.getAttribute("d")];
      e.classList.toggle("on", on);
      e.classList.toggle("dim", !!focus && !on);
    });
  }

  // ---------- panel ----------
  var panel = document.getElementById("panel");
  function phaseChips(list) {
    return list.map(function (p) { return '<button type="button" class="chip ph" data-phase="' + p + '">' + p + " · " + esc(phaseById(p).name) + "</button>"; }).join("");
  }
  function phaseById(id) { for (var i = 0; i < PHASES.length; i++) if (PHASES[i].id === id) return PHASES[i]; }
  function renderOverview() {
    panel.innerHTML =
      "<h2>Cómo leer el mapa</h2>" +
      "<p>Las cuatro franjas separan quién es dueño de cada pieza: la <b>empresa</b> pone su app, sus skills y su key; tu <b>plataforma</b> pone el borde (API, stream, webhooks, ejecutor) y el <b>núcleo</b> (cola, motor y políticas); los <b>proveedores y datos</b> son infraestructura.</p>" +
      "<h4>La idea clave</h4><p>El LLM nunca corre dentro de la petición HTTP. Cada mensaje crea un <b>run</b>: una máquina de estados que se puede pausar para pedir aprobación, reanudar, cancelar y medir.</p>" +
      "<h4>Empieza por aquí</h4><div class='chips'><button type='button' class='chip' data-node='worker'>Motor de runs</button><button type='button' class='chip' data-node='policy'>Políticas y guardrails</button><button type='button' class='chip' data-node='executor'>Ejecutor de skills</button><button type='button' class='chip' data-node='vault'>Bóveda de keys</button></div>";
  }
  var selected = null;
  function selectNode(id) {
    stepIdx = -1; renderWalk();
    selected = id;
    var n = NODES[id], nb = neighbors(id);
    paint([id].concat(nb), nb.map(function (x) { return [id, x]; }), id);
    panel.innerHTML =
      "<h2>" + esc(n.name) + "</h2><div class='sub'>" + esc(n.sub) + (n.future ? " · después de GA" : "") + "</div>" +
      "<p>" + esc(n.desc) + "</p>" +
      (n.defs.length ? "<h4>Valores por defecto</h4><ul>" + n.defs.map(function (d) { return "<li>" + esc(d) + "</li>"; }).join("") + "</ul>" : "") +
      "<h4>Se conecta con</h4><div class='chips'>" + nb.map(function (x) { return "<button type='button' class='chip' data-node='" + x + "'>" + esc(NODES[x].name) + "</button>"; }).join("") + "</div>" +
      "<h4>Se construye en</h4><div class='chips'>" + phaseChips(n.phases) + "</div>";
    store("mapa.node", id);
  }
  panel.addEventListener("click", function (e) {
    var t = e.target.closest("[data-node],[data-phase]");
    if (!t) return;
    if (t.dataset.node) selectNode(t.dataset.node);
    else openPhase(t.dataset.phase);
  });

  // ---------- walkthrough ----------
  var stepIdx = -1;
  var dots = document.getElementById("dots"), states = document.getElementById("states");
  STEPS.forEach(function (s, i) {
    var b = el("button", { type: "button", "class": "dot", "aria-label": "Paso " + (i + 1) + ": " + s.t }, dots);
    b.addEventListener("click", function () { goStep(i); });
  });
  function renderWalk() {
    var s = STEPS[stepIdx];
    Array.prototype.forEach.call(dots.children, function (d, i) { d.classList.toggle("on", i <= stepIdx); });
    states.innerHTML = "<span>run:</span>" + STATES.map(function (st, i) {
      return (i ? "<span class='arrow'>→</span>" : "") + "<span class='state " + st[1] + (s && s.s === st[0] ? " on" : "") + "'>" + st[0] + "</span>";
    }).join("") + "<span class='arrow'>·</span><span class='state'>failed</span><span class='state'>cancelled</span>";
    document.getElementById("prev").disabled = stepIdx <= 0;
    var next = document.getElementById("next");
    next.textContent = stepIdx < 0 ? "Empezar" : stepIdx === STEPS.length - 1 ? "Volver a empezar" : "Siguiente";
  }
  function goStep(i) {
    stepIdx = i; selected = null;
    var s = STEPS[i];
    paint(s.n, s.e, null);
    renderWalk();
    panel.innerHTML = "<div class='stepnum'>Paso " + (i + 1) + " de " + STEPS.length + "</div><h2>" + esc(s.t) + "</h2><p>" + esc(s.d) + "</p>" +
      "<h4>Piezas involucradas</h4><div class='chips'>" + s.n.map(function (x) { return "<button type='button' class='chip' data-node='" + x + "'>" + esc(NODES[x].name) + "</button>"; }).join("") + "</div>";
  }
  document.getElementById("next").addEventListener("click", function () { goStep(stepIdx >= STEPS.length - 1 ? 0 : stepIdx + 1); });
  document.getElementById("prev").addEventListener("click", function () { if (stepIdx > 0) goStep(stepIdx - 1); });
  document.getElementById("reset").addEventListener("click", function () { stepIdx = -1; selected = null; paint([], [], null); renderWalk(); renderOverview(); });

  // ---------- phases ----------
  var msWrap = document.getElementById("milestones"), phWrap = document.getElementById("phases");
  var activeMs = null;
  MILESTONES.forEach(function (m) {
    var b = el("button", { type: "button", "class": "ms", "aria-pressed": "false", "data-ms": m.id,
      html: "<div class='bar' style='background:" + m.color + "'></div><b>" + m.name + "</b><span>" + m.range + " · " + m.note + "</span>" }, msWrap);
    b.addEventListener("click", function () {
      activeMs = activeMs === m.id ? null : m.id;
      Array.prototype.forEach.call(msWrap.children, function (c) { c.setAttribute("aria-pressed", String(c.dataset.ms === activeMs)); });
      Array.prototype.forEach.call(phWrap.children, function (c) { c.hidden = !!activeMs && c.dataset.ms !== activeMs; });
    });
  });
  function list(items, cls) { return "<ul" + (cls ? " class='" + cls + "'" : "") + ">" + items.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>"; }
  PHASES.forEach(function (p) {
    var m = MILESTONES.filter(function (x) { return x.id === p.ms; })[0];
    var card = el("article", { "class": "phase", id: "phase-" + p.id, "data-ms": p.ms }, phWrap);
    var head = el("button", { type: "button", "class": "phase-head", "aria-expanded": "false", "aria-controls": "body-" + p.id,
      html: "<span class='phase-code' style='color:" + m.color + "'>" + p.id + "</span><span><h3>" + esc(p.name) + "</h3><p>" + esc(p.obj) + "</p></span>" +
            "<span class='tagwrap'><span class='tag' style='color:" + m.color + "'>" + m.name + "</span><span class='caret' aria-hidden='true'>▶</span></span>" }, card);
    var body = el("div", { "class": "phase-body", id: "body-" + p.id, hidden: "",
      html: (p.warn ? "<div class='warnnote full'>" + esc(p.warn) + "</div>" : "") +
        "<div><h4>Entregables</h4>" + list(p.del) + "</div>" +
        "<div><h4>Decisiones y valores por defecto</h4>" + list(p.key) + "</div>" +
        "<div><h4>Lista cuando</h4>" + list(p.done, "check") + "</div>" +
        "<div><h4>Riesgos</h4>" + list(p.risk, "risk") + "</div>" +
        "<div class='full'><h4>Piezas del mapa</h4><div class='chips'>" + p.nodes.map(function (x) { return "<button type='button' class='chip' data-goto='" + x + "'>" + esc(NODES[x].name) + "</button>"; }).join("") + "</div></div>" }, card);
    head.addEventListener("click", function () { toggle(p.id); });
    body.addEventListener("click", function (e) {
      var t = e.target.closest("[data-goto]");
      if (t) { location.hash = "mapa"; selectNode(t.dataset.goto); }
    });
  });
  function toggle(id, force) {
    var head = document.querySelector("#phase-" + id + " .phase-head"), body = document.getElementById("body-" + id);
    var open = force !== undefined ? force : head.getAttribute("aria-expanded") !== "true";
    head.setAttribute("aria-expanded", String(open));
    body.hidden = !open;
  }
  function openPhase(id) {
    location.hash = "fases";
    if (activeMs) { var b = msWrap.querySelector("[aria-pressed='true']"); if (b) b.click(); }
    toggle(id, true);
    setTimeout(function () { document.getElementById("phase-" + id).scrollIntoView({ block: "start", behavior: "smooth" }); }, 30);
  }
  toggle("F0", true);

  // ---------- decisions ----------
  var dWrap = document.getElementById("decisions");
  DECISIONS.forEach(function (d, i) {
    el("article", { "class": "dec", html: "<span class='num'>Decisión " + (i + 1) + "</span><h3>" + esc(d[0]) + "</h3><p>" + esc(d[1]) + "</p><div class='rec'><b>Recomendación</b>" + esc(d[2]) + "</div>" }, dWrap);
  });

  // ---------- routing ----------
  var VIEWS = ["mapa", "fases", "decisiones"];
  function route() {
    var v = (location.hash || "").replace("#", "");
    if (VIEWS.indexOf(v) < 0) v = "mapa";
    VIEWS.forEach(function (x) { document.getElementById("view-" + x).hidden = x !== v; });
    document.querySelectorAll("nav.views a").forEach(function (a) {
      if (a.dataset.view === v) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
  }
  window.addEventListener("hashchange", route);
  route();
  renderWalk();
  renderOverview();
})();
