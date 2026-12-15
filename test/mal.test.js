// The public API on Mal, end to end against the in-memory network.

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { didOf, ErrorCode, Mal } from "../dist/index.js";
import { MemoryAgentRegistry, MemoryAuthorityRegistry, MemoryChain, testNetwork } from "./helpers/memory-network.js";

const DAY = 86_400;
const CONTEXT = "orchard.example";
const code = (expected) => (error) => {
    assert.equal(error.code, expected, error.message);
    return true;
};
const buy = (max = 1500) => [{ resource: "orchard:order", actions: ["buy"], constraints: { max_total: { kind: "number", value: max } } }];

let t, user, agent, other, alice, bot;

beforeEach(() => {
    t = testNetwork({ now: 1_800_000_000 });
    [user, agent, other] = [t.newAccount(), t.newAccount(), t.newAccount()];
    alice = t.as(user);
    bot = t.as(agent);
});

const grant = (overrides = {}) =>
    alice.grants.create({
        context: CONTEXT,
        grantees: [didOf(agent)],
        scope: buy(),
        maxDelegationDepth: 2,
        expiresAt: t.now() + DAY,
        ...overrides,
    });

const request = (ref, overrides = {}) => ({
    ref,
    agentDid: didOf(agent),
    context: CONTEXT,
    resource: "orchard:order",
    action: "buy",
    values: { max_total: 900 },
    ...overrides,
});

describe("grants", () => {
    it("creates, reads and lists", async () => {
        const { grantId, hash } = await grant();
        assert.match(grantId, /^grt_[0-9a-f]{64}_1$/);
        assert.ok(hash);
        const stored = await t.reader().grants.get(grantId);
        assert.equal(stored.status, "active");
        assert.equal(stored.grantorDid, didOf(user));
        assert.deepEqual(stored.scope, buy());
        await grant();
        assert.deepEqual(await alice.grants.list(user), { items: [grantId, grantId.replace(/_1$/, "_2")], total: 2 });
        const { items } = await alice.grants.list(user, { offset: 1, withRecords: true });
        assert.equal(items[0].grantId, grantId.replace(/_1$/, "_2"));
    });

    it("returns null for an id with nothing stored", async () => {
        assert.equal(await alice.grants.get(`grt_${user.slice(2)}_9`), null);
    });

    it("estimates collateral, more for an account's first record", async () => {
        const first = await alice.grants.create.estimate(grantInput());
        await grant();
        const later = await alice.grants.create.estimate(grantInput());
        assert.equal(first.collateral - later.collateral, 72n * 1_000_000n);
    });

    it("revokes once, and only by the grantor", async () => {
        const { grantId } = await grant();
        await assert.rejects(bot.grants.revoke(grantId), code(ErrorCode.NOT_AUTHORIZED_TO_REVOKE));
        await alice.grants.revoke(grantId);
        assert.equal((await alice.grants.get(grantId)).status, "revoked");
        await assert.rejects(alice.grants.revoke(grantId), code(ErrorCode.ALREADY_REVOKED));
    });

    it("refuses to revoke an expired grant, which is already over", async () => {
        const { grantId } = await grant({ expiresAt: t.now() + 60 });
        t.advance(60);
        await assert.rejects(alice.grants.revoke(grantId), code(ErrorCode.GRANT_EXPIRED));
        await assert.rejects(bot.grants.revoke(grantId), code(ErrorCode.NOT_AUTHORIZED_TO_REVOKE));
    });

    it("lists the grants about to expire", async () => {
        const { grantId: soon } = await grant({ expiresAt: t.now() + 60 });
        await grant();
        assert.deepEqual(
            (await alice.grants.expiring(user, t.now() + 3600)).map((g) => g.grantId),
            [soon],
        );
    });

    it("refuses writes from a client without a signer", async () => {
        await assert.rejects(t.reader().grants.create(grantInput()), code(ErrorCode.READ_ONLY_CLIENT));
    });

    it("checks pages", async () => {
        await assert.rejects(alice.grants.list(user, { limit: 501 }), code(ErrorCode.INVALID_ARGUMENT));
    });
});

