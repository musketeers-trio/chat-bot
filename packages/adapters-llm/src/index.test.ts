import { describe, expect, it } from "vitest";

import { moduleInfo } from "./index";

describe("@chatbot/adapters-llm", () => {
  it("is wired into the workspace and declares its phases", () => {
    expect(moduleInfo.name).toBe("@chatbot/adapters-llm");
    expect(moduleInfo.builtIn.length).toBeGreaterThan(0);
  });
});
