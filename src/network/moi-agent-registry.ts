// The AgentRegistryLogic on a MOI network.
//
// Reads go straight to the registry's storage with the provider. Writes go
// through js-moi-agent-registry, which needs a signer, finds the logic from
// MOI_AGENT_REGISTRY_LOGIC_ID, and returns no interaction hash.

import { AgentRegistry, AgentStatus as PackageStatus, TransactionError, UploaderError, UploaderRequiredError } from "js-moi-agent-registry";
import { type AbstractProvider, bytesToHex, hexToBytes, type LogicDriver, type Signer } from "js-moi-sdk";
import { toAccount, toAgentId } from "../core/ids.js";
import { ErrorCode, invalidArgument, MalError, messageOf, networkError, readOnlyClient } from "../errors.js";
import type { Account, AgentId, AgentProfile, AgentStatus, AgentWriteOverrides, Page } from "../types.js";
import type { AgentRegistration, AgentRegistryClient } from "./clients.js";
import { DEFAULT_AGENT_REGISTRY_LOGIC_ID } from "./defaults.js";
import { fetchManifest, readOnlyDriver, type StorageBuilder, type StoragePath } from "./logic.js";
import { exceptionIn, isNotFound, type ReceiptOperations } from "./node-errors.js";

const NANOS_PER_SECOND = 1_000_000_000n;

/** The registry's error messages, by the code the SDK reports. */
const REGISTRY_ERRORS: readonly [RegExp, ErrorCode][] = [
    [/agent not found/i, ErrorCode.AGENT_NOT_REGISTERED],
    [/deprecated agent/i, ErrorCode.AGENT_DEPRECATED],
    [/maximum number of agents/i, ErrorCode.AGENT_LIMIT],
    [/not authorized/i, ErrorCode.NOT_OWNER],
    [/invalid status|transfer to self/i, ErrorCode.INVALID_ARGUMENT],
];

/** The registry's own message inside a package error, when there is one. */
const registryMessage = (error: unknown): string => {
    const { cause } = error as { cause?: unknown };
    const exception = cause && typeof cause === "object" ? exceptionIn(cause as ReceiptOperations) : null;
    return exception?.message ?? [messageOf(error), cause instanceof Error ? cause.message : ""].join(" ");
};

const toMalError = (error: unknown, operation: string): MalError => {
    if (error instanceof MalError) return error;
    if (error instanceof UploaderRequiredError) return new MalError(ErrorCode.UPLOADER_REQUIRED, "no cardUploader is configured");
    if (error instanceof UploaderError) return new MalError(ErrorCode.UPLOAD_FAILED, error.message, { cause: error.cause });
    const message = registryMessage(error);
    const code = REGISTRY_ERRORS.find(([pattern]) => pattern.test(message))?.[1];
    const hash = error instanceof TransactionError ? error.transactionHash : undefined;
    return code ? new MalError(code, message.trim(), { operation, hash }) : networkError(error, { operation, hash });
};

/** An identifier as storage returns it: bytes, or already hex. */
const accountFrom = (raw: unknown): Account => toAccount(raw instanceof Uint8Array ? `0x${bytesToHex(raw)}` : String(raw));

const seconds = (nanos: unknown): number => Number(BigInt(String(nanos ?? 0)) / NANOS_PER_SECOND);

type LogicStorage = NonNullable<LogicDriver["logicState"]>;

export class MoiAgentRegistry implements AgentRegistryClient {
    readonly #storage: LogicStorage;
    readonly #signer: Signer | null;
    readonly #logicId: Account;
    readonly #fuelPrice: number;
    #registry: Promise<AgentRegistry> | undefined;

    private constructor(logicId: Account, storage: LogicStorage, signer: Signer | null, fuelPrice: number) {
        this.#logicId = logicId;
        this.#storage = storage;
        this.#signer = signer;
        this.#fuelPrice = fuelPrice;
    }

    static async open(
        logicId: string,
        provider: AbstractProvider,
        signer: Signer | null,
        options: { readonly fuelPrice: number },
    ): Promise<MoiAgentRegistry> {
        const id = toAccount(logicId);
        let storage: LogicStorage | undefined;
        try {
            storage = readOnlyDriver(id, await fetchManifest(provider, id), provider).logicState;
        } catch (error) {
            throw networkError(error, { logicId: id, stage: "connect" });
        }
        if (!storage) throw invalidArgument(`${id} is not an agent registry logic`);
        return new MoiAgentRegistry(id, storage, signer, options.fuelPrice);
    }

    // --- Reads ---------------------------------------------------------------------

