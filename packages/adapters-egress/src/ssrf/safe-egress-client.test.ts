import { EventEmitter } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";

import type { EgressRequest } from "@chatbot/ports";
import { afterEach, describe, expect, it } from "vitest";

import {
  SafeEgressClient,
  type ResolvedAddress,
  type Resolver,
  type Transport,
} from "./safe-egress-client";

const request = (over: Partial<EgressRequest> = {}): EgressRequest => ({
  url: "https://api.example.com/hook",
  headers: { "Content-Type": "application/json" },
  body: '{"a":1}',
  timeoutMs: 2_000,
  maxResponseBytes: 1_000,
  ...over,
});

/** A transport that records how it was called and answers like a server would. */
function fakeTransport(answer: { status: number; body: string } = { status: 200, body: "{}" }) {
  const calls: { protocol: string; options: Record<string, unknown>; sent: string }[] = [];
  const transport: Transport = (protocol, options, onResponse) => {
    const req = new EventEmitter() as EventEmitter & {
      end: (b: Buffer) => void;
      destroy: () => void;
    };
    const call = { protocol, options: options as Record<string, unknown>, sent: "" };
    calls.push(call);
    req.end = (b) => {
      call.sent = b.toString();
      const res = Readable.from([Buffer.from(answer.body)]) as Readable & { statusCode: number };
      res.statusCode = answer.status;
      onResponse(res as never);
    };
    req.destroy = () => undefined;
    return req as never;
  };
  return { transport, calls };
}

const resolver =
  (...ips: string[]): Resolver =>
  () =>
    Promise.resolve(
      ips.map((address): ResolvedAddress => ({ address, family: address.includes(":") ? 6 : 4 })),
    );

describe("SafeEgressClient: what it refuses", () => {
  it("refuses a name that points at a private, loopback or metadata address, without connecting", async () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "192.168.0.5",
      "169.254.169.254",
      "::1",
      "fd00:ec2::254",
      "::ffff:127.0.0.1",
      "100.64.0.9",
    ]) {
      const { transport, calls } = fakeTransport();
      const client = new SafeEgressClient({ resolve: resolver(ip), transport });
      expect([ip, (await client.post(request())).kind]).toEqual([ip, "blocked"]);
      expect(calls).toHaveLength(0);
    }
  });

  it("refuses when ANY of the resolved addresses is not allowed (A and AAAA)", async () => {
    const { transport, calls } = fakeTransport();
    const client = new SafeEgressClient({
      resolve: resolver("93.184.216.34", "10.0.0.1"),
      transport,
    });
    expect((await client.post(request())).kind).toBe("blocked");
    const v6 = new SafeEgressClient({ resolve: resolver("93.184.216.34", "fe80::1"), transport });
    expect((await v6.post(request())).kind).toBe("blocked");
    expect(calls).toHaveLength(0);
  });

  it("refuses IP literals that are not public, and URLs that are not plain https", async () => {
    const { transport, calls } = fakeTransport();
    const client = new SafeEgressClient({ resolve: resolver("93.184.216.34"), transport });
    for (const url of [
      "https://127.0.0.1/x",
      "https://[::1]/x",
      "https://169.254.169.254/latest/meta-data",
      "https://[::ffff:7f00:1]/x",
      "http://api.example.com/x",
      "ftp://api.example.com/x",
      "https://user:pass@api.example.com/x",
      "not a url",
      "file:///etc/passwd",
    ]) {
      expect([url, (await client.post(request({ url }))).kind]).toEqual([url, "blocked"]);
    }
    expect(calls).toHaveLength(0);
  });

  it("reports an unresolvable name as a network failure, not a block", async () => {
    const client = new SafeEgressClient({
      resolve: () => Promise.reject(new Error("ENOTFOUND")),
      transport: fakeTransport().transport,
    });
    expect(await client.post(request())).toMatchObject({ kind: "network" });
    const empty = new SafeEgressClient({
      resolve: resolver(),
      transport: fakeTransport().transport,
    });
    expect(await empty.post(request())).toMatchObject({ kind: "network" });
  });
});

