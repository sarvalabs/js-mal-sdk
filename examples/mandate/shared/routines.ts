// Where each non-interactive agent runs when the market wakes it: its own Claude
// routine, fired through the routine's API trigger. Each person connects their
// agents' routines in the web app (fire URL + token); they're kept in
// .data/routines.json, by agent id ("<owner>/<slug>"). ROUTINES in .env
// (id=url|token, comma separated) also works.
//
// The token can only start that one routine: it reads nothing.

import { readJson, writeJson } from "./config.js";

export interface Routine {
    url: string;
    token: string;
    savedAt?: string;
}

const FILE = "routines.json";
const fromEnv = (): Record<string, Routine> => Object.fromEntries((process.env.ROUTINES ?? "").split(",").map((s) => s.trim()).filter(Boolean).map((item) => {
    const [name, rest = ""] = item.split("=", 2) as [string, string?];
    const [url = "", token = ""] = rest.split("|");
    return [name, { url, token }];
}).filter(([, r]) => (r as Routine).url && (r as Routine).token));

/** A routine's fire URL, as claude.ai shows it when you add an API trigger. */
export const isFireUrl = (url: string) => /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9_-]+\/fire$/.test(url);

/** Routines saved before agents had ids were keyed by name ("scout" was the presenter's). */
const stored = () => {
    const all = readJson<Record<string, Routine>>(FILE, {});
    return Object.fromEntries(Object.entries(all).map(([key, r]) => [key.includes("/") ? key : `you/${key}`, r]));
};

export const routines = {
    get: (agent: string): Routine | undefined => stored()[agent] ?? fromEnv()[agent],
    /** Which of these agents have a routine connected. */
    connected: (agents: string[]) => agents.filter((a) => routines.get(a)),
    set(agent: string, url: string, token: string) {
        if (!isFireUrl(url)) throw new Error("that isn't a routine fire URL: it looks like https://api.anthropic.com/v1/claude_code/routines/trig_…/fire");
        if (!/^sk-ant-\S{20,}$/.test(token)) throw new Error("that isn't a routine token: it starts with sk-ant-");
        writeJson(FILE, { ...stored(), [agent]: { url, token, savedAt: new Date().toISOString() } });
    },
    /** Re-keys routines whose agents moved (old id → new id). */
    rekey(moved: Record<string, string>) {
        const all = stored();
        let changed = false;
        for (const [from, to] of Object.entries(moved)) if (all[from] && !all[to]) {
            all[to] = all[from];
            delete all[from];
            changed = true;
        }
        if (changed) writeJson(FILE, all);
    },
    clear(agent: string) {
        const all = stored();
        delete all[agent];
        writeJson(FILE, all);
    },
};
