// What the services tell the console. Each service posts its own events; the
// console only shows them. An unreachable console never breaks a service.

import { config } from "./config.js";

export interface Step {
    label: string;
    ok: boolean;
    detail?: string;
    /** How long this check took. */
    ms?: number;
}

export type ConsoleEvent =
    /** A company's decision on an agent's action, with each check it ran. */
    | { type: "decision"; service: "orchard" | "tessera" | "legacy"; agent: string; agentName?: string; title: string; amount?: number; ok: boolean; code?: string; reason?: string; steps: Step[]; ref?: string; sdk?: string; /** A payment: who brought it to Tessera, and who authorised it. */ via?: "merchant" | "agent"; payer?: "agent" | "user" }
    /** A record written on MOI. */
    | { type: "chain"; name: string; text: string; id?: string; hash?: string; height?: number; agent?: string }
    /** A request waiting on, approved or rejected on the user's phone. */
    | { type: "approval"; id: string; state: "waiting" | "approved" | "rejected" | "failed"; title: string; detail?: string }
    | { type: "wallet"; state: "pairing" | "connected" | "disconnected"; account?: string; did?: string; uri?: string }
    /** An MCP tool call, for the agents' run traces. */
    | { type: "tool"; caller: string; server: string; tool: string; ok: boolean; summary: string; ms: number }
    | { type: "market"; text: string }
    | { type: "run"; agent: string; agentName?: string; state: "woke" | "report" | "failed"; via: "routine" | "local"; text: string; session?: string }
    /** Something the console shows from state changed; it refetches. */
    | { type: "refresh" };

/**
 * Who an event belongs to: the account (today a workspace id; "you" is the presenter's). The web app shows each
 * viewer their own. `agent` is an agent's id ("<owner>/<slug>"). An event with neither is the shared market.
 */
export type Tagged = ConsoleEvent & { user?: string };

export const emit = (event: Tagged) => {
    const body = JSON.stringify({ ...event, at: new Date().toISOString() });
    // If the console is restarting, try again for a few seconds rather than drop the event.
    const send = (attempt: number): void => void fetch(`${config.local.web}/ingest`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${config.secrets.admin()}` },
        body,
    }).then((r) => {
        if (!r.ok && attempt < 4) setTimeout(() => send(attempt + 1), 1000);
    }, () => {
        if (attempt < 4) setTimeout(() => send(attempt + 1), 1000);
    });
    send(0);
};
