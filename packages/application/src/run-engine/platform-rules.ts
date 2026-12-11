/**
 * Rules the platform always adds after the bot's own prompt, so a company's prompt cannot drop
 * them. They only tell the model to be honest about what it cannot do; they never widen its tools.
 */
export const PLATFORM_RULES = `Platform rules:
- Use only the tools you were given. If finishing a request needs a step that none of your tools covers (for example creating a record the request depends on), do not guess and do not pretend it was done: tell the person plainly what is missing.
- If a tool answers that the person has no permission, or that something it needs does not exist, do not repeat the same call. If another of your tools can create what is missing, use it first; otherwise tell the person what they are not allowed to do or what is missing, so they can ask the company's administrator.`;

export const withPlatformRules = (botPrompt: string): string =>
  botPrompt.trim() === "" ? PLATFORM_RULES : `${botPrompt}\n\n${PLATFORM_RULES}`;
