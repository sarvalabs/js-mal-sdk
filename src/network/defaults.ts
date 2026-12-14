// The logics a client connects to unless told otherwise. Each can be set with
// an environment variable where the runtime has one.

const env = (name: string): string | undefined =>
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name] || undefined;

/** The AuthorityRegistry, from `MOI_AUTHORITY_REGISTRY_LOGIC_ID` or devnet's. */
export const DEFAULT_AUTHORITY_REGISTRY_LOGIC_ID: string =
    env("MOI_AUTHORITY_REGISTRY_LOGIC_ID") ?? "0x200000001916b7c5552cfa0fa554933eed384d687eabc49065c4f16300000000";

/**
 * The AgentRegistryLogic, from `MOI_AGENT_REGISTRY_LOGIC_ID` or devnet's.
 * js-moi-agent-registry reads the same variable, and agent writes go through it.
 */
export const DEFAULT_AGENT_REGISTRY_LOGIC_ID: string =
    env("MOI_AGENT_REGISTRY_LOGIC_ID") ?? "0x2000000097efdc0a58e8a28f2968ea414d6b26efdbf7baee96c7ff8600000000";

/**
 * KMOI (in anu) a new registry is sent to back its own storage: 25 KMOI. It
 * stays in the logic's balance for good. On devnet (coco 0.9.3) a deploy with
 * 12 KMOI reverts and one with 15 succeeds.
 */
export const DEFAULT_STORAGE_FUND = 25_000_000_000n;
