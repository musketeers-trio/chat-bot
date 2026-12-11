export * from "./http-webhook/http-skill-executor";
export * from "./http-webhook/http-skill-invoker";
export * from "./http-webhook/run-tools";

export const moduleInfo = {
  name: "@chatbot/adapters-skills",
  builtIn: ["F3", "F6", "F7"],
} as const;
