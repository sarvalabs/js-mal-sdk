# Connectors, tools, APIs and payloads

Three MCP connectors, the same for every user and every agent:

| Connector | URL | Sign-in | Who uses it |
|---|---|---|---|
| MOI Authority Layer | `<MAL_PUBLIC_URL>/mcp` | OAuth 2.1 (dynamic client registration, PKCE). The connection becomes a wallet account when the phone signs a sign-in message. | You, your interactive agents in chats, your non-interactive agents in routine runs |
| Orchard | `<ORCHARD_PUBLIC_URL>/mcp` | None: everything it accepts is signed | Agents |
| Tessera | `<TESSERA_PUBLIC_URL>/mcp` | None: every payment it takes is signed | Merchants (Orchard charges through it), and agents or you paying directly |

The tool lists below are what the servers return (`tools/list`).

Orchard and Tessera also have REST APIs, described in OpenAPI 3.1. Their admin apps use only these APIs; the connectors
call the same service code.

| API | Reference | Spec | For |
|---|---|---|---|
| Orchard | `<ORCHARD_PUBLIC_URL>/api/v1/docs` | `/api/v1/openapi.json` | Agents: `GET /products`, `GET /listings`, `POST /quotes`, `POST /orders`, `POST /payments`. Tessera: `POST /payments/notify` (a request was paid directly). Admin: the market, prices, the malicious listing, price shock, reset, requests, orders, live events |
| Tessera | `<TESSERA_PUBLIC_URL>/api/v1/docs` | `/api/v1/openapi.json` | Merchants: `POST /charges`. Payers: `POST /payments` (pay directly). Anyone: `GET /payment-requests/{id}`, `GET /receipts/{id}`. Admin: overview, payments, merchants, live events |

Agents' and merchants' routes need no account: what they send is signed, and the permission on MOI decides. Admin
routes need the company's admin session: a MOI Wallet sign-in (`POST /auth/start`, then `GET /auth/status`; a cookie for 7 days). Any wallet account registered on MOI can sign in.

## Which agent a call acts as

| Caller | Acts as | How |
|---|---|---|
| A chat | The connection's current interactive agent (`use_agent` switches it) | Default |
| A routine run | The non-interactive agent it was woken for | `run_pass` on each agent tool. The web app asks the MOI Authority Layer for a pass (`POST /admin/run-pass`) and puts it in the notice that fires the routine. A pass names one agent, works only on its owner's connection, and expires after 20 minutes. A chat never gets one. |
| The local runner | One non-interactive agent | An internal link, `/agents/<account>/<secret>/mcp`, that the gateway doesn't pass |

## MOI Authority Layer

### For you

