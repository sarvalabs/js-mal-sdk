// The pure core: ids, scopes, validation, and record encoding checked against the contract.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { buildId, didOf, parseId, toAccount, toAgentId, toDid, toGrantId } from "../dist/core/ids.js";
import { decodeDelegationBody, decodeGrantBody, encodeDelegationBody, encodeGrantBody } from "../dist/core/record-codec.js";
import { findBreaches, findEscalation, validateScope } from "../dist/core/scope.js";
import { createdBytes, revokedBytes } from "../dist/core/storage-cost.js";
import { validateDelegation, validateGrant } from "../dist/core/validate.js";
import { ErrorCode } from "../dist/index.js";

// Recorded from the contract in a coco lab: each write's stored record and the bytes it added.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/contract-storage.json", import.meta.url), "utf8"));
const hex = (text) => Uint8Array.from(Buffer.from(text.slice(2), "hex"));
const code = (expected) => (error) => error.code === expected;

const ALICE = `0x${"ab".repeat(32)}`;
const NOW = 1_800_000_000;
const buy = (constraints = {}) => [{ resource: "orchard:order", actions: ["buy"], constraints }];

describe("ids", () => {
    it("canonicalises to lowercase", () => {
        const upper = `0x${"AB".repeat(32)}`;
        assert.equal(toAccount(upper), ALICE);
        assert.equal(didOf(upper), `did:moi:${"ab".repeat(32)}`);
        assert.equal(toDid(`did:moi:${"AB".repeat(32)}`), didOf(ALICE));
        assert.equal(toGrantId(`grt_${"AB".repeat(32)}_7`), `grt_${"ab".repeat(32)}_7`);
    });

    it("round-trips record ids", () => {
        const id = buildId("delegation", ALICE, 12);
        assert.deepEqual(parseId(id), { kind: "delegation", owner: ALICE, seq: 12 });
    });

    it("rejects malformed ids", () => {
        for (const bad of [`grt_${"ab".repeat(32)}_0`, `grt_${"ab".repeat(31)}_1`, `del_${"ab".repeat(32)}_1`, "grt_x_1"]) {
            assert.throws(() => toGrantId(bad), code(ErrorCode.INVALID_ARGUMENT), bad);
        }
        assert.throws(() => toAgentId("agent_0"), code(ErrorCode.INVALID_ARGUMENT));
        assert.throws(() => toAccount("0x1234"), code(ErrorCode.INVALID_ARGUMENT));
    });
});

describe("scope", () => {
    it("accepts every constraint kind", () => {
        validateScope(
            buy({
                max_total: { kind: "number", value: 1500 },
                currency: { kind: "string", value: "INR" },
                gift: { kind: "boolean", value: false },
                stores: { kind: "strings", value: ["blr-1"] },
                skus: { kind: "numbers", value: [1, 2] },
                policy: { kind: "ref", value: "policy:spend/v3" },
            }),
        );
    });

    it("rejects duplicate pairs, empty actions and unsafe numbers", () => {
        assert.throws(() => validateScope([...buy(), ...buy()]), code(ErrorCode.INVALID_SHAPE));
        assert.throws(() => validateScope([{ resource: "r", actions: [], constraints: {} }]), code(ErrorCode.INVALID_SHAPE));
        assert.throws(() => validateScope(buy({ n: { kind: "number", value: 2 ** 53 } })), code(ErrorCode.INVALID_SHAPE));
        assert.throws(() => validateScope(buy({ n: { kind: "money", value: 1 } })), code(ErrorCode.INVALID_SHAPE));
    });

    it("finds escalations", () => {
        const parent = buy({ max_total: { kind: "number", value: 1500 } });
        assert.equal(findEscalation(buy({ max_total: { kind: "number", value: 300 } }), 10, parent, 10), null);
        assert.equal(findEscalation(buy({ max_total: { kind: "number", value: 3000 } }), 10, parent, 10)?.path, "scope[0]");
        assert.equal(findEscalation(buy(), 10, parent, 10)?.path, "scope[0]", "dropping a constraint widens");
        assert.equal(findEscalation(parent, 11, parent, 10)?.path, "expiresAt");
        const policy = (value) => buy({ policy: { kind: "ref", value } });
        assert.equal(findEscalation(policy("p:v3"), 10, policy("p:v3"), 10), null);
        assert.match(findEscalation(policy("p:any"), 10, policy("p:v3"), 10).reason, /wider/, "a ref is kept exactly");
        assert.match(
            findEscalation([{ resource: "other", actions: ["buy"], constraints: {} }], 10, parent, 10).reason,
            /not in the parent/,
        );
    });

    it("matches requests against constraints, reporting every breach in key order", () => {
        const scope = buy({ stores: { kind: "strings", value: ["blr-1", "blr-2"] }, max_total: { kind: "number", value: 1500 } });
        const breached = (values) => findBreaches(scope, "orchard:order", "buy", values)?.breaches.map((b) => b.constraint);
        assert.equal(findBreaches(scope, "orchard:order", "buy", { max_total: 1500, stores: "blr-1" }), null);
        assert.equal(findBreaches(scope, "orchard:order", "buy", { max_total: 1500n, stores: ["blr-1", "blr-2"] }), null);
        const over = findBreaches(scope, "orchard:order", "buy", { max_total: 1501, stores: "blr-1" });
        assert.deepEqual(
            over.breaches.map((b) => b.constraint),
            ["max_total"],
        );
        assert.match(over.reason, /> 1500/);
        assert.deepEqual(breached({ max_total: 1501, stores: "blr-9" }), ["max_total", "stores"]);
        assert.match(findBreaches(scope, "orchard:order", "buy", { stores: "blr-1" }).reason, /missing/);
        assert.deepEqual(breached({ max_total: 1, stores: [] }), ["stores"]);
        assert.deepEqual(findBreaches(scope, "orchard:order", "refund", {}), {
            reason: "refund on orchard:order is not granted",
            breaches: [],
        });
    });
});

