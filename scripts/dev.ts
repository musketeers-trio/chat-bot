// Local development runner: `pnpm dev`.
// Starts Docker (if needed), the infra services, runs the migrations, then runs the API, the worker
// and the infra logs side by side in a tabbed console. Not part of any deployed app.
//
// Keys: 1-9 or left/right/tab switch tabs, up/down/PgUp/PgDn scroll, End follows the output again,
// r restarts the process of the current tab, c clears it, q or Ctrl+C quits.
// `pnpm dev --plain` (or a non-interactive terminal) prints every line with a prefix instead.

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = resolve(import.meta.dirname, "..");
const envFile = resolve(root, ".env");
const plain = process.argv.includes("--plain") || !process.stdout.isTTY || !process.stdin.isTTY;
const MAX_LINES = 5000;
const DOCKER_DESKTOP = "C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe";

const ESC = "\u001b";
const style = {
  reset: `${ESC}[0m`,
  bold: `${ESC}[1m`,
  dim: `${ESC}[2m`,
  inverse: `${ESC}[7m`,
  red: `${ESC}[31m`,
  green: `${ESC}[32m`,
  yellow: `${ESC}[33m`,
};
// Same soft palette as Laravel's `composer run dev`.
const palette = [
  `${ESC}[38;2;147;197;253m`,
  `${ESC}[38;2;196;181;253m`,
  `${ESC}[38;2;253;186;116m`,
  `${ESC}[38;2;134;239;172m`,
];

interface Tab {
  name: string;
  color: string;
  lines: string[];
  scroll: number;
  proc?: Proc;
}

interface Proc {
  command: string;
  args: string[];
  cwd: string;
  child: ChildProcess | null;
  state: "running" | "stopped" | "failed";
  restarting: boolean;
}

// ---------------------------------------------------------------- setup

function fail(message: string): never {
  console.error(`\n  ${style.red}✗${style.reset} ${message}\n`);
  process.exit(1);
}

function step(label: string, detail: string): void {
  console.info(
    `  ${style.green}✓${style.reset} ${style.bold}${label.padEnd(10)}${style.reset}${style.dim}${detail}${style.reset}`,
  );
}

function dockerReady(): boolean {
  return spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
}

async function ensureDocker(): Promise<void> {
  if (dockerReady()) return;
  if (process.platform !== "win32" || !existsSync(DOCKER_DESKTOP)) {
    fail("Docker is not running. Start it and run `pnpm dev` again.");
  }
  console.info(`  ${style.yellow}…${style.reset} starting Docker Desktop`);
  spawn(DOCKER_DESKTOP, [], { detached: true, stdio: "ignore" }).unref();
  for (let waited = 0; waited < 180; waited += 3) {
    await sleep(3000);
    if (dockerReady()) return;
  }
  fail("Docker Desktop did not start within 3 minutes.");
}

function runStep(label: string, command: string, args: string[], cwd = root): string {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env: process.env });
  const output = `${result.stdout}${result.stderr}`.trim();
  if (result.status !== 0) {
    console.error(output);
    fail(`${label} failed (${command} ${args.join(" ")})`);
  }
  return output;
}

// ---------------------------------------------------------------- processes

const tabs: Tab[] = [{ name: "all", color: style.bold, lines: [], scroll: 0 }];
let quitting = false;

function addTab(name: string, command: string, args: string[], cwd: string): void {
  const color = palette[(tabs.length - 1) % palette.length] ?? style.bold;
  const proc: Proc = { command, args, cwd, child: null, state: "stopped", restarting: false };
  tabs.push({ name, color, lines: [], scroll: 0, proc });
}

function push(lines: string[], line: string): void {
  lines.push(line);
  if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
}

function write(tab: Tab, line: string): void {
  const clean = line.replace(/\t/g, "  ").replace(/\r/g, "");
  push(tab.lines, clean);
  const prefix = `${tab.color}${tab.name.padEnd(width())}${style.reset} ${style.dim}│${style.reset} `;
  const allTab = tabs[0];
  if (allTab) push(allTab.lines, prefix + clean);
  if (plain) process.stdout.write(`${prefix}${clean}${style.reset}\n`);
  else scheduleRender();
}

