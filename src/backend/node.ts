// What a MOI node's answers mean, where the SDK has to read its messages.

/** Storage that was never written: an unknown account, one that never used the logic, a key never set. */
const ABSENT = /key not found|account not found|storage tree not found/i;

/** Whether a read failed only because there is nothing there: read it as empty. */
export const isAbsent = (error: unknown): boolean => ABSENT.test(error instanceof Error ? error.message : String(error));
