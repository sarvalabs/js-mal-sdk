# js-mal-sdk agent skill

An [agent skill](https://docs.openclaw.ai/tools/creating-skills) that teaches coding agents the verified API of [js-mal-sdk](../README.md), and the rules that are easy to get wrong: authenticating before `authorize`, taking values from the operation, narrowing delegations, epoch-second times, and who pays storage.

**Verified against js-mal-sdk 0.1.0-rc3.**

## Layout

- `SKILL.md`: the entry point. The flow by where code runs, the rules that bite, and which reference to read for a task.
- `references/`: the API, scopes, verification, writes and errors, each stating the sources it was verified against.
- `AGENTS.md`: how to maintain this skill. `CHANGELOG.md`: its history.

## Install

Copy this folder into your agent's skills directory, for example `~/.claude/skills/js-mal-sdk/`. Any agent that reads the `SKILL.md` format can use it.

## License

Dual licensed under [Apache-2.0](../LICENSE-APACHE) or [MIT](../LICENSE-MIT), as the SDK.
