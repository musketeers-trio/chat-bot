import { describe, expect, it } from "vitest";

import { moduleInfo } from "./index";

describe("@chatbot/domain", () => {
  it("is wired into the workspace and declares its phases", () => {
    expect(moduleInfo.name).toBe("@chatbot/domain");
    expect(moduleInfo.builtIn.length).toBeGreaterThan(0);
  });
});
