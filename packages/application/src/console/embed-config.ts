import { err, ok } from "@chatbot/domain";
import type { EmbedConfigRecord, EmbedTheme } from "@chatbot/ports";

import { invalid, notFound, ownCompany } from "./guards";
import type { Actor, ConsoleDeps, Outcome } from "./types";

const THEMES: readonly EmbedTheme[] = ["light", "dark", "auto"];
const MAX_GREETING = 280;
const MAX_ORIGINS = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Control characters have no place in a line of text the chat prints.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);
// A public host name: dot-separated labels ending in a letters-only label. No bare names, no IPs.
const PUBLIC_HOST = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;

// scheme://host[:port], nothing else: no credentials, path, query or fragment. A single "/" at the
// end is tolerated (what people paste from an address bar).
const ORIGIN = /^(https?):\/\/([a-z0-9.-]+)(?::(\d{1,5}))?\/?$/i;
const DEFAULT_PORT: Readonly<Record<string, number>> = { http: 80, https: 443 };

/**
 * The origin a company lists, in its one stored form: `https://host[:port]`, lower case, as a
 * browser writes it in the `Origin` header (a default port is left out). `http://` is accepted only
 * for `localhost` and `127.0.0.1`, and only when local origins are allowed (development).
 * Wildcards, paths, credentials and IP addresses are refused: an origin is a whole site the company
 * controls, never a pattern.
 */
export function normalizeOrigin(raw: unknown, allowLocal: boolean): string | undefined {
  if (typeof raw !== "string" || raw.length > 255) return undefined;
  const match = ORIGIN.exec(raw);
  if (match === null) return undefined;
  const scheme = (match[1] ?? "").toLowerCase();
  const host = (match[2] ?? "").toLowerCase();
  const port = match[3] === undefined ? undefined : Number(match[3]);
  if (port !== undefined && (port < 1 || port > 65_535)) return undefined;

  const local = LOCAL_HOSTS.has(host);
  if (scheme === "http" ? !(allowLocal && local) : local ? !allowLocal : !PUBLIC_HOST.test(host)) {
    return undefined;
  }
  const keepPort = port !== undefined && port !== DEFAULT_PORT[scheme];
  return `${scheme}://${host}${keepPort ? `:${String(port)}` : ""}`;
}

function themeOf(raw: unknown): EmbedTheme | undefined {
  return THEMES.find((t) => t === raw);
}

function greetingOf(raw: unknown): string | undefined {
  return typeof raw === "string" && raw.length <= MAX_GREETING && !CONTROL.test(raw)
    ? raw
    : undefined;
}

function originsOf(raw: unknown, allowLocal: boolean): readonly string[] | undefined {
  if (!Array.isArray(raw) || raw.length > MAX_ORIGINS) return undefined;
  const origins: string[] = [];
  for (const item of raw as unknown[]) {
    const origin = normalizeOrigin(item, allowLocal);
    if (origin === undefined) return undefined;
    if (!origins.includes(origin)) origins.push(origin);
  }
  return origins;
}

const defaults = (companyId: string): EmbedConfigRecord => ({
  companyId,
  theme: "auto",
  greeting: "",
  allowedOrigins: [],
  updatedAt: 0,
});

/** The signed-in company's configuration. Until it saves one, nothing is allowed anywhere. */
export async function getEmbedConfig(deps: ConsoleDeps, actor: Actor): Outcome<EmbedConfigRecord> {
  const company = await ownCompany(deps.store, actor);
  if (!company.ok) return company;
  return ok((await deps.store.getEmbedConfig(company.value.id)) ?? defaults(company.value.id));
}

/**
 * Replaces the signed-in company's configuration as a whole. The list is what makes the chat
 * usable on a site: an empty list switches it off everywhere.
 */
export async function saveEmbedConfig(
  deps: ConsoleDeps,
  actor: Actor,
  input: { readonly theme: unknown; readonly greeting: unknown; readonly allowedOrigins: unknown },
): Outcome<EmbedConfigRecord> {
  const company = await ownCompany(deps.store, actor);
  if (!company.ok) return company;
  if (company.value.status !== "approved")
    return err(invalid("The company is not active", "company"));

  const theme = themeOf(input.theme);
  if (theme === undefined) return err(invalid("The theme is not valid", "theme"));
  const greeting = greetingOf(input.greeting);
  if (greeting === undefined) {
    return err(
      invalid(
        `The greeting must be a text of at most ${String(MAX_GREETING)} characters`,
        "greeting",
      ),
    );
  }
  const allowedOrigins = originsOf(input.allowedOrigins, deps.allowLocalOrigins === true);
  if (allowedOrigins === undefined) {
    return err(
      invalid(
        `allowed_origins must be a list of at most ${String(MAX_ORIGINS)} https origins such as https://app.example.com`,
        "allowed_origins",
      ),
    );
  }

  const next: EmbedConfigRecord = {
    companyId: company.value.id,
    theme,
    greeting,
    allowedOrigins,
    updatedAt: deps.clock.now(),
  };
  await deps.store.saveEmbedConfig(next);
  // Who and when, never the origins or the greeting.
  await deps.store.appendLog({
    id: deps.ids.next(),
    at: next.updatedAt,
    text: `${company.value.name} actualizó la configuración del chat embebido`,
  });
  return ok(next);
}

