import { describe, expect, it } from "vitest";

import { moduleInfo } from "./index";

describe("@chatbot/api", () => {
  it("is wired into the workspace and declares its phases", () => {
    expect(moduleInfo.name).toBe("@chatbot/api");
    expect(moduleInfo.builtIn.length).toBeGreaterThan(0);
  });
});
