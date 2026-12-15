[![npm](https://img.shields.io/npm/v/js-mal-sdk?style=for-the-badge&color=red)](https://www.npmjs.com/package/js-mal-sdk)
[![ci](https://img.shields.io/github/actions/workflow/status/sarvalabs/js-mal-sdk/ci.yml?branch=main&style=for-the-badge&label=ci)](https://github.com/sarvalabs/js-mal-sdk/actions/workflows/ci.yml)
![license](https://img.shields.io/badge/license-MIT%2FApache--2.0-informational?style=for-the-badge)

# js-mal-sdk

**Scoped, revocable authority for AI agents, recorded on MOI.**

The TypeScript SDK for the MOI Authority Layer. A person grants an agent exactly what it may do, the agent can pass a narrower part on, and any service can check a request against the whole chain before it acts.

- **Grant, delegate, revoke.** Every write is checked before it is sent, so a mistake costs nothing.
- **Delegation only narrows.** Fewer actions, lower limits, earlier expiry. Nothing can widen what it was given.
- **One call to verify.** `authorize` proves every link on MOI and returns a decision with its reason. It needs no key.
- **Agents built in.** Register agents, publish their cards, and pause or retire them to stop them everywhere.
- **Typed end to end.** Every input, record, result and error code is typed.

## Install

```sh
npm install js-mal-sdk js-moi-sdk
```

Node 20+ or a modern browser. `js-moi-sdk` 0.9 is a peer dependency.

## Overview

Your app grants an agent what it may do:

```ts
import { Mal } from "js-mal-sdk";

const mal = await Mal.connect(wallet);

const { grantId } = await mal.grants.create({
    context: "api.example.com",
    agentId: "agent_1",
    scope: [{
        resource: "payments",
        actions: ["create"],
        constraints: {
            max_amount: { kind: "number", value: 1000 },
            currency: { kind: "strings", value: ["USD"] },
        },
    }],
    maxDelegationDepth: 0,
    expiresAt: Math.floor(Date.now() / 1000) + 7 * 86_400,
});
```

A service checks each request from the agent before acting on it, with no key:

```ts
import { Mal } from "js-mal-sdk";

const verifier = await Mal.connect(provider);

const result = await verifier.authorize({
    ref: grantId,
    agentDid,
    agentId: "agent_1",
    context: "api.example.com",
    resource: "payments",
    action: "create",
    values: { max_amount: 1200, currency: "USD" },
});
// { ok: false, code: "OUT_OF_SCOPE", reason: "max_amount 1200 > 1000", … }
```

Your app can revoke the grant at any time, and every check fails from then on:

```ts
await mal.grants.revoke(grantId);
```

## Documentation

| | |
|---|---|
| [Getting started](docs/getting-started.md) | Register an agent, then grant, delegate, verify and revoke |
| [Concepts](docs/concepts.md) | Grants, delegations, scopes, and what every check proves |
| [API reference](docs/reference/client.md) | [Client](docs/reference/client.md) · [Agents](docs/reference/agents.md) · [Grants](docs/reference/grants.md) · [Delegations](docs/reference/delegations.md) · [Verification](docs/reference/verification.md) · [Events](docs/reference/events.md) · [Utilities](docs/reference/utilities.md) · [Types](docs/reference/types.md) · [Errors](docs/reference/errors.md) |
| Guides | [Verifying a service](docs/guides/verifying-a-service.md) · [Designing scopes](docs/guides/designing-scopes.md) · [Writes and fees](docs/guides/writes-and-fees.md) |
| [Contract](docs/reference/contract.md) | The AuthorityRegistry logic on MOI |
| [Agent skill](js-mal-skills/README.md) | Teaches coding agents to build with the SDK |
| [Mandate on MOI](examples/mandate/README.md) | An app built on the SDK |

## Community

Ask questions on [Discord](https://discord.moi.technology/), and report bugs in [GitHub issues](https://github.com/sarvalabs/js-mal-sdk/issues). Report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The SDK is pre-1.0, so its API may change before `1.0.0`; the [changelog](CHANGELOG.md) records every change.

## License

© 2026 Sarva Labs Inc. & MOI Protocol Developers. Licensed under either [Apache License 2.0](LICENSE-APACHE) or [MIT](LICENSE-MIT), at your option.

Unless you state otherwise, any contribution you intentionally submit for inclusion in this work, as defined in the Apache-2.0 license, is dual licensed as above, without any additional terms or conditions.
