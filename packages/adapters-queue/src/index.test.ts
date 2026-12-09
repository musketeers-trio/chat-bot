import { describe, expect, it } from "vitest";

import { moduleInfo } from "./index";

describe("@chatbot/adapters-queue", () => {
  it("is wired into the workspace and declares its phases", () => {
    expect(moduleInfo.name).toBe("@chatbot/adapters-queue");
    expect(moduleInfo.builtIn.length).toBeGreaterThan(0);
  });
});
