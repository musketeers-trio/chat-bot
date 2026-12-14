import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

const TSX = fileURLToPath(new URL("../../../../node_modules/.bin/tsx", import.meta.url));
const WORKER = fileURLToPath(new URL("../testing/crash-worker.ts", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "strands-kill-"));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Runs the worker as its own process and resolves with what it printed once `until` matches. */
function launch(mode: string, dataDir: string, tenantFile: string) {
  const child = spawn(TSX, [WORKER, mode, dataDir, tenantFile], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
  const waitFor = (text: string, ms = 60_000) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`timeout waiting for ${text}\n${out}\n${err}`));
      }, ms);
      const poll = setInterval(() => {
        if (out.includes(text)) {
          clearTimeout(timer);
          clearInterval(poll);
          resolve();
        }
      }, 50);
    });
  const exited = new Promise<number | null>((resolve) =>
    child.on("exit", (code) => {
      resolve(code);
    }),
  );
  return { child, waitFor, exited, output: () => out, errors: () => err };
}

describe("a worker killed for real (S5)", () => {
  it("is replaced by another process that settles the run without repeating the effect", async () => {
    const dataDir = join(scratch, "db");
    const tenantFile = join(scratch, "tenant.json");

    const first = launch("crash", dataDir, tenantFile);
    await first.waitFor("EFFECT_APPLIED");
    first.child.kill("SIGKILL");
    expect(await first.exited).toBeNull();

    const second = launch("recover", dataDir, tenantFile);
    await second.waitFor("RECOVERED");
    expect(await second.exited).toBe(0);

    const tenant = JSON.parse(readFileSync(tenantFile, "utf8")) as {
      effects: unknown[];
      invocations: number;
    };
    expect(tenant.effects).toHaveLength(1);
    expect(tenant.invocations).toBe(2);
    const recovered = /RECOVERED (.*)/.exec(second.output())?.[1] ?? "";
    expect(JSON.parse(recovered)).toEqual({ text: "Servicio creado", modelCalls: 1 });
  }, 120_000);
});
