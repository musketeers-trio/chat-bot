# Connecting your platform with MCP

> For the developers of a company that wants the assistant to use **its own platform** (look things up, create records, act). Worked example: **SOS**, a tow-truck app. Status: first slice of F7, for testing. What does not work yet is marked **Not available yet**.

There are two ways to let the assistant act in your platform:

| Way                          | You build                                                  | Best when                                                                      |
| ---------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------ |
| **Skills** (webhook or http) | One endpoint per action, and you register each one by hand | You have one or two actions, or an existing REST API to call as it is          |
| **MCP server** (this guide)  | One MCP endpoint that lists all your actions ("tools")     | You have several actions, they change often, or you already have an MCP server |

Both can live together in the same company. Skills are described in [company-onboarding.md](company-onboarding.md) section 6b and [api-reference.md](api-reference.md).

## The idea in one paragraph

You give the platform **one URL**. Every MCP server must answer a fixed question, `tools/list` ("which tools do you have?"), with each tool's **name**, **description** and **input schema**. That is all a skill needs, so the platform turns each tool into a skill, switched off. You approve the ones you want. When a person chats, the model may pick one; the platform calls your server with `tools/call` and hands the answer back to the model.

```text
 Person ──chat──▶ Platform (API + worker) ──▶ Model (your own LLM key)
                        │
                        └── POST https://mcp.sos.example/mcp ──▶ Your MCP server
                              tools/list   (when you connect or sync)
                              tools/call   (when the model uses a tool)
```

## Before you start

1. Your company is **approved** in the console.
2. You have an **API key** (`mk_live_...`) for server-to-server calls ([company-onboarding.md](company-onboarding.md) section 3).
3. Your **AI provider** is connected (section 4 of the same guide). Without it, runs fail before any tool is called.
4. Your MCP server is reachable at a **public `https://` URL**.
5. Your company gives the assistant its tools **through MCP**. A company uses one way only: skills registered by hand (`api`, the default) or the tools of its MCP servers (`mcp`). Switch in the console (**Integraciones**) or with `PUT /api/v1/company/skill-source` and `{"skill_source": "mcp"}`. Switching is refused while tools of the other way are still there: delete your hand-made skills before moving to MCP, and your MCP servers before moving back. On `api`, connecting a server answers `422` with `fields: ["skill_source"]`; on `mcp`, so does creating a skill by hand.

## The path in one look

```text
1. Build (or reuse) an MCP server            -> section 1
2. Connect it: POST /api/v1/mcp-servers      -> section 3
3. Review the tools it found (all off)       -> section 4
4. Try one: POST /api/v1/skills/{id}/test     -> section 4
5. Approve: PATCH /api/v1/skills/{id}         -> section 4
6. Chat. When your tools change, sync        -> section 5
```

## 1. What your MCP server must do

These are the rules your server has to follow. Anything outside them is refused or skipped, with the reason.

### Transport

| Rule                                                                                                                                                                        | Why                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Streamable HTTP**: one endpoint that accepts `POST` with a JSON-RPC 2.0 body.                                                                                             | The only transport supported. The old HTTP+SSE transport (a `GET` stream first) is not. |
| **Public `https://` address.** No `localhost`, private ranges (`10.x`, `192.168.x`...), cloud metadata addresses or `.internal` names.                                      | Every call leaves through a safe client that checks the address on **every** call.      |
| **No redirects.** Answer at the URL you registered.                                                                                                                         | A `3xx` is a failure.                                                                   |
| Answer with `Content-Type: application/json` **or** `text/event-stream` (SSE). Both are read.                                                                               | Either is valid MCP.                                                                    |
| Answer `tools/list` within **10 seconds** and `tools/call` within the tool's timeout (**5 s** by default, up to 30 s).                                                      | Slower answers are reported as a timeout.                                               |
| Keep answers under **1 MiB** for `tools/list` and **256 KiB** for `tools/call`. The model receives at most 64 KiB of a result; a longer one is cut and flagged `truncated`. | Limits protect the platform and the model's context.                                    |