describe("SafeEgressClient: how it connects", () => {
  it("connects to the checked IP while keeping the name for SNI and Host, and sends the body as given", async () => {
    const { transport, calls } = fakeTransport({ status: 201, body: '{"ok":true}' });
    const client = new SafeEgressClient({ resolve: resolver("93.184.216.34"), transport });
    const result = await client.post(request({ url: "https://api.example.com:8443/hook?x=1" }));
    expect(result).toEqual({
      kind: "response",
      status: 201,
      body: '{"ok":true}',
      truncated: false,
    });
    const call = calls[0];
    expect(call?.protocol).toBe("https:");
    expect(call?.options).toMatchObject({
      host: "93.184.216.34",
      port: 8443,
      method: "POST",
      path: "/hook?x=1",
      servername: "api.example.com",
    });
    expect(call?.options["headers"]).toMatchObject({
      Host: "api.example.com:8443",
      "Content-Type": "application/json",
      "Content-Length": "7",
    });
    expect(call?.sent).toBe('{"a":1}');
  });

  it("resolves only once, so the checked address is the one used", async () => {
    let lookups = 0;
    const { transport, calls } = fakeTransport();
    const client = new SafeEgressClient({
      resolve: () => {
        lookups += 1;
        return Promise.resolve([
          { address: lookups === 1 ? "93.184.216.34" : "127.0.0.1", family: 4 as const },
        ]);
      },
      transport,
    });
    await client.post(request());
    expect(lookups).toBe(1);
    expect(calls[0]?.options["host"]).toBe("93.184.216.34");
  });

  it("does not follow a redirect: the 3xx comes back as the answer and nothing else is called", async () => {
    const { transport, calls } = fakeTransport({ status: 302, body: "" });
    const client = new SafeEgressClient({ resolve: resolver("93.184.216.34"), transport });
    expect(await client.post(request())).toMatchObject({ kind: "response", status: 302 });
    expect(calls).toHaveLength(1);
  });

  it("uses the port of an IPv6 literal and the default port otherwise", async () => {
    const { transport, calls } = fakeTransport();
    const client = new SafeEgressClient({ resolve: resolver("93.184.216.34"), transport });
    await client.post(request({ url: "https://[2606:4700:4700::1111]/x" }));
    expect(calls[0]?.options).toMatchObject({ host: "2606:4700:4700::1111", port: 443, family: 6 });
    expect(calls[0]?.options).not.toHaveProperty("servername");
  });
});

