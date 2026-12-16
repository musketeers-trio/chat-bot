/**
 * Outbound HTTP to a URL a tenant controls. Everything that calls such a URL (skills, webhooks,
 * discovery) takes this port: no adapter may open its own connection to a tenant host.
 */
export type EgressMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface EgressRequest {
  /** Defaults to `POST`. GET and DELETE never carry a body. */
  readonly method?: EgressMethod;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly timeoutMs: number;
  /** The response body is cut after this many bytes (and flagged `truncated`). */
  readonly maxResponseBytes: number;
  /** Response headers to return (lower case names). Without it, `headers` is left out. */
  readonly responseHeaders?: readonly string[];
}

export type EgressResult =
  | {
      readonly kind: "response";
      readonly status: number;
      readonly body: string;
      readonly truncated: boolean;
      /** Only the asked-for `responseHeaders` that came back, by lower case name. */
      readonly headers?: Readonly<Record<string, string>>;
    }
  /** The destination was refused by policy. Never retried. */
  | { readonly kind: "blocked"; readonly reason: string }
  | { readonly kind: "timeout" }
  /** Could not connect or the connection failed. `reason` is safe to show: no internal detail. */
  | { readonly kind: "network"; readonly reason: string };

export interface EgressHttpClient {
  /** Sends the request with its method (POST when none). Redirects are never followed. */
  request(request: EgressRequest): Promise<EgressResult>;
  /** Shorthand for `request` with method POST: webhooks and signed skills. */
  post(request: EgressRequest): Promise<EgressResult>;
}

/** Standard Webhooks signing headers for one delivery. */
export interface WebhookSigner {
  sign(input: {
    readonly secret: string;
    /** Stable across retries, so the receiver can use it as an idempotency key. */
    readonly id: string;
    readonly timestampSeconds: number;
    readonly payload: string;
  }): Readonly<Record<string, string>>;
}

/** Makes a new signing secret (`whsec_...`). Randomness lives here, not in the application. */
export interface SigningSecretGenerator {
  generate(): string;
}