### Protocol versions

| Your server speaks                               | What happens                                                                                                                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **2026-07-28** (stateless)                       | Preferred. Each request carries `MCP-Protocol-Version: 2026-07-28`, `Mcp-Method` and, on `tools/call`, `Mcp-Name`. No `initialize`, no session.                                       |
| **2025-11-25**, **2025-06-18** or **2025-03-26** | Works. When your server refuses the 2026 request, the platform sends `initialize`, then `notifications/initialized`, then the request with your `Mcp-Session-Id` (if you return one). |

The version your server spoke is remembered at connect and sync time, so later calls skip the probe. Each call is independent: the platform does not keep a session open between calls.

### Authentication

- Optional. If your server needs it, give the platform **one access token** when you connect. Every request carries it as `Authorization: Bearer <token>`.
- The token is stored **encrypted** and is never shown again. The API only says `has_token: true`.
- It must be 1 to 4096 visible ASCII characters, without spaces.
- Answer `401` for a wrong token: the connect call then reports "The MCP server refused the access token (HTTP 401)".
- **Not available yet:** OAuth 2.1 (sign-in flow with PKCE, refresh tokens). Use a long random token for now and rotate it with `PATCH` (section 5).
- **Or use your platform API key as the token.** One key can serve both directions: your app calls the platform with it (switch **API**), and the platform sends that same key to your MCP server (switch **MCP**). Your server then validates the key it already knows. Switch MCP on with `PATCH /api/v1/keys/{id}` `{ "mcp_enabled": true }` and connect with `{ "api_key_id": "…" }` instead of `token`.
  - New keys keep an encrypted copy, so MCP can be switched on at once. A key made before that needs to be pasted once: `{ "mcp_enabled": true, "secret": "mk_live_…" }`. It must be that exact key.
  - Switching MCP off, or revoking the key, **pauses** its servers (`paused: true`): their tools are not called and the model is told they are unavailable. Switching MCP back on resumes them.
  - Switching **API** off (`{ "api_enabled": false }`) refuses calls to the platform with that key; it can still serve as the MCP token.
  - Trade-off: whoever gets that one key can do both. Separate tokens limit a leak to one direction.
- The person's own credential is **never** forwarded to your MCP server. If a tool must act with the person's permissions, use an [http skill with `auth: user_token`](api-reference.md) for it.

### `tools/list`

Return every tool. Pagination with `nextCursor` is followed (up to 10 pages and 200 tools).

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "tools": [
      {
        "name": "create_service",
        "description": "Creates a tow-truck service in SOS. Use it when the person asks for a tow truck and has given the address and the plate. Do not use it to check the status of a service.",
        "inputSchema": {
          "type": "object",
          "properties": {
            "address": { "type": "string", "description": "Where the vehicle is" },
            "plate": { "type": "string" },
            "notes": { "type": "string" }
          },
          "required": ["address", "plate"]
        }
      }
    ]
  }
}
```

### Tool names

| Rule                                                                                               | Example                                          |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| The model sees `<server slug>__<tool name>`, lower case; anything outside `a-z 0-9 _` becomes `_`. | `sos` + `Create-Service` → `sos__create_service` |
| At most 64 characters in total (cut if longer).                                                    |                                                  |
| Two tools that end up with the same name: the second is skipped.                                   | `create.service` and `create_service`            |
| The real name is kept: `tools/call` always uses your original `name`.                              | `Create-Service`                                 |

Use stable names. **Renaming a tool is a remove plus an add**: the new one starts switched off.

### Descriptions

The model reads the description to decide **when** to use the tool. It is the single biggest factor in whether the assistant picks well. Write at least three sentences: what it does, when to use it, when not to. A description under 10 characters is replaced by a generic one.

### Input schemas

The platform rewrites your schema into the strict form every model provider accepts. You can write normal JSON Schema; this is what happens to it:

| You write                                                                                                                                                                                 | The platform                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`, `description`, `properties`, `required`, `items`, `enum`                                                                                                                          | Keeps them.                                                                                                                                                                                           |
| An optional property (not in `required`)                                                                                                                                                  | Makes it required **and** nullable (`["string", "null"]`). The model sends `null` when it has no value; the platform **removes nulls** before calling you, so you receive it absent, as you declared. |
| `anyOf: [{ "type": "X" }, { "type": "null" }]` (Python `Optional[X]`)                                                                                                                     | Reads it as a nullable `X`.                                                                                                                                                                           |
| `title`, `default`, `examples`, `format`, `minimum`, `maximum`, `minLength`, `maxLength`, `pattern`, `minItems`, `maxItems`, `const`, `$schema` and similar hints                         | Drops them. **Validate them yourself**: the model is not told about them.                                                                                                                             |
| `additionalProperties: true` or absent                                                                                                                                                    | Sets it to `false`: the model may only send the properties you listed.                                                                                                                                |
| `$ref`, `oneOf`, `allOf`, `not`, `anyOf` with other shapes, a property without `type`, more than one non-null type, free-form maps (`additionalProperties` with a schema), `x-mcp-header` | **Skips the tool** and returns why.                                                                                                                                                                   |
| More than 4 levels of nesting, more than 30 properties in one object, an `enum` with more than 50 values, a schema over 16 KiB                                                            | **Skips the tool.**                                                                                                                                                                                   |

