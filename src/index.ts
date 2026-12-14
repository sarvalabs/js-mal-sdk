// js-mal-sdk: register agents, grant them authority, delegate it, and verify it on MOI.

export { buildAgentCard } from "js-moi-agent-registry";
export { accountOf, didOf, isDid } from "./core/ids.js";
export { validateDelegation, validateGrant } from "./core/validate.js";
export { ErrorCode, isMalError, MalError } from "./errors.js";
export { LIMITS } from "./limits.js";
export type { ConnectOptions, DeployOptions, MalContext } from "./mal.js";
export { Mal } from "./mal.js";
export { REGISTRY_MANIFEST } from "./manifest.js";
export type { AgentCard, AgentListOptions, AgentsResource, CardUploader, CreateAgentInput, UpdateAgentInput } from "./resources/agents.js";
export type { DelegationsResource } from "./resources/delegations.js";
export type { EventListOptions, EventsResource, EventWatchOptions } from "./resources/events.js";
export type { GrantsResource } from "./resources/grants.js";
export type { ListOptions } from "./resources/paging.js";
export type { WriteMethod } from "./resources/write-method.js";

export type * from "./types.js";
