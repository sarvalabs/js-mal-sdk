// The cards Claude shows in the chat (an MCP App): your phone's QR code, what
// you're about to sign, each company's checks on an order, a payment. One
// HTML file (card.html) draws every kind from the tool result's
// structuredContent; Claude reads the same result as JSON text.
//
// A card that waits on your phone polls the MOI server's ui_status tool through
// Claude (an app-only tool: the model never calls it) and updates in place.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { McpServer } from "./mcp.js";

export const CARD_URI = "ui://moi-authority/card.html";

const html = () => readFileSync(join(import.meta.dirname, "card.html"), "utf8");

/** Serves the card on `mcp`. Every server that shows cards calls this once. */
export const registerCard = (mcp: McpServer) =>
    registerAppResource(mcp, "MOI Authority card", CARD_URI, { description: "Live cards for wallet, permissions, orders and payments" }, async () => ({
        contents: [{
            uri: CARD_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: html(),
            _meta: { ui: { csp: { resourceDomains: ["https://unpkg.com"] }, prefersBorder: true } },
        }],
    }));

type Config = Parameters<typeof registerAppTool>[2];

/** A tool whose result renders as a card. */
export const cardTool = (mcp: McpServer, name: string, config: Omit<Config, "_meta">, run: (args: any) => Promise<CallToolResult>) =>
    registerAppTool(mcp, name, { ...config, _meta: { ui: { resourceUri: CARD_URI } } } as Config, run as never);

/** A tool only the cards call (to refresh themselves); hidden from the model. */
export const appOnlyTool = (mcp: McpServer, name: string, config: Omit<Config, "_meta">, run: (args: any) => Promise<CallToolResult>) =>
    registerAppTool(mcp, name, { ...config, _meta: { ui: { resourceUri: CARD_URI, visibility: ["app"] } } } as Config, run as never);

/**
 * A result the card draws as `kind`. Claude reads `result` as JSON text; some
 * hosts hand the model structuredContent instead, so it carries the same
 * fields (plus `view`, extra detail for the card only). Neither holds secrets.
 */
export const card = (kind: string, result: Record<string, unknown>, view: Record<string, unknown> = {}): CallToolResult => ({
    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    structuredContent: { kind, ...result, view },
});
