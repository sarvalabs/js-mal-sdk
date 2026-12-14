// Serving an MCP server over streamable HTTP, statelessly: each request gets a
// fresh server and transport, so any number of clients (Claude chat, routines,
// the local runner) can call at once. Every tool call is traced to the console.

import type { Express, Request, Response } from "express";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { emit } from "./events.js";

export { McpServer };

export interface Trace {
    server: string;
    /** Which agent is calling (its id), when the connection says: a chat's agent, or an agent's own link. */
    caller?: (req: Request, res?: Response) => string | undefined;
    /** Whose account the calls belong to, when the connection says. Calls with no owner aren't shown to anyone. */
    user?: (req: Request, res?: Response) => string | undefined;
}

export const mountMcp = (app: Express, path: string, build: (req: Request, res?: Response) => McpServer, trace: Trace) => {
    app.post(path, async (req: Request, res: Response) => {
        traceCalls(req, res, trace);
        const server = build(req, res);
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        res.on("close", () => {
            void transport.close();
            void server.close();
        });
        try {
            await server.connect(transport);
            await transport.handleRequest(req, res, req.body);
        } catch (error) {
            console.error(`MCP ${path}:`, error);
            if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "internal error" }, id: null });
        }
    });
    // Stateless: no stream to resume, no session to end.
    app.get(path, (_req, res) => res.status(405).set("Allow", "POST").end());
    app.delete(path, (_req, res) => res.status(405).set("Allow", "POST").end());
};

/** A tool result whose text is `value` as JSON (or as is, for a string). */
export const reply = (value: unknown): CallToolResult => ({
    content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});

/** A tool error the model can read and act on. */
export const fail = (message: string): CallToolResult => ({ content: [{ type: "text", text: message }], isError: true });

/** Runs a tool body, turning a thrown error into a readable tool error. */
export const guarded = async (body: () => Promise<CallToolResult>): Promise<CallToolResult> => {
    try {
        return await body();
    } catch (error) {
        const code = (error as { code?: string }).code;
        const message = (error as Error).message;
        return fail(code && !message.startsWith(code) ? `${code}: ${message}` : message);
    }
};

/**
 * A service calling another service's connector, as any MCP client would: Orchard charges payments through Tessera's.
 * One connection, opened on first use and again after a failure. A tool's answer is its structured content, or its
 * text read as JSON; a tool error throws.
 */
export const connector = (url: () => string, name: string) => {
    let client: Promise<Client> | undefined;
    const open = () => {
        client ??= (async () => {
            const c = new Client({ name, version: "1.0.0" });
            await c.connect(new StreamableHTTPClientTransport(new URL(url())));
            return c;
        })().catch((error) => {
            client = undefined;
            throw error;
        });
        return client;
    };
    const once = async <T>(tool: string, args: Record<string, unknown>): Promise<T> => {
        const result = await (await open()).callTool({ name: tool, arguments: args }) as CallToolResult;
        const text = result.content?.map((c) => (c.type === "text" ? c.text : "")).join("") ?? "";
        if (result.isError) throw Object.assign(new Error(text || `${tool} failed`), { toolError: true });
        if (result.structuredContent) return result.structuredContent as T;
        try {
            return JSON.parse(text) as T;
        } catch {
            return text as T;
        }
    };
    return async <T>(tool: string, args: Record<string, unknown>): Promise<T> => {
        try {
            return await once<T>(tool, args);
        } catch (error) {
            if ((error as { toolError?: boolean }).toolError) throw error;
            // The connection broke (a restart, a network blip): one more try on a fresh one.
            const stale = client;
            client = undefined;
            void stale?.then((c) => c.close()).catch(() => {});
            return once<T>(tool, args);
        }
    };
};

// The call is read from the JSON-RPC request; its result from the response
// body, which the transport sends as JSON or as server-sent events.
const traceCalls = (req: Request, res: Response, { server, caller, user }: Trace) => {
    // ui_* tools are the chat cards refreshing themselves, not the agent acting.
    const calls = (Array.isArray(req.body) ? req.body : [req.body]).filter((m) => m?.method === "tools/call" && !String(m.params?.name).startsWith("ui_"));
    if (calls.length === 0) return;
    const started = Date.now();
    const chunks: Buffer[] = [];
    const write = res.write.bind(res) as (...args: unknown[]) => boolean;
    const end = res.end.bind(res) as (...args: unknown[]) => Response;
    const keep = (chunk: unknown) => {
        if (chunk && typeof chunk !== "function") chunks.push(Buffer.from(chunk as string | Uint8Array));
    };
    res.write = ((chunk: unknown, ...rest: unknown[]) => (keep(chunk), write(chunk, ...rest))) as Response["write"];
    res.end = ((chunk?: unknown, ...rest: unknown[]) => (keep(chunk), end(chunk, ...rest))) as Response["end"];
    res.on("finish", () => {
        const body = Buffer.concat(chunks).toString("utf8").trimStart();
        const messages = (body.startsWith("{") || body.startsWith("[") ? [body] : body.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)))
            .flatMap((m) => {
                try {
                    return [JSON.parse(m)].flat();
                } catch {
                    return [];
                }
            });
        for (const call of calls) {
            const response = messages.find((m) => m?.id === call.id);
            const result = response?.result as CallToolResult | undefined;
            const text = result?.content?.map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join(" ") ?? response?.error?.message ?? "no response";
            const owner = safe(() => user?.(req, res));
            if (!owner) continue;
            emit({
                type: "tool", server, caller: safe(() => caller?.(req, res)) ?? "", tool: String(call.params?.name ?? "?"),
                ok: Boolean(result) && !result!.isError, summary: summarize(text), ms: Date.now() - started, user: owner,
            });
        }
    });
};

const safe = <T>(read: () => T): T | undefined => {
    try {
        return read();
    } catch {
        return undefined;
    }
};

const summarize = (text: string) => {
    try {
        const value = JSON.parse(text) as Record<string, unknown>;
        const line = value.summary ?? value.message ?? value.status ?? Object.keys(value).slice(0, 4).join(", ");
        return String(line).slice(0, 160);
    } catch {
        return text.replace(/\s+/g, " ").slice(0, 160);
    }
};
