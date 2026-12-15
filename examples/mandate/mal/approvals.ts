// Writes that wait for your tap. A tool call starts one and returns an approval
// id at once, so its card (approval in the chat) can show what you're signing
// while your phone asks; Claude then waits for the tap with check_approval.

import { emit } from "../shared/events.js";
import { newId } from "../shared/signed.js";

type State = "waiting" | "approved" | "rejected" | "failed";

interface Approval {
    id: string;
    title: string;
    state: State;
    detail: string;
    result?: unknown;
    error?: string;
    done: Promise<void>;
    /** Whether a tool call has handed Claude the outcome; if none has, the chat card tells Claude itself. */
    delivered: boolean;
}

const approvals = new Map<string, Approval>();

/** How long check_approval waits for your tap before Claude asks again. */
const WAIT_MS = 50_000;

/** Whether the user declined on their phone. The SDK keeps the wallet's own error as the cause of its MalError. */
const rejectedOnPhone = (error: unknown): boolean => {
    const e = error as { message?: string; code?: unknown; cause?: unknown; details?: { cause?: unknown } } | undefined;
    if (!e) return false;
    if (e.code === 5000 || e.code === 4001 || /reject|denied|declined|cancel/i.test(e.message ?? "")) return true;
    return rejectedOnPhone(e.cause ?? e.details?.cause);
};

export interface Outcome {
    approval_id: string;
    title: string;
    detail: string;
    status: State;
    result?: unknown;
    message: string;
}

const outcomeOf = (a: Approval): Outcome => ({
    approval_id: a.id,
    title: a.title,
    detail: a.detail,
    status: a.state,
    result: a.result,
    message: {
        waiting: "Your phone (MOI Wallet) is asking the user to approve this; the card in the chat shows it. Call check_approval now: it waits for the tap.",
        approved: "Approved on the phone and recorded on MOI.",
        rejected: "The user rejected this on their phone. Nothing was written.",
        failed: `It failed: ${a.error}`,
    }[a.state],
});

const watch = async (approval: Approval, ms: number) => {
    await Promise.race([approval.done, new Promise((r) => setTimeout(r, ms))]);
    if (approval.state !== "waiting") approval.delivered = true;
};

/** Runs `write` (which asks `user`'s phone to sign) and waits up to `waitMs` for it: briefly by default, so the card shows while the phone asks. */
export const withApproval = async (user: string, title: string, detail: string, write: () => Promise<unknown>, waitMs = 1500): Promise<Outcome> => {
    const id = newId("apv");
    const approval: Approval = { id, title, detail, state: "waiting", done: Promise.resolve(), delivered: false };
    emit({ type: "approval", id, state: "waiting", title, detail, user });
    approval.done = write().then(
        (result) => {
            approval.state = "approved";
            approval.result = result;
            emit({ type: "approval", id, state: "approved", title, user });
        },
        (error) => {
            approval.state = rejectedOnPhone(error) ? "rejected" : "failed";
            approval.error = (error as Error).message;
            emit({ type: "approval", id, state: approval.state, title, detail: approval.error, user });
        },
    );
    approvals.set(id, approval);
    await watch(approval, waitMs);
    return outcomeOf(approval);
};

export const checkApproval = async (id: string, waitMs = WAIT_MS): Promise<Outcome> => {
    const approval = approvals.get(id);
    if (!approval) throw new Error(`no approval ${id}`);
    await watch(approval, waitMs);
    return outcomeOf(approval);
};

/** For the chat cards: the approval's state now, and whether Claude has been told. */
export const peekApproval = (id: string) => {
    const approval = approvals.get(id);
    return approval && { ...outcomeOf(approval), delivered: approval.delivered };
};