| Tool | Inputs | What it does |
|---|---|---|
| `connect_wallet` | `show_link?` | Shows a card with a WalletConnect QR. `show_link` returns the pairing link, only if you can't see the QR. |
| `wait_for_wallet` | | Waits for the scan and the sign-in signature (checked against the account's key on MOI). Nothing is written on MOI. |
| `disconnect_wallet` | | Ends the WalletConnect session and unlinks this connection from the wallet account. Agents and permissions on MOI are unchanged; `connect_wallet` links it again. |
| `create_agent` | `name`, `type` (`interactive` \| `autonomous`) | A new agent with its own key and MOI account (`did:moi:…`). Claude must ask you for both. Your phone then registers it as yours in the agent registry on MOI (`check_approval`). |
| `register_agent` | `name` | Registers an existing agent in the agent registry on MOI with you as owner (phone approves). Only for an agent that isn't registered yet (`list_agents`: `registry_id` null); `create_agent` already does it. |
| `list_agents` | | Your agents, and which one this chat acts as. |
| `use_agent` | `name` | Switches this chat's interactive agent. |
| `retire_agent` | `name` | It signs nothing from now on; its live permissions are revoked (phone approves). |
| `start_agent` | `name`, `goal`, `product`, `quantity` | A non-interactive agent's goal, in your words, and the Orchard product it is about. Price signals for that product (and new listings) start it until it has bought `quantity` units or you pause it, also without a live permission: then it tries and is refused. |
| `stop_agent` / `resume_agent` | `name` | Pause and resume a non-interactive agent. |
| `create_grant` | `agent?`, `products`, `sellers`, `max_amount`, `max_total?`, `minutes`, `context?` | A draft permission, shown as an editable card. Nothing is signed. Validated: known products and sellers, `max_total ≥ max_amount`, 1 minute to 7 days. |
| `send_grant` | `draft_id` | Sends the draft as it stands to your phone. |
| `check_approval` | `approval_id` | Waits for you to approve or reject on the phone. |
| `pay_direct` | `payment_request` | Only when you say you'll pay yourself: your phone signs Orchard's payment request with your own key instead of the agent's `sign_payment`. Once approved, returns `payment_token` for Tessera's `pay` or Orchard's `confirm_payment`. Only the person who gave the order's permission can, and only for an interactive agent's order. |
| `revoke` | `permission_id` or `agent` | Revokes on MOI (phone approves). Every service refuses it from the next request. |
| `my_permissions` | | Every permission you gave, with its status on MOI. |
| `history` | | Permission records on MOI (verified, with block heights), Orchard's orders and Tessera's payments, for your agents. |

App-only tools (called by the chat cards, hidden from the model): `ui_send_grant` (the card's **Send to my phone**, with
the edited terms), `ui_status` (live state for a card), `ui_grant` (a permission as MOI holds it).

### For agents

| Tool | Inputs | Returns |
|---|---|---|
| `my_authority` | `run_pass?` | The agent's name, did, type, permissions; for a non-interactive agent, its goal and progress (`phase`: `no_goal`, `running`, `paused`, `waiting_for_permission`, `done`, `retired`). |
| `sign_order` | `quote_token`, `permission_id?`, `run_pass?` | `order_token`: the Order, signed with the agent's key. With no live permission, it signs with an empty `ref`, and Orchard refuses. |
| `sign_payment` | `payment_request`, `run_pass?` | `payment_token`: the Payment, signed with the agent's key. |
| `report_run` | `report`, `outcome` (`bought` \| `refused` \| `nothing_to_do` \| `error`), `run_pass` | Ends a routine run with a report for the web app. |

## Orchard

| Tool | Inputs | What it does |
|---|---|---|
| `search_products` | `query?` | Listings: product id, seller id, price, condition, the seller's note. One market: every agent sees the same prices. |
| `get_quote` | `product`, `seller`, `quantity?`, `buyer_did` | `quote_token`: a Quote Orchard signs, valid 5 minutes, for that buyer. |
| `place_order` | `order_token` | Checks the order (below). If accepted, returns `payment_request`, signed by Orchard. |
| `confirm_payment` | `payment_token` | Checks that it is the payment Orchard asked for, then signs a Charge and sends it to Tessera's `charge` tool, as an MCP client. Returns Tessera's answer (`paid`, `receipt_id` or `code`, `reason`). If the request was already paid directly at Tessera, it says so and charges nothing again. |

## Tessera

| Tool | Inputs | What it does |
|---|---|---|
| `charge` | `charge_token` | For merchants, not agents: charges a payment carried in a Charge the merchant signed. Orchard's `confirm_payment` uses it. |
| `pay` | `payment_token` | Pays directly, instead of through Orchard: a payment from `sign_payment` (the agent pays) or `pay_direct` (you pay). Only when you ask. Tessera then tells Orchard (`POST /api/v1/payments/notify`), and Orchard confirms with `payment_status` before it marks the order paid. |
| `payment_status` | `request_id` | Whether a payment request is paid, with its receipt, or why it was last refused. |
| `spend_summary` | `agent_did` | What Tessera paid and refused for an agent. |
| `get_receipt` | `receipt_id` | One receipt. |

Both `charge` and `pay` run the same checks (below) and answer `paid`, with `receipt_id`, or `code` and `reason`. The REST
API has the same two: `POST /api/v1/charges` and `POST /api/v1/payments`.

## The payment flow

```
agent ──get_quote──────────────▶ Orchard      Quote            signed by Orchard
agent ──sign_order─────────────▶ MAL          Order            signed by the agent  { quote, ref: permission, agentDid }
agent ──place_order────────────▶ Orchard      checks on MOI → PaymentRequest  signed by Orchard
agent ──sign_payment───────────▶ MAL          Payment          signed by the agent  { request, ref, agentDid }
agent ──confirm_payment────────▶ Orchard      Charge           signed by Orchard    { payment }
                                 Orchard ──charge (Tessera MCP)──▶ Tessera: checks on MOI → Receipt  signed by Tessera
```

Only when you ask, the payment can take another way:

- **You pay it yourself.** Instead of `sign_payment`, `pay_direct` has your phone sign the Payment, with `payerDid` set
  to you. It still goes to `confirm_payment` or Tessera's `pay`.
- **Straight to Tessera.** Instead of `confirm_payment`, the payment goes to Tessera's `pay`. Tessera tells Orchard,
  which asks Tessera's `payment_status` before it marks the order paid.

### Payloads

Every message is `{ payload, signer, signature }`. `signer` is the issuing MOI account. The signature covers
`<domain>\n<canonical JSON of payload>` (keys sorted at every level), with the account's MOI key (ECDSA secp256k1),
and anyone can check it against that account's keys on MOI. Between tools, a message travels as one opaque token:
base64url of its JSON. Any change breaks the signature. Amounts are in rupees; times are Unix seconds.

| Message | Domain | Signed by | Payload |
|---|---|---|---|
| Quote | `moi-authority/quote/v1` | Orchard | `quoteId, store, seller, product, name, unitPrice, quantity, amount, buyerDid, issuedAt, expiresAt` |
| Order | `moi-authority/order/v1` | Agent | `ref` (permission id), `agentDid`, `agentRegistryId`, `quote` (the signed Quote), `nonce`, `issuedAt` |
| PaymentRequest | `moi-authority/payment-request/v1` | Orchard | `requestId, payee, amount, orderId, item, ref, agentDid, issuedAt, expiresAt` |
| Payment | `moi-authority/payment/v1` | Agent, or you | `request` (the signed PaymentRequest), `agentDid`, `agentRegistryId`, `ref`, `payerDid?`, `issuedAt` |
| Charge | `moi-authority/charge/v1` | Orchard | `chargeId`, `payment` (the signed Payment), `sentAt` |
| Receipt | `moi-authority/receipt/v1` | Tessera | `receiptId, requestId, amount, payee, agentDid, payerDid, paidAt` |

Every payload also has `v: 1`. `agentRegistryId` is the agent's entry in the agent registry on MOI (`agent_183`).

A Payment you pay yourself (`pay_direct`, `payerDid` set) is signed on your phone as a readable message: the amount,
payee, item and order, then the SHA-256 of `<payment domain>\n<canonical JSON of the payment>`, so the signature
still covers every byte (`userPaymentMessage` in `shared/signed.ts`).

### Orchard's checks on an order

1. **Quote from Orchard.** The quote is Orchard's own, it hasn't expired, it was made for this agent (`WRONG_BUYER`), and this order wasn't placed before (`REPLAY`).
2. **Signed by the agent.** The order's signature matches `agentDid`'s key on MOI.
3. **The permission on MOI.** `registry.resolveAuthority(ref, { requireActive: true })`: it exists, it isn't revoked or expired, and the agent holds it (`NOT_THE_HOLDER`).
4. **Agent active on MOI.** The agent's entry in the agent registry (`agentRegistryId`) exists, is for this agent's account (`AGENT_NOT_REGISTERED`), and is `ACTIVE` (`AGENT_NOT_ACTIVE`). Read with Orchard's own connection, kept 10 seconds.
5. **Inside what you signed.** Product, seller, the most per order, and the total budget, counting what Orchard already accepted under this permission (`OUT_OF_SCOPE`).

Steps 2 to 5 are `checkAuthority` in `shared/verify.ts`, which Tessera runs too.

### Tessera's checks on a payment

The same checks for `charge` (the merchant brings it) and `pay` (the payer brings it).

1. **Request from the merchant.** A merchant Tessera serves signed it: the Charge, or, paid directly, the PaymentRequest itself (`UNKNOWN_MERCHANT`). The payment request is that merchant's own, for that merchant (`BAD_REQUEST`), and not expired (`REQUEST_EXPIRED`).
2. **Not paid before** (`REPLAY`).
3. **For the order the merchant named.** The payment names the same agent and permission as the request (`WRONG_SIGNER`).
4. Then one of two:
   - **The agent pays.** The same `checkAuthority` as Orchard, made by Tessera on its own: signed by the agent, permission live on MOI, the agent holds it, agent active on MOI, and inside what you signed (the payee and the amount, counting what Tessera already paid under this permission).
   - **You pay** (`payerDid` set). Signed by you, on your phone (`BAD_SIGNATURE`, `WRONG_SIGNER`), and you are the person who gave the order's permission (`mal.grants.get`; `NOT_THE_GRANTOR`). Your own authority needs no permission.

Orchard also refuses a payment that doesn't match the request it issued (`ALTERED_REQUEST`, `UNKNOWN_REQUEST`), so it can't
be made to charge more than the agent signed.

### Refusal codes

| Code | Meaning |
|---|---|
| `NO_PERMISSION` | The agent signed with no permission |
| `UNKNOWN_GRANT` | No such permission on MOI |
| `GRANT_REVOKED`, `GRANT_EXPIRED` | The permission was revoked, or its time ran out |
| `NOT_THE_HOLDER` | The signer isn't an agent the permission names (a stolen permission) |
| `AGENT_NOT_REGISTERED`, `AGENT_NOT_ACTIVE` | The agent has no entry in the agent registry on MOI for its account, or its owner paused or retired it |
| `NOT_THE_GRANTOR` | Paying yourself: you aren't the person who gave the order's permission |
| `OUT_OF_SCOPE` | Product, seller, amount per order, or budget outside the permission |
| `BAD_SIGNATURE`, `WRONG_SIGNER` | A signature doesn't match the account it claims |
| `BAD_QUOTE`, `QUOTE_EXPIRED`, `WRONG_BUYER` | The quote isn't Orchard's, has expired, or is for another agent |
| `REPLAY` | Already placed, or already paid |
| `ALTERED_REQUEST`, `UNKNOWN_REQUEST` | The payment isn't the one Orchard asked for |
| `UNKNOWN_MERCHANT`, `BAD_REQUEST`, `REQUEST_EXPIRED` | Tessera: the payment isn't from a merchant it serves, or the request inside isn't valid |
| `BAD_CHARGE`, `BAD_PAYMENT` | Tessera: the token isn't a signed charge, or a signed payment |
| `MOI_UNREACHABLE`, `GATEWAY_UNREACHABLE` | MOI, or Tessera, couldn't be reached after retries: try again |
