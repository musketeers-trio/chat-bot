import { composeApi } from "./composition";
import { loadConfigFromProcess } from "./config";

const config = loadConfigFromProcess();
if (!config.ok) {
  console.error(`Invalid configuration:\n${config.errors.map((e) => `  - ${e}`).join("\n")}`);
  process.exit(1);
}
if (config.value.corsOrigins.includes("*")) {
  console.warn("CORS_ORIGINS=* is for development only");
}

const api = composeApi(config.value);
const address = await api.listen();
console.info(`api listening on ${address}`);

let stopping = false;
const shutdown = (signal: string): void => {
  if (stopping) return;
  stopping = true;
  console.info(`${signal} received: closing`);
  api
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
