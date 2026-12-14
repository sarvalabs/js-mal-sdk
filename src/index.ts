// js-mal-sdk: register agents, grant them authority, delegate it, and verify it on MOI.

export { Mal } from "./mal.js";
export type { ConnectOptions, DeployOptions, MalContext } from "./mal.js";

export type { GrantsApi } from "./api/grants.js";
export type { DelegationsApi } from "./api/delegations.js";
export type { AgentCard, AgentListOptions, AgentsApi, CardUploader, CreateAgentInput, UpdateAgentInput } from "./api/agents.js";
export type { EventListOptions, EventWatchOptions, EventsApi } from "./api/events.js";
export type { ListOptions } from "./api/paging.js";
export type { WriteMethod } from "./api/write-method.js";

export { accountOf, didOf, isDid } from "./core/ids.js";
export { validateDelegation, validateGrant } from "./core/validate.js";
export { buildAgentCard } from "js-moi-agent-registry";
export { MalError, isMalError } from "./errors.js";
export { ErrorCode, LIMITS } from "./constants.js";
export { REGISTRY_MANIFEST } from "./manifest.js";

export type * from "./types.js";
