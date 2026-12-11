import type { RunLimits } from "@chatbot/domain";
import type { ActivityRecorder } from "../activity";
import type {
  Clock,
  Digest,
  EventBus,
  IdGenerator,
  LlmProvider,
  Logger,
  Meter,
  Persistence,
  RunConfigurationSource,
  RunLlmResolver,
  RunToolsResolver,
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
  /**
   * Per-run extra tools (the company's own skills). They are added to the bot version's tools,
   * which win on a name clash. Without it a run only has the bot version's tools.
   */
  readonly resolveTools?: RunToolsResolver;
  readonly skills: SkillExecutor;
  /** Binds an approval to the exact arguments of the call it is about. */
  readonly digest: Digest;
  readonly events: EventBus;
  readonly configurations: RunConfigurationSource;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly tracer: Tracer;
  readonly meter: Meter;
  readonly logger: Logger;
  /** The activity log: how runs end, which skills fail. Without it nothing is recorded. */
  readonly activity?: ActivityRecorder;
  /** Global ceiling. A bot may lower a limit, never exceed this. */
  readonly limits: RunLimits;
}
