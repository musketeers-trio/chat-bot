/**
 * The name the model sees for a skill. One registered skill is one tool, so its name is its slug.
 * (The `skillSlug__toolName` form of the spec is for servers that expose several tools, see MCP.)
 * Lower case, starts with a letter, 2 to 64 characters: a strict subset of the provider rule
 * `^[a-zA-Z0-9_-]{1,128}$`.
 */
export const SKILL_SLUG = /^[a-z][a-z0-9_]{1,63}$/;

/** A double underscore is reserved for the `server__tool` names of servers with several tools. */
export const isValidSkillSlug = (value: string): boolean =>
  SKILL_SLUG.test(value) && !value.includes("__");

const SENTENCE_END = /[.!?](\s|$)/g;

/**
 * What the model reads to decide whether to use the skill. Quality here decides how well the
 * assistant picks it. Returns advice (never an error): a short description is allowed but weak.
 */
export function descriptionAdvice(description: string): string[] {
  const text = description.trim();
  const sentences = (text.match(SENTENCE_END) ?? []).length;
  const advice: string[] = [];
  if (text.length < 60 || sentences < 2) {
    advice.push(
      "Explica qué hace, cuándo usarla y cuándo no (al menos dos o tres frases). Así el asistente la elige bien.",
    );
  }
  return advice;
}
