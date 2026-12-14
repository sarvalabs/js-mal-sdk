import { agentCardToJson, buildAgentCard, type AgentCardInput } from "js-moi-agent-registry";
import type { AgentBackend } from "../backend/backend.js";
import { ErrorCode, LIMITS } from "../constants.js";
import { MalError, invalidArgument, isMalError } from "../errors.js";
import { toAccount, toAgentId, toGrantId } from "../core/ids.js";
import type { Account, AgentId, AgentProfile, AgentWriteOverrides, GrantId, Page, PageOptions } from "../types.js";
import type { GrantsApi } from "./grants.js";
import { pageBounds } from "./paging.js";

/** Uploads an agent card's JSON and returns where it can be fetched, e.g. an IPFS URI. */
export type CardUploader = (cardJson: string) => Promise<string>;

/** An agent card for the SDK to build and upload with the client's `cardUploader`. */
export interface AgentCard extends AgentCardInput {
    /** e.g. `"mcp"` or `"a2a"`. */
    readonly protocol: string;
    /** e.g. `"2025-06-18"`. */
    readonly protocolVersion: string;
}

export type CreateAgentInput =
    | (AgentCard & { readonly wallet: string })
    /** A card you host yourself; nothing is uploaded. */
    | { readonly url: string; readonly cardUri: string; readonly wallet: string };

export interface UpdateAgentInput {
    readonly url?: string;
    /** A new card to build and upload. Give this or `cardUri`, not both. */
    readonly card?: AgentCard;
    readonly cardUri?: string;
    /** A new wallet is a new DID: grants made to the old one stop passing `authorize`. */
    readonly wallet?: string;
}

export interface AgentListOptions extends PageOptions {
    /** Only this owner's agents. */
    readonly owner?: string;
}

/** Agents: who an agent is, who owns it, and whether it is switched on. */
export class AgentsApi {
    constructor(
        private readonly agents: AgentBackend,
        private readonly grants: GrantsApi,
        private readonly signer: Account | null,
        private readonly cardUploader: CardUploader | undefined,
    ) {}

    /**
     * Registers an agent, building and uploading its card unless `cardUri` is
     * given. Fails with UPLOADER_REQUIRED, UPLOAD_FAILED or AGENT_LIMIT. If
     * registration fails after the upload, the uploaded card is left unused.
     */
    async create(input: CreateAgentInput, overrides?: AgentWriteOverrides): Promise<{ readonly agentId: AgentId }> {
        this.#sender();
        const wallet = toAccount(input.wallet);
        const cardUri = "cardUri" in input ? input.cardUri : await this.#upload(input);
        return { agentId: await this.agents.register({ url: input.url, cardUri, wallet }, overrides) };
    }

    /** The agent's profile, or null when it isn't registered. */
    get(agentId: string): Promise<AgentProfile | null> {
        return this.agents.profile(toAgentId(agentId));
    }

    /** Every agent, or one owner's, oldest first. */
    list(options: AgentListOptions = {}): Promise<Page<AgentId>> {
        const { offset, limit } = pageBounds(options, LIMITS.maxAgentPageSize);
        return this.agents.list(options.owner === undefined ? null : toAccount(options.owner), offset, limit);
    }

    count(): Promise<number> {
        return this.agents.count();
    }

    /** Changes the card, the URL or the wallet. A card change and a wallet change are separate writes. */
    async update(agentId: string, changes: UpdateAgentInput, overrides?: AgentWriteOverrides): Promise<void> {
        if (changes.card && changes.cardUri !== undefined) throw invalidArgument("give card or cardUri, not both");
        const agent = await this.#owned(agentId);
        if (changes.url !== undefined || changes.card || changes.cardUri !== undefined) {
            const url = changes.url ?? changes.card?.url ?? agent.url;
            const cardUri = changes.cardUri ?? (changes.card ? await this.#upload(changes.card) : agent.cardUri);
            await this.agents.updateCard(agent.agentId, url, cardUri, overrides);
        }
        if (changes.wallet !== undefined) await this.agents.updateWallet(agent.agentId, toAccount(changes.wallet), overrides);
    }

    /** A paused agent fails `authorize` with AGENT_NOT_ACTIVE. */
    async pause(agentId: string, overrides?: AgentWriteOverrides): Promise<void> {
        await this.agents.setStatus((await this.#owned(agentId)).agentId, "PAUSED", overrides);
    }

    async resume(agentId: string, overrides?: AgentWriteOverrides): Promise<void> {
        await this.agents.setStatus((await this.#owned(agentId)).agentId, "ACTIVE", overrides);
    }

    /**
     * Revokes the listed grants (yours only), then retires the agent for good.
     * Revocations go first, so a failure part-way leaves less access, never more.
     */
    async retire(
        agentId: string, options: { readonly revokeGrants?: readonly string[] } = {}, overrides?: AgentWriteOverrides,
    ): Promise<{ readonly revoked: readonly GrantId[] }> {
        const agent = await this.#owned(agentId);
        const revoked: GrantId[] = [];
        for (const grantId of (options.revokeGrants ?? []).map(toGrantId)) {
            try {
                await this.grants.revoke(grantId);
                revoked.push(grantId);
            } catch (error) {
                // Already ended is the outcome asked for.
                if (!isMalError(error, ErrorCode.ALREADY_REVOKED) && !isMalError(error, ErrorCode.GRANT_EXPIRED)) throw error;
            }
        }
        await this.agents.setStatus(agent.agentId, "DEPRECATED", overrides);
        return { revoked };
    }

    /** Grants keep working: they follow the agent's wallet, not its owner. */
    async transfer(agentId: string, newOwner: string, overrides?: AgentWriteOverrides): Promise<void> {
        const agent = await this.#owned(agentId);
        const owner = toAccount(newOwner);
        if (owner === agent.owner) throw invalidArgument(`${agent.agentId} already belongs to ${owner}`);
        await this.agents.transfer(agent.agentId, owner, overrides);
    }

    #sender(): Account {
        if (!this.signer) throw new MalError(ErrorCode.READ_ONLY_CLIENT, "this client has no signer; connect with a Signer to write");
        return this.signer;
    }

    /** The agent, checked before writing: registered, owned by the signer, not retired. */
    async #owned(agentId: string): Promise<AgentProfile> {
        const sender = this.#sender();
        const agent = await this.agents.profile(toAgentId(agentId));
        if (!agent) throw new MalError(ErrorCode.AGENT_NOT_REGISTERED, `${agentId} is not registered`);
        if (agent.owner !== sender) throw new MalError(ErrorCode.NOT_OWNER, `${agentId} belongs to ${agent.owner}`);
        if (agent.status === "DEPRECATED") throw new MalError(ErrorCode.AGENT_DEPRECATED, `${agentId} is retired`);
        return agent;
    }

    async #upload({ protocol, protocolVersion, ...card }: AgentCard): Promise<string> {
        if (!this.cardUploader) throw new MalError(ErrorCode.UPLOADER_REQUIRED, "set cardUploader in Mal.connect, or pass cardUri");
        try {
            return await this.cardUploader(agentCardToJson(buildAgentCard({ protocol, protocolVersion }, card)));
        } catch (error) {
            throw new MalError(ErrorCode.UPLOAD_FAILED, `card upload failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        }
    }
}
