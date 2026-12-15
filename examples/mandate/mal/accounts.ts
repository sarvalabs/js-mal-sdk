// Who is connected: the wallet account is the user. A Claude connection (one
// sign-in on the MOI Authority Layer connector, OAuth) is linked to a wallet
// account once its phone proves it holds the account (it signs a sign-in
// message, checked on MOI). Agents, permissions, goals and history all belong
// to the account; a connection only remembers which interactive agent its
// chats act as.

import { readJson, writeJson } from "../shared/config.js";

export interface Connection {
    /** The wallet account this connection proved it holds. */
    account?: string;
    /** The interactive agent its chats act as (slug). */
    chatAgent?: string;
    linkedAt?: string;
}

const FILE = "connections.json";
const all = () => readJson<Record<string, Connection>>(FILE, {});

export const connections = {
    get: (id: string): Connection => all()[id] ?? {},
    set(id: string, change: Partial<Connection>) {
        const every = all();
        every[id] = { ...every[id], ...change };
        writeJson(FILE, every);
    },
    /** Every connection linked to an account. */
    of: (account: string) => Object.entries(all()).filter(([, c]) => c.account === account).map(([id]) => id),
};

/**
 * Workspaces came before wallet identity: a workspace id ("you", or an invited colleague's) → the wallet account
 * its phone last connected with. Used once, to move old data to its account.
 */
export const workspaceAccounts = (): Record<string, string> => {
    const out: Record<string, string> = {};
    const you = readJson<{ userAccount?: string }>("state.json", {}).userAccount;
    if (you) out.you = you.toLowerCase();
    for (const [id, ws] of Object.entries(readJson<Record<string, { account?: string }>>("workspaces.json", {}))) if (ws.account) out[id] = ws.account.toLowerCase();
    return out;
};