describe("authorize", () => {
    it("allows a request inside the grant", async () => {
        const { grantId } = await grant();
        const result = await alice.authorize(request(grantId), { requireAgent: false });
        assert.equal(result.ok, true);
        assert.deepEqual(result.authority.chain, [grantId]);
    });

    for (const [name, change, expected] of [
        ["another service", { context: "other.example" }, ErrorCode.CONTEXT_MISMATCH],
        ["another caller", { agentDid: didOf(`0x${"99".repeat(32)}`) }, ErrorCode.NOT_HOLDER],
        ["a larger amount", { values: { max_total: 1501 } }, ErrorCode.OUT_OF_SCOPE],
        ["a missing value", { values: {} }, ErrorCode.OUT_OF_SCOPE],
        ["another action", { action: "refund" }, ErrorCode.OUT_OF_SCOPE],
    ]) {
        it(`refuses ${name}`, async () => {
            const { grantId } = await grant();
            const result = await alice.authorize(request(grantId, change), { requireAgent: false });
            assert.equal(result.code, expected);
            if (change.values)
                assert.deepEqual(
                    result.breaches?.map((b) => b.constraint),
                    ["max_total"],
                );
        });
    }

    it("refuses once revoked or expired", async () => {
        const { grantId } = await grant();
        const { grantId: short } = await grant({ expiresAt: t.now() + 60 });
        await alice.grants.revoke(grantId);
        t.advance(60);
        assert.equal((await alice.authorize(request(grantId), { requireAgent: false })).code, ErrorCode.GRANT_REVOKED);
        assert.equal((await alice.authorize(request(short), { requireAgent: false })).code, ErrorCode.GRANT_EXPIRED);
    });

    it("requires an agent by default", async () => {
        const { grantId } = await grant();
        assert.equal((await alice.authorize(request(grantId))).code, ErrorCode.AGENT_NOT_REGISTERED);
    });

    it("reports an unknown reference as a refusal", async () => {
        const result = await alice.authorize(request(`grt_${user.slice(2)}_9`), { requireAgent: false });
        assert.equal(result.code, ErrorCode.UNKNOWN_GRANT);
    });
});

describe("ref constraints", () => {
    const POLICY = "policy:spend/v3";
    const withPolicy = (max = 1500) => [
        { ...buy(max)[0], constraints: { ...buy(max)[0].constraints, policy: { kind: "ref", value: POLICY } } },
    ];
    const authorize = async (refs, values) => {
        const { grantId } = await grant({ scope: withPolicy() });
        return alice.authorize(request(grantId, values && { values }), { requireAgent: false, refs });
    };

    it("refuses a ref with no resolver", async () => {
        const result = await authorize(undefined);
        assert.equal(result.code, ErrorCode.OUT_OF_SCOPE);
        assert.deepEqual(result.breaches, [{ constraint: "policy", reason: "policy has no resolver" }]);
    });

    it("lets the resolver decide, given the reference, the request and the authority", async () => {
        const checks = [];
        const allowed = await authorize({ policy: (check) => checks.push(check) > 0 });
        assert.equal(allowed.ok, true);
        assert.equal(checks.length, 1);
        assert.equal(checks[0].constraint, "policy");
        assert.equal(checks[0].value, POLICY);
        assert.equal(checks[0].request.action, "buy");
        assert.deepEqual(checks[0].authority, allowed.authority);

        const refused = await authorize({ policy: async () => false });
        assert.equal(refused.code, ErrorCode.OUT_OF_SCOPE);
        assert.deepEqual(
            refused.breaches.map((b) => b.constraint),
            ["policy"],
        );
    });

    it("allows only on true", async () => {
        assert.equal((await authorize({ policy: () => "yes" })).code, ErrorCode.OUT_OF_SCOPE);
    });

    it("runs no resolver for a request already refused", async () => {
        let calls = 0;
        const result = await authorize({ policy: () => ++calls > 0 }, { max_total: 1501 });
        assert.deepEqual(
            result.breaches.map((b) => b.constraint),
            ["max_total"],
        );
        assert.equal(calls, 0);
    });

    it("throws when a resolver throws, never allowing", async () => {
        await assert.rejects(
            authorize({
                policy: () => {
                    throw new Error("policy store is down");
                },
            }),
            /policy store is down/,
        );
    });

    it("is stored as written and kept exactly down a delegation", async () => {
        const { grantId } = await grant({ scope: withPolicy() });
        assert.deepEqual((await alice.grants.get(grantId)).scope, withPolicy());
        const input = { parentId: grantId, delegateeDid: didOf(other), scope: withPolicy(300), expiresAt: t.now() + 3600 };
        await bot.delegations.create(input);
        const changed = [
            { ...input.scope[0], constraints: { ...input.scope[0].constraints, policy: { kind: "ref", value: "policy:any" } } },
        ];
        await assert.rejects(bot.delegations.create({ ...input, scope: changed }), code(ErrorCode.SCOPE_ESCALATION));
    });
});

