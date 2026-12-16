export * from "./http-webhook/http-skill-executor";
export * from "./http-webhook/http-skill-invoker";
export * from "./http-webhook/run-tools";
export * from "./mcp/mcp-http-client";
export * from "./mcp/mcp-skill-invoker";
export * from "./mcp/routing-skill-invoker";

export const moduleInfo = {
  name: "@chatbot/adapters-skills",
  builtIn: ["F3", "F6", "F7"],
} as const;
