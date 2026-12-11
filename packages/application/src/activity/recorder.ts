import {
  asClientEventId,
  type ClientEvent,
  type ConversationId,
  type EndUserId,
} from "@chatbot/domain";
import type { ClientEventLog, Clock, IdGenerator, Logger, Persistence } from "@chatbot/ports";

/** What a caller says happened. The recorder adds the id, the time and, when needed, the person. */
export type ActivityInput = Omit<ClientEvent, "id" | "at" | "conversationId" | "endUserId"> & {
  readonly conversationId: ConversationId;
  /** When the caller already knows who is talking. Otherwise the recorder looks it up. */
  readonly endUserId?: EndUserId;
};

export interface ActivityRecorder {
  /**
   * Writes one line of the activity log. It NEVER throws: a log that cannot be written must not
   * fail the message or the run it describes (it is said in the technical log instead).
   */
  record(input: ActivityInput): Promise<void>;
}

export interface ActivityRecorderDeps {
  readonly log: ClientEventLog;
  readonly persistence: Persistence;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger?: Logger;
}

export function createActivityRecorder(deps: ActivityRecorderDeps): ActivityRecorder {
  return {
    async record(input) {
      try {
        const endUserId =
          input.endUserId ??
          (
            await deps.persistence.withTenant(input.tenantId, (r) =>
              r.conversations.get(input.conversationId),
            )
          )?.endUserId;
        await deps.log.append({
          id: asClientEventId(deps.ids.next()),
          key: input.key,
          tenantId: input.tenantId,
          at: deps.clock.now(),
          kind: input.kind,
          severity: input.severity,
          conversationId: input.conversationId,
          ...(input.runId === undefined ? {} : { runId: input.runId }),
          ...(endUserId === undefined ? {} : { endUserId }),
          ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
          ...(input.code === undefined ? {} : { code: input.code }),
          ...(input.detail === undefined ? {} : { detail: input.detail }),
        });
      } catch (error) {
        // Only the name: the message of a database error can carry values.
        deps.logger?.warn("activity.append.failed", {
          kind: input.kind,
          errorName: error instanceof Error ? error.name : "unknown",
        });
      }
    },
  };
}
