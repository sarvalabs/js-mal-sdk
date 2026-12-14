# Mandate: the js-mal-sdk reference app

AI agents with scoped, revocable permissions that you sign on your phone. Two independent companies check every agent
order and payment on MOI before they act, and one tap stops an agent everywhere. Agents, permissions and their
checks all go through [js-mal-sdk](../../README.md), from this repository.

## Where the SDK does the work

| What | Where | SDK |
|---|---|---|
| Connect: signing as a person's phone, or read-only | [`shared/chain.ts`](shared/chain.ts) `malFor` | `Mal.connect(signer \| provider)` |
| Sign on a phone: any js-moi-sdk `Signer` works, here one over WalletConnect | [`shared/phone.ts`](shared/phone.ts) `PhoneSigner` | |
| Register an agent, with its owner on MOI | [`mal/main.ts`](mal/main.ts) `registerAgent` | `mal.agents.create` |
| Give a permission: a scope with limits | [`shared/scope.ts`](shared/scope.ts) `buildScope`, [`mal/main.ts`](mal/main.ts) `createGrant` | `validateGrant`, `mal.grants.create` |
| Revoke, retire | [`mal/main.ts`](mal/main.ts) `revokeGrants`, `retireAgent` | `mal.grants.revoke`, `mal.agents.retire` |
| A person's permissions and history | [`mal/main.ts`](mal/main.ts) `readGrants`, `eventsOf` | `mal.grants.list`, `mal.events.list` |
| **Verify an order or payment** (Orchard, Tessera) | [`shared/verify.ts`](shared/verify.ts) `checkAuthority`, [`shared/scope.ts`](shared/scope.ts) `shopRequest`, `payRequest` | `mal.authorize` |
| Deploy the registry | [`scripts/setup.ts`](scripts/setup.ts) | `Mal.deploy` |
| Pause and resume an agent | [`scripts/e2e.ts`](scripts/e2e.ts) | `mal.agents.pause`, `resume` |

Verification is one call. Orchard checks an order like this:

```ts
const result = await mal.authorize({ ref, agentDid, agentId, context: CONTEXT, ...shopRequest(quote, spent) });
```

The values come from the signed quote, never from the agent: seller, product, amount, and the total Orchard has
already accepted under this permission. A refusal comes back as a result, with a code and every constraint broken.
Orchard and Tessera each verify with their own read-only client, and neither trusts the other.

## Services

| Folder | Service | Port | What it is |
|---|---|---|---|
| `mal/` | MOI Authority Layer | 8701 | The MCP connector people add in Claude (OAuth sign-in): phone wallet, agents and their keys, permissions, revokes. |
| `mandate/` | Mandate | 8700 | The web app: your agents, permissions, live activity. Wakes non-interactive agents' Claude routines. |
| `orchard/` | Orchard | 8702 | A merchant: MCP connector (`/mcp`), REST API (`/api/v1`), staff app (`/`). |
| `tessera/` | Tessera | 8703 | A payment gateway: MCP connector, REST API, staff app. |
| `gateway/` | Gateway | 8704 | The one public port: routes to the four services and keeps internal routes private. |
| `shared/` | | | Config, MOI access, signed payloads, verification, sign-in and chat-card code. |
| `scripts/` | | | Setup, health check, links, end-to-end test. |

Every tool and signed payload is listed in [docs/TOOLS.md](docs/TOOLS.md).

## Run it

You need Node.js 22, a [WalletConnect project id](https://cloud.reown.com), and KMOI for the host account, which
creates agent accounts and pays users' fees (about 500 to start).

```sh
npm run build --prefix ../..  # the SDK, which this app installs from the repository
npm install
cp .env.example .env          # set WALLETCONNECT_PROJECT_ID
npm run setup                 # secrets, accounts, and an AuthorityRegistry; prints the host address to fund
npm run dev                   # all five services, one terminal
```

Setup writes what it generates into `.env`. Keep `.env` and `.data/` private: `.data/` holds the agents' encrypted keys.

To use the connectors from Claude, give each service its own HTTPS tunnel to the gateway (port 8704), and put each
tunnel's address in its `*_PUBLIC_URL`. The tunnel must keep the public `Host` header (ngrok does by default).
`npm start` runs the services under PM2 instead.

```sh
npm run check                 # services, MOI, host balance, public links
npm run check -- 0x<account>  # also one account's agents, routines and permissions
npm run share                 # the links to give people
npm run e2e                   # every scenario against MOI, with emulated phones (stop the services first; about 4 min)
```

## Configuration

Everything is in `.env`, documented in `.env.example`. These are the settings you're most likely to change:

| Setting | Default | |
|---|---|---|
| `MOI_RPC_URL` | empty | Empty: MOI's devnet. Set it for a private devnet, with `FUNDER_MNEMONIC` |
| `MOI_AUTHORITY_REGISTRY_LOGIC_ID` | set by setup | The AuthorityRegistry |
| `MOI_AGENT_REGISTRY_LOGIC_ID` | the network's | The agent registry |
| `*_PUBLIC_URL` | localhost | Each service's public HTTPS address |
| `SPONSOR_DAILY_KMOI` | 400 | The most KMOI the host tops up one account with per day |
| `LOCAL_RUNNER` | off | `only`: run non-interactive agents on this machine instead of Claude routines |

## Security

- **Users' keys stay on their phones.** Every write (permission, revoke, agent registration) is signed in MOI Wallet.
- **Agents' keys** are encrypted at rest (`KEYSTORE_PASSPHRASE`). In production, use a KMS. An agent's key signs only as that agent.
- **Each company has its own key and MOI account**, and trusts nothing but MOI.
- **Identity is the wallet account,** proved by a signed sign-in message checked on MOI. The connector's OAuth only
  ties a Claude connection to that proof.
- **The staff apps** accept any wallet registered on MOI. In this demo, anyone can change Orchard's market.
- **Internal routes** (`/admin`, `/ingest`, `/signals`) never pass the gateway, and also need `ADMIN_TOKEN`.
- **Simulated:** Orchard's prices and Tessera's money. Permissions, revokes and agent registrations are real MOI transactions.
