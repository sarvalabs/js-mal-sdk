# Contributing

Issues and pull requests are welcome. For anything larger than a fix, open an issue first so we can agree on the approach.

## Setup

```sh
git clone https://github.com/sarvalabs/js-mal-sdk.git
cd js-mal-sdk
npm install
npm test            # build, then every test
npm run typecheck
npm run lint        # Biome: lint, format and import order; `npm run format` fixes them
```

Contract work also needs [Coco](https://cocolang.dev) 0.9.3 on your `PATH`:

```sh
npm run test:contract       # inline and lab tests for the registry
npm run generate:manifest   # after a contract change: refresh the compiled manifests
```

A change to what the contract stores also needs a new deployment, a new default in `src/network/defaults.ts`, and a new `test/fixtures/contract-storage.json`, recorded from the contract in a coco lab.

## Layout

```
src/
  core/         pure logic: ids, scopes, record encoding, validation, resolution, authorization
  network/      MOI access: storage reads, interaction writes, the agent registry
  resources/    mal.grants, mal.delegations, mal.agents and mal.events, and what they share
  mal.ts        the client
contracts/      the AuthorityRegistry logic in Coco, and the script that generates src/manifest.ts
test/           one file per area: core, mal (the public API), moi-authority-registry
  helpers/      an in-memory MOI network for the API tests
  fixtures/     output recorded from the contract and from devnet
docs/           user documentation
js-mal-skills/  the agent skill: what coding agents read to use the SDK
```

`core/` imports nothing from the network. `network/` hides MOI behind the `AuthorityRegistryClient` and `AgentRegistryClient` interfaces, which `test/helpers/` implements in memory, so every API test runs the same code paths that run on MOI.

## Pull requests

- Keep each change focused. Add tests, and update `docs/`, `js-mal-skills/` and `CHANGELOG.md` when behavior changes.
- Run `npm run lint`, `npm run typecheck` and `npm test`, plus `npm run test:contract` when you change the contract. CI runs all but the last.
- Keep modules small and document public exports with TSDoc. Where js-moi-sdk's declared types and the node disagree, convert in `src/network/logic.ts`, with the reason, and nowhere else.

By contributing, you agree that your contributions are dual licensed under MIT and Apache-2.0, as described in the [README](README.md#license).
