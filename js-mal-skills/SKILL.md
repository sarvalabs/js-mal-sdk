---
name: js-mal-sdk
description: Reference and working patterns for js-mal-sdk, the TypeScript SDK for the MOI Authority Layer (MAL) — scoped, revocable authority for AI agents on MOI. Use whenever code imports from js-mal-sdk, or a task involves registering agents in MOI's agent registry, granting an agent a scope, delegating part of a grant, revoking, verifying an agent's request with authorize/resolve, reading MAL events, or handling MalError codes.
homepage: https://github.com/sarvalabs/js-mal-sdk
metadata:
  openclaw:
    emoji: "🔐"
    requires:
      bins: ["node"]
---

# js-mal-sdk

`js-mal-sdk` lets a grantor give an agent exactly what it may do, lets the agent pass a narrower part on, and lets any service check a request against the whole chain before acting. Records live on MOI; verifying reads them and needs no key.

```ts
import { Mal, MalError, isMalError, ErrorCode, LIMITS, didOf, accountOf, isDid, validateGrant, validateDelegation, buildAgentCard } from "js-mal-sdk";
import type { Grant, Delegation, ScopeEntry, ConstraintValue, AuthorizeResult, ResolvedAuthority, AgentProfile } from "js-mal-sdk";
```

`js-moi-sdk` 0.9 is a peer dependency: it supplies the `Wallet` and providers that `Mal.connect` takes.

## Read the reference that matches the task

| Task | Reference |
|---|---|
| Every method, signature and return type | `references/api.md` |
| Writing a scope; constraint kinds; what narrowing allows; limits | `references/scope.md` |
| Putting `authorize` in front of a service; authenticating the caller | `references/verification.md` |
| Fuel, storage collateral, estimates, fee payers, write failures | `references/writes.md` |
| Every `ErrorCode`, when it occurs, and what to do | `references/errors.md` |

## The flow, by where code runs

The grantor's app, the agent and the verifying service are separate processes, each with its own key. Never load several parties' wallets into one process.

**Grantor's app** — register the agent, grant, and later revoke:

```ts
const wallet = await Wallet.fromMnemonic(process.env.MNEMONIC!);
wallet.connect(new VoyageProvider("devnet"));
const mal = await Mal.connect(wallet);

const { agentId } = await mal.agents.create({ url, cardUri, wallet: agentAccount });
const { grantId } = await mal.grants.create({
    context: "api.example.com",
    agentId,
    scope: [{ resource: "payments", actions: ["create"], constraints: { max_amount: { kind: "number", value: 1000 } } }],
    maxDelegationDepth: 0,
    expiresAt: Math.floor(Date.now() / 1000) + 7 * 86_400,
});

await mal.grants.revoke(grantId);
```

**Agent** — signs requests with its own wallet and presents `grantId`; may delegate if the grant allows it:

```ts
const mal = await Mal.connect(agentWallet);
const { delegationId } = await mal.delegations.create({ parentId: grantId, delegateeDid, scope: narrowerScope, expiresAt });
```

**Service** — read-only client; authenticate the caller first, then authorize:

```ts
const verifier = await Mal.connect(new VoyageProvider("devnet"));
const result = await verifier.authorize({
    ref, agentDid, agentId,
    context: "api.example.com", resource: "payments", action: "create",
    values: { max_amount: payment.amount },
});
if (!result.ok) return reply(403, { code: result.code, reason: result.reason });
```

## Rules that bite

- **`Mal.connect` needs no registry id.** It uses devnet's AuthorityRegistry and agent registry; `MOI_AUTHORITY_REGISTRY_LOGIC_ID` / `authorityRegistryLogicId` override it. It refuses a logic whose layout doesn't match the SDK (`INVALID_ARGUMENT`).
- **A client from a provider only reads.** Any write on it throws `READ_ONLY_CLIENT`. Pass a `Wallet` already `connect`ed to a provider to write.
- **`authorize` does not authenticate.** It checks that `agentDid` holds the authority, never that the caller is `agentDid`. Verify the caller's signature first (`references/verification.md`).
- **`authorize` returns refusals; it throws only when it cannot decide** (e.g. `NETWORK_ERROR`). Treat a throw as a refusal, never an allow.
- **Take `values` from the operation, not from the agent's claims.** Every constraint in the matched entry needs a value; a missing one is `OUT_OF_SCOPE`. A `number` is a ceiling per request, not a running total.
- **A `ref` needs a resolver.** `authorize` refuses a `ref` constraint unless `options.refs` has a resolver for its key, and allows only when it returns `true`. A delegation keeps a `ref` exactly.
- **`requireAgent` defaults to `true`:** `agentId` must be registered, `ACTIVE`, and its wallet must be `agentDid`. A delegatee that isn't a registered agent needs `{ requireAgent: false }`.
- **Times are epoch seconds** (not ms, not ns). `expiresAt` must be in the future; anything within `clockSkewSeconds` (default 30) of expiry counts as expired.
- **Records never change.** No extend, no edit: issue a new grant, then revoke the old. Only the issuer revokes; revocation is final and ends everything below it.
- **A delegation only narrows.** The signer must hold the parent; same resource, subset of actions, every parent constraint kept at the same or a narrower value, expiry no later than the parent's, within `maxDelegationDepth`, and `canDelegate` (default `false`) on a parent delegation. Anything else is refused before sending.
- **`grants.get(...).status` describes that record alone.** To know whether a grant or delegation is usable now, call `resolve` or `authorize`.
- **Changing an agent's wallet changes its identity.** Grants bound to the old wallet's DID stop passing `authorize`; issue new ones.
- **The sender pays storage collateral** in KMOI (about 0.3 KMOI for a small grant), even when a `feePayer` pays the fuel. Price writes with `.estimate`.
- **`RECEIPT_TIMEOUT` doesn't mean it failed.** The write may still commit; check with `get` or `list` before resending.
- **Agent writes are different:** no `feePayer`, no `.estimate`, no returned hash, and `agents.list` pages hold at most 25 ids.
- **`isAuthentic` is for history, never access.** It answers whether a record was valid when written.
- **Event feeds shown to people need `verified: true`**; anyone can write a record around the SDK. `events.watch` delivers at least once: make handlers idempotent.

## Verifying against the source

Verified against js-mal-sdk 0.1.0-rc3. The authority is the source under `src/`. When a claim matters, grep the symbol in `src/`: public exports are in `src/index.ts`, types in `src/types.ts`, error codes in `src/errors.ts`, limits in `src/limits.ts`.
