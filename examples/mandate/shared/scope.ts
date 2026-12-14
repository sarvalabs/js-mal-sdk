// What a permission lets an agent do: the scope the user signs, and the
// request each company puts to the SDK's authorize(). The SDK proves the
// permission is genuine and live and matches the request against it; what
// "buy" means at a store, or "pay" at a payment service, is each company's to
// say, through the values it passes. A constraint they pass no value for
// never matches.

import type { ConstraintValue, ScopeEntry } from "js-mal-sdk";
import { rupees } from "./signed.js";

/**
 * What every permission here is for: shopping, at Orchard and paid through Tessera. It is the grant's context on
 * MOI, and both companies refuse a permission given for anything else (CONTEXT_MISMATCH).
 */
export const CONTEXT = "mandate:shopping";
export const SHOP = { resource: "shop:order", action: "buy" } as const;
export const PAY = { resource: "pay:charge", action: "pay" } as const;

export interface Limits {
    sellers: string[];
    products: string[];
    /** Most one order may cost, in rupees. */
    maxAmount: number;
    /** Most all orders together may cost, in rupees. Optional: without it, only each order is capped. */
    maxTotal?: number;
    /** Who the agent may pay. */
    payees: string[];
}

const total = (maxTotal?: number): Record<string, ConstraintValue> => (maxTotal ? { max_total: { kind: "number", value: maxTotal } } : {});

export const buildScope = ({ sellers, products, maxAmount, maxTotal, payees }: Limits): ScopeEntry[] => [
    {
        resource: SHOP.resource,
        actions: [SHOP.action],
        constraints: {
            sellers: { kind: "strings", value: sellers },
            products: { kind: "strings", value: products },
            max_amount: { kind: "number", value: maxAmount },
            ...total(maxTotal),
        },
    },
    {
        resource: PAY.resource,
        actions: [PAY.action],
        constraints: {
            payees: { kind: "strings", value: payees },
            max_amount: { kind: "number", value: maxAmount },
            ...total(maxTotal),
        },
    },
];

const entryFor = (scope: readonly ScopeEntry[], { resource, action }: { resource: string; action: string }) =>
    scope.filter((e) => e.resource === resource && e.actions.includes(action));
const strings = (entry: ScopeEntry, key: string) => (entry.constraints[key]?.kind === "strings" ? ([...(entry.constraints[key].value as readonly string[])]) : null);
const number = (entry: ScopeEntry, key: string) => (entry.constraints[key]?.kind === "number" ? (entry.constraints[key].value as number) : null);

/** The limits in a scope, for showing a permission. Null when it isn't one of ours. */
export const limitsOf = (scope: readonly ScopeEntry[]): Limits | null => {
    const [shop] = entryFor(scope, SHOP);
    const [pay] = entryFor(scope, PAY);
    if (!shop) return null;
    return {
        sellers: strings(shop, "sellers") ?? [],
        products: strings(shop, "products") ?? [],
        maxAmount: number(shop, "max_amount") ?? 0,
        maxTotal: number(shop, "max_total") ?? undefined,
        payees: pay ? strings(pay, "payees") ?? [] : [],
    };
};

/** A request for authorize(), and how to say why it was refused. */
export interface ScopeRequest {
    resource: string;
    action: string;
    /** Taken from the order or payment itself, never from what the agent claims. */
    values: Record<string, string | number>;
    /** Why the request is outside the permission, for people, from the constraints the SDK says it breaks. */
    explain(broken: readonly string[]): string;
}

/**
 * Says the first broken constraint in `order` (what matters most to this company), in its own words. The SDK
 * reports them all; one is enough for a person.
 */
const explainer = (order: string[], words: Record<string, string>, notGranted: string) => (broken: readonly string[]) => {
    if (!broken.length) return notGranted;
    const first = order.find((key) => broken.includes(key)) ?? broken[0];
    return words[first] ?? `the permission has a limit this service doesn't understand (${first})`;
};

const overBudget = (amount: number, spent: number) =>
    `${rupees(amount)} would go over your total budget (${rupees(spent)} already spent)`;

/** Orchard's question: may this agent buy `order`, having already ordered `spent` under the permission? */
export const shopRequest = (order: { seller: string; product: string; name: string; amount: number }, spent = 0): ScopeRequest => ({
    ...SHOP,
    // max_total is a ceiling on what would be spent in all: what Orchard already accepted under the permission, plus this.
    values: { sellers: order.seller, products: order.product, max_amount: order.amount, max_total: spent + order.amount },
    explain: explainer(["products", "sellers", "max_amount", "max_total"], {
        products: `${order.name} isn't a product you allowed`,
        sellers: `${order.seller} isn't a seller you allowed`,
        max_amount: `${rupees(order.amount)} is over your limit per order`,
        max_total: overBudget(order.amount, spent),
    }, "this permission doesn't allow buying"),
});

/** Tessera's question: may this agent pay `payment`, having already paid `spent` under the permission? */
export const payRequest = (payment: { payee: string; amount: number }, spent = 0): ScopeRequest => ({
    ...PAY,
    values: { payees: payment.payee, max_amount: payment.amount, max_total: spent + payment.amount },
    explain: explainer(["payees", "max_amount", "max_total"], {
        payees: `${payment.payee} isn't someone you allowed payments to`,
        max_amount: `${rupees(payment.amount)} is over your limit`,
        max_total: overBudget(payment.amount, spent),
    }, "this permission doesn't allow payments"),
});
