// HTTP plumbing shared by the services.

import express, { type NextFunction, type Request, type Response } from "express";
import { config } from "./config.js";

export { express };

export const createApp = () => {
    const app = express();
    app.use(express.json({ limit: "256kb" }));
    app.get("/health", (_req, res) => void res.json({ ok: true }));
    return app;
};

/** Admin routes, used by the console and the other services: the caller presents ADMIN_TOKEN. */
export const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
    if (req.get("authorization") !== `Bearer ${config.secrets.admin()}`) return void res.status(401).json({ error: "admin token required" });
    next();
};

export const admin = async <T>(url: string, body?: unknown): Promise<T> => {
    const response = await fetch(url, {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${config.secrets.admin()}` },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await response.json().catch(() => ({}))) as T & { error?: string };
    if (!response.ok) throw new Error(json.error ?? `${url} answered ${response.status}`);
    return json;
};

/** A route's handler: its result as JSON, and bad input answered as 400 with its message. */
export const handle = (run: (req: Request, res: Response) => Promise<unknown> | unknown) => async (req: Request, res: Response) => {
    try {
        const out = await run(req, res);
        if (!res.headersSent) res.json(out);
    } catch (error) {
        if (!res.headersSent) res.status(400).json({ error: (error as Error).message });
    }
};

/** A required text field of a request. */
export const text = (value: unknown, name: string) => {
    if (typeof value !== "string" || !value) throw new Error(`${name} is required`);
    return value;
};

/** An API's reference page, drawn from its OpenAPI document. */
export const docsPage = (title: string, spec: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.17.14/swagger-ui.css"><style>body{margin:0;background:#fff}</style></head>
<body><div id="api"></div><script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.17.14/swagger-ui-bundle.js"></script>
<script>SwaggerUIBundle({ url: ${JSON.stringify(spec)}, dom_id: "#api", withCredentials: true, deepLinking: true });</script></body></html>`;

/** Services listen on this machine only (SERVICE_HOST to change it): the gateway is the one public port. */
export const listen = (app: express.Express, port: number, name: string, lines: string[] = [], host = process.env.SERVICE_HOST || "127.0.0.1") => {
    app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
        console.error(error);
        res.status(500).json({ error: error.message });
    });
    app.listen(port, host, () => {
        console.log(`${name} on http://localhost:${port}`);
        for (const line of lines) console.log(`  ${line}`);
    });
};
