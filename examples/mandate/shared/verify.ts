// The MAL check a company runs before it acts on something an agent signed: an
// order at Orchard, a payment at Tessera. Each runs it on its own, with its own
// read-only SDK connection; neither trusts the other, the agent's wallet, or
// Claude. This is the code to show:
//
//   const result = await mal.authorize({ ref, agentDid, agentId, context: CONTEXT, ...shopRequest(quote, spent) });
//   if (!result.ok) refuse(result.code, result.reason);
//
// One call proves the permission is live on MOI, held by this agent, for this
// service; that the agent is registered by its owner for this account and is
// active; and that the order fits every limit the user signed. Its result is
// shown as a checklist on the console.

import { accountOf, isDid, type AuthorizeResult, type Mal, type ResolvedAuthority } from "js-mal-sdk";
import type { Step } from "./events.js";
import { retry, short } from "./chain.js";
import { CONTEXT, type ScopeRequest } from "./scope.js";
import { verifySigned, type Domain, type Signed } from "./signed.js";

export interface Decision {
    ok: boolean;
    steps: Step[];
    code?: string;
    reason?: string;
    /** The SDK call and its answer, as one line. */
    sdk?: string;
    authority?: ResolvedAuthority;
}

/** Collects the steps of one decision. The first failure ends it. */
export class Checks {
    readonly steps: Step[] = [];
    sdk?: string;
    #mark = Date.now();

    /** Milliseconds since the last step: what each check costs. */
    #lap() {
        const now = Date.now();
        const ms = now - this.#mark;
        this.#mark = now;
        return ms;
    }

    pass(label: string, detail?: string) {
        this.steps.push({ label, ok: true, detail, ms: this.#lap() });
    }

    refuse(label: string, code: string, reason: string): Decision {
        this.steps.push({ label, ok: false, detail: reason, ms: this.#lap() });
        return { ok: false, steps: this.steps, code, reason, sdk: this.sdk };
    }

    accept(authority?: ResolvedAuthority): Decision {
        return { ok: true, steps: this.steps, sdk: this.sdk, authority };
    }
}

/** What an SDK error means, in words for the person whose money it is. */
export const plain = (code: string): string => ({
    GRANT_REVOKED: "your permission was revoked",
    GRANT_EXPIRED: "your permission expired",
    DELEGATION_REVOKED: "this delegated permission was revoked",
    DELEGATION_EXPIRED: "this delegated permission expired",
    UNKNOWN_GRANT: "there is no such permission on MOI",
    UNKNOWN_DELEGATION: "there is no such permission on MOI",
    BROKEN_CHAIN: "the chain of permissions is broken",
    CONTEXT_MISMATCH: "this permission is for another service",
    NOT_HOLDER: "this permission belongs to another agent",
    NO_PERMISSION: "this agent has no permission to do this",
    AGENT_NOT_REGISTERED: "this agent isn't registered by its owner in the agent registry on MOI",
    AGENT_NOT_ACTIVE: "this agent's owner has paused or retired it in the agent registry on MOI",
    MOI_UNREACHABLE: "MOI couldn't be reached to check the permission; try again in a moment",
}[code] ?? code.toLowerCase().replaceAll("_", " "));

/** The checklist authorize() covers, in its order, and the codes that stop at each step. */
const STEPS: { label: string; codes: string[] }[] = [
    { label: "Permission live on MOI", codes: ["UNKNOWN_GRANT", "UNKNOWN_DELEGATION", "GRANT_REVOKED", "GRANT_EXPIRED", "DELEGATION_REVOKED", "DELEGATION_EXPIRED", "BROKEN_CHAIN", "CONTEXT_MISMATCH"] },
    { label: "The agent holds it", codes: ["NOT_HOLDER"] },
    { label: "Agent active on MOI", codes: ["AGENT_NOT_REGISTERED", "AGENT_NOT_ACTIVE"] },
    { label: "Inside what you signed", codes: ["OUT_OF_SCOPE"] },
];

/** authorize()'s result as the checklist: every step up to the one that refused, with what it found. */
const record = (checks: Checks, result: AuthorizeResult, request: ScopeRequest): Decision => {
    if (result.ok) {
        const { authority, agent } = result;
        checks.pass(STEPS[0].label, `granted by ${short(authority.grantorDid)}`);
        checks.pass(STEPS[1].label);
        checks.pass(STEPS[2].label, agent ? `${agent.agentId}, owned by ${short(agent.owner)}` : undefined);
        checks.pass(STEPS[3].label);
        return checks.accept(authority);
    }
    const at = STEPS.findIndex((step) => step.codes.includes(result.code));
    for (const step of STEPS.slice(0, at)) checks.pass(step.label);
    const reason = result.code === "OUT_OF_SCOPE" ? request.explain((result.breaches ?? []).map((b) => b.constraint)) : plain(result.code);
    return checks.refuse(STEPS[Math.max(at, 0)].label, result.code, reason);
};

/**
 * The shared part: the agent signed the order, then one authorize() call: the
 * permission is live on MOI, this agent holds it, its owner registered it and
 * it's active, and the action fits the scope the user signed.
 */
export const checkAuthority = async (
    checks: Checks,
    mal: Mal,
    signed: Signed<{ agentDid: string; ref: string; agentRegistryId?: string }>,
    domain: Domain,
    request: ScopeRequest,
): Promise<Decision> => {
    const { agentDid, ref, agentRegistryId } = signed.payload;

    // 1. It is signed by the agent's own MOI account.
    if (!isDid(agentDid) || signed.signer !== accountOf(agentDid)) return checks.refuse("Signed by the agent", "WRONG_SIGNER", `the ${domain === "payment" ? "payment" : "order"} isn't signed by the agent it names`);
    const signedOk = await verifySigned(domain, signed);
    if (signedOk === null) return checks.refuse("Signed by the agent", "MOI_UNREACHABLE", plain("MOI_UNREACHABLE"));
    if (!signedOk) return checks.refuse("Signed by the agent", "BAD_SIGNATURE", "the agent's signature doesn't match its keys on MOI");
    checks.pass("Signed by the agent", `key of ${short(agentDid)} on MOI`);
    if (!ref) return checks.refuse(STEPS[0].label, "NO_PERMISSION", plain("NO_PERMISSION"));

    // 2. The SDK: one call. A refusal is MOI's answer; only a failure to ask is retried, then reported as such.
    let result: AuthorizeResult;
    try {
        result = await retry(() => mal.authorize({ ref, agentDid, agentId: agentRegistryId, context: CONTEXT, ...request }));
    } catch {
        checks.sdk = `authorize(${short(ref)}) → MOI_UNREACHABLE`;
        return checks.refuse(STEPS[0].label, "MOI_UNREACHABLE", plain("MOI_UNREACHABLE"));
    }
    checks.sdk = result.ok
        ? `authorize(${short(ref)}) → ok · chain ${result.authority.chain.length} · granted by ${short(result.authority.grantorDid)}`
        : `authorize(${short(ref)}) → ${result.code}`;
    return record(checks, result, request);
};