describe("SafeEgressClient: real connections (development mode, local server)", () => {
  let server: http.Server | undefined;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
    server = undefined;
  });

  const listen = async (handler: http.RequestListener) => {
    server = http.createServer(handler);
    await new Promise<void>((r) => server?.listen(0, "127.0.0.1", r));
    return (server.address() as AddressInfo).port;
  };
  const local = () => new SafeEgressClient({ allowLocal: true });

  it("is refused for local addresses unless development mode is on", async () => {
    const port = await listen((_q, s) => s.end("hi"));
    const strict = new SafeEgressClient();
    expect((await strict.post(request({ url: `http://127.0.0.1:${String(port)}/` }))).kind).toBe(
      "blocked",
    );
    expect((await strict.post(request({ url: `https://127.0.0.1:${String(port)}/` }))).kind).toBe(
      "blocked",
    );
  });

  it("does the whole round trip: method, path, headers and body arrive, the answer comes back", async () => {
    let seen = { method: "", url: "", host: "", type: "", body: "" };
    const port = await listen((q, s) => {
      const parts: Buffer[] = [];
      q.on("data", (c: Buffer) => parts.push(c));
      q.on("end", () => {
        seen = {
          method: q.method ?? "",
          url: q.url ?? "",
          host: q.headers.host ?? "",
          type: String(q.headers["content-type"]),
          body: Buffer.concat(parts).toString(),
        };
        s.writeHead(200, { "Content-Type": "application/json" });
        s.end('{"id":42}');
      });
    });
    const result = await local().post(
      request({ url: `http://127.0.0.1:${String(port)}/a/b?c=1`, body: '{"x":"ñ"}' }),
    );
    expect(result).toEqual({ kind: "response", status: 200, body: '{"id":42}', truncated: false });
    expect(seen).toEqual({
      method: "POST",
      url: "/a/b?c=1",
      host: `127.0.0.1:${String(port)}`,
      type: "application/json",
      body: '{"x":"ñ"}',
    });
  });

  it("returns only the response headers asked for, by lower case name", async () => {
    const port = await listen((_q, s) => {
      s.writeHead(200, { "Mcp-Session-Id": "abc", "X-Other": "no" });
      s.end("{}");
    });
    const url = `http://127.0.0.1:${String(port)}/`;
    const asked = await local().post(
      request({ url, responseHeaders: ["mcp-session-id", "content-type"] }),
    );
    expect(asked).toEqual({
      kind: "response",
      status: 200,
      body: "{}",
      truncated: false,
      headers: { "mcp-session-id": "abc" },
    });
    const plain = await local().post(request({ url }));
    expect(plain.kind === "response" && "headers" in plain).toBe(false);
  });

  it("cuts a long answer at the limit and says so", async () => {
    const port = await listen((_q, s) => s.end("x".repeat(5_000)));
    const result = await local().post(
      request({ url: `http://127.0.0.1:${String(port)}/`, maxResponseBytes: 100 }),
    );
    expect(result).toMatchObject({ kind: "response", status: 200, truncated: true });
    expect(result.kind === "response" && result.body).toHaveLength(100);
  });

  it("gives up on a server that never answers", async () => {
    const port = await listen(() => undefined);
    const started = Date.now();
    expect(
      await local().post(request({ url: `http://127.0.0.1:${String(port)}/`, timeoutMs: 150 })),
    ).toEqual({ kind: "timeout" });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("does not follow a redirect to another place", async () => {
    let hits = 0;
    const port = await listen((q, s) => {
      hits += 1;
      if (q.url === "/start") {
        s.writeHead(302, { Location: "/other" });
        s.end();
      } else s.end("other");
    });
    const result = await local().post(request({ url: `http://127.0.0.1:${String(port)}/start` }));
    expect(result).toMatchObject({ kind: "response", status: 302 });
    expect(hits).toBe(1);
  });

  it("reports a refused connection as a network failure that names no internals", async () => {
    const port = await listen((_q, s) => s.end());
    server?.close();
    const result = await local().post(request({ url: `http://127.0.0.1:${String(port)}/` }));
    expect(result).toEqual({ kind: "network", reason: "Could not connect" });
  });
});

describe("SafeEgressClient: methods", () => {
  const client = (transport: Transport) =>
    new SafeEgressClient({ resolve: resolver("93.184.216.34"), transport });

  it("keeps sending POST from post(), as before", async () => {
    const { transport, calls } = fakeTransport();
    await client(transport).post(request());
    expect(calls[0]?.options["method"]).toBe("POST");
    expect(calls[0]?.sent).toBe('{"a":1}');
  });

  it("request() sends the method it is given, to the checked address", async () => {
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"] as const) {
      const { transport, calls } = fakeTransport();
      const result = await client(transport).request(request({ method, body: "" }));
      expect([method, result.kind]).toEqual([method, "response"]);
      expect(calls[0]?.options["method"]).toBe(method);
      expect(calls[0]?.options["host"]).toBe("93.184.216.34");
    }
  });

  it("does not send a body or Content-Length with GET and DELETE", async () => {
    for (const method of ["GET", "DELETE"] as const) {
      const { transport, calls } = fakeTransport();
      await client(transport).request(request({ method, body: '{"ignored":true}' }));
      const headers = calls[0]?.options["headers"] as Record<string, string>;
      expect(calls[0]?.sent).toBe("");
      expect(headers["Content-Length"]).toBeUndefined();
    }
  });

  it("refuses a method outside the allowed set without connecting", async () => {
    const { transport, calls } = fakeTransport();
    const result = await client(transport).request(request({ method: "TRACE" as never }));
    expect(result.kind).toBe("blocked");
    expect(calls).toHaveLength(0);
  });

  it("applies the same destination policy to every method", async () => {
    const { transport, calls } = fakeTransport();
    const blockedClient = new SafeEgressClient({ resolve: resolver("10.0.0.1"), transport });
    expect((await blockedClient.request(request({ method: "GET", body: "" }))).kind).toBe(
      "blocked",
    );
    expect(calls).toHaveLength(0);
  });
});