The top level must be `"type": "object"`. A tool with no arguments: `{ "type": "object" }`.

### `tools/call`

What you receive (2026-07-28 shown; a 2025 server gets the same `params` without `_meta`):

```http
POST /mcp
Authorization: Bearer <your token>
Content-Type: application/json
Accept: application/json, text/event-stream
MCP-Protocol-Version: 2026-07-28
Mcp-Method: tools/call
Mcp-Name: create_service
```

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "create_service",
    "arguments": { "address": "Calle 1 #2-3", "plate": "ABC123" },
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {},
      "io.modelcontextprotocol/clientInfo": { "name": "chatbot-platform", "version": "1.0.0" },
      "chatbot.platform/call_id": "call_abc",
      "chatbot.platform/idempotency_key": "<run>:<step>:<call>",
      "chatbot.platform/run_id": "…",
      "chatbot.platform/conversation_id": "…",
      "chatbot.platform/end_user_id": "123",
      "chatbot.platform/mode": "live"
    }
  }
}
```

- **`chatbot.platform/idempotency_key` is the same on a retry.** Store it and refuse to create the service twice.
- **`chatbot.platform/end_user_id` tells you who is talking.** It is the `end_user.id` you sent in `POST /api/v1/conversations` (`{"end_user": {"id": "123"}}`), always as a string. It is absent when the conversation was opened without one, and on a console test call. It is only the label you chose, never a credential: check that person's permissions on your side.
- `mode` is `test` for a call from the console's **Probar** button or `POST /skills/{id}/test`. Do not create real records in test mode.
- Ignore `_meta` keys you do not know.

What to answer, and what the model is told:

| You answer                               | The model receives                                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `result.structuredContent` (any JSON)    | That JSON. **Recommended**: put what the person needs to hear in it.                                |
| `result.content` with only `text` blocks | The texts joined by new lines.                                                                      |
| `result.content` with images or audio    | The text blocks, and `{ "type": "image", "omitted": true }` for the others.                         |
| `result.isError: true` with a text block | `skill.error.tool` with your text. Use it for business failures ("plate not found").                |
| `result.resultType: "input_required"`    | `skill.error.input_required`: **not available yet**; the model tells the person.                    |
| A JSON-RPC `error`                       | `skill.error.http` with your `message`.                                                             |
| `403`                                    | `skill.error.forbidden`: the model tells the person they lack access and does not retry.            |
| Another `4xx`                            | `skill.error.http`. Not retried.                                                                    |
| `5xx`, no answer, connection failed      | `skill.error.http` / `skill.error.timeout`. Retried **once** only if the tool is marked idempotent. |

A failing tool never breaks the conversation: the model reads the error and decides what to say.

## 2. A minimal MCP server (SOS example)

No dependencies, Node 22 or later. It speaks 2026-07-28 and answers 2025 clients too. Checked against the platform's MCP client (list, call in both versions, wrong token).

```js
// sos-mcp-server.mjs  —  run: MCP_TOKEN=change-me PORT=8787 node sos-mcp-server.mjs
import { createServer } from "node:http";