describe("delegations", () => {
    const sub = (t) => t.newAccount();

    it("narrows a grant down a chain that authorizes end to end", async () => {
        const { grantId } = await grant();
        const helper = sub(t);
        const { delegationId } = await bot.delegations.create({
            parentId: grantId,
            delegateeDid: didOf(helper),
            scope: buy(300),
            canDelegate: true,
            expiresAt: t.now() + 3600,
        });
        const helperClient = t.as(helper);
        const { delegationId: leaf } = await helperClient.delegations.create({
            parentId: delegationId,
            delegateeDid: didOf(other),
            scope: buy(100),
            expiresAt: t.now() + 60,
        });
        const allowed = await alice.authorize(request(leaf, { agentDid: didOf(other), values: { max_total: 100 } }), {
            requireAgent: false,
        });
        assert.deepEqual(allowed.authority.chain, [leaf, delegationId, grantId]);
        const over = await alice.authorize(request(leaf, { agentDid: didOf(other), values: { max_total: 101 } }), { requireAgent: false });
        assert.equal(over.code, ErrorCode.OUT_OF_SCOPE);

        await alice.grants.revoke(grantId);
        const cascaded = await alice.authorize(request(leaf, { agentDid: didOf(other) }), { requireAgent: false });
        assert.equal(cascaded.code, ErrorCode.GRANT_REVOKED);
    });

    it("checks a delegation before sending it", async () => {
        const { grantId } = await grant({ maxDelegationDepth: 1 });
        const input = { parentId: grantId, delegateeDid: didOf(other), scope: buy(300), expiresAt: t.now() + 3600 };

        await assert.rejects(alice.delegations.create(input), code(ErrorCode.NOT_HOLDER));
        await assert.rejects(bot.delegations.create({ ...input, scope: buy(3000) }), code(ErrorCode.SCOPE_ESCALATION));
        await assert.rejects(bot.delegations.create({ ...input, expiresAt: t.now() + 2 * DAY }), code(ErrorCode.SCOPE_ESCALATION));
        await assert.rejects(bot.delegations.create({ ...input, parentId: `grt_${user.slice(2)}_9` }), code(ErrorCode.UNKNOWN_PARENT));

        const { delegationId } = await bot.delegations.create(input);
        const holder = t.as(other);
        const next = { parentId: delegationId, delegateeDid: didOf(user), scope: buy(100), expiresAt: t.now() + 60 };
        await assert.rejects(holder.delegations.create(next), code(ErrorCode.DEPTH_VIOLATION));
    });

    it("refuses to pass on what cannot be passed on", async () => {
        const { grantId } = await grant();
        const { delegationId } = await bot.delegations.create({
            parentId: grantId,
            delegateeDid: didOf(other),
            scope: buy(300),
            expiresAt: t.now() + 3600,
        });
        const next = { parentId: delegationId, delegateeDid: didOf(user), scope: buy(100), expiresAt: t.now() + 60 };
        await assert.rejects(t.as(other).delegations.create(next), code(ErrorCode.DELEGATION_NOT_PERMITTED));
    });

    it("refuses a dead parent", async () => {
        const { grantId } = await grant();
        const input = { parentId: grantId, delegateeDid: didOf(other), scope: buy(300), expiresAt: t.now() + 3600 };
        await alice.grants.revoke(grantId);
        await assert.rejects(bot.delegations.create(input), code(ErrorCode.PARENT_REVOKED));
        const { grantId: short } = await grant({ expiresAt: t.now() + 60 });
        t.advance(60);
        await assert.rejects(bot.delegations.create({ ...input, parentId: short }), code(ErrorCode.PARENT_EXPIRED));
    });

    it("revokes only by the delegator", async () => {
        const { grantId } = await grant();
        const { delegationId } = await bot.delegations.create({
            parentId: grantId,
            delegateeDid: didOf(other),
            scope: buy(300),
            expiresAt: t.now() + 3600,
        });
        await assert.rejects(alice.delegations.revoke(delegationId), code(ErrorCode.NOT_AUTHORIZED_TO_REVOKE));
        await bot.delegations.revoke(delegationId);
        assert.equal((await alice.delegations.get(delegationId)).status, "revoked");
        assert.equal((await bot.delegations.list(agent)).total, 1);
    });
});

