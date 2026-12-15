# Verifying a service

Check every action an agent asks your service to take, before you take it.

## 1. Connect without a key

```ts
import { VoyageProvider } from "js-moi-sdk";
import { Mal } from "js-mal-sdk";

const provider = new VoyageProvider("devnet");
const verifier = await Mal.connect(provider);
```

## 2. Authenticate the caller

`authorize` checks that `agentDid` holds the authority, not that the caller is `agentDid`. Prove that first. One way is to have the agent sign each request body with its wallet:

```ts
const signature = await wallet.sign(new TextEncoder().encode(body), 0, wallet.signingAlgorithms.ecdsa_secp256k1);
```

The service then checks the signature against that account's keys on MOI:

```ts
import { Wallet } from "js-moi-sdk";
import { accountOf } from "js-mal-sdk";

const checker = Wallet.createRandomSync(); // verifies only; it signs nothing

const isSignedBy = async (agentDid: string, body: string, signature: string) => {
    const keys = await provider.getAccountKeys(accountOf(agentDid));
    const message = new TextEncoder().encode(body);
    return keys.some((key) => !key.revoked && checker.verify(message, signature, key.publicKey));
};

if (!(await isSignedBy(agentDid, body, signature))) return reply(401, { code: "BAD_SIGNATURE" });
```

Include a nonce or a timestamp in the body, and reject one you have seen, so a signed request can't be replayed.

## 3. Authorize the action

Hard-code your own `context`, and take every value from the operation itself: the amount and currency of the payment you would make, never figures the agent claims.

```ts
const result = await verifier.authorize({
    ref: body.ref,
    agentDid,
    agentId: body.agentId,
    context: "api.example.com",
    resource: "payments",
    action: "create",
    values: { max_amount: payment.amount, currency: payment.currency },
});

if (!result.ok) return reply(403, { code: result.code, reason: result.reason });

await createPayment(payment, { accountableTo: result.authority.grantorDid });
```

To accept callers that aren't registered agents, such as the holder of a delegation, pass `{ requireAgent: false }`.

If you accept a `ref` constraint, pass a resolver for its key. MAL hands it the reference and the request; you look up what it points to and decide:

```ts
const result = await verifier.authorize(request, {
    refs: { policy: ({ value, request }) => policies.allows(value, request) },
});
```

A `ref` with no resolver is refused, so a forgotten one never allows.

## 4. Explain a refusal

`breaches` lists every constraint a request breaks, in key order. Report the one that matters most to your users first:

```ts
const PRIORITY = ["currency", "max_amount"];
const [first] = result.breaches?.toSorted((a, b) => PRIORITY.indexOf(a.constraint) - PRIORITY.indexOf(b.constraint)) ?? [];
```

## 5. Fail closed

`authorize` returns refusals, and throws only when it can't decide. Treat a throw as a refusal:

```ts
let result;
try {
    result = await verifier.authorize(request);
} catch {
    return reply(503, { code: "UNAVAILABLE" });
}
```

## 6. Don't cache decisions

Each check reads revocations from MOI, so a revocation takes effect at your next check. A cached result is only as fresh as its age: never cache one for longer than you would accept acting on a revoked grant.

## Publish what you accept

Publish your context and what it accepts as an authority manifest, by convention at `https://<your domain>/.well-known/mal.json`:

```json
{
  "context": "api.example.com",
  "resources": {
    "payments": {
      "actions": ["create", "refund"],
      "constraints": { "max_amount": "number", "currency": "strings" }
    }
  }
}
```

An issuer who passes it to [`grants.create`](../reference/grants.md#grantscreate) as `manifest` can't write a scope your service would never accept.
