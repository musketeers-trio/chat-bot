import { clientEventLogContract } from "./client-event-log.contract";
import { InMemoryClientEventLog } from "./in-memory-client-event-log";

clientEventLogContract("InMemoryClientEventLog", () => ({
  log: new InMemoryClientEventLog(),
  close: () => undefined,
}));
