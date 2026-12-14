# Contributing

Issues and pull requests are welcome. For anything larger than a fix, open an issue first so we can agree on the approach.

## Setup

```sh
git clone https://github.com/sarvalabs/js-mal-sdk.git
cd js-mal-sdk
npm install
npm test            # build, then every test
npm run typecheck
```

Contract work also needs [Coco](https://cocolang.dev) 0.9.3 on your `PATH`:

```sh
npm run test:contract       # inline and lab tests for the registry
npm run generate:manifest   # after a contract change: refresh the compiled manifests
```

A change to what the contract stores also needs a new deployment, a new default in `src/backend/defaults.ts`, and a new `test/fixtures/contract-storage.json`, recorded from the contract in a coco lab.

## Layout

```
src/
  core/         pure logic: ids, scopes, record encoding, validation, resolution, authorization
  backend/      MOI access: storage reads, interaction writes, the agent registry
  api/          the public APIs on Mal: grants, delegations, agents, events
  mal.ts        the client
contracts/      the AuthorityRegistry logic in Coco, and the script that generates src/manifest.ts
test/           one file per area: core, mal (the public API), moi-registry
  helpers/      an in-memory MOI network for the API tests
  fixtures/     output recorded from the contract and from devnet
docs/           user documentation
js-mal-skills/  the agent skill: what coding agents read to use the SDK
```

`core/` imports nothing from the network. `backend/` hides MOI behind the `RegistryBackend` and `AgentBackend` interfaces, which `test/helpers/` implements in memory, so every API test runs the same code paths that run on MOI.

## Pull requests

- Keep each change focused. Add tests, and update `docs/`, `js-mal-skills/` and `CHANGELOG.md` when behavior changes.
- Run `npm run typecheck` and `npm test`, plus `npm run test:contract` when you change the contract.
- Follow the existing style: small modules, TSDoc on public exports, and no `any` outside the js-moi-sdk boundary.

By contributing, you agree that your contributions are dual licensed under MIT and Apache-2.0, as described in the [README](README.md#license).
