import {
  domainError,
  err,
  isValidMcpServerSlug,
  mcpToolSlug,
  ok,
  toStrictSchema,
  type JsonObject,
  type JsonValue,
} from "@chatbot/domain";
import type { CompanyRecord, McpServerRecord, McpToolInfo, SkillRecord } from "@chatbot/ports";

import { invalid, notFound, ownCompany } from "./guards";
import { urlProblem } from "./skills";
import type { Actor, ConsoleDeps, Outcome } from "./types";

/**
 * MCP servers as a skill source. A company connects one MCP endpoint; the platform reads its tools
 * and keeps one skill per tool (`serverSlug__tool`). Tools are untrusted: each new or changed tool
 * is switched off until the company approves it, asks the person to confirm by default, and its
 * schema is rewritten into the strict subset (or the tool is skipped, saying why).
 */

const MAX_SERVERS = 10;
/** Shared with hand-made skills: an MCP tool counts against the same limit. */
const MAX_SKILLS = 50;
const MAX_DESCRIPTION = 2_000;
const MAX_SCHEMA_BYTES = 16_384;
const MAX_TOKEN = 4_096;
const DEFAULT_TIMEOUT = 5_000;
const DISCOVERY_TIMEOUT = 10_000;
/** Printable ASCII without spaces: nothing that could end the `Authorization` header early. */
const TOKEN = /^[\x21-\x7e]+$/;

export interface McpServerInput {
  readonly slug: string;
  readonly url: string;
  /** The access token the server expects as a Bearer. Absent or `null`: none. */
  readonly token?: string | null;
  /** Use this platform API key of the company as the token instead (switched on for MCP). */
  readonly apiKeyId?: string | null;
}

export interface McpServerChanges {
  readonly url?: string;
  /** A new token of its own (stops using a key), or `null` to stop sending one. */
  readonly token?: string | null;
  /** Use this platform API key as the token, or `null` to stop using it. */
  readonly apiKeyId?: string | null;
}

/**
 * JSON text with object keys sorted, so two equal schemas compare equal however they were
 * stored (Postgres jsonb does not keep key order). Array order still counts.
 */
