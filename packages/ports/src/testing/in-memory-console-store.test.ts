import { consoleStoreContract } from "./console-store.contract";
import { InMemoryConsoleStore } from "./in-memory-console-store";

consoleStoreContract("InMemoryConsoleStore", () =>
  Promise.resolve({ store: new InMemoryConsoleStore(), close: () => undefined }),
);
