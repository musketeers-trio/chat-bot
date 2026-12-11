import { describe, expect, it } from "vitest";

import { isClientEventKind, isClientEventSeverity } from "./client-event";

describe("client event vocabulary", () => {
  it("accepts only the kinds the platform knows", () => {
    expect(isClientEventKind("message.received")).toBe(true);
    expect(isClientEventKind("stream.disconnected")).toBe(true);
    expect(isClientEventKind("message.deleted")).toBe(false);
    expect(isClientEventKind("")).toBe(false);
    expect(isClientEventKind(undefined)).toBe(false);
  });

  it("accepts only info, warn and error as a severity", () => {
    expect(isClientEventSeverity("warn")).toBe(true);
    expect(isClientEventSeverity("fatal")).toBe(false);
    expect(isClientEventSeverity(3)).toBe(false);
  });
});
