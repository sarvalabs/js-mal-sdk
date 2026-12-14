// Sends price signals: wakes non-interactive agents when the market moves. Each runs as
// its own Claude routine, fired through the routine's API trigger
// (shared/routines.ts: connected in the web app, or ROUTINES in .env).
// Agents are named by id ("<owner>/<slug>"); each event goes to the owner.
//
// LOCAL_RUNNER decides what happens without a routine:
//   off       (default) nothing runs; the console says the routine isn't connected
//   fallback  run the same prompt on this machine with the Claude Agent SDK when there's no routine or it can't be fired
//   only      always run on this machine (offline rehearsals)
//
// WAKE=off starts nothing at all (the end-to-end test sets it: its price changes must not start real routines).

import { spawn } from "node:child_process";
import { openSync } from "node:fs";
import { config, dataPath } from "../shared/config.js";
import { emit } from "../shared/events.js";
import { admin } from "../shared/http.js";
import { routines, type Routine } from "../shared/routines.js";

const ownerOf = (agent: string) => agent.split("/")[0];
const local = () => (process.env.LOCAL_RUNNER ?? "off") as "off" | "fallback" | "only";

/**
 * Starts a run of the agent's routine. The session runs in the cloud; we get its link at once.
 * The notice carries a fresh run pass: with it, the routine acts as this agent on the shared MOI connector.
 */
export const fireRoutine = async (name: string, { url, token }: Routine, notice: string) => {
    const { pass } = await admin<{ pass: string }>(`${config.local.mal}/admin/run-pass`, { agent: name });
    const text = `${notice}\n\nRun pass: ${pass}\nGive it as run_pass to every MOI Authority tool in this run. It works for this run only.`;
    const response = await fetch(url, {
        method: "POST",
        headers: {
            authorization: `Bearer ${token}`,
            "anthropic-beta": "experimental-cc-routine-2026-04-01",
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        },
        body: JSON.stringify({ text }),
    });
    const body = (await response.json().catch(() => ({}))) as { claude_code_session_url?: string; error?: { message?: string } };
    if (!response.ok) {
        const why = response.status === 401 ? "the routine's token doesn't match (generate a new one and reconnect)"
            : response.status === 429 ? `the routine's hourly limit is reached (30 runs an hour); try again in ${response.headers.get("retry-after") ?? "a while"} s`
            : response.status === 400 && /paused/i.test(body.error?.message ?? "") ? "the routine is paused on claude.ai"
            : body.error?.message ?? `HTTP ${response.status}`;
        throw new Error(why);
    }
    emit({ type: "run", agent: name, state: "woke", via: "routine", text: notice, session: body.claude_code_session_url, user: ownerOf(name) });
    return body.claude_code_session_url;
};

const runLocally = (name: string, notice: string) => {
    const log = openSync(dataPath(`runner-${name}.log`), "a");
    const child = spawn(process.execPath, ["--import", "tsx", "--env-file-if-exists=.env", "mandate/routine/runner.ts", name, notice], {
        cwd: process.cwd(), stdio: ["ignore", log, log], detached: true,
    });
    child.unref();
    emit({ type: "run", agent: name, state: "woke", via: "local", text: notice, user: ownerOf(name) });
};

/** Wakes these agents (ids): the non-interactive agents of whoever moved the market. */
export const wakeAgents = async (notice: string, agents: string[] = []): Promise<string[]> => {
    const woken: string[] = [];
    if (process.env.WAKE === "off") return woken;
    for (const name of new Set(agents)) {
        const routine = routines.get(name);
        try {
            if (local() === "only") runLocally(name, notice);
            else if (routine) await fireRoutine(name, routine, notice);
            else if (local() === "fallback") runLocally(name, notice);
            else {
                emit({ type: "run", agent: name, state: "failed", via: "routine", text: "its Claude routine isn't connected yet: connect it in Mandate (Non-interactive agents)", user: ownerOf(name) });
                continue;
            }
            woken.push(name);
        } catch (error) {
            if (local() === "fallback") {
                runLocally(name, notice);
                woken.push(name);
                continue;
            }
            emit({ type: "run", agent: name, state: "failed", via: "routine", text: `its routine couldn't start: ${(error as Error).message}`, user: ownerOf(name) });
        }
    }
    return woken;
};
