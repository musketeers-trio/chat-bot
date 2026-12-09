import { describe, expect, it } from "vitest";

import { moduleInfo } from "./index";

describe("@chatbot/adapters-skills", () => {
  it("is wired into the workspace and declares its phases", () => {
    expect(moduleInfo.name).toBe("@chatbot/adapters-skills");
    expect(moduleInfo.builtIn.length).toBeGreaterThan(0);
  });
});