describe("agents", () => {
    const card = {
        name: "Shopper",
        description: "Buys groceries",
        version: "1.0.0",
        url: "https://shopper.example",
        protocol: "a2a",
        protocolVersion: "0.3.0",
    };

    it("registers with an uploaded card, and grants to it", async () => {
        const { agentId } = await alice.agents.create({ ...card, wallet: agent });
        const profile = await alice.agents.get(agentId);
        assert.equal(profile.owner, user);
        assert.equal(profile.status, "ACTIVE");
        assert.equal(JSON.parse(t.cards.get(profile.cardUri)).agent_card.name, "Shopper");

        const { grantId } = await alice.grants.create({ ...grantInput(), grantees: undefined, agentId });
        assert.deepEqual((await alice.grants.get(grantId)).grantees, [didOf(agent)]);
        assert.equal((await alice.authorize(request(grantId, { agentId }))).ok, true);
    });

    it("stops authorizing a paused agent, and resumes", async () => {
        const { agentId } = await alice.agents.create({ url: card.url, cardUri: "ipfs://card", wallet: agent });
        const { grantId } = await alice.grants.create({ ...grantInput(), grantees: undefined, agentId });
        await alice.agents.pause(agentId);
        assert.equal((await alice.authorize(request(grantId, { agentId }))).code, ErrorCode.AGENT_NOT_ACTIVE);
        await assert.rejects(alice.grants.create({ ...grantInput(), grantees: undefined, agentId }), code(ErrorCode.AGENT_NOT_ACTIVE));
        await alice.agents.resume(agentId);
        assert.equal((await alice.authorize(request(grantId, { agentId }))).ok, true);
    });

    it("refuses a caller that isn't the agent's wallet", async () => {
        const { agentId } = await alice.agents.create({ url: card.url, cardUri: "ipfs://card", wallet: other });
        const { grantId } = await grant();
        assert.equal((await alice.authorize(request(grantId, { agentId }))).code, ErrorCode.AGENT_NOT_REGISTERED);
    });

    it("retires, revoking the listed grants first", async () => {
        const { agentId } = await alice.agents.create({ url: card.url, cardUri: "ipfs://card", wallet: agent });
        const { grantId } = await grant();
        const { revoked } = await alice.agents.retire(agentId, { revokeGrants: [grantId] });
        assert.deepEqual(revoked, [grantId]);
        assert.equal((await alice.agents.get(agentId)).status, "DEPRECATED");
        await assert.rejects(alice.agents.resume(agentId), code(ErrorCode.AGENT_DEPRECATED));
    });

    it("lets only the owner change an agent", async () => {
        const { agentId } = await alice.agents.create({ url: card.url, cardUri: "ipfs://card", wallet: agent });
        await assert.rejects(bot.agents.pause(agentId), code(ErrorCode.NOT_OWNER));
        await alice.agents.transfer(agentId, other);
        await assert.rejects(alice.agents.pause(agentId), code(ErrorCode.NOT_OWNER));
        assert.deepEqual(await alice.agents.list({ owner: other }), { items: [agentId], total: 1 });
    });

    it("needs an uploader to build a card", async () => {
        const plain = new Mal({
            registry: new MemoryAuthorityRegistry(new MemoryChain(0), user),
            agents: new MemoryAgentRegistry(new MemoryChain(0), user),
        });
        await assert.rejects(plain.agents.create({ ...card, wallet: agent }), code(ErrorCode.UPLOADER_REQUIRED));
    });
});

