import type { JsonValue } from "@chatbot/domain";

/**
 * A company's MCP server: one URL whose tools the platform discovers and offers as skills
 * (`serverSlug__tool`). The server answers the platform as an MCP client over Streamable HTTP.
 */
export interface McpServerRecord {
  readonly id: string;
  readonly companyId: string;
  /** Prefix of its tools' names. Unique within the company. */
  readonly slug: string;
  /** The MCP endpoint (HTTPS). */
  readonly url: string;
  /** The access token the server expects as `Authorization: Bearer`, sealed. `null`: none. */
  readonly sealedToken: string | null;
  /**
   * The company's platform API key used as the access token, instead of a token of its own.
   * `sealedToken` then holds a copy of that key's secret, and is `null` while the key is
   * revoked or switched off for MCP: the server is paused and its tools are not called.
   */
  readonly apiKeyId: string | null;
  /** The protocol revision the server spoke at the last discovery, so calls skip the probing. */
  readonly protocolVersion: string | null;
  /** When the tools were last read from the server. */
  readonly syncedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface McpServerRegistry {
  /** By slug. */
  list(companyId: string): Promise<readonly McpServerRecord[]>;
  get(companyId: string, id: string): Promise<McpServerRecord | undefined>;
  /** `slug_taken` when the company already has a server with that slug. */
  insert(server: McpServerRecord): Promise<"created" | "slug_taken">;
  /** Replaces every field of an existing server except its id, company and slug. */
  update(server: McpServerRecord): Promise<void>;
  /** Also removes the skills that came from it. */
  delete(companyId: string, id: string): Promise<void>;
}

/** One tool as the server describes it. Untrusted: it is checked before it becomes a skill. */
export interface McpToolInfo {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonValue;
}

export type McpDiscovery =
  | {
      readonly ok: true;
      /** The revision both sides agreed on. */
      readonly protocolVersion: string;
      readonly tools: readonly McpToolInfo[];
    }
  /** `reason` is safe to show to the company: no internal detail. */
  | { readonly ok: false; readonly reason: string };

/** Reads the tools of an MCP server (`tools/list`, every page). Failures are returned, never thrown. */
export interface McpToolLister {
  listTools(input: {
    readonly url: string;
    readonly bearerToken?: string;
    readonly timeoutMs: number;
  }): Promise<McpDiscovery>;
}
