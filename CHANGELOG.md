# Changelog

## 0.1.0-rc3 (2026-12-15)

### SDK

- **`ref` constraints.** A `ref` holds a reference MAL treats as opaque, such
  as the id of a service's policy. A delegation must keep it exactly.
  `authorize` decides it with the resolver passed for its key in
  `options.refs`, given the reference, the request and the authority; only
  `true` allows. A `ref` with no resolver refuses the request, and a resolver
  runs only for a request that passes every other check.
- Stored as kind 6 in the existing contract, so no redeploy is needed. rc2
  clients reading a record with a `ref` treat it as malformed.

## 0.1.0-rc2 (2026-12-14)

A redesign around one client, `Mal`, with agents built in. Breaking: v1 code
and v1 registry deployments don't carry over.

### Contracts

- **AuthorityRegistry v2.** Each record is stored in its issuer's account as
  one POLO-encoded value, with its revocation time beside it, and is numbered
  there. This cuts storage collateral by more than two thirds, and writes from
  different accounts never contend. No logic state; called with `NoLock`.
- Grantees and delegatees are stored as accounts, constraints as five fields,
  and a depth-1 delegation's parent as empty; events don't repeat the issuer.
- Only a record's issuer revokes it. Read endpoints return the encoded record.
  The SDK, not the contract, refuses revoking an expired record.
- **MoiIdentity removed.** A DID is `did:moi:<account>`, with nothing to
  register.

### SDK

- `Mal.connect(signer | provider)`, with `mal.grants`, `mal.delegations`,
  `mal.agents` and `mal.events`, plus `authorize`, `resolve` and `isAuthentic`.
- Agents: register, publish cards, pause, resume, retire and transfer, through
  the MOI agent registry. Grants can name an `agentId`, and `authorize`
  requires a registered, active agent by default.
- Reads come straight from contract storage: no key, sender account or fuel.
- Every grant and delegation write has an `.estimate()` that returns fuel and
  storage collateral. Writes accept a fee payer.
- Records no longer carry a version; `UNSUPPORTED_VERSION` is gone.
- `mal.events` reports only what the registry emitted to the account read, not
  the logs of other accounts' interactions it took part in, such as one it paid
  fees for, and drops the logs of interactions that reverted. Each event's
  `ixHash` is the interaction that recorded it.
- `CreateGrantInput` takes exactly one of `grantees` and `agentId`, checked by
  the compiler as well as at runtime.
- `authorize` reports every constraint a request breaks (`breaches`), in key
  order, so a service can explain a refusal its own way.
- `Mal.deploy` sends the new logic a storage fund (`storageFund`, default 25
  KMOI); without one, the network reverts the deploy.
- Default fuel price 50, the lowest the network accepts. It applies to agent
  writes too.
- `Mal.connect` uses devnet's AuthorityRegistry and agent registry by default;
  `authorityRegistryLogicId` and `agentRegistryLogicId` choose others.
- Docs: getting started, concepts, a per-method API reference, and guides for
  verifying a service, designing scopes, and writes and fees. An agent skill in
  `js-mal-skills/`.
- Requires js-moi-sdk 0.9.0-rc3.
- Overrides protobufjs to 7.6.6, clearing the high-severity advisories that
  js-moi-sdk pulls in through peer-id. CI fails on any high-severity advisory.
- Biome lints and formats the code; CI runs it.

## 0.1.0-rc1 (2026-10-22)

First release of the SDK and the on-chain core, implementing the MOI
Authority Layer specification (mal.md, version 1).

### Contracts

- **AuthorityRegistry** is the store of record. It keeps grants and
  delegations under §2.2 ids (`grt_<owner>_<seq>`, `del_<owner>_<seq>`),
  checks who writes (the DID's controller) and who revokes, and enforces
  the §2.8 counts. Shape, structure and attenuation are checked by the SDK
  before writing and re-proven by the resolver on every read (§3.1, §3.7).
- Revocations by anyone but a record's owner are kept in the registry's own
  state, so nothing is written into an account by anyone else (§3.6).
- **MoiIdentity**, the identity layer: every account owns
  `did:moi:<address>` with no registration, controls it forever, and can
  turn it off and on. There is no key or controller rotation (§1.6).
- Deployed on the devnet; those are the SDK's default logic ids.

### SDK

- `AuthorityRegistry`: deploy, connect, `enlist`, every §3 write with the
  §3.3 checks run client-side (no fuel spent on a refusal), reads, paging,
  local §3.7 resolution with `requireActive`, `verifyRecord`, and §3.8
  events with `events`, `watch` and `getEvents`.
- `MoiIdentity` and the `did:moi` helpers `didOf`, `homeOf`, `isMoiDid`.
- Default logic ids for the devnet deployment, overridable with
  `MOI_AUTHORITY_REGISTRY_LOGIC_ID` and `MOI_IDENTITY_LOGIC_ID` or a
  `logicId` option.
- The §3.7 resolver over any record source, the §3.4 attenuation checker,
  the §3.3 shape checks and the §2.2 id utilities, all exported.
- Transport: participant declaration, simulation-sized fuel, detection of
  discarded state changes, retries on participant lock conflicts, one
  submission at a time per account, and receipt timeouts reported with the
  interaction hash.
- Events: each event in a range delivered exactly once; network failures
  thrown rather than read as empty ranges; `watch` retries from a failure,
  reports it to `onError` and never rejects unhandled.
- Runs in Node 20+ and any runtime js-moi-sdk supports (no Node built-ins).
