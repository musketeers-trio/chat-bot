import { describe, expect, it } from "vitest";

import { moduleInfo } from "./index";

describe("@chatbot/adapters-persistence", () => {
  it("is wired into the workspace and declares its phases", () => {
    expect(moduleInfo.name).toBe("@chatbot/adapters-persistence");
    expect(moduleInfo.builtIn.length).toBeGreaterThan(0);
  });
});
