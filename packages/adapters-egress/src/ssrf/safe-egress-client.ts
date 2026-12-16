import { lookup as dnsLookup } from "node:dns/promises";
import http, { type ClientRequest, type IncomingMessage, type RequestOptions } from "node:http";
import https from "node:https";
import { isIP } from "node:net";

import type { EgressHttpClient, EgressRequest, EgressResult } from "@chatbot/ports";

import { isBlockedAddress } from "./address-policy";

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}
export type Resolver = (hostname: string) => Promise<readonly ResolvedAddress[]>;
export type Transport = (
  protocol: "http:" | "https:",
  options: RequestOptions,
  onResponse: (response: IncomingMessage) => void,
) => ClientRequest;

export interface SafeEgressOptions {
  readonly resolve?: Resolver;
  readonly transport?: Transport;
  /**
   * DEVELOPMENT ONLY. Allows plain http and loopback or private addresses, so a skill can be
   * tried against a server on this machine. The composition root refuses it in production.
   */
  readonly allowLocal?: boolean;
}

const defaultResolve: Resolver = async (hostname) =>
  (await dnsLookup(hostname, { all: true, order: "verbatim" })).map((a) => ({
    address: a.address,
    family: a.family === 6 ? 6 : 4,
  }));

const defaultTransport: Transport = (protocol, options, onResponse) =>
  protocol === "https:" ? https.request(options, onResponse) : http.request(options, onResponse);

const TLS_CODES = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "EPROTO",
]);

const METHODS: ReadonlySet<string> = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const BODYLESS: ReadonlySet<string> = new Set(["GET", "DELETE"]);

const blocked = (reason: string): EgressResult => ({ kind: "blocked", reason });

/** The asked-for headers that came back, as single strings. `undefined` when none were asked. */
function pickHeaders(
  response: IncomingMessage,
  names: readonly string[] | undefined,
): Record<string, string> | undefined {
  if (names === undefined) return undefined;
  const out: Record<string, string> = {};
  for (const name of names) {
    const value = response.headers[name.toLowerCase()];
    if (typeof value === "string") out[name.toLowerCase()] = value;
    else if (Array.isArray(value)) out[name.toLowerCase()] = value.join(", ");
  }
  return out;
}

/**
 * The only way the platform calls a URL a tenant controls.
 *
 *  - HTTPS only, no credentials in the URL, no redirects (a 3xx is returned as it is).
 *  - Every address the name resolves to (A and AAAA) must be allowed; if any one is not, the call
 *    is refused.
 *  - The connection goes to the **address that was checked**, with the original name as SNI and
 *    `Host`, so a DNS answer that changes between the check and the connection cannot redirect it
 *    (DNS rebinding). The certificate is still verified against the name.
 *  - The response is read up to a byte limit and the whole call has a deadline.
 */
export class SafeEgressClient implements EgressHttpClient {
  private readonly resolve: Resolver;
  private readonly transport: Transport;
  private readonly allowLocal: boolean;

  constructor(options: SafeEgressOptions = {}) {
    this.resolve = options.resolve ?? defaultResolve;
    this.transport = options.transport ?? defaultTransport;
    this.allowLocal = options.allowLocal ?? false;
  }

  post(request: EgressRequest): Promise<EgressResult> {
    return this.request({ ...request, method: "POST" });
  }

  async request(request: EgressRequest): Promise<EgressResult> {
    const method = request.method ?? "POST";
    if (!METHODS.has(method)) return blocked("The method is not allowed");
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return blocked("The URL is not valid");
    }
    const protocol = url.protocol;
    if (protocol !== "https:" && !(this.allowLocal && protocol === "http:")) {
      return blocked("Only https URLs are allowed");
    }
    if (url.username !== "" || url.password !== "")
      return blocked("The URL must not carry credentials");
    const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
    if (host === "") return blocked("The URL has no host");

    let addresses: readonly ResolvedAddress[];
    if (isIP(host) !== 0) {
      addresses = [{ address: host, family: isIP(host) === 6 ? 6 : 4 }];
    } else {
      try {
        addresses = await this.resolve(host);
      } catch {
        return { kind: "network", reason: "The host name could not be resolved" };
      }
    }
    const first = addresses[0];
    if (first === undefined)
      return { kind: "network", reason: "The host name could not be resolved" };
    if (!this.allowLocal && addresses.some((a) => isBlockedAddress(a.address))) {
      return blocked("The destination is not allowed");
    }

    return this.send(request, url, protocol, host, first);
  }

  private send(
    request: EgressRequest,
    url: URL,
    protocol: "http:" | "https:",
    host: string,
    target: ResolvedAddress,
  ): Promise<EgressResult> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (result: EgressResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };

      const method = request.method ?? "POST";
      const body = BODYLESS.has(method) ? Buffer.alloc(0) : Buffer.from(request.body, "utf8");
      const options: RequestOptions & { servername?: string } = {
        host: target.address,
        family: target.family,
        port: url.port === "" ? (protocol === "https:" ? 443 : 80) : Number(url.port),
        method,
        path: `${url.pathname}${url.search}`,
        agent: false,
        headers: {
          ...request.headers,
          Host: url.host,
          ...(BODYLESS.has(method) ? {} : { "Content-Length": String(body.length) }),
          Connection: "close",
        },
        // SNI and certificate check use the name, not the address we connect to.
        ...(isIP(host) === 0 ? { servername: host } : {}),
      };

      const req = this.transport(protocol, options, (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        const finish = (): void => {
          const headers = pickHeaders(response, request.responseHeaders);
          done({
            kind: "response",
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
            truncated,
            ...(headers === undefined ? {} : { headers }),
          });
        };
        response.on("data", (chunk: Buffer) => {
          const room = request.maxResponseBytes - size;
          if (chunk.length > room) {
            if (room > 0) chunks.push(chunk.subarray(0, room));
            size = request.maxResponseBytes;
            truncated = true;
            response.destroy();
            finish();
            return;
          }
          chunks.push(chunk);
          size += chunk.length;
        });
        response.on("end", finish);
        response.on("error", () => {
          if (truncated) finish();
          else done({ kind: "network", reason: "The connection was interrupted" });
        });
      });

      const timer = setTimeout(() => {
        done({ kind: "timeout" });
        req.destroy();
      }, request.timeoutMs);

      req.on("error", (error: NodeJS.ErrnoException) => {
        const code = error.code ?? "";
        done({
          kind: "network",
          reason: TLS_CODES.has(code)
            ? "The TLS certificate could not be verified"
            : "Could not connect",
        });
      });
      req.end(body);
    });
  }
}
