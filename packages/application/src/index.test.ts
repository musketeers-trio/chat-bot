import { describe, expect, it } from "vitest";

import { moduleInfo } from "./index";

describe("@chatbot/application", () => {
  it("is wired into the workspace and declares its phases", () => {
    expect(moduleInfo.name).toBe("@chatbot/application");
    expect(moduleInfo.builtIn.length).toBeGreaterThan(0);
  });
});
