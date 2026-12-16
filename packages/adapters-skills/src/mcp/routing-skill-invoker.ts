import type { SkillInvocation, SkillInvocationResult, SkillInvoker } from "@chatbot/ports";

/** One invoker for every kind of skill: `mcp` goes to the MCP client, the rest to plain HTTP. */
export class RoutingSkillInvoker implements SkillInvoker {
  constructor(private readonly by: { readonly http: SkillInvoker; readonly mcp: SkillInvoker }) {}

  invoke(call: SkillInvocation): Promise<SkillInvocationResult> {
    return call.kind === "mcp" ? this.by.mcp.invoke(call) : this.by.http.invoke(call);
  }
}
