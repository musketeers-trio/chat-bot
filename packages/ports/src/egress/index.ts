/**
 * Outbound HTTP to a URL a tenant controls. Everything that calls such a URL (skills, webhooks,
 * discovery) takes this port: no adapter may open its own connection to a tenant host.
 */
export interface EgressRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly timeoutMs: number;
  /** The response body is cut after this many bytes (and flagged `truncated`). */
  readonly maxResponseBytes: number;
}

export type EgressResult =
  | {
      readonly kind: "response";
      readonly status: number;
      readonly body: string;
      readonly truncated: boolean;
    }
  /** The destination was refused by policy. Never retried. */
  | { readonly kind: "blocked"; readonly reason: string }
  | { readonly kind: "timeout" }
  /** Could not connect or the connection failed. `reason` is safe to show: no internal detail. */
  | { readonly kind: "network"; readonly reason: string };

export interface EgressHttpClient {
  /** POST only: skills and webhooks never need another method. Redirects are never followed. */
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
