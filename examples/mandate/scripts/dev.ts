// Starts the four services and the gateway, each in its own process (Orchard and Tessera
// share nothing but MOI), with their output prefixed.

import { spawn } from "node:child_process";

const services = [
    ["mandate", "mandate/main.ts", "\x1b[35m"],
    ["mal", "mal/main.ts", "\x1b[36m"],
    ["orchard", "orchard/main.ts", "\x1b[33m"],
    ["tessera", "tessera/main.ts", "\x1b[32m"],
    ["gateway", "gateway/main.ts", "\x1b[90m"],
] as const;

// A service that crashes comes back by itself (after 1 s, then up to 10 s if it keeps
// crashing), so a demo survives one bad moment. Ctrl-C stops everything.
let stopping = false;
const children = new Map<string, ReturnType<typeof spawn>>();
const start = (name: string, file: string, color: string, crashes = 0) => {
    const child = spawn(process.execPath, ["--import", "tsx", "--env-file-if-exists=.env", file], { stdio: ["ignore", "pipe", "pipe"] });
    const prefix = `${color}${name.padEnd(8)}\x1b[0m│ `;
    const print = (chunk: Buffer) => process.stdout.write(chunk.toString().split("\n").filter(Boolean).map((l) => prefix + l).join("\n") + "\n");
    child.stdout.on("data", print);
    child.stderr.on("data", print);
    const began = Date.now();
    child.on("exit", (code, signal) => {
        if (stopping) return;
        // A run of a minute or more counts as healthy again.
        const streak = Date.now() - began > 60_000 ? 0 : crashes + 1;
        const wait = Math.min(10_000, 1000 * 2 ** Math.max(0, streak - 1));
        console.log(`${prefix}exited (${code ?? signal}); restarting in ${wait / 1000} s`);
        setTimeout(() => start(name, file, color, streak), wait);
    });
    children.set(name, child);
};
for (const [name, file, color] of services) start(name, file, color);

const stop = () => {
    stopping = true;
    for (const child of children.values()) child.kill();
    process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
