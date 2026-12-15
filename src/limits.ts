/** Bounds on records and requests. The registry enforces the counts; the SDK and the resolver enforce the rest. */
export const LIMITS = {
    maxScopeEntries: 64,
    maxActionsPerEntry: 64,
    maxConstraintsPerEntry: 32,
    maxGrantees: 32,
    maxDelegationDepth: 16,
    /** UTF-8 bytes in any string a record stores. */
    maxStringBytes: 256,
    /** Values in a `strings` or `numbers` constraint. */
    maxListValues: 64,
    /** UTF-8 bytes of every string in a scope, plus 8 per number. */
    maxScopeBytes: 16_384,
    /** Ids per `grants.list` or `delegations.list` page. */
    maxPageSize: 500,
    /** Ids per `agents.list` page, the agent registry's own cap. */
    maxAgentPageSize: 25,
} as const;
