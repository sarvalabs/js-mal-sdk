// Signed messages between the parties, as in a card payment today:
//
//   Quote           Orchard: a price it commits to, for one buyer, for a few minutes
//   Order           the agent: "buy this quote under this permission"
//   PaymentRequest  Orchard: "pay this amount for this order"
//   Payment         the agent: "I authorise exactly this payment request"
//                   (or the person who gave the permission, paying it themselves, on their phone)
//   Charge          Orchard to Tessera: "charge this payment for me"
//   Receipt         Tessera: "paid"
//
// Each is signed with the MOI key of the account that issues it and checked
// against that account's keys on MOI, so no party takes another's word for who
// signed what. Because the agent signs the exact amount and payee, Orchard can't
// charge more than the agent agreed to, and Tessera can prove who authorised it.

import { createHash, randomUUID } from "node:crypto";
import { Wallet } from "js-moi-sdk";
import { accountOf, provider, retry } from "./chain.js";

/** A price Orchard commits to for a few minutes, for one buyer. Amounts are in rupees. */
export interface Quote {
    v: 1;
    quoteId: string;
    store: string;
    seller: string;
    product: string;
    name: string;
    unitPrice: number;
    quantity: number;
    amount: number;
    /** The agent the quote is for. */
    buyerDid?: string;
    issuedAt: number;
    expiresAt: number;
}

/** "Buy this quote under this authority", signed by the agent's own account. */
export interface Order {
    v: 1;
    ref: string;
    agentDid: string;
    /** The agent's entry in the agent registry on MOI ("agent_183"): who owns it, and whether it's active. */
    agentRegistryId?: string;
    quote: Signed<Quote>;
    nonce: string;
    issuedAt: number;
}

/** Orchard asks the agent to pay for an accepted order. */
export interface PaymentRequest {
    v: 1;
    requestId: string;
    /** The merchant to be paid. */
    payee: string;
    amount: number;
    orderId: string;
    /** What was bought, for people. */
    item: string;
    /** The permission the order was placed under, and the agent who placed it. */
    ref: string;
    agentDid: string;
    issuedAt: number;
    expiresAt: number;
}

/**
 * Exactly one payment request, authorised. Usually by the agent, with its own key. When the person who gave the
 * permission pays it themselves, `payerDid` is theirs and their phone signs it (userPaymentMessage).
 */
export interface Payment {
    v: 1;
    request: Signed<PaymentRequest>;
    /** The agent who placed the order. */
    agentDid: string;
    /** The agent's entry in the agent registry on MOI. */
    agentRegistryId?: string;
    ref: string;
    /** Set when the person pays it themselves: their did:moi. */
    payerDid?: string;
    issuedAt: number;
}

/** Orchard hands Tessera the agent's payment to charge, signed as Orchard. */
export interface Charge {
    v: 1;
    chargeId: string;
    payment: Signed<Payment>;
    sentAt: number;
}

/** Tessera's word that a payment was made. */
export interface Receipt {
    v: 1;
    receiptId: string;
    requestId: string;
    amount: number;
    payee: string;
    agentDid: string;
    payerDid: string;
    paidAt: number;
}

export interface Signed<T> {
    payload: T;
    /** The signing account. */
    signer: string;
    signature: string;
}

const DOMAINS = {
    quote: "moi-authority/quote/v1",
    order: "moi-authority/order/v1",
    paymentRequest: "moi-authority/payment-request/v1",
    payment: "moi-authority/payment/v1",
    charge: "moi-authority/charge/v1",
    receipt: "moi-authority/receipt/v1",
} as const;
export type Domain = keyof typeof DOMAINS;

/** JSON with object keys sorted at every level, so both sides hash the same bytes. */
export const canonical = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object") {
        const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
        return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
    }
    return JSON.stringify(value);
};

const bytesOf = (domain: Domain, payload: unknown) => new TextEncoder().encode(`${DOMAINS[domain]}\n${canonical(payload)}`);

export const sign = async <T>(wallet: Wallet, domain: Domain, payload: T): Promise<Signed<T>> => ({
    payload,
    signer: await accountOf(wallet),
    signature: await wallet.sign(bytesOf(domain, payload), 0, { sigName: "ECDSA_S256" } as never),
});