describe("validation", () => {
    const grant = { context: "orchard.example", grantees: [didOf(ALICE)], scope: buy(), maxDelegationDepth: 1, expiresAt: NOW + 60 };

    it("accepts a well-formed grant", () => validateGrant(grant, NOW));

    it("needs exactly one of grantees and agentId", () => {
        assert.throws(() => validateGrant({ ...grant, agentId: "agent_1" }, NOW), code(ErrorCode.INVALID_ARGUMENT));
        assert.throws(() => validateGrant({ ...grant, grantees: undefined }, NOW), code(ErrorCode.INVALID_ARGUMENT));
    });

    it("rejects duplicates, a past expiry and a deep chain", () => {
        assert.throws(
            () => validateGrant({ ...grant, grantees: [didOf(ALICE), didOf(ALICE).toUpperCase().replace("DID:MOI:", "did:moi:")] }, NOW),
            code(ErrorCode.INVALID_SHAPE),
        );
        assert.throws(() => validateGrant({ ...grant, expiresAt: NOW }, NOW), code(ErrorCode.INVALID_SHAPE));
        assert.throws(() => validateGrant({ ...grant, maxDelegationDepth: 17 }, NOW), code(ErrorCode.INVALID_SHAPE));
    });

    it("checks a delegation against its parent", () => {
        const parent = { ...grant, grantId: buildId("grant", ALICE, 1), canDelegate: false, delegationId: buildId("delegation", ALICE, 1) };
        const delegation = { parentId: parent.delegationId, delegateeDid: didOf(ALICE), scope: buy(), expiresAt: NOW + 30 };
        assert.throws(() => validateDelegation(delegation, parent, NOW), code(ErrorCode.DELEGATION_NOT_PERMITTED));
        assert.throws(
            () => validateDelegation({ ...delegation, expiresAt: NOW + 61 }, { ...parent, canDelegate: true }, NOW),
            code(ErrorCode.SCOPE_ESCALATION),
        );
    });
});

describe("records and storage, against the contract", () => {
    const creates = fixture.writes.filter((write) => write.kind !== "revocation");

    for (const write of creates) {
        it(`encodes a ${write.name} exactly as the registry stores it`, () => {
            const [decode, encode] =
                write.kind === "grant" ? [decodeGrantBody, encodeGrantBody] : [decodeDelegationBody, encodeDelegationBody];
            const stored = hex(write.record);
            assert.deepEqual(encode(decode(stored)), stored);
        });

        it(`predicts the storage of a ${write.name}`, () => {
            assert.equal(createdBytes(hex(write.record), write.first), write.storedBytes);
        });
    }

    it("bounds the storage of a revocation", () => {
        for (const write of fixture.writes.filter((w) => w.kind === "revocation")) {
            const predicted = revokedBytes(write.revokedAt);
            assert.ok(predicted >= write.storedBytes, write.name);
            if (write.first) assert.equal(predicted, write.storedBytes);
        }
    });

    it("round-trips a ref constraint", () => {
        const body = {
            context: "orchard.example",
            grantees: [didOf(ALICE)],
            scope: buy({ policy: { kind: "ref", value: "policy:spend/v3" } }),
            maxDelegationDepth: 0,
            createdAt: NOW,
            expiresAt: NOW + 60,
        };
        assert.deepEqual(decodeGrantBody(encodeGrantBody(body)), body);
    });

    it("refuses a malformed record", () => {
        assert.throws(() => decodeGrantBody(Uint8Array.of(0x0e, 0x01)), code(ErrorCode.BROKEN_CHAIN));
    });
});
