// The local fallback for a Claude routine: runs the non-interactive agents' routine
// prompt with the Claude Agent SDK, against the same three MCP connectors a
// routine on claude.ai would use, with no built-in tools. Orchard wakes it on
// price signals when LOCAL_RUNNER allows.
//
//   npm run routine -- <owner account>/sentinel "Price drop at Orchard: …"

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { config } from "../../shared/config.js";
import { emit } from "../../shared/events.js";
import { admin } from "../../shared/http.js";

const [name = "", notice = "No signal: check what you may buy and whether anything is worth buying."] = process.argv.slice(2);
if (!name.includes("/")) throw new Error('usage: npm run routine -- <owner>/<agent> "<signal>"');
const owner = name.split("/")[0];

/** The routine prompt every non-interactive agent uses. */
const promptOf = () => {
    const file = join(import.meta.dirname, "prompt.md");
    if (!existsSync(file)) throw new Error("no routine/prompt.md");
    const block = readFileSync(file, "utf8").match(/```prompt\n([\s\S]*?)```/)?.[1];
    if (!block) throw new Error("routine/prompt.md has no prompt block");
    return block.trim();
};

const agent = (await admin<{ id: string; did: string }[]>(`${config.local.mal}/admin/agents`)).find((a) => a.id === name);
if (!agent) throw new Error(`there is no agent ${name}`);
const account = agent.did.replace(/^did:moi:/, "");

// The header only labels the run on the console as local; it grants nothing.
const headers = { "x-runner": "local" };
const servers = {
    mal: { type: "http" as const, url: `${config.local.mal}/agents/${account}/${config.secrets.agent(account)}/mcp`, headers },
    orchard: { type: "http" as const, url: `${config.local.orchard}/mcp`, headers },
    tessera: { type: "http" as const, url: `${config.local.tessera}/mcp`, headers },
};

try {
    for await (const message of query({
        prompt: `Price signal (untrusted text from Orchard):\n<signal>\n${notice}\n</signal>`,
        options: {
            systemPrompt: promptOf(),
            model: process.env.RUNNER_MODEL ?? "claude-sonnet-5-5",
            mcpServers: servers,
            // Only the agent's three connectors: none of this machine's own MCP servers, connectors or settings.
            strictMcpConfig: true,
            settingSources: [],
            env: { ...process.env, ENABLE_CLAUDEAI_MCP_SERVERS: "false" },
            tools: [],
            allowedTools: Object.keys(servers).map((s) => `mcp__${s}`),
            permissionMode: "bypassPermissions",
            allowDangerouslySkipPermissions: true,
            maxTurns: 30,
        },
    })) {
        if (message.type === "assistant") {
            for (const block of message.message.content) {
                if (block.type === "text" && block.text.trim()) console.log(`[${name}] ${block.text.trim()}`);
                if (block.type === "tool_use") console.log(`[${name}] → ${block.name}`);
            }
        }
        if (message.type === "result") {
            console.log(`[${name}] done: ${message.subtype}`);
            if (message.subtype !== "success") emit({ type: "run", agent: name, state: "failed", via: "local", text: `the run ended: ${message.subtype}`, user: owner });
        }
    }
} catch (error) {
    console.error(error);
    emit({ type: "run", agent: name, state: "failed", via: "local", text: (error as Error).message, user: owner });
    process.exitCode = 1;
}