// An account's keys rarely change; a short cache keeps checks fast on stage.
const keyCache = new Map<string, { at: number; keys: { publicKey: string; revoked: boolean }[] }>();
// When MOI can't be reached, the last keys seen are used; with none, there's no answer (null).
const keysOf = async (account: string) => {
    const hit = keyCache.get(account);
    if (hit && Date.now() - hit.at < 60_000) return hit.keys;
    const keys = (await retry(() => provider.getAccountKeys(account)).catch(() => null)) as unknown as { publicKey?: string; public_key?: string; revoked: boolean }[] | null;
    if (!keys) return hit?.keys ?? null;
    const normal = keys.map((k) => ({ publicKey: (k.publicKey ?? k.public_key) as string, revoked: Boolean(k.revoked) }));
    if (normal.length) keyCache.set(account, { at: Date.now(), keys: normal });
    return normal;
};

let verifier: Wallet | undefined;

/** True when `signed` was signed by one of its signer account's live keys on MOI; null when MOI can't be reached. */
export const verifySigned = async (domain: Domain, signed: Signed<unknown>): Promise<boolean | null> => {
    const keys = await keysOf(signed.signer);
    if (!keys) return null;
    verifier ??= Wallet.createRandomSync();
    const bytes = bytesOf(domain, signed.payload);
    return keys.some((key) => {
        if (key.revoked) return false;
        try {
            return verifier!.verify(bytes, signed.signature, key.publicKey);
        } catch {
            return false;
        }
    });
};

/**
 * True when `signature` is `account`'s signature over the plain text `message` (MOI Wallet's moi.sign signs the
 * message's UTF-8 bytes with the account's key). Null when MOI can't be reached.
 */
export const verifyMessage = async (account: string, message: string, signature: string): Promise<boolean | null> => {
    const keys = await keysOf(account);
    if (!keys) return null;
    verifier ??= Wallet.createRandomSync();
    const bytes = new TextEncoder().encode(message);
    return keys.some((key) => {
        if (key.revoked) return false;
        try {
            return verifier!.verify(bytes, signature, key.publicKey);
        } catch {
            return false;
        }
    });
};

/**
 * What a person's phone shows and signs to pay a payment request themselves: the terms in words, then a hash of
 * the exact payment, so the signature covers every byte of it. Anyone can rebuild it from the payment to check it.
 */
export const userPaymentMessage = (payment: Payment) => {
    const r = payment.request.payload;
    const hash = createHash("sha256").update(`${DOMAINS.payment}\n${canonical(payment)}`).digest("hex");
    return `Pay ${rupees(r.amount)} to ${r.payee.charAt(0).toUpperCase()}${r.payee.slice(1)}\n\nFor: ${r.item}\nOrder: ${r.orderId}\n\n` +
        `You pay this yourself, from your account. Your agent placed the order; this payment is yours.\n\nPayment: ${hash}`;
};

/** The sign-in message a phone signs to prove it holds an account. */
export const signInMessage = (service: string, account: string, nonce: string) =>
    `Sign in to ${service}\n\nAccount: ${account}\nNonce: ${nonce}\nIssued: ${new Date().toISOString()}\n\nThis proves you hold this account. It is not a transaction and costs nothing.`;

/** A signed message as one opaque string: a model copies it between tools, and any change breaks the signature. */
export const toToken = (signed: Signed<unknown>): string => Buffer.from(JSON.stringify(signed)).toString("base64url");

export const fromToken = <T>(token: string): Signed<T> => {
    try {
        const signed = JSON.parse(Buffer.from(token.trim(), "base64url").toString("utf8")) as Signed<T>;
        if (!signed || typeof signed.signer !== "string" || typeof signed.signature !== "string" || !signed.payload) throw new Error();
        return signed;
    } catch {
        throw new Error("not a valid token: pass the token exactly as the tool returned it");
    }
};

export const newId = (prefix: string) => `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
export const now = () => Math.floor(Date.now() / 1000);
export const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
