import type { RunLimits } from "@chatbot/domain";
import type {
  Clock,
  EventBus,
  IdGenerator,
  LlmProvider,
  Logger,
  Meter,
  Persistence,
  RunConfigurationSource,
  RunLlmResolver,
  SkillExecutor,
  Tracer,
} from "@chatbot/ports";

/** Everything the run engine needs, passed in. No singletons, no framework. */
export interface RunEngineDeps {
  readonly persistence: Persistence;
  /** Serves every run unless `resolveLlm` picks another provider for that run. */
  readonly llm: LlmProvider;
  /** Per-run provider choice (the company's own key). Without it `llm` is always used. */
  readonly resolveLlm?: RunLlmResolver;
  readonly skills: SkillExecutor;
  readonly events: EventBus;
  readonly configurations: RunConfigurationSource;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly tracer: Tracer;
  readonly meter: Meter;
  readonly logger: Logger;
  /** Global ceiling. A bot may lower a limit, never exceed this. */
  readonly limits: RunLimits;
}
