import type { Condition, Operand, Scalar } from "@ics/schema";

export const MAX_CONDITION_DEPTH = 32;

/** Fields of the event being processed that conditions and actions may read. */
export type EventFields = {
  value?: Scalar;
  reactionMs?: number;
  outcome?: string;
};

export type ConditionFailureCode =
  | "condition.missing-event-field"
  | "condition.missing-variable"
  | "condition.type-mismatch"
  | "condition.depth-limit";

export class ConditionFailure extends Error {
  constructor(
    readonly code: ConditionFailureCode,
    message: string,
  ) {
    super(message);
    this.name = "ConditionFailure";
  }
}

export type Evaluation =
  | { ok: true; value: boolean }
  | { ok: false; code: ConditionFailureCode; message: string };

export type OperandResolution =
  | { ok: true; value: Scalar }
  | { ok: false; code: ConditionFailureCode; message: string };

type Environment = {
  variables: Readonly<Record<string, Scalar>>;
  event: EventFields | undefined;
};

/** Resolves an operand to a scalar; throws ConditionFailure when it is unavailable. */
function resolve(operand: Operand, env: Environment): Scalar {
  if (operand.kind === "literal") return operand.value;
  if (operand.kind === "variable") {
    const value = Object.hasOwn(env.variables, operand.id) ? env.variables[operand.id] : undefined;
    if (value === undefined) {
      throw new ConditionFailure("condition.missing-variable", `Variable "${operand.id}" is not defined.`);
    }
    return value;
  }
  const value = env.event?.[operand.field];
  if (value === undefined) {
    throw new ConditionFailure(
      "condition.missing-event-field",
      `Event field "${operand.field}" is absent from the current event.`,
    );
  }
  return value;
}

function compare(op: "eq" | "ne" | "lt" | "lte" | "gt" | "gte", left: Scalar, right: Scalar): boolean {
  if (op === "eq" || op === "ne") {
    if (typeof left !== typeof right) {
      throw new ConditionFailure(
        "condition.type-mismatch",
        `Cannot compare ${typeof left} with ${typeof right} (no implicit coercion).`,
      );
    }
    return op === "eq" ? left === right : left !== right;
  }
  if (typeof left !== "number" || typeof right !== "number") {
    throw new ConditionFailure("condition.type-mismatch", "Ordering comparisons are only valid between numbers.");
  }
  if (op === "lt") return left < right;
  if (op === "lte") return left <= right;
  if (op === "gt") return left > right;
  return left >= right;
}

function run(condition: Condition, env: Environment, depth: number): boolean {
  if (depth > MAX_CONDITION_DEPTH) {
    throw new ConditionFailure("condition.depth-limit", `Condition nesting exceeds ${MAX_CONDITION_DEPTH}.`);
  }
  switch (condition.op) {
    case "all":
      for (const item of condition.items) if (!run(item, env, depth + 1)) return false;
      return true;
    case "any":
      for (const item of condition.items) if (run(item, env, depth + 1)) return true;
      return false;
    case "not":
      return !run(condition.item, env, depth + 1);
    default:
      return compare(condition.op, resolve(condition.left, env), resolve(condition.right, env));
  }
}

const toFailure = (error: unknown): { ok: false; code: ConditionFailureCode; message: string } => {
  if (error instanceof ConditionFailure) return { ok: false, code: error.code, message: error.message };
  throw error;
};

/**
 * Evaluates a condition without eval or implicit coercion. Any failure (absent event field,
 * unknown variable, type mismatch, depth overflow) aborts the whole condition: the caller must
 * treat it as "did not match". Short-circuiting in all/any applies to values, not to failures
 * that were already reached.
 */
export function evaluateCondition(
  condition: Condition,
  variables: Readonly<Record<string, Scalar>>,
  event?: EventFields,
): Evaluation {
  try {
    return { ok: true, value: run(condition, { variables, event }, 0) };
  } catch (error) {
    return toFailure(error);
  }
}

export function resolveOperand(
  operand: Operand,
  variables: Readonly<Record<string, Scalar>>,
  event?: EventFields,
): OperandResolution {
  try {
    return { ok: true, value: resolve(operand, { variables, event }) };
  } catch (error) {
    return toFailure(error);
  }
}
