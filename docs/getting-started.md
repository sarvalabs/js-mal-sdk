# Getting started

Authority involves three parties, and each runs its own code with its own key:

| Where | Who | Does |
|---|---|---|
| [Your app](#1-your-app-register-and-grant) | The grantor | Registers the agent, grants it authority, revokes it |
| [The agent](#2-the-agent-delegate) | The agent | Uses the grant, and can delegate part of it |
| [The service](#3-the-service-verify) | The verifier | Checks each request before acting on it |

Each needs `js-mal-sdk` and `js-moi-sdk` installed. The grantor and the agent sign writes, so their wallets need KMOI for fuel and storage; [MOI Wallet](https://wallet.moi.technology) creates and funds accounts. The service only reads, and needs no key.

## 1. Your app: register and grant

Register the agent with the account it acts as, then grant it payments of up to 1,000 each, in USD or EUR, for a week.

```ts
import { VoyageProvider, Wallet } from "js-moi-sdk";
import { Mal } from "js-mal-sdk";

const wallet = await Wallet.fromMnemonic(process.env.MNEMONIC!);
wallet.connect(new VoyageProvider("devnet"));

const mal = await Mal.connect(wallet);

const { agentId } = await mal.agents.create({
    url: "https://agent.example.com",
    cardUri: "https://agent.example.com/card.json",
    wallet: "0x4f2a…31c0", // the agent's account
});

const { grantId } = await mal.grants.create({
    context: "api.example.com",
    agentId,
    scope: [{
        resource: "payments",
        actions: ["create"],
        constraints: {
            max_amount: { kind: "number", value: 1000 },
            currency: { kind: "strings", value: ["USD", "EUR"] },
        },
    }],
    maxDelegationDepth: 1,
    expiresAt: Math.floor(Date.now() / 1000) + 7 * 86_400,
});
```

```json
{ "agentId": "agent_1", "grantId": "grt_9f3c…a1e4_1" }
```

Give the agent its `agentId` and `grantId`. How they reach it is up to your app.

## 2. The agent: delegate

The agent presents its `grantId` with each request it makes to a service, and signs the request with its wallet.

It can also pass part of the grant on, if the grant allows it. A delegation can only narrow its parent: anything wider is refused before it is sent.

```ts
import { VoyageProvider, Wallet } from "js-moi-sdk";
import { Mal } from "js-mal-sdk";

const wallet = await Wallet.fromMnemonic(process.env.AGENT_MNEMONIC!);
wallet.connect(new VoyageProvider("devnet"));

const mal = await Mal.connect(wallet);

const { delegationId } = await mal.delegations.create({
    parentId: grantId,
    delegateeDid: "did:moi:7b1d…e05a",
    scope: [{
        resource: "payments",
        actions: ["create"],
        constraints: {
            max_amount: { kind: "number", value: 250 },
            currency: { kind: "strings", value: ["USD"] },
        },
    }],
    expiresAt: Math.floor(Date.now() / 1000) + 86_400,
});
```

```json
{ "delegationId": "del_4f2a…31c0_1" }
```

## 3. The service: verify

The service checks each request before acting on it. It takes `agentDid` from its own check of the request's signature, and `values` from the payment it would make. See [Verifying a service](guides/verifying-a-service.md).

```ts
import { VoyageProvider } from "js-moi-sdk";
import { Mal } from "js-mal-sdk";

const verifier = await Mal.connect(new VoyageProvider("devnet"));

const result = await verifier.authorize({
    ref: request.grantId,
    agentDid,
    agentId: request.agentId,
    context: "api.example.com",
    resource: "payments",
    action: "create",
    values: { max_amount: payment.amount, currency: payment.currency },
});
```

A payment of 400 USD is allowed:

```json
{ "ok": true, "authority": { "grantorDid": "did:moi:9f3c…a1e4", "chain": ["grt_9f3c…a1e4_1"], "…": "…" }, "agent": { "agentId": "agent_1", "…": "…" } }
```

A payment of 1,200 USD is refused, with the reason:

```json
{ "ok": false, "code": "OUT_OF_SCOPE", "reason": "max_amount 1200 > 1000", "breaches": [{ "constraint": "max_amount", "reason": "max_amount 1200 > 1000" }] }
```

## 4. Your app: revoke

Revoking the grant ends it, and the delegation under it, for every service, as soon as it commits.

```ts
await mal.grants.revoke(grantId);
```

The service's next check:

```json
{ "ok": false, "code": "GRANT_REVOKED", "reason": "grt_9f3c…a1e4_1 is revoked" }
```

## Next

- [Concepts](concepts.md): the model, and what every check proves
- [Verifying a service](guides/verifying-a-service.md): authenticate callers, and put `authorize` in front of your API
- [API reference](reference/client.md): every method, with its inputs and outputs
