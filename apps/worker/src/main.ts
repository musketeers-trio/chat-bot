import { composeWorker } from "./composition";
import { loadConfigFromProcess } from "./config";

const config = loadConfigFromProcess();
if (!config.ok) {
  console.error(`Invalid configuration:\n${config.errors.map((e) => `  - ${e}`).join("\n")}`);
  process.exit(1);
}

const worker = composeWorker(config.value);
await worker.start();
console.info("worker started");

let stopping = false;
const shutdown = (signal: string): void => {
  if (stopping) return;
  stopping = true;
  console.info(`${signal} received: finishing the current job, then exiting`);
  worker
    .stop()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
};
process.on("SIGTERM", () => {
  shutdown("SIGTERM");
});
process.on("SIGINT", () => {
  shutdown("SIGINT");
});