function canonical(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map((v: JsonValue) => canonical(v)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.keys(value)
      .sort()
      .map(
        (k) => `${JSON.stringify(k)}:${canonical((value as Record<string, JsonValue>)[k] ?? null)}`,
      );
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

/** What a read of the server's tools changed. Each list holds skill slugs, except `skipped`. */
export interface McpSyncReport {
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly removed: readonly string[];
  readonly unchanged: readonly string[];
  /** Tools that were not offered, by their name on the server, and why. */
  readonly skipped: readonly { readonly tool: string; readonly reason: string }[];
}

export interface McpServerResult {
  readonly server: McpServerRecord;
  readonly sync: McpSyncReport;
}

const note = (deps: ConsoleDeps, text: string): Promise<void> =>
  deps.store.appendLog({ id: deps.ids.next(), at: deps.clock.now(), text });

async function context(deps: ConsoleDeps, actor: Actor, opts: { approved: boolean }) {
  const skills = deps.skills;
  if (
    skills?.mcpServers === undefined ||
    skills.mcpTools === undefined ||
    deps.secrets === undefined
  ) {
    return err(
      domainError("INTERNAL_ERROR", "MCP servers are not configured on this server", "platform"),
    );
  }
  const company = await ownCompany(deps.store, actor);
  if (!company.ok) return company;
  if (opts.approved && company.value.status !== "approved") {
    return err(invalid("The company is not active", "company"));
  }
  return ok(contextOf(deps, company.value));
}

/** Everything the MCP use cases need, for a company already checked. */
function contextOf(deps: ConsoleDeps, company: CompanyRecord) {
  const skills = deps.skills;
  if (
    skills?.mcpServers === undefined ||
    skills.mcpTools === undefined ||
    deps.secrets === undefined
  ) {
    throw new Error("MCP servers are not configured");
  }
  return {
    company,
    registry: skills.registry,
    servers: skills.mcpServers,
    tools: skills.mcpTools,
    secrets: deps.secrets,
    allowLocal: skills.allowLocalUrls === true,
  };
}

type Context = ReturnType<typeof contextOf>;

/**
 * The secret of one of the company's platform API keys, to send as an MCP server's token. Only a
 * live key switched on for MCP whose copy is kept qualifies.
 */
async function keySecret(deps: ConsoleDeps, ctx: Context, keyId: string) {
  const key = await deps.store.getKey(keyId);
  const refuse = (message: string) => err(invalid(message, "api_key_id"));
  if (key?.companyId !== ctx.company.id) return refuse("That API key does not exist");
  if (key.revokedAt !== undefined) return refuse("That API key is revoked");
  if (key.mcpEnabled !== true) return refuse("Switch MCP on for that API key first");
  const sealed = await deps.store.getKeySecret(key.id);
  if (sealed === undefined) return refuse("Paste that API key once to use it for MCP");
  try {
    return ok(ctx.secrets.open(sealed, key.id));
  } catch {
    return err(domainError("INTERNAL_ERROR", "The API key could not be opened", "platform"));
  }
}

/**
 * Brings the servers that use this key in step with it: they get a copy of its secret while it is
 * live and switched on for MCP, and none (paused) otherwise. Called after any change to the key.
 */
export async function relinkKeyServers(
  deps: ConsoleDeps,
  company: CompanyRecord,
  keyId: string,
): Promise<void> {
  const skills = deps.skills;
  if (skills?.mcpServers === undefined || skills.mcpTools === undefined) return;
  if (deps.secrets === undefined) return;
  const ctx = contextOf(deps, company);
  const linked = (await ctx.servers.list(company.id)).filter((s) => s.apiKeyId === keyId);
  if (linked.length === 0) return;
  const secret = await keySecret(deps, ctx, keyId);
  for (const server of linked) {
    await ctx.servers.update({
      ...server,
      sealedToken: secret.ok ? ctx.secrets.seal(secret.value, server.id) : null,
      updatedAt: deps.clock.now(),
    });
  }
}

/** The server waits for its key to be switched back on (or replaced). */
const paused = () =>
  invalid("This server's API key is revoked or switched off for MCP", "api_key_id");

function tokenProblem(token: string | null | undefined) {
  if (token === undefined || token === null) return undefined;
  if (token.length === 0 || token.length > MAX_TOKEN || !TOKEN.test(token)) {
    return invalid("The token must be 1 to 4096 visible characters, without spaces", "token");
  }
  return undefined;
}

const unreachable = (reason: string) =>
  domainError("VALIDATION_FAILED", `The MCP server could not be read: ${reason}`, "tenant", {
    fields: ["url"],
    reason,
  });

export async function listMcpServers(
  deps: ConsoleDeps,
  actor: Actor,
): Outcome<readonly McpServerRecord[]> {
  const ctx = await context(deps, actor, { approved: false });
  if (!ctx.ok) return ctx;
  return ok(await ctx.value.servers.list(ctx.value.company.id));
}

/**
 * Registers the server only after its tools could be read, so a wrong URL or token is reported at
 * once and nothing half-made is stored.
 */
export async function connectMcpServer(
  deps: ConsoleDeps,
  actor: Actor,
  input: McpServerInput,
): Outcome<McpServerResult> {
  const ctx = await context(deps, actor, { approved: true });
  if (!ctx.ok) return ctx;
  if ((ctx.value.company.skillSource ?? "api") !== "mcp") {
    return err(
      invalid(
        "This company gives its tools through the API. Switch to MCP to connect a server",
        "skill_source",
      ),
    );
  }
  const slug = input.slug.trim();
  if (!isValidMcpServerSlug(slug)) {
    return err(
      invalid(
        "The name needs 2 to 30 characters: lower case letters, numbers and single _, starting with a letter",
        "slug",
      ),
    );
  }
  const url = input.url.trim();
  const urlIssue = urlProblem(url, ctx.value.allowLocal);
  if (urlIssue !== undefined) return err(invalid(urlIssue, "url"));
  const tokenIssue = tokenProblem(input.token);
  if (tokenIssue !== undefined) return err(tokenIssue);
  const apiKeyId = input.apiKeyId ?? null;
  if (apiKeyId !== null && input.token !== undefined && input.token !== null) {
    return err(invalid("Send a token or an API key, not both", "token"));
  }

  const { company, servers } = ctx.value;
  const existing = await servers.list(company.id);
  if (existing.some((s) => s.slug === slug)) {
    return err(domainError("CONFLICT", "Ya tienes un servidor MCP con ese nombre", "tenant"));
  }
  if (existing.length >= MAX_SERVERS) {
    return err(invalid(`A company can have at most ${String(MAX_SERVERS)} MCP servers`, "slug"));
  }

  let token = input.token ?? undefined;
  if (apiKeyId !== null) {
    const secret = await keySecret(deps, ctx.value, apiKeyId);
    if (!secret.ok) return secret;
    token = secret.value;
  }
  const discovery = await ctx.value.tools.listTools({
    url,
    ...(token === undefined ? {} : { bearerToken: token }),
    timeoutMs: DISCOVERY_TIMEOUT,
  });
  if (!discovery.ok) return err(unreachable(discovery.reason));

  const id = deps.ids.next();
  const now = deps.clock.now();
  const server: McpServerRecord = {
    id,
    companyId: company.id,
    slug,
    url,
    sealedToken: token === undefined ? null : ctx.value.secrets.seal(token, id),
    apiKeyId,
    protocolVersion: discovery.protocolVersion,
    syncedAt: now,
    createdAt: now,
    updatedAt: now,
  };
  if ((await servers.insert(server)) === "slug_taken") {
    return err(domainError("CONFLICT", "Ya tienes un servidor MCP con ese nombre", "tenant"));
  }
  const sync = await applyTools(deps, ctx.value, server, discovery.tools);
  await note(
    deps,
    `${company.name} conectó el servidor MCP ${slug} (${String(sync.added.length)} herramientas nuevas)`,
  );
  return ok({ server, sync });
}

/** Reads the tools again and brings the skills in step. On failure nothing changes. */
export async function syncMcpServer(
  deps: ConsoleDeps,
  actor: Actor,
  serverId: string,
): Outcome<McpServerResult> {
  const ctx = await context(deps, actor, { approved: true });
  if (!ctx.ok) return ctx;
  const server = await ctx.value.servers.get(ctx.value.company.id, serverId);
  if (server === undefined) return err(notFound("MCP server"));
  return refresh(deps, ctx.value, server, `leyó de nuevo el servidor MCP ${server.slug}`);
}

/** A new URL or token. The tools are read again with it before it is saved. */
export async function updateMcpServer(
  deps: ConsoleDeps,
  actor: Actor,
  serverId: string,
  changes: McpServerChanges,
): Outcome<McpServerResult> {
  const ctx = await context(deps, actor, { approved: true });
  if (!ctx.ok) return ctx;
  const current = await ctx.value.servers.get(ctx.value.company.id, serverId);
  if (current === undefined) return err(notFound("MCP server"));
  const url = changes.url?.trim() ?? current.url;
  const urlIssue = urlProblem(url, ctx.value.allowLocal);
  if (urlIssue !== undefined) return err(invalid(urlIssue, "url"));
  const tokenIssue = tokenProblem(changes.token);
  if (tokenIssue !== undefined) return err(tokenIssue);
  const wantsKey = changes.apiKeyId !== undefined && changes.apiKeyId !== null;
  if (wantsKey && changes.token !== undefined && changes.token !== null) {
    return err(invalid("Send a token or an API key, not both", "token"));
  }
  let sealedToken = current.sealedToken;
  let apiKeyId = current.apiKeyId;
  if (wantsKey) {
    const secret = await keySecret(deps, ctx.value, changes.apiKeyId ?? "");
    if (!secret.ok) return secret;
    sealedToken = ctx.value.secrets.seal(secret.value, current.id);
    apiKeyId = changes.apiKeyId ?? null;
  } else if (changes.token !== undefined) {
    // A token of its own (or none) replaces the key.
    sealedToken = changes.token === null ? null : ctx.value.secrets.seal(changes.token, current.id);
    apiKeyId = null;
  } else if (changes.apiKeyId === null && current.apiKeyId !== null) {
    sealedToken = null;
    apiKeyId = null;
  }
  return refresh(
    deps,
    ctx.value,
    { ...current, url, sealedToken, apiKeyId },
    `actualizó el servidor MCP ${current.slug}`,
  );
}

/** Removes the server and every skill that came from it. */
export async function deleteMcpServer(
  deps: ConsoleDeps,
  actor: Actor,
  serverId: string,
): Outcome<true> {
  const ctx = await context(deps, actor, { approved: false });
  if (!ctx.ok) return ctx;
  const server = await ctx.value.servers.get(ctx.value.company.id, serverId);
  if (server === undefined) return err(notFound("MCP server"));
  await ctx.value.servers.delete(ctx.value.company.id, serverId);
  await note(deps, `${ctx.value.company.name} eliminó el servidor MCP ${server.slug}`);
  return ok(true);
}

async function refresh(
  deps: ConsoleDeps,
  ctx: Context,
  server: McpServerRecord,
  action: string | undefined,
): Outcome<McpServerResult> {
  if (server.apiKeyId !== null && server.sealedToken === null) return err(paused());
  let token: string | undefined;
  try {
    token =
      server.sealedToken === null ? undefined : ctx.secrets.open(server.sealedToken, server.id);
  } catch {
    return err(domainError("INTERNAL_ERROR", "The server's token could not be opened", "platform"));
  }
  const discovery = await ctx.tools.listTools({
    url: server.url,
    ...(token === undefined ? {} : { bearerToken: token }),
    timeoutMs: DISCOVERY_TIMEOUT,
  });
  if (!discovery.ok) return err(unreachable(discovery.reason));
  const now = deps.clock.now();
  const next: McpServerRecord = {
    ...server,
    protocolVersion: discovery.protocolVersion,
    syncedAt: now,
    updatedAt: now,
  };
  await ctx.servers.update(next);
  const sync = await applyTools(deps, ctx, next, discovery.tools);
  if (action !== undefined) await note(deps, `${ctx.company.name} ${action}`);
  return ok({ server: next, sync });
}

/** What reading a server again on its own found. */
export interface McpAutoRefresh {
  readonly server: string;
  readonly sync: McpSyncReport;
}

/**
 * Reads again, on its own, every server of the company not read for `maxAgeMs`, so new tools are
 * registered (switched off, for the company to review) and changed ones are switched off without
 * anyone pressing a button. Called when someone talks to the assistant. Paused servers and servers
 * that cannot be read are skipped; this never fails.
 */
export async function refreshStaleMcpServers(
  deps: ConsoleDeps,
  companyId: string,
  maxAgeMs: number,
): Promise<readonly McpAutoRefresh[]> {
  if (deps.skills?.mcpServers === undefined || deps.skills.mcpTools === undefined) return [];
  if (deps.secrets === undefined) return [];
  const company = await deps.store.getCompany(companyId);
  if (company?.status !== "approved") return [];
  const ctx = contextOf(deps, company);
  const now = deps.clock.now();
  const found: McpAutoRefresh[] = [];
  for (const server of await ctx.servers.list(company.id)) {
    if (server.syncedAt !== null && now - server.syncedAt < maxAgeMs) continue;
    const r = await refresh(deps, ctx, server, undefined);
    if (!r.ok) continue;
    const { added, changed, removed } = r.value.sync;
    if (added.length + changed.length + removed.length === 0) continue;
    found.push({ server: server.slug, sync: r.value.sync });
    await note(
      deps,
      `Musk leyó solo el servidor MCP ${server.slug} de ${company.name}: ${String(added.length)} nuevas, ${String(changed.length)} cambiadas, ${String(removed.length)} quitadas`,
    );
  }
  return found;
}

/** What a tool becomes as a skill, or why it cannot be offered. */
function shapeOf(
  server: McpServerRecord,
  tool: McpToolInfo,
):
  | { ok: true; slug: string; description: string; schema: JsonObject }
  | { ok: false; reason: string } {
  const slug = mcpToolSlug(server.slug, tool.name);
  if (slug === undefined) return { ok: false, reason: "The tool's name has no usable characters" };
  const strict = toStrictSchema(tool.inputSchema);
  if (!strict.ok) {
    return {
      ok: false,
      reason: `Its input schema is not supported: ${strict.problems.join("; ")}`,
    };
  }
  if (JSON.stringify(strict.schema).length > MAX_SCHEMA_BYTES) {
    return { ok: false, reason: "Its input schema is too large" };
  }
  const own = tool.description.trim();
  const description = (
    own.length >= 10 ? own : `Tool "${tool.name}" of the ${server.slug} MCP server. ${own}`.trim()
  ).slice(0, MAX_DESCRIPTION);
  return { ok: true, slug, description, schema: strict.schema };
}

/**
 * Brings the server's skills in step with its tools. Writes are idempotent one by one: if this
 * stops halfway, reading the tools again finishes the job.
 */
async function applyTools(
  deps: ConsoleDeps,
  ctx: Context,
  server: McpServerRecord,
  tools: readonly McpToolInfo[],
): Promise<McpSyncReport> {
  const { registry, company } = ctx;
  const all = await registry.list(company.id);
  const mine = new Map(
    all.filter((s) => s.mcp?.serverId === server.id).map((s) => [s.slug, s] as const),
  );
  let total = all.length;
  const report = {
    added: [] as string[],
    changed: [] as string[],
    removed: [] as string[],
    unchanged: [] as string[],
    skipped: [] as { tool: string; reason: string }[],
  };
  const seen = new Set<string>();
  const now = deps.clock.now();

  for (const tool of tools) {
    const shape = shapeOf(server, tool);
    if (!shape.ok) {
      report.skipped.push({ tool: tool.name, reason: shape.reason });
      continue;
    }
    if (seen.has(shape.slug)) {
      report.skipped.push({
        tool: tool.name,
        reason: `Its name becomes ${shape.slug}, like another tool of this server`,
      });
      continue;
    }
    seen.add(shape.slug);
    const current = mine.get(shape.slug);

    if (current !== undefined) {
      const same =
        current.description === shape.description &&
        current.mcp?.tool === tool.name &&
        canonical(current.inputSchema) === canonical(shape.schema);
      if (same) {
        if (current.url !== server.url) {
          await registry.update({ ...current, url: server.url, updatedAt: now });
        }
        report.unchanged.push(shape.slug);
        continue;
      }
      // What the model reads or sends changed: off until the company looks at it again.
      await registry.update({
        ...current,
        description: shape.description,
        inputSchema: shape.schema,
        url: server.url,
        mcp: { serverId: server.id, tool: tool.name },
        enabled: false,
        version: current.version + 1,
        updatedAt: now,
      });
      report.changed.push(shape.slug);
      continue;
    }

    if (total >= MAX_SKILLS) {
      report.skipped.push({
        tool: tool.name,
        reason: `The company already has ${String(MAX_SKILLS)} skills`,
      });
      continue;
    }
    const skill: SkillRecord = {
      id: deps.ids.next(),
      companyId: company.id,
      slug: shape.slug,
      description: shape.description,
      url: server.url,
      kind: "mcp",
      method: "POST",
      // Annotations such as `readOnlyHint` are the server's claim, never trusted: assume a write.
      access: "write",
      auth: "none",
      confirm: true,
      inputSchema: shape.schema,
      timeoutMs: DEFAULT_TIMEOUT,
      idempotent: false,
      enabled: false,
      version: 1,
      sealedSecret: "",
      mcp: { serverId: server.id, tool: tool.name },
      createdAt: now,
      updatedAt: now,
    };
    if ((await registry.insert(skill)) === "slug_taken") {
      report.skipped.push({
        tool: tool.name,
        reason: `A skill named ${shape.slug} already exists`,
      });
      continue;
    }
    total += 1;
    report.added.push(shape.slug);
  }

  for (const [slug, skill] of mine) {
    if (seen.has(slug)) continue;
    await registry.delete(company.id, skill.id);
    report.removed.push(slug);
  }
  return report;
}