const TOKEN = process.env.MCP_TOKEN ?? "change-me";
const PORT = Number(process.env.PORT ?? 8787);

const tools = [
  {
    name: "create_service",
    description:
      "Creates a tow-truck service in SOS. Use it when the person asks for a tow truck and has given the address and the plate. Do not use it to check the status of a service.",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "Where the vehicle is" },
        plate: { type: "string", description: "Vehicle plate, e.g. ABC123" },
        notes: { type: "string", description: "Anything the driver should know" },
      },
      required: ["address", "plate"],
    },
  },
  {
    name: "service_status",
    description:
      "Returns the status and ETA of an SOS service. Use it when the person asks where their tow truck is. Needs the service id.",
    inputSchema: {
      type: "object",
      properties: { service_id: { type: "string" } },
      required: ["service_id"],
    },
  },
];

// Your real business logic goes here.
const handlers = {
  create_service: ({ address, plate }) => ({ id: "SOS-123", address, plate, eta_minutes: 15 }),
  service_status: ({ service_id }) => ({ id: service_id, status: "on_the_way", eta_minutes: 7 }),
};

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
};

createServer((req, res) => {
  if (req.method !== "POST") return send(res, 405, undefined);
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(res, 401, undefined);

  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return send(res, 400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
    }
    const reply = (result) => send(res, 200, { jsonrpc: "2.0", id: msg.id, result });
    const fail = (code, message) =>
      send(res, 200, { jsonrpc: "2.0", id: msg.id, error: { code, message } });

    switch (msg.method) {
      // 2025 clients say hello first; 2026-07-28 clients skip this.
      case "initialize":
        return reply({
          protocolVersion: msg.params?.protocolVersion ?? "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: "sos-mcp", version: "1.0.0" },
        });
      case "notifications/initialized":
        return send(res, 202, undefined);
      case "tools/list":
        return reply({ tools });
      case "tools/call": {
        const { name, arguments: args = {} } = msg.params ?? {};
        const handler = handlers[name];
        if (!handler) return fail(-32602, `Unknown tool: ${name}`);
        try {
          const data = handler(args);
          return reply({
            content: [{ type: "text", text: JSON.stringify(data) }],
            structuredContent: data,
          });
        } catch (error) {
          // A business failure is a normal result with isError: the assistant reads it.
          return reply({ content: [{ type: "text", text: String(error.message) }], isError: true });
        }
      }
      default:
        return fail(-32601, `Method not found: ${msg.method}`);
    }
  });
}).listen(PORT, () => console.log(`SOS MCP server on http://localhost:${PORT}/mcp`));
```

Using an MCP SDK instead (TypeScript, Python, others) is fine as long as it serves Streamable HTTP and follows section 1. **Not checked here:** only the example above was run against the platform.

## 3. Connect your server

With your API key (or from the console, signed in as the company):

```bash
curl -X POST "https://<api>/api/v1/mcp-servers" \
  -H "Authorization: Bearer $MUSK_KEY" -H "Content-Type: application/json" \
  -d '{ "slug": "sos", "url": "https://mcp.sos.example/mcp", "token": "a-long-random-token" }'
```

| Field   | Rule                                                                                                                                                          |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `slug`  | 2 to 30 characters: lower case letters, numbers and single `_`, starting with a letter. Prefix of every tool name. Unique in your company. Cannot be changed. |
| `url`   | Your MCP endpoint, `https://`, public.                                                                                                                        |
| `token` | Optional. Sent as `Authorization: Bearer`.                                                                                                                    |

