import {
  asClientEventId,
  asConversationId,
  asEndUserId,
  asInstant,
  asItemId,
  asRunId,
  asTenantId,
  type ClientEvent,
} from "@chatbot/domain";
import { afterEach, describe, expect, it } from "vitest";

import type { ClientEventLog } from "../client-events";

export interface ClientEventLogHarness {
  readonly log: ClientEventLog;
  close(): Promise<void> | void;
}

const A = asTenantId("00000000-0000-4000-8000-0000000000a1");
const B = asTenantId("00000000-0000-4000-8000-0000000000b1");
const CONVERSATION_1 = asConversationId("00000000-0000-4000-8000-0000000000c1");
const CONVERSATION_2 = asConversationId("00000000-0000-4000-8000-0000000000c2");
const ANA = asEndUserId("45");
const LUIS = asEndUserId("46");

const event = (n: number, over: Partial<ClientEvent> = {}): ClientEvent => ({
  id: asClientEventId(`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`),
  key: `key-${String(n)}`,
  tenantId: A,
  at: asInstant(1_000 * n),
  kind: "message.received",
  severity: "info",
  ...over,
});

const PAGE = { page: 1, perPage: 50 };

/**
 * Every `ClientEventLog` adapter must pass this suite (conventions.md, Tests). The company a
 * caller may read is decided by the use case; the log only does what the query says.
 */
export function clientEventLogContract(
  name: string,
  create: () => Promise<ClientEventLogHarness> | ClientEventLogHarness,
): void {
  describe(`ClientEventLog contract: ${name}`, () => {
    let harness: ClientEventLogHarness | undefined;
    const open = async (): Promise<ClientEventLog> => {
      harness = await create();
      return harness.log;
    };
    afterEach(async () => {
      await harness?.close();
      harness = undefined;
    });

    it("lists a company's events newest first, with the total", async () => {
      const log = await open();
      await log.append(event(1));
      await log.append(event(3));
      await log.append(event(2));

      const result = await log.list({ tenantId: A, ...PAGE });

      expect(result.total).toBe(3);
      expect(result.events.map((e) => e.at)).toEqual([3_000, 2_000, 1_000]);
    });

    it("keeps every field it was given and invents none it was not", async () => {
      const log = await open();
      const full = event(1, {
        kind: "skill.failed",
        severity: "error",
        conversationId: CONVERSATION_1,
        runId: asRunId("00000000-0000-4000-8000-0000000000d1"),
        endUserId: ANA,
        itemId: asItemId("00000000-0000-4000-8000-0000000000e1"),
        code: "SKILL_TIMEOUT",
        detail: { tool: "crear_servicio", attempts: 2, retried: true },
      });
      await log.append(full);
      await log.append(event(2));

      const result = await log.list({ tenantId: A, ...PAGE });

      expect(result.events[1]).toEqual(full);
      expect(Object.keys(result.events[0] ?? {}).sort()).toEqual([
        "at",
        "id",
        "key",
        "kind",
        "severity",
        "tenantId",
      ]);
    });

    it("never returns another company's events when asked for one company", async () => {
      const log = await open();
      await log.append(event(1, { tenantId: A }));
      await log.append(event(2, { tenantId: B }));

      const own = await log.list({ tenantId: A, ...PAGE });
      const other = await log.list({ tenantId: B, ...PAGE });

      expect(own.events.map((e) => e.tenantId)).toEqual([A]);
      expect(other.events.map((e) => e.tenantId)).toEqual([B]);
    });

    it("reads every company when no company is named (the platform team's view)", async () => {
      const log = await open();
      await log.append(event(1, { tenantId: A }));
      await log.append(event(2, { tenantId: B }));

      const result = await log.list({ ...PAGE });

      expect(result.total).toBe(2);
    });

    it("filters by person", async () => {
      const log = await open();
      await log.append(event(1, { endUserId: ANA }));
      await log.append(event(2, { endUserId: LUIS }));
      await log.append(event(3));

      const result = await log.list({ tenantId: A, endUserId: ANA, ...PAGE });

      expect(result.events.map((e) => e.endUserId)).toEqual([ANA]);
      expect(result.total).toBe(1);
    });

    it("filters by conversation", async () => {
      const log = await open();
      await log.append(event(1, { conversationId: CONVERSATION_1 }));
      await log.append(event(2, { conversationId: CONVERSATION_2 }));

      const result = await log.list({ tenantId: A, conversationId: CONVERSATION_2, ...PAGE });

      expect(result.events.map((e) => e.conversationId)).toEqual([CONVERSATION_2]);
    });

    it("filters by kind and by severity, each accepting several values", async () => {
      const log = await open();
      await log.append(event(1, { kind: "message.received" }));
      await log.append(event(2, { kind: "run.failed", severity: "error", code: "INTERNAL_ERROR" }));
      await log.append(event(3, { kind: "stream.disconnected", severity: "warn" }));

      const kinds = await log.list({
        tenantId: A,
        kinds: ["run.failed", "stream.disconnected"],
        ...PAGE,
      });
      const problems = await log.list({ tenantId: A, severities: ["warn", "error"], ...PAGE });

      expect(kinds.events.map((e) => e.kind)).toEqual(["stream.disconnected", "run.failed"]);
      expect(problems.events.map((e) => e.severity)).toEqual(["warn", "error"]);
    });

    it("pages the result and still reports the full total", async () => {
      const log = await open();
      for (const n of [1, 2, 3, 4, 5]) await log.append(event(n));

      const second = await log.list({ tenantId: A, page: 2, perPage: 2 });
      const last = await log.list({ tenantId: A, page: 3, perPage: 2 });

      expect(second.total).toBe(5);
      expect(second.events.map((e) => e.at)).toEqual([3_000, 2_000]);
      expect(last.events.map((e) => e.at)).toEqual([1_000]);
    });

    it("does not write an event twice when its key is already there", async () => {
      const log = await open();
      await log.append(event(1, { key: "run.failed:r1" }));
      await log.append(event(2, { key: "run.failed:r1" }));

      const result = await log.list({ tenantId: A, ...PAGE });

      expect(result.total).toBe(1);
      expect(result.events[0]?.at).toBe(1_000);
    });

    it("treats the same key in two companies as two events", async () => {
      const log = await open();
      await log.append(event(1, { key: "same", tenantId: A }));
      await log.append(event(2, { key: "same", tenantId: B }));

      expect((await log.list({ ...PAGE })).total).toBe(2);
    });
  });
}
