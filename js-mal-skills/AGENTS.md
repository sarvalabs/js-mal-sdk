# Maintaining this skill

`SKILL.md` and `references/` are the product, read by agents building with js-mal-sdk. This file is the process, for whoever changes them.

## The source is the only authority

Every claim must match the SDK source in `../src/`. Never edit from memory or from the docs.

1. Grep the symbol in `src/`: exports in `src/index.ts`, types in `src/types.ts`, codes in `src/errors.ts`, limits in `src/limits.ts`, behavior in `src/api/` and `src/core/`.
2. Use the exact name, signature and return type from the source.
3. Run any example you add against the built SDK before committing it.

## When the SDK changes

1. Re-check every reference that covers what changed.
2. Keep the "Verified against" line identical in `SKILL.md`, `README.md` and every reference:

   ```sh
   grep -L "Verified against" references/*.md        # must print nothing
   grep -rho "Verified against js-mal-sdk [^.:,]*" SKILL.md README.md references | sort -u   # must print one line
   ```

3. Record the change, and the SDK version it was verified against, in `CHANGELOG.md`.

## Style

Short, exact, and in the order an agent needs it. Examples use neutral names (`mal`, `verifier`, `api.example.com`, `payments`) and run where real code would: the grantor's app, the agent, or the service, never all three in one process.