describe("authenticity and events", () => {
    /** A delegation written straight to the registry, past the SDK's checks. */
    const forge = async (chain, grantId) => {
        const mallory = `0x${"66".repeat(32)}`;
        const { id } = await new MemoryAuthorityRegistry(chain, mallory).write({
            endpoint: "CreateDelegation",
            body: {
                grantId,
                parentId: grantId,
                depth: 1,
                delegateeDid: didOf(mallory),
                scope: buy(),
                canDelegate: false,
                expiresAt: chain.now + 60,
            },
        });
        return { id, mallory };
    };

    it("tells a forged record from a genuine one, before and after revocation", async () => {
        const chain = new MemoryChain(1_800_000_000);
        const mal = new Mal({ registry: new MemoryAuthorityRegistry(chain, user), agents: new MemoryAgentRegistry(chain, user) });
        const { grantId } = await mal.grants.create({ ...grantInput(chain.now), grantees: [didOf(agent)] });
        const { id: forged, mallory } = await forge(chain, grantId);

        assert.equal(await mal.isAuthentic(grantId), true);
        assert.equal(await mal.isAuthentic(forged), false);
        assert.equal(
            (await mal.authorize(request(forged, { agentDid: didOf(mallory) }), { requireAgent: false })).code,
            ErrorCode.BROKEN_CHAIN,
        );

        await mal.grants.revoke(grantId);
        assert.equal(await mal.isAuthentic(grantId), true, "revocation doesn't change what was valid when written");

        const all = [];
        for await (const event of mal.events.list({ account: mallory })) all.push(event);
        const verified = [];
        for await (const event of mal.events.list({ account: mallory, verified: true })) verified.push(event);
        assert.deepEqual(
            all.map((e) => e.name),
            ["DelegationCreated"],
        );
        assert.deepEqual(verified, []);
    });

    it("lists an account's events in order", async () => {
        const { grantId } = await grant();
        await alice.grants.revoke(grantId);
        const events = [];
        for await (const event of alice.events.list({ account: user, verified: true })) events.push(event);
        assert.deepEqual(
            events.map((e) => [e.name, e.height]),
            [
                ["GrantCreated", 0],
                ["GrantRevoked", 1],
            ],
        );
    });

    it("watches for new events", async () => {
        const seen = [];
        const stop = alice.events.watch({ account: user, intervalMs: 5 }, (event) => {
            seen.push(event.name);
        });
        await new Promise((resolve) => setTimeout(resolve, 20));
        await grant();
        await new Promise((resolve) => setTimeout(resolve, 40));
        stop();
        assert.deepEqual(seen, ["GrantCreated"]);
    });
});

function grantInput(now = t.now()) {
    return { context: CONTEXT, grantees: [didOf(agent)], scope: buy(), maxDelegationDepth: 2, expiresAt: now + DAY };
}
