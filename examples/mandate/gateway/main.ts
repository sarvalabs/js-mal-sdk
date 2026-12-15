// The one door to the internet. Each service has its own address (its *_PUBLIC_URL), and the
// gateway sends a request to the service whose address it was sent to:
//
//   MAL_PUBLIC_URL      → MOI Authority Layer: /mcp, its OAuth sign-in, /cards
//   WEB_PUBLIC_URL      → Mandate, the web app
//   ORCHARD_PUBLIC_URL  → Orchard: /mcp, /api/v1, and Merchant Center at /
//   TESSERA_PUBLIC_URL  → Tessera: /mcp, /api/v1, and Dashboard at /
//
// Point nginx, or a tunnel per service, at this port. An address that isn't one of the four gets 404.
//
// The services' internal routes stay closed from outside: /admin on all of them (the companies' own staff
// routes are under their API, behind their staff sign-in), Mandate's /ingest and /signals (the services'
// own feeds into it), and the local runner's /agents/ links. Paths with dot segments are refused.

import { createServer, request } from "node:http";
import { config } from "../shared/config.js";

const hostOf = (url: string) => new URL(url).host.toLowerCase();
const services: [publicUrl: () => string, port: number, name: string][] = [
    [config.public.mal, config.ports.mal, "MOI Authority Layer"],
    [config.public.web, config.ports.web, "Mandate"],
    [config.public.orchard, config.ports.orchard, "Orchard"],
    [config.public.tessera, config.ports.tessera, "Tessera"],
];
const routes = new Map<string, number>();
for (const [publicUrl, port, name] of services) {
    const host = hostOf(publicUrl());
    if (routes.has(host)) console.warn(`[gateway] ${name} shares its address (${host}) with another service: give each service its own *_PUBLIC_URL`);
    else routes.set(host, port);
}
const internal = /^\/(admin|ingest|signals|agents)(\/|$|\?)|(^|\/)\.\.?(\/|$)|%2e|%2f|%5c|\\/i;
const port = Number(process.env.GATEWAY_PORT || 8704);

createServer((req, res) => {
    const path = req.url ?? "/";
    // nginx (proxy_set_header Host $host) and tunnels both pass the public address here.
    const host = (req.headers.host ?? "").trim().toLowerCase();
    const upstreamPort = routes.get(host);
    if (!upstreamPort || internal.test(path.split("?")[0])) {
        res.writeHead(404, { "content-type": "text/plain" }).end("not found");
        return;
    }
    const upstream = request(
        { host: "127.0.0.1", port: upstreamPort, path, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${upstreamPort}` } },
        (answer) => {
            res.writeHead(answer.statusCode ?? 502, answer.headers);
            answer.pipe(res); // streams, so MCP's SSE responses flow through as they're written
        },
    );
    upstream.on("error", () => res.headersSent ? res.end() : res.writeHead(502, { "content-type": "text/plain" }).end("service unavailable"));
    req.pipe(upstream);
}).listen(port, process.env.GATEWAY_HOST || "127.0.0.1", () => {
    console.log(`Gateway on http://localhost:${port}: point nginx, or a tunnel per service, here`);
    for (const [publicUrl, , name] of services) console.log(`  ${hostOf(publicUrl()).padEnd(36)} → ${name}`);
});