function width(): number {
  return Math.max(...tabs.slice(1).map((t) => t.name.length));
}

function start(tab: Tab): void {
  const proc = tab.proc;
  if (!proc) return;
  const child = spawn(proc.command, proc.args, {
    cwd: proc.cwd,
    env: { ...process.env, FORCE_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.child = child;
  proc.state = "running";
  for (const stream of [child.stdout, child.stderr]) {
    let carry = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => {
      const parts = (carry + chunk).split("\n");
      carry = parts.pop() ?? "";
      for (const part of parts) write(tab, part);
    });
    stream.on("end", () => {
      if (carry !== "") write(tab, carry);
    });
  }
  child.on("error", (error) => {
    write(tab, `${style.red}could not start: ${error.message}${style.reset}`);
  });
  child.on("exit", (code) => {
    proc.child = null;
    proc.state = code === 0 || quitting || proc.restarting ? "stopped" : "failed";
    if (!quitting) {
      const color = proc.state === "failed" ? style.red : style.dim;
      write(tab, `${color}[exited with code ${String(code ?? "?")}]${style.reset}`);
    }
    if (proc.restarting) {
      proc.restarting = false;
      write(tab, `${style.dim}[restarting]${style.reset}`);
      start(tab);
    }
  });
}

function kill(proc: Proc): void {
  const pid = proc.child?.pid;
  if (pid === undefined) return;
  // On Windows a plain kill leaves grandchildren alive (for example a port still in use).
  if (process.platform === "win32")
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
  else proc.child?.kill("SIGTERM");
}

async function shutdown(): Promise<void> {
  if (quitting) return;
  quitting = true;
  const running = tabs.flatMap((t) => (t.proc?.child ? [t.proc] : []));
  for (const proc of running) kill(proc);
  for (let i = 0; i < 30 && running.some((p) => p.child !== null); i++) await sleep(100);
  if (!plain) {
    process.stdout.write(`${ESC}[?25h${ESC}[?1049l`);
    process.stdin.setRawMode(false);
  }
  console.info(
    `\n  Stopped ${tabs
      .slice(1)
      .map((t) => t.name)
      .join(", ")}.`,
  );
  console.info(
    `  ${style.dim}Postgres and Redis keep running: \`pnpm infra:down\` stops them.${style.reset}\n`,
  );
  process.exit(0);
}

// ---------------------------------------------------------------- tabbed console

let active = 0;
let renderTimer: NodeJS.Timeout | null = null;

function scheduleRender(): void {
  renderTimer ??= setTimeout(() => {
    renderTimer = null;
    render();
  }, 30);
}

// Cuts a line to `max` visible columns, keeping its color escape sequences.
function fit(line: string, max: number): string {
  let out = "";
  let visible = 0;
  let i = 0;
  while (i < line.length && visible < max) {
    if (line[i] === ESC) {
      // eslint-disable-next-line no-control-regex -- matching terminal escape sequences is the point
      const match = /^\u001b\[[0-9;?]*[ -/]*[@-~]/.exec(line.slice(i));
      if (match) {
        out += match[0];
        i += match[0].length;
        continue;
      }
    }
    const char = String.fromCodePoint(line.codePointAt(i) ?? 32);
    i += char.length;
    if (char < " ") continue;
    out += char;
    visible++;
  }
  return `${out}${style.reset}`;
}

function badge(tab: Tab, index: number): string {
  const state = tab.proc?.state;
  const dotColor = state === "running" ? style.green : state === "failed" ? style.red : style.dim;
  const dot =
    state === undefined
      ? ""
      : ` ${dotColor}●${style.reset}${tab === tabs[active] ? style.inverse + style.bold : ""}${tab.color}`;
  const label = ` ${String(index + 1)} ${tab.name}${dot} `;
  return tab === tabs[active]
    ? `${style.inverse}${style.bold}${tab.color}${label}${style.reset}`
    : `${tab.color}${label}${style.reset}`;
}

function render(): void {
  const cols = process.stdout.columns;
  const rows = process.stdout.rows;
  const tab = tabs[active];
  if (!tab) return;
  const bodyRows = Math.max(1, rows - 4);
  const maxScroll = Math.max(0, tab.lines.length - bodyRows);
  tab.scroll = Math.min(tab.scroll, maxScroll);
  const end = tab.lines.length - tab.scroll;
  const body = tab.lines.slice(Math.max(0, end - bodyRows), end);

  const header = `${style.bold} musk ${style.reset}${style.dim}│${style.reset}${tabs.map(badge).join(" ")}`;
  const rule = `${style.dim}${"─".repeat(cols)}${style.reset}`;
  const port = process.env["PORT"] ?? "3000";
  const hint =
    tab.scroll > 0
      ? `${style.yellow}scrolled ${String(tab.scroll)} lines · End to follow${style.reset}`
      : `${style.dim}←/→ tabs · ↑/↓ scroll · r restart · c clear · q quit${style.reset}`;
  const links = `${style.dim}api${style.reset} http://127.0.0.1:${port}  ${style.dim}traces${style.reset} http://localhost:16686`;

  const frame = [
    header,
    rule,
    ...body,
    ...Array<string>(bodyRows - body.length).fill(""),
    rule,
    ` ${hint}   ${links}`,
  ];
  process.stdout.write(`${ESC}[H${frame.map((line) => `${fit(line, cols)}${ESC}[K`).join("\r\n")}`);
}

function onKey(key: string): void {
  const tab = tabs[active];
  if (!tab) return;
  const page = Math.max(1, process.stdout.rows - 5);
  if (key === "\u0003" || key === "q") {
    void shutdown();
    return;
  }
  if (/^[1-9]$/.test(key) && Number(key) <= tabs.length) active = Number(key) - 1;
  else if (key === `${ESC}[C` || key === "\t") active = (active + 1) % tabs.length;
  else if (key === `${ESC}[D`) active = (active - 1 + tabs.length) % tabs.length;
  else if (key === `${ESC}[A`) tab.scroll += 1;
  else if (key === `${ESC}[B`) tab.scroll = Math.max(0, tab.scroll - 1);
  else if (key === `${ESC}[5~`) tab.scroll += page;
  else if (key === `${ESC}[6~`) tab.scroll = Math.max(0, tab.scroll - page);
  else if (key === `${ESC}[F` || key === `${ESC}[4~`) tab.scroll = 0;
  else if (key === "c") {
    tab.lines.length = 0;
    tab.scroll = 0;
  } else if (key === "r" && tab.proc) {
    const proc = tab.proc;
    if (proc.child) {
      proc.restarting = true;
      kill(proc);
    } else {
      write(tab, `${style.dim}[restarting]${style.reset}`);
      start(tab);
    }
  }
  render();
}

// ---------------------------------------------------------------- main

console.info(`\n  ${style.bold}musk${style.reset}\n`);
if (!existsSync(envFile)) fail("Missing .env. Copy .env.example to .env and fill it in.");
process.loadEnvFile(envFile);
step("env", ".env loaded");

await ensureDocker();
step("docker", "running");

runStep("infra", "docker", ["compose", "up", "-d", "--wait"]);
step("infra", "postgres, redis, otel, jaeger");

const apiDir = resolve(root, "apps/api");
const migrated = runStep(
  "migrate",
  process.execPath,
  ["--import", "tsx", "src/migrate.ts"],
  apiDir,
);
step("migrate", migrated.split("\n").at(-1) ?? "");

const standalone = process.env["RUN_MODE"] === "standalone";
addTab("api", process.execPath, ["--import", "tsx", "src/main.ts"], apiDir);
if (!standalone)
  addTab(
    "worker",
    process.execPath,
    ["--import", "tsx", "src/main.ts"],
    resolve(root, "apps/worker"),
  );
addTab("infra", "docker", ["compose", "logs", "-f", "--tail", "50"], root);

if (!plain) {
  process.stdout.write(`${ESC}[?1049h${ESC}[?25l${ESC}[2J`);
  process.stdin.setRawMode(true);
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", onKey);
  process.stdout.on("resize", () => {
    process.stdout.write(`${ESC}[2J`);
    render();
  });
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

for (const tab of tabs.slice(1)) start(tab);
if (!plain) render();
