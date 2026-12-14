# Writes

Verified against js-mal-sdk 0.1.0-rc2, in `src/network/interaction.ts`, `src/core/storage-cost.ts`, `src/types.ts`.

## Costs

- **Fuel:** paid by the sender, or by a `feePayer`.
- **Storage collateral:** paid by the sender in KMOI, always. Every record lives in its issuer's account. On devnet a byte locks 1,000,000 anu.

| Write | Bytes added |
|---|---|
| Grant, one entry and one constraint | 319 |
| Delegation, one entry and one constraint | 382 |
| Revocation | 40 |
| An account's first grant, and first delegation | +72 each |
| An account's first revocation of each | +32 each |

Measured on devnet: a grant ≈ 3,492 fuel and 381,000,000 anu; a delegation ≈ 4,761 fuel. Always price with `.estimate`:

```ts
const { fuel, collateral } = await mal.grants.create.estimate(input);
```

## How a write is sent

1. Checked locally (shape, chain, narrowing). A refusal costs nothing.
2. Simulated to size the fuel (`fuelLimit` = simulated + 20% unless given). A contract error stops it here, still free.
3. Submitted. One account's writes are serialized **within a process**; two processes signing for the same account can collide.
4. Confirmed from the receipt; returns `{ hash, fuelUsed }` plus the new id for creates.

## Sponsored fuel

```ts
await mal.delegations.create(input, { feePayer: sponsorWallet });

const feePayer = {
    account: "0x…",
    sign: (interaction) => sponsorApi.sign(interaction), // returns its signatures
};
```

The sender still needs KMOI for storage. Agent writes take no `feePayer`.

## Failures

| Code | Meaning | Do |
|---|---|---|
| `READ_ONLY_CLIENT` | No signer | Connect with a `Wallet` |
| `INSUFFICIENT_FUNDS` | Not enough KMOI for fuel | Fund the sender, or use a fee payer |
| `STATE_REVERTED` | Ran, but writes were discarded, usually for lack of KMOI for storage | Fund the sender, retry |
| `RECEIPT_TIMEOUT` | No receipt in time; `details.hash` has the interaction | Check with `get`/`list` before resending |
| `NETWORK_ERROR` | Node unreachable, or it refused the interaction | Retry |
