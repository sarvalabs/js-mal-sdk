// The decision `authorize` makes once the authority is resolved and the agent
// (if any) is read. Pure, so it is the same on any network.

import { ErrorCode } from "../errors.js";
import type { AgentProfile, AuthorizeRequest, AuthorizeResult, DID, ResolvedAuthority } from "../types.js";
import { didOf, isDid } from "./ids.js";
import { findBreaches } from "./scope.js";

const deny = (code: ErrorCode, reason: string): AuthorizeResult & { ok: false } => ({ ok: false, code, reason });

/**
 * Checks, in order: the context, that the caller holds the authority, the
 * agent (when one is named, or required), and the scope.
 *
 * @param agent The profile for `request.agentId`, null when it isn't
 * registered, or undefined when the request names no agent.
 */
export const decide = (
    request: AuthorizeRequest,
    authority: ResolvedAuthority,
    agent: AgentProfile | null | undefined,
    requireAgent: boolean,
): AuthorizeResult => {
    if (request.context !== authority.context) {
        return deny(ErrorCode.CONTEXT_MISMATCH, `the authority is for ${authority.context}`);
    }
    const caller = isDid(request.agentDid) ? (request.agentDid.toLowerCase() as DID) : null;
    if (!caller || !authority.actorBinding.includes(caller)) {
        return deny(ErrorCode.NOT_HOLDER, `${request.agentDid} does not hold ${authority.chain[0]}`);
    }
    if (agent === undefined && requireAgent) {
        return deny(ErrorCode.AGENT_NOT_REGISTERED, "an agentId is required");
    }
    if (agent === null) return deny(ErrorCode.AGENT_NOT_REGISTERED, `${request.agentId} is not registered`);
    if (agent && didOf(agent.wallet) !== caller) {
        return deny(ErrorCode.AGENT_NOT_REGISTERED, `${agent.agentId} signs with a different account`);
    }
    if (agent && agent.status !== "ACTIVE") return deny(ErrorCode.AGENT_NOT_ACTIVE, `${agent.agentId} is ${agent.status}`);
    const outside = findBreaches(authority.scope, request.resource, request.action, request.values);
    if (outside) return { ...deny(ErrorCode.OUT_OF_SCOPE, outside.reason), breaches: outside.breaches };
    return { ok: true, authority, agent: agent ?? null };
};
