# Verification

Verified against js-mal-sdk 0.1.0-rc3, in `src/mal.ts`, `src/core/authorize.ts`, `src/core/resolve.ts`.

## The service, step by step

1. **Connect without a key:** `const verifier = await Mal.connect(provider)`.
2. **Authenticate the caller.** `authorize` doesn't. A common way: the agent signs the request body, and the service checks it against the account's keys on MOI.

   ```ts
   // agent
   const signature = await wallet.sign(new TextEncoder().encode(body), 0, wallet.signingAlgorithms.ecdsa_secp256k1);

   // service
   const checker = Wallet.createRandomSync(); // verifies only
   const isSignedBy = async (agentDid: string, body: string, signature: string) => {
       const keys = await provider.getAccountKeys(accountOf(agentDid));
       const message = new TextEncoder().encode(body);
       return keys.some((key) => !key.revoked && checker.verify(message, signature, key.publicKey));
   };
   ```

   Put a nonce or timestamp in the body and reject repeats, so a signed request can't be replayed.
3. **Authorize** with a hard-coded `context` and `values` taken from the operation itself, and a resolver for each `ref` the service accepts:

   ```ts
   await verifier.authorize(request, { refs: { policy: ({ value, request }) => policies.allows(value, request) } });
   ```
4. **Fail closed:** a thrown error means the check couldn't run; refuse (e.g. 503).
5. **Don't cache decisions** longer than you'd accept acting on a revoked grant. Each check reads revocations from MOI.

## `authorize` check order

The first failure is the result:

| # | Check | Codes |
|---|---|---|
| 1 | The chain resolves now | `UNKNOWN_*`, `*_REVOKED`, `*_EXPIRED`, `BROKEN_CHAIN` |
| 2 | It is for this `context` | `CONTEXT_MISMATCH` |
| 3 | `agentDid` holds it | `NOT_HOLDER` |
| 4 | The agent is registered, its wallet is `agentDid`, and it is `ACTIVE` | `AGENT_NOT_REGISTERED`, `AGENT_NOT_ACTIVE` |
| 5 | The action is granted, `values` satisfy every constraint, and each `ref` has a resolver | `OUT_OF_SCOPE` |
| 6 | Each `ref`'s resolver returns `true` (resolvers run only if 1 to 5 pass; a throw propagates) | `OUT_OF_SCOPE` |

Step 4 runs when `requireAgent` is `true` (default) or an `agentId` is given.

## Results

```ts
// allowed
{ ok: true, authority: { grantorDid, chain: ["grt_…_1"], … }, agent: { agentId: "agent_1", … } }

// refused
{ ok: false, code: "OUT_OF_SCOPE", reason: "max_amount 1200 > 1000",
  breaches: [{ constraint: "max_amount", reason: "max_amount 1200 > 1000" }] }
```

`authority.grantorDid` is who the action is accountable to.

## `resolve` and `isAuthentic`

- `resolve(ref)` proves what a grant or delegation allows now, walking every link to the grant, and throws the resolving codes. Use it to show what an agent may do.
- `isAuthentic(id)` says whether a record was valid when written, regardless of later revocation. For audit and event feeds only.