The platform reads your tools **before** saving anything. If it cannot (wrong URL, wrong token, invalid answer), you get `422 VALIDATION_FAILED` with the reason and nothing is stored.

```json
{
  "data": {
    "server": {
      "id": "…",
      "slug": "sos",
      "url": "https://mcp.sos.example/mcp",
      "has_token": true,
      "protocol_version": "2026-07-28",
      "synced_at": "2026-12-15T13:00:00.000Z",
      "created_at": "…",
      "updated_at": "…"
    },
    "sync": {
      "added": ["sos__create_service", "sos__service_status"],
      "changed": [],
      "removed": [],
      "unchanged": [],
      "skipped": []
    }
  },
  "meta": { "request_id": "…" }
}
```

`skipped` lists the tools that cannot be offered, by their name on your server, with the reason (for example a schema with `$ref`). Fix them on your server and sync.

Limits: 10 MCP servers per company. MCP tools and hand-made skills share the limit of **50 skills** per company.

## 4. Review, try and approve the tools

Each tool is now a skill of `kind: "mcp"`. List them with `GET /api/v1/skills`:

```json
{
  "id": "…",
  "slug": "sos__create_service",
  "kind": "mcp",
  "enabled": false,
  "confirm": true,
  "access": "write",
  "timeout_ms": 5000,
  "idempotent": false,
  "version": 1,
  "mcp": { "server_id": "…", "tool": "create_service" },
  "input_schema": { "…": "the strict form" }
}
```

**Every new tool starts off, asking the person to confirm, and treated as a write.** Hints your server sends (such as `readOnlyHint`) are not trusted.

1. **Try it** without the model: `POST /api/v1/skills/{id}/test` with `{ "arguments": { "address": "Calle 1", "plate": "ABC123" } }`. It calls your server with `mode: "test"` and shows what you answered.
2. **Approve it**: `PATCH /api/v1/skills/{id}` with `{ "enabled": true }`.
3. **Optional settings** with the same `PATCH`:

| Field        | Default | Change it when                                                                                    |
| ------------ | ------- | ------------------------------------------------------------------------------------------------- |
| `confirm`    | `true`  | Set `false` for a tool that only reads (the person is then not asked before each call).           |
| `access`     | `write` | Set `read` for a tool that only reads.                                                            |
| `timeout_ms` | 5000    | The tool needs more time (1000 to 30000).                                                         |
| `idempotent` | `false` | Calling it twice has no double effect; then a failed call is retried once (same idempotency key). |

You **cannot** change `description`, `input_schema`, `url`, `method` or `auth` of an MCP tool: they come from your server. Change them there and sync.

With `confirm: true`, the run pauses until your app approves or rejects the call. See "Confirmation before something changes" in [api-reference.md](api-reference.md).

## 5. Keep it in step

| Action               | Call                                                                                                                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Read the tools again | `POST /api/v1/mcp-servers/{id}/sync`                                                                                                                                                             |
| New URL or token     | `PATCH /api/v1/mcp-servers/{id}` with `{ "url": "…" }` and/or `{ "token": "…" }` (`null` stops sending one) or `{ "api_key_id": "…" }`. The tools are read again with it **before** it is saved. |
| See your servers     | `GET /api/v1/mcp-servers`                                                                                                                                                                        |
| Remove a server      | `DELETE /api/v1/mcp-servers/{id}`. Removes every skill that came from it.                                                                                                                        |

What a sync does to each tool:

| On your server                    | On the platform                                                      |
| --------------------------------- | -------------------------------------------------------------------- |
| Same name, description and schema | Unchanged. Stays approved; your `confirm`, `timeout_ms`... are kept. |
| Description or schema changed     | **Switched off** and its version goes up. Approve it again.          |
| Gone                              | Removed.                                                             |
| New                               | Added, switched off.                                                 |

This is on purpose: a server cannot quietly change what an approved tool does. A failed sync changes nothing.