/** What the iframe page needs to frame itself. Only for an approved company; anything else is 404. */
export async function embedConfigOfCompany(
  deps: ConsoleDeps,
  companyId: string,
): Outcome<EmbedConfigRecord> {
  if (!UUID.test(companyId)) return err(notFound("Company"));
  const company = await deps.store.getCompany(companyId);
  if (company?.status !== "approved") return err(notFound("Company"));
  return ok((await deps.store.getEmbedConfig(companyId)) ?? defaults(companyId));
}

/**
 * The look of the chat as the company set it in its profile (the Studio screen). Every field is
 * optional: one that is missing or not safe is left out, and the page falls back to its default.
 * Only the shape is checked here (the page owns the list of costumes and colors it knows).
 */
export interface EmbedAppearance {
  readonly name?: string;
  readonly accent?: string;
  readonly header?: string;
  readonly costume?: string;
  readonly season?: string;
  readonly tone?: string;
  readonly subtitle?: string;
  readonly starters?: readonly string[];
}

const MAX_NAME = 40;
const MAX_SUBTITLE = 280;
const MAX_STARTERS = 6;
const MAX_STARTER = 80;
// A word the page matches against its own list: never anything that could reach a style or a path.
const WORD = /^[a-z][a-z0-9_-]{0,23}$/;
// A six-digit hex color only: the page puts it in a style.
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

const lineOf = (raw: unknown, max: number): string | undefined =>
  typeof raw === "string" && raw.trim() !== "" && raw.length <= max && !CONTROL.test(raw)
    ? raw
    : undefined;

const wordOf = (raw: unknown): string | undefined =>
  typeof raw === "string" && WORD.test(raw) ? raw : undefined;

function startersOf(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_STARTERS) return undefined;
  const lines = (raw as unknown[]).map((item) => lineOf(item, MAX_STARTER));
  return lines.every((line) => line !== undefined) ? lines : undefined;
}

/**
 * The account whose profile is the company's: the one that registered it, or the earliest active
 * one when that account is disabled. Another company's account is never read.
 */
async function profileOwner(deps: ConsoleDeps, companyId: string, adminEmail: string) {
  const registrant = await deps.store.findUserByEmail(adminEmail);
  if (registrant?.companyId === companyId && registrant.disabledAt === undefined) return registrant;
  return (await deps.store.listUsers())
    .filter((u) => u.companyId === companyId && u.disabledAt === undefined)
    .sort((a, b) => a.createdAt - b.createdAt)[0];
}

/**
 * What the chat wears, read from the company's saved profile. Public like the rest of the page's
 * data, so only the look is exposed: never the person's own name, voice, wake word or preferences.
 */
export async function embedAppearanceOfCompany(
  deps: ConsoleDeps,
  companyId: string,
): Outcome<EmbedAppearance> {
  if (!UUID.test(companyId)) return err(notFound("Company"));
  const company = await deps.store.getCompany(companyId);
  if (company?.status !== "approved") return err(notFound("Company"));
  const owner = await profileOwner(deps, companyId, company.adminEmail);
  const saved = owner === undefined ? undefined : await deps.store.getSettings(owner.id);
  if (saved === undefined) return ok({});

  const name = lineOf(saved["name"], MAX_NAME);
  const accent =
    typeof saved["accent"] === "string" && HEX_COLOR.test(saved["accent"])
      ? saved["accent"]
      : undefined;
  const header = wordOf(saved["header"]);
  const costume = wordOf(saved["costume"]);
  const season = wordOf(saved["season"]);
  const tone = wordOf(saved["tone"]);
  const subtitle = lineOf(saved["subtitle"], MAX_SUBTITLE);
  const starters = startersOf(saved["starters"]);
  return ok({
    ...(name === undefined ? {} : { name }),
    ...(accent === undefined ? {} : { accent }),
    ...(header === undefined ? {} : { header }),
    ...(costume === undefined ? {} : { costume }),
    ...(season === undefined ? {} : { season }),
    ...(tone === undefined ? {} : { tone }),
    ...(subtitle === undefined ? {} : { subtitle }),
    ...(starters === undefined ? {} : { starters }),
  });
}

/** Whether this company lists exactly this origin. */
export async function originAllowedFor(
  deps: ConsoleDeps,
  companyId: string,
  origin: string,
): Promise<boolean> {
  const config = await deps.store.getEmbedConfig(companyId);
  return config?.allowedOrigins.includes(origin) === true;
}
