import { domainError, err, ok, type Run } from "@chatbot/domain";
import type {
  CompanyOfRun,
  ConsoleStore,
  LlmProvider,
  RunLlmResolver,
  SecretBox,
} from "@chatbot/ports";

import { GeminiProvider } from "../gemini";

export interface ByokResolverDeps {
  readonly store: ConsoleStore;
  /** Which company a run belongs to (see `CompanyOfRun`). */
  readonly companyOf: CompanyOfRun;
  /** Opens the companies' stored keys. Without it a stored key cannot be used. */
  readonly secrets?: SecretBox;
  /**
   * The platform's own provider. Used only for chat in a company's own console and for threads
   * that belong to no company (the original MVP chat). Never for calls made with a company's API
   * key: those need the company's own provider (hard rule 1: no platform key fallback).
   */
  readonly platform: LlmProvider;
}

const notConfigured = (message: string) => domainError("LLM_NOT_CONFIGURED", message, "tenant");

/** Providers that have an adapter today. */
const SUPPORTED = new Set(["google"]);

/**
 * Picks the model provider for a run from the company's own key (BYOK).
 *
 * `companyOf` says whose run it is. No company means the original MVP chat, which uses the
 * platform provider. In a thread opened for one app, the app's chosen provider must be the one the
 * company connected.
 */
export function createByokResolver(deps: ByokResolverDeps): RunLlmResolver {
  return async (run: Run) => {
    const owner = await deps.companyOf(run);
    if (owner === undefined) return ok({ llm: deps.platform });
    const { companyId, viaConsole: fromConsole } = owner;

    const company = await deps.store.getCompany(companyId);
    const sealed = await deps.store.getByokSecret(companyId);
    const byok = company?.byok ?? null;

    if (byok === null || sealed === undefined) {
      // In its own console a company can still try the assistant with the platform's provider.
      if (fromConsole) return ok({ llm: deps.platform });
      return err(
        notConfigured(
          byok === null
            ? "Connect your AI provider in the console before calling the API"
            : "Your provider key is not stored: enter it again in the console",
        ),
      );
    }
    // A thread opened for one app answers with the provider that app chose. The key is still the
    // company's own (one per company): an app that chose another provider has none to use.
    const app =
      owner.appId === undefined ? undefined : await deps.store.getApp(companyId, owner.appId);
    const chosen = app?.config.ai ?? null;
    if (chosen !== null && chosen !== byok.provider) {
      return err(
        notConfigured(
          `This app uses ${chosen}, but the company's connected provider is ${byok.provider}. Connect ${chosen} or choose ${byok.provider} for the app.`,
        ),
      );
    }
    if (!SUPPORTED.has(byok.provider)) {
      return err(
        notConfigured(`The ${byok.provider} provider is not supported yet. Use a Google key.`),
      );
    }
    if (deps.secrets === undefined) {
      return err(
        domainError("INTERNAL_ERROR", "Secret storage is not configured on the server", "platform"),
      );
    }
    let apiKey: string;
    try {
      apiKey = deps.secrets.open(sealed, companyId);
    } catch {
      return err(
        domainError("INTERNAL_ERROR", "The stored provider key could not be opened", "platform"),
      );
    }
    return ok({ llm: new GeminiProvider({ apiKey }), model: byok.model });
  };
}
