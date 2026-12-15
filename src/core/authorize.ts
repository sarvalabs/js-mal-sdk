// The decision `authorize` makes once the authority is resolved and the agent
// (if any) is read. It reads nothing itself, so it is the same on any network;
// only the service's own `ref` resolvers may.

import { ErrorCode } from "../errors.js";
import type { AgentProfile, AuthorizeRequest, AuthorizeResult, RefResolver, ResolvedAuthority } from "../types.js";
import { didOf, isDid, toDid } from "./ids.js";
import { asRefusal, findBreaches, refsFor } from "./scope.js";

const deny = (code: ErrorCode, reason: string): AuthorizeResult & { ok: false } => ({ ok: false, code, reason });

/**
 * Checks, in order: the context, that the caller holds the authority, the
 * agent (when one is named, or required), the scope, and last its `ref`
 * constraints, so a resolver never runs for a request already refused.
 *
 * @param agent The profile for `request.agentId`, null when it isn't
 * registered, or undefined when the request names no agent.
 */
export const decide = async (
    request: AuthorizeRequest,
    authority: ResolvedAuthority,
    agent: AgentProfile | null | undefined,
    requireAgent: boolean,
    resolvers: Readonly<Record<string, RefResolver>> = {},
): Promise<AuthorizeResult> => {
    if (request.context !== authority.context) {
        return deny(ErrorCode.CONTEXT_MISMATCH, `the authority is for ${authority.context}`);
    }
    const caller = isDid(request.agentDid) ? toDid(request.agentDid) : null;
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
    const resolverOf = (key: string) => (Object.hasOwn(resolvers, key) ? resolvers[key] : undefined);
    const { resource, action } = request;
    const outside =
        findBreaches(authority.scope, resource, action, request.values, (key) => resolverOf(key) !== undefined) ??
        asRefusal(await refBreaches(request, authority, resolverOf));
    if (outside) return { ...deny(ErrorCode.OUT_OF_SCOPE, outside.reason), breaches: outside.breaches };
    return { ok: true, authority, agent: agent ?? null };
};

/** Every `ref` its resolver doesn't accept, run together. */
const refBreaches = async (
    request: AuthorizeRequest,
    authority: ResolvedAuthority,
    resolverOf: (key: string) => RefResolver | undefined,
) => {
    const refs = refsFor(authority.scope, request.resource, request.action);
    const verdicts = await Promise.all(
        refs.map(({ constraint, value }) => resolverOf(constraint)?.({ constraint, value, request, authority }) ?? false),
    );
    return refs.flatMap(({ constraint, value }, i) =>
        verdicts[i] === true ? [] : [{ constraint, reason: `${constraint} ${JSON.stringify(value)} is not satisfied` }],
    );
};