**It also happens on its own.** When someone talks to the assistant, the platform reads again, in the background, every server not read in the last 5 minutes (at most one attempt per company every 5 minutes). New tools are registered **switched off** and the console tells the company: "Found a new tool on your MCP server, switch it on in Musk". The platform never switches a tool on by itself. Call `sync` from your deployment pipeline if you want the change seen at once.

## 6. Checklist

Your server:

- [ ] Public `https://` URL, `POST` with JSON-RPC 2.0, no redirects.
- [ ] Speaks MCP 2026-07-28 or 2025-03-26 / 2025-06-18 / 2025-11-25 over Streamable HTTP.
- [ ] Answers `401` to a wrong token.
- [ ] `tools/list` answers in under 10 s, under 1 MiB.
- [ ] Stable, unique tool names.
- [ ] Each description says what the tool does, when to use it and when not to.
- [ ] Schemas without `$ref`, `oneOf`, `allOf`, free-form maps or `x-mcp-header`; top level is an object.
- [ ] Validates its own inputs (hints such as `pattern` are not passed to the model).
- [ ] `tools/call` answers within the tool's timeout, returns `structuredContent`, and uses `isError: true` for business failures.
- [ ] Uses `chatbot.platform/idempotency_key` to avoid doing a write twice.
- [ ] Does nothing real when `chatbot.platform/mode` is `test`.

Your company:

- [ ] Connected with `POST /mcp-servers` and `skipped` is empty (or understood).
- [ ] Tried each tool with `/skills/{id}/test`.
- [ ] Approved only the tools you want, and left `confirm: true` on every write.
- [ ] Calls `sync` after each release of the server.

## 7. Try it on your machine

For development only. The API must allow local addresses:

1. Start the platform with `EGRESS_ALLOW_LOCAL=1` (refused in production). Then `http://localhost` URLs are accepted.
2. Run the example: `MCP_TOKEN=change-me PORT=8787 node sos-mcp-server.mjs`.
3. Connect it:

   ```bash
   curl -X POST "http://localhost:3000/api/v1/mcp-servers" \
     -H "Authorization: Bearer $MUSK_KEY" -H "Content-Type: application/json" \
     -d '{ "slug": "sos", "url": "http://localhost:8787/mcp", "token": "change-me" }'
   ```

4. Approve `sos__service_status` and ask the chat "¿Dónde va mi grúa? El servicio es SOS-123".

The database needs migrations `0017_mcp_servers.sql` to `0019_skill_source.sql` (`pnpm db:migrate`), and `SECRETS_KEK` must be set (it encrypts the token).

## 8. Troubleshooting

| You see                                              | Check                                                                                              |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `The MCP server refused the access token (HTTP 401)` | The token you sent matches what the server expects, with no spaces.                                |
| `The server's address is not allowed`                | The URL is public. A private, local or internal address is refused, even if its name looks public. |
| `The MCP server did not answer in time`              | `tools/list` under 10 s. Free hosting that sleeps can be too slow on the first request.            |
| `The server's answer is not a valid MCP answer`      | The body is JSON-RPC 2.0 with the same `id` you received, or SSE `data:` lines with it.            |
| A tool is in `skipped`                               | Read its `reason`; usually the schema (section 1). Fix it and sync.                                |
| The assistant never uses a tool                      | Is it `enabled`? Does the description say when to use it? Is your AI provider connected?           |
| A tool stopped working after a release               | Its description or schema changed, so it was switched off. Approve it again.                       |
| `MCP servers are not configured on this server`      | The platform runs without `SECRETS_KEK`. Ask the Musk team.                                        |

## Not available yet

- OAuth 2.1 sign-in to the MCP server (a static token is used).
- Tools that ask the person for more input mid-call (`input_required`).
- `x-mcp-header` / `Mcp-Param-*` headers.
- Automatic sync when the server's tool list changes.
- Resources and prompts (only tools are used).
- The deprecated HTTP+SSE transport (will not be added).
