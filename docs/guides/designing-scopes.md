# Designing scopes

Give an agent the narrowest scope that does its job. The rules a scope follows are in [Concepts](../concepts.md#scope); this page is about choosing one.

## Use the service's names

Resources, actions and constraint keys belong to the service that checks them. Take them from its [published manifest](verifying-a-service.md#publish-what-you-accept), and pass the manifest to `grants.create`, so a misspelt name fails before it is written:

```ts
const manifest = await (await fetch("https://api.example.com/.well-known/mal.json")).json();
await mal.grants.create({ ...input, manifest });
```

## One grant per service

A grant is for one `context`, and `authorize` refuses it anywhere else. An agent that works with two services holds two grants.

## Constrain every value that matters

An entry with no constraints allows its actions without limit. Add a constraint for each value the service checks, such as amount, currency or recipient.

## Cap totals in the service

`max_amount: 1000` allows any number of payments of up to 1,000 each. To cap the total spent, have the service keep the running sum under each grant and pass that sum as the value. Short-lived grants also bound what can be spent.

## Keep delegation shallow

Set `maxDelegationDepth` to the least the job needs: `0` when the agent shouldn't pass anything on. Give a delegation `canDelegate: true` only when its holder must delegate again.

## Plan for renewal

A grant can't be extended. Before one runs out, issue its replacement, then revoke it. [`grants.expiring`](../reference/grants.md#grantsexpiring) finds the grants that are due.
