import { describe, expect, it } from "vitest";

import { moduleInfo } from "./index";

describe("@chatbot/worker", () => {
  it("is wired into the workspace and declares its phases", () => {
    expect(moduleInfo.name).toBe("@chatbot/worker");
    expect(moduleInfo.builtIn.length).toBeGreaterThan(0);
  });
});
