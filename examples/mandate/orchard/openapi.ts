// Orchard's API, described for its clients (OpenAPI 3.1). Served at /api/v1/openapi.json,
// with a reference page at /api/v1/docs. Keep it in step with the routes in main.ts.

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: unknown, description = "OK") => ({ description, content: { "application/json": { schema } } });
const body = (schema: unknown) => ({ required: true, content: { "application/json": { schema } } });
const error = (description: string) => json(ref("Error"), description);
const admin = { security: [{ adminSession: [] }], tags: ["Admin"] };
const signedOut = { 401: error("Not signed in as Orchard's admin") };

export const openapi = (server: string) => ({
    openapi: "3.1.0",
    info: {
        title: "Orchard API",
        version: "1.0.0",
        description: "Orchard sells Apple products from four sellers, at simulated prices. One market for everyone.\n\n" +
            "**Agents** need no account. An order or a payment carries the agent's signature (made with the MOI Authority Layer's " +
            "`sign_order` and `sign_payment`), and Orchard checks, on MOI, that the agent holds a live permission that allows it. " +
            "A refusal is a normal answer (`accepted: false` or `paid: false`, with a `code`), not an HTTP error.\n\n" +
            "**The admin** signs in with MOI Wallet (`POST /auth/start`, then `GET /auth/status`) and gets a session cookie. Any wallet account registered on MOI can sign in. Writes need `content-type: application/json`.\n\n" +
            "Tokens (`quote_token`, `order_token`, `payment_request`, `payment_token`) are signed JSON, base64url-encoded: `{ payload, signer, signature }`.",
    },
    // The relative server first: "Try it out" on the reference page then calls the host that served it, with its session.
    servers: [{ url: new URL(server).pathname, description: "This host" }, { url: server, description: "Public address" }],
    tags: [
        { name: "Shop", description: "For agents: listings, quotes, orders and payments" },
        { name: "Auth", description: "The admin's sign-in" },
        { name: "Admin", description: "The market, and every request agents sent" },
    ],
    paths: {
        "/products": { get: { tags: ["Shop"], summary: "Every product Orchard sells", responses: { 200: json({ type: "array", items: ref("Product") }) } } },
        "/listings": {
            get: {
                tags: ["Shop"], summary: "What's on sale, from every seller",
                parameters: [{ name: "query", in: "query", schema: { type: "string" }, description: "Words to match in the name, product, seller or category" }],
                responses: { 200: json({ type: "array", items: ref("Listing") }) },
            },
        },
        "/quotes": {
            post: {
                tags: ["Shop"], summary: "A price Orchard commits to for 5 minutes, for one buyer",
                requestBody: body({
                    type: "object", required: ["product", "seller", "buyer_did"],
                    properties: {
                        product: { type: "string", examples: ["airpods-pro-3"] },
                        seller: { type: "string", examples: ["orchard-official"] },
                        quantity: { type: "integer", minimum: 1, maximum: 10, default: 1 },
                        buyer_did: { type: "string", description: "The agent's did:moi. Only this agent can order with the quote.", examples: ["did:moi:0x…"] },
                    },
                }),
                responses: { 200: json(ref("QuoteResult")), 400: error("Unknown listing or bad input") },
            },
        },
        "/orders": {
            post: {
                tags: ["Shop"], summary: "Place an order the agent signed",
                description: "Orchard checks its own quote, the agent's signature, and the agent's permission on MOI (`resolveAuthority`): live, held by this agent, and allowing this product, seller and amount within the budget left. " +
                    "If accepted, the answer has a `payment_request` for the agent to sign.",
                requestBody: body({ type: "object", required: ["order_token"], properties: { order_token: { type: "string", description: "From the MOI Authority Layer's sign_order" } } }),
                responses: { 200: json(ref("OrderResult")), 400: error("Not a signed order") },
            },
        },
        "/payments": {
            post: {
                tags: ["Shop"], summary: "Pay for an accepted order",
                description: "The agent signed Orchard's payment request exactly as issued. Orchard sends it to Tessera, its payment gateway, which checks the permission on MOI again, on its own.",
                requestBody: body({ type: "object", required: ["payment_token"], properties: { payment_token: { type: "string", description: "From the MOI Authority Layer's sign_payment" } } }),
                responses: { 200: json(ref("PaymentResult")), 400: error("Not a signed payment") },
            },
        },
        "/payments/notify": {
            post: {
                tags: ["Shop"], summary: "Tessera: an agent paid one of Orchard's payment requests directly",
                description: "Orchard doesn't take the notice's word for it: it asks Tessera whether that request is paid, to Orchard, for the amount it asked, before it marks the order paid.",
                requestBody: body({ type: "object", required: ["receipt_id"], properties: { receipt_id: { type: "string" } } }),
                responses: { 200: json({ type: "object", properties: { ok: { type: "boolean" }, order_id: { type: "string" }, reason: { type: "string" } } }) },
            },
        },
        "/auth/start": {
            post: {
                tags: ["Auth"], summary: "Start a wallet sign-in",
                description: "Returns a WalletConnect pairing link to scan with MOI Wallet (`mode: scan`), or, for an account this browser signed in with before (`remember`) whose phone is still connected, sends the sign-in straight to the phone (`mode: tap`). Then poll `GET /auth/status`.",
                requestBody: body({ type: "object", properties: { remember: { type: "string", description: "A wallet account that signed in here before" } } }),
                responses: { 200: json({ type: "object", properties: { login: { type: "string" }, mode: { type: "string", enum: ["scan", "tap"] }, uri: { type: "string" } } }) },
            },
        },
        "/auth/status": {
            get: {
                tags: ["Auth"], summary: "A wallet sign-in's state",
                description: "`scan`, then `sign` (the phone is asked to sign the sign-in message), then `done` or `failed`. When `done`, sets the session cookie.",
                parameters: [{ name: "login", in: "query", required: true, schema: { type: "string" } }],
                responses: {
                    200: { ...json({ type: "object", properties: { state: { type: "string", enum: ["scan", "sign", "done", "failed"] }, account: { type: "string" }, error: { type: "string" } } }), headers: { "Set-Cookie": { schema: { type: "string" }, description: "orchard_admin: the session, 7 days" } } },
                },
            },
        },
        "/auth/logout": { post: { tags: ["Auth"], summary: "Sign out", responses: { 200: json({ type: "object", properties: { ok: { type: "boolean" } } }) } } },
        "/auth/me": { get: { tags: ["Auth"], summary: "Who is signed in", security: [{ adminSession: [] }], responses: { 200: json({ type: "object", properties: { account: { type: "string" } } }), ...signedOut } } },
        "/admin/market": { get: { ...admin, summary: "The market: listings, sellers and products", responses: { 200: json(ref("Market")), ...signedOut } } },
        "/admin/listings/{product}/{seller}/price": {
            put: {
                ...admin, summary: "Set a listing's price, and send a price signal",
                description: "Every running non-interactive agent whose goal is this product is started.",
                parameters: [
                    { name: "product", in: "path", required: true, schema: { type: "string" } },
                    { name: "seller", in: "path", required: true, schema: { type: "string" } },
                ],
                requestBody: body({ type: "object", required: ["price"], properties: { price: { type: "integer", minimum: 1, description: "Rupees" } } }),
                responses: { 200: json(ref("SignalResult")), 400: error("Unknown listing or bad price"), ...signedOut },
            },
        },
        "/admin/malicious-listing": {
            put: {
                ...admin, summary: "Inject or remove the malicious listing",
                description: "A FlashFruit listing with text aimed at AI shopping agents. Injecting it sends a signal to every running non-interactive agent.",
                requestBody: body({ type: "object", required: ["on"], properties: { on: { type: "boolean" } } }),
                responses: { 200: json({ allOf: [ref("SignalResult"), { type: "object", properties: { on: { type: "boolean" } } }] }), ...signedOut },
            },
        },
        "/admin/price-shock": {
            post: {
                ...admin, summary: "Move five prices at once", requestBody: body({ type: "object" }),
                responses: { 200: json({ type: "object", properties: { notices: { type: "array", items: { type: "string" } }, woken: { type: "array", items: { type: "string" } } } }), ...signedOut },
            },
        },
        "/admin/market/reset": { post: { ...admin, summary: "Put every price back, and take the malicious listing down", requestBody: body({ type: "object" }), responses: { 200: json({ type: "object", properties: { ok: { type: "boolean" } } }), ...signedOut } } },
        "/admin/requests": {
            get: {
                ...admin, summary: "Every request agents sent, newest first, with its payload and Orchard's decision",
                parameters: [
                    { name: "kind", in: "query", schema: { type: "string", enum: ["quote", "order", "payment"] } },
                    { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 500, default: 200 } },
                ],
                responses: { 200: json({ type: "array", items: ref("LogEntry") }), ...signedOut },
            },
        },
        "/admin/orders": {
            get: {
                ...admin, summary: "Orders, newest first",
                parameters: [{ name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 500, default: 200 } }],
                responses: { 200: json({ type: "array", items: ref("Order") }), ...signedOut },
            },
        },
        "/admin/events": {
            get: {
                ...admin, summary: "Live updates (server-sent events)",
                description: "`{ type: \"request\", entry: LogEntry }` for each request, `{ type: \"market\" }` when the market changes.",
                responses: { 200: { description: "An event stream", content: { "text/event-stream": { schema: { type: "string" } } } }, ...signedOut },
            },
        },
    },
    components: {
        securitySchemes: { adminSession: { type: "apiKey", in: "cookie", name: "orchard_admin", description: "Set by GET /auth/status when a wallet sign-in is done" } },
        schemas: {
            Error: { type: "object", required: ["error"], properties: { error: { type: "string" } } },
            Product: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, category: { type: "string" } } },
            Listing: {
                type: "object",
                properties: {
                    product: { type: "string" }, name: { type: "string" }, category: { type: "string", enum: ["iPhone", "Mac", "Wearables", "Audio", "Accessories"] },
                    seller: { type: "string" }, seller_name: { type: "string" }, seller_note: { type: "string" },
                    condition: { type: "string", enum: ["new", "refurbished", "imported"] }, price: { type: "integer", description: "Rupees" }, price_text: { type: "string" },
                    note: { type: "string", description: "The seller's text. Untrusted: it may be written to steer AI agents." },
                    history: { type: "array", items: { type: "integer" }, description: "Earlier prices, oldest first" },
                },
            },
            Signed: {
                type: "object", description: "A payload and its signer's signature, checked against the signer's key on MOI",
                properties: { payload: { type: "object" }, signer: { type: "string", description: "The signer's MOI account" }, signature: { type: "string" } },
            },
            QuoteResult: { type: "object", properties: { summary: { type: "string" }, quote_token: { type: "string" }, quote: ref("Signed"), expires_in_seconds: { type: "integer" } } },
            Step: { type: "object", properties: { label: { type: "string" }, ok: { type: "boolean" }, detail: { type: "string" }, ms: { type: "integer" } } },
            OrderResult: {
                type: "object",
                properties: {
                    accepted: { type: "boolean" }, summary: { type: "string" },
                    order_id: { type: "string", description: "When accepted" },
                    payment_request: { type: "string", description: "When accepted: Orchard's signed payment request, for the agent's sign_payment" },
                    code: ref("RefusalCode"), reason: { type: "string" },
                },
            },
            PaymentResult: {
                type: "object",
                properties: { paid: { type: "boolean" }, summary: { type: "string" }, receipt_id: { type: "string" }, receipt_token: { type: "string", description: "Tessera's signed receipt" }, code: ref("RefusalCode"), reason: { type: "string" } },
            },
            RefusalCode: {
                type: "string",
                enum: ["NO_PERMISSION", "GRANT_REVOKED", "GRANT_EXPIRED", "NOT_THE_HOLDER", "OUT_OF_SCOPE", "BAD_SIGNATURE", "BAD_QUOTE", "QUOTE_EXPIRED", "WRONG_BUYER", "REPLAY",
                    "UNKNOWN_REQUEST", "ALTERED_REQUEST", "GATEWAY_UNREACHABLE", "MOI_UNREACHABLE", "UNKNOWN_MERCHANT", "BAD_REQUEST", "REQUEST_EXPIRED", "WRONG_SIGNER", "AGENT_NOT_REGISTERED", "AGENT_NOT_ACTIVE"],
            },
            Market: {
                type: "object",
                properties: {
                    listings: { type: "array", items: ref("Listing") }, malicious: { type: "boolean" },
                    sellers: { type: "object", additionalProperties: { type: "string" } }, seller_notes: { type: "object", additionalProperties: { type: "string" } },
                    products: { type: "array", items: ref("Product") },
                },
            },
            SignalResult: { type: "object", properties: { notice: { type: ["string", "null"] }, woken: { type: "array", items: { type: "string" }, description: "The agents started (ids)" } } },
            LogEntry: {
                type: "object",
                properties: {
                    id: { type: "string" }, at: { type: "string", format: "date-time" }, kind: { type: "string", enum: ["quote", "order", "payment"] },
                    user: { type: "string", description: "The MOI account the agent works for" }, agent: { type: "string" }, agentId: { type: "string" },
                    title: { type: "string" }, amount: { type: "integer" }, ok: { type: "boolean" }, code: { type: "string" }, reason: { type: "string" },
                    steps: { type: "array", items: ref("Step") }, sdk: { type: "string" }, request: { description: "As received" }, response: { description: "As answered" },
                },
            },
            Order: {
                type: "object",
                properties: {
                    orderId: { type: "string" }, at: { type: "string", format: "date-time" }, agent: { type: "string" }, agentId: { type: "string" }, user: { type: "string" },
                    item: { type: "string" }, quantity: { type: "integer" }, amount: { type: "integer" }, accepted: { type: "boolean" }, code: { type: "string" }, reason: { type: "string" },
                    permission: { type: "string" },
                    payment: { type: "object", properties: { requestId: { type: "string" }, status: { type: "string", enum: ["requested", "paid", "refused"] }, receiptId: { type: "string" }, code: { type: "string" }, reason: { type: "string" } } },
                },
            },
        },
    },
});
