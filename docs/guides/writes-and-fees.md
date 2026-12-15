# Writes and fees

What a write costs, who pays, and how it reaches MOI. Reads are free.

## Costs

| | Paid by | |
|---|---|---|
| **Fuel** | The sender, or a [fee payer](#sponsor-a-write) | For running the write |
| **Storage collateral** | The sender, in KMOI | For the bytes the write adds, locked while they are stored |

Collateral is the larger cost. Every record lives in its issuer's account, so each issuer pays for its own records, and nobody can make you store theirs.

| Write | Bytes added |
|---|---|
| Grant, one entry and one constraint | 319 |
| Delegation, one entry and one constraint | 382 |
| Grant, three entries and six constraints | 784 |
| Revocation | 40 |
| An account's first grant, and its first delegation | +72 each |
| An account's first revocation of each | +32 each |

On devnet a byte locks 1,000,000 anu, so a small grant locks about 0.3 KMOI. Shorter names and values cost less. Every grant and delegation write has an `.estimate` that returns both costs before you send it.

## Sending

1. **Checked** locally: shape, chain, narrowing. A refused write costs nothing.
2. **Simulated** to size the fuel, with a 20% margin. A contract error such as `ALREADY_REVOKED` stops it here, still at no cost.
3. **Submitted.** One account's writes are submitted one at a time within a process, so they never collide. Only rejections before execution are retried, so a write is never duplicated.
4. **Confirmed** from its receipt.

Each failure and what to do about it is in [Errors](../reference/errors.md#sending). Fuel price, limit, fee payer and timeout can be set per write: see [`WriteOverrides`](../reference/types.md#writeoverrides).

## Sponsor a write

A fee payer pays the fuel; the sender still pays the storage, so it needs KMOI too.

```ts
await mal.delegations.create(input, { feePayer: ownerWallet });
```

A remote sponsor signs the exact interaction it is shown:

```ts
const feePayer = {
    account: "0x6e0a…77b2",
    sign: (interaction) => sponsorApi.sign(interaction), // returns its signatures
};
```

Agent writes take no fee payer.
