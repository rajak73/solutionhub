// Task status machine (BRD 8.2a statuses, flow in section 7H).

export const TASK_STATUSES = ["QUEUED", "GENERATING", "AWAITING_RESPONSE", "REVIEWING", "READY", "FAILED", "CANCELLED"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Allowed moves. Every status change in the app goes through these (and a conditional UPDATE). */
export const TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  QUEUED: ["GENERATING", "FAILED", "CANCELLED"],
  GENERATING: ["AWAITING_RESPONSE", "FAILED", "CANCELLED"],
  AWAITING_RESPONSE: ["REVIEWING", "QUEUED"], // submit a response, or regenerate
  REVIEWING: ["READY", "FAILED", "CANCELLED"],
  READY: ["REVIEWING", "QUEUED"], // revised response, or regenerate
  FAILED: ["QUEUED", "REVIEWING"], // retry / regenerate, or retry the review / new response
  CANCELLED: ["QUEUED", "REVIEWING"],
};

export function canTransition(from: TaskStatus, to: TaskStatus) {
  return TRANSITIONS[from].includes(to);
}

/** The statuses a task may be in for it to move to `to`. */
export function fromStatesFor(to: TaskStatus): TaskStatus[] {
  return TASK_STATUSES.filter((s) => TRANSITIONS[s].includes(to));
}

export const RUNNING: TaskStatus[] = ["QUEUED", "GENERATING", "REVIEWING"];