    async #stored(path: StoragePath): Promise<unknown> {
        try {
            return await this.#storage.get(path);
        } catch (error) {
            if (isNotFound(error)) return null;
            throw networkError(error, { stage: "read agent" });
        }
    }

    async profile(id: AgentId): Promise<AgentProfile | null> {
        // PISA stores each class field under its own key, so each is one read.
        const field = (name: string) => this.#stored((b) => b.entity("agent_profiles").property(id).field(name));
        const [owner, wallet, status, url, cardUri, score, createdAt, updatedAt] = await Promise.all(
            ["owner", "agent_wallet", "status", "url", "card_uri", "score", "created_at", "updated_at"].map(field),
        );
        if (owner === null) return null;
        return {
            agentId: id,
            owner: accountFrom(owner),
            wallet: accountFrom(wallet),
            status: (status ?? "ACTIVE") as AgentStatus,
            url: String(url ?? ""),
            cardUri: String(cardUri ?? ""),
            score: BigInt(String(score ?? 0)),
            createdAt: seconds(createdAt),
            updatedAt: seconds(updatedAt),
        };
    }

    async list(owner: Account | null, offset: number, limit: number): Promise<Page<AgentId>> {
        // owner_agents is keyed by Identifier, which storage keys hash as bytes.
        const key = owner && hexToBytes(owner);
        const ids = (builder: StorageBuilder) => (key ? builder.entity("owner_agents").property(key) : builder.entity("agent_ids"));
        const total = Number((await this.#stored((b) => ids(b).length())) ?? 0);
        const end = Math.min(total, offset + limit);
        const items = await Promise.all(
            Array.from({ length: Math.max(0, end - offset) }, (_, i) => this.#stored((b) => ids(b).at(offset + i))),
        );
        return { items: items.map((item) => toAgentId(String(item))), total };
    }

    async count(): Promise<number> {
        return Number((await this.#stored((b) => b.entity("agent_ids").length())) ?? 0);
    }

    // --- Writes --------------------------------------------------------------------

    #client(): Promise<AgentRegistry> {
        if (!this.#signer) throw readOnlyClient();
        if (this.#logicId !== toAccount(DEFAULT_AGENT_REGISTRY_LOGIC_ID)) {
            throw invalidArgument(
                `agent writes go through js-moi-agent-registry, which uses ${DEFAULT_AGENT_REGISTRY_LOGIC_ID}; ` +
                    "set MOI_AGENT_REGISTRY_LOGIC_ID to write to another agent registry",
            );
        }
        this.#registry ??= AgentRegistry.init({ wallet: this.#signer });
        return this.#registry;
    }

    /** The package's fuel options: the client's price unless overridden; the limit only when given. */
    #fuel(overrides: AgentWriteOverrides = {}) {
        return {
            fuel_price: overrides.fuelPrice ?? this.#fuelPrice,
            ...(overrides.fuelLimit !== undefined && { fuel_limit: overrides.fuelLimit }),
        };
    }

    async #write<T>(operation: string, run: (registry: AgentRegistry) => Promise<T>): Promise<T> {
        try {
            return await run(await this.#client());
        } catch (error) {
            throw toMalError(error, operation);
        }
    }

    register(registration: AgentRegistration, overrides?: AgentWriteOverrides): Promise<AgentId> {
        return this.#write("RegisterAgent", async (registry) =>
            toAgentId(
                await registry.registerAgent(
                    { url: registration.url, cardUri: registration.cardUri, agentWallet: registration.wallet },
                    this.#fuel(overrides),
                ),
            ),
        );
    }

    updateCard(id: AgentId, url: string, cardUri: string, overrides?: AgentWriteOverrides): Promise<void> {
        return this.#write("UpdateCard", (registry) => registry.updateCard({ agentId: id, url, cardUri }, this.#fuel(overrides)));
    }

    updateWallet(id: AgentId, wallet: Account, overrides?: AgentWriteOverrides): Promise<void> {
        return this.#write("UpdateAgentWallet", (registry) => registry.updateAgentWallet(id, wallet, this.#fuel(overrides)));
    }

    setStatus(id: AgentId, status: AgentStatus, overrides?: AgentWriteOverrides): Promise<void> {
        return this.#write("SetAgentStatus", (registry) => registry.setAgentStatus(id, PackageStatus[status], this.#fuel(overrides)));
    }

    transfer(id: AgentId, newOwner: Account, overrides?: AgentWriteOverrides): Promise<void> {
        return this.#write("TransferAgent", (registry) => registry.transferAgent(id, newOwner, this.#fuel(overrides)));
    }
}
