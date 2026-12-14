// Tessera's API, described for its clients (OpenAPI 3.1). Served at /api/v1/openapi.json,
// with a reference page at /api/v1/docs. Keep it in step with the routes in main.ts.

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: unknown, description = "OK") => ({ description, content: { "application/json": { schema } } });
const body = (schema: unknown) => ({ required: true, content: { "application/json": { schema } } });
const error = (description: string) => json(ref("Error"), description);
const admin = { security: [{ adminSession: [] }], tags: ["Admin"] };
const signedOut = { 401: error("Not signed in as Tessera's admin") };

export const openapi = (server: string) => ({
    openapi: "3.1.0",
    info: {
        title: "Tessera API",
        version: "1.0.0",
        description: "Tessera is a payment gateway for merchants whose customers pay through AI agents.\n\n" +
            "**Merchants** send each payment the agent signed as a charge, signed with the merchant's own key. Tessera checks, on its own, that a merchant it serves sent it, " +
            "that the merchant asked for exactly this payment, that the agent signed it, and that the agent's permission on MOI allows it now. " +
            "A refusal is a normal answer (`paid: false`, with a `code`), not an HTTP error.\n\n" +
            "**The admin** signs in with MOI Wallet (`POST /auth/start`, then `GET /auth/status`) and gets a session cookie. Any wallet account registered on MOI can sign in. Writes need `content-type: application/json`.\n\n" +
            "Money is a ledger in Tessera: no value moves on chain.",
    },
    // The relative server first: "Try it out" on the reference page then calls the host that served it, with its session.
    servers: [{ url: new URL(server).pathname, description: "This host" }, { url: server, description: "Public address" }],
    tags: [
        { name: "Payments", description: "Charges from merchants, payments straight from agents, and receipts" },
        { name: "Auth", description: "The admin's sign-in" },
        { name: "Admin", description: "Every payment, and the permissions they were checked against" },
    ],
    paths: {
        "/charges": {
            post: {
                tags: ["Payments"], summary: "Charge a payment the agent signed",
                description: "`charge_token` is a signed Charge (domain `moi-authority/charge/v1`), signed by the merchant. It holds the agent's signed Payment, which holds the merchant's signed PaymentRequest.",
                requestBody: body({ type: "object", required: ["charge_token"], properties: { charge_token: { type: "string" } } }),
                responses: { 200: json(ref("ChargeResult")), 400: json(ref("ChargeResult"), "Not a signed charge (code BAD_CHARGE)") },
            },
        },
        "/payments": {
            post: {
                tags: ["Payments"], summary: "Pay directly: the payer brings its own signed payment",
                description: "`payment_token` is a signed Payment. Signed by the agent (domain `moi-authority/payment/v1`, from the MOI Authority Layer's sign_payment), or, with `payerDid` set, by the person who gave the order's permission, on their phone (the message from `userPaymentMessage`, from pay_direct; no agent permission is needed, and only for an interactive agent's order). It holds the merchant's signed PaymentRequest, which stands for the merchant here. Tessera runs the same checks as for a charge, pays, and tells the merchant, which confirms it with Tessera. Also the connector's `pay` tool; merchants charge with its `charge` tool or `/charges`.",
                requestBody: body({ type: "object", required: ["payment_token"], properties: { payment_token: { type: "string" } } }),
                responses: { 200: json(ref("ChargeResult")), 400: json(ref("ChargeResult"), "Not a signed payment (code BAD_PAYMENT)") },
            },
        },
        "/payment-requests/{id}": {
            get: {
                tags: ["Payments"], summary: "Whether a payment request is paid, and its receipt",
                parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
                responses: { 200: json({ type: "object", properties: { request_id: { type: "string" }, paid: { type: "boolean" }, receipt_id: { type: "string" }, amount: { type: "integer" }, merchant: { type: "string" }, paid_at: { type: "string", format: "date-time" }, via: { type: "string", enum: ["merchant", "agent"] }, last_refusal: { type: "object", properties: { code: { type: "string" }, reason: { type: "string" }, at: { type: "string" } } } } }) },
            },
        },
        "/receipts/{id}": {
            get: {
                tags: ["Payments"], summary: "One payment's receipt",
                parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
                responses: { 200: json(ref("Receipt")), 404: error("No such receipt") },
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
                    200: { ...json({ type: "object", properties: { state: { type: "string", enum: ["scan", "sign", "done", "failed"] }, account: { type: "string" }, error: { type: "string" } } }), headers: { "Set-Cookie": { schema: { type: "string" }, description: "tessera_admin: the session, 7 days" } } },
                },
            },
        },
        "/auth/logout": { post: { tags: ["Auth"], summary: "Sign out", responses: { 200: json({ type: "object", properties: { ok: { type: "boolean" } } }) } } },
        "/auth/me": { get: { tags: ["Auth"], summary: "Who is signed in", security: [{ adminSession: [] }], responses: { 200: json({ type: "object", properties: { account: { type: "string" } } }), ...signedOut } } },
        "/admin/overview": { get: { ...admin, summary: "Totals, spending over time, and the latest permissions as MOI holds them now", responses: { 200: json(ref("Overview")), ...signedOut } } },
        "/admin/payments": {
            get: {
                ...admin, summary: "Payments, newest first, each with the charge as received and the checks Tessera ran",
                parameters: [
                    { name: "status", in: "query", schema: { type: "string", enum: ["paid", "refused"] } },
                    { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 500, default: 200 } },
                ],
                responses: { 200: json({ type: "array", items: ref("Payment") }), ...signedOut },
            },
        },
        "/admin/merchants": { get: { ...admin, summary: "The merchants Tessera serves, by name and MOI account", responses: { 200: json({ type: "array", items: { type: "object", properties: { name: { type: "string" }, account: { type: "string" } } } }), ...signedOut } } },
        "/admin/events": {
            get: {
                ...admin, summary: "Live updates (server-sent events)", description: "`{ type: \"payment\", payment: Payment }` for each charge.",
                responses: { 200: { description: "An event stream", content: { "text/event-stream": { schema: { type: "string" } } } }, ...signedOut },
            },
        },
    },
    components: {
        securitySchemes: { adminSession: { type: "apiKey", in: "cookie", name: "tessera_admin", description: "Set by GET /auth/status when a wallet sign-in is done" } },
        schemas: {
            Error: { type: "object", required: ["error"], properties: { error: { type: "string" } } },
            Step: { type: "object", properties: { label: { type: "string" }, ok: { type: "boolean" }, detail: { type: "string" }, ms: { type: "integer" } } },
            ChargeResult: {
                type: "object",
                properties: {
                    paid: { type: "boolean" }, code: ref("RefusalCode"), reason: { type: "string" },
                    steps: { type: "array", items: ref("Step") }, sdk: { type: "string", description: "The js-mal-sdk calls that decided it" },
                    receipt_id: { type: "string" }, receipt_token: { type: "string", description: "Tessera's signed Receipt (base64url)" }, payer: { type: "string", description: "The did:moi of the user who granted the permission" },
                },
            },
            RefusalCode: {
                type: "string",
                enum: ["BAD_CHARGE", "UNKNOWN_MERCHANT", "BAD_REQUEST", "REQUEST_EXPIRED", "REPLAY", "WRONG_SIGNER", "BAD_SIGNATURE", "NO_PERMISSION", "GRANT_REVOKED", "GRANT_EXPIRED", "NOT_THE_HOLDER", "AGENT_NOT_REGISTERED", "AGENT_NOT_ACTIVE", "OUT_OF_SCOPE", "MOI_UNREACHABLE"],
            },
            Receipt: {
                type: "object",
                properties: { receipt_id: { type: "string" }, merchant: { type: "string" }, item: { type: "string" }, amount: { type: "integer", description: "Rupees" }, paid_at: { type: "string", format: "date-time" }, payer: { type: "string" }, agent: { type: "string" } },
            },
            Permission: {
                type: "object",
                properties: {
                    id: { type: "string" }, status: { type: "string", enum: ["live", "revoked", "expired"] }, agent: { type: "string" }, agentId: { type: "string" }, user: { type: "string" },
                    context: { type: "string" }, per_order: { type: "integer" }, budget: { type: "integer" }, spent: { type: "integer" },
                    payees: { type: "array", items: { type: "string" } }, expires_at: { type: "string", format: "date-time" },
                },
            },
            Overview: {
                type: "object",
                properties: {
                    stats: { type: "object", properties: { paid: { type: "integer" }, payments: { type: "integer" }, refused: { type: "integer" }, saved: { type: "integer" }, agents: { type: "integer" }, customers: { type: "integer" } } },
                    series: { type: "array", items: { type: "object", properties: { at: { type: "string", format: "date-time" }, amount: { type: "integer" } } } },
                    permissions: { type: "array", items: ref("Permission") },
                },
            },
            Payment: {
                type: "object",
                properties: {
                    chargeId: { type: "string" }, requestId: { type: "string" }, receiptId: { type: "string" }, at: { type: "string", format: "date-time" },
                    merchant: { type: "string" }, agent: { type: "string" }, agentId: { type: "string" }, user: { type: "string", description: "The MOI account the agent works for" },
                    item: { type: "string" }, amount: { type: "integer" }, paid: { type: "boolean" }, code: { type: "string" }, reason: { type: "string" },
                    payerDid: { type: "string" }, permission: { type: "string" }, steps: { type: "array", items: ref("Step") }, sdk: { type: "string" },
                    request: { description: "The charge exactly as the merchant sent it" },
                },
            },
        },
    },
});
