import type { Json } from "../../src/json.ts";
import type { Check, Entry } from "../../src/log.ts";

export type { Check, Entry };

export type Hold = {
  id: string;
  status: "waiting" | "approved" | "rejected" | "expired" | "used";
  agent: string;
  tool: string;
  args: { [name: string]: Json };
  argsHash: string;
  rules: string[];
  reasons: (string | { en: string; tr: string } | null)[];
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  note: string | null;
  digestAt: string | null;
};

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(path, {
    ...(body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const answer = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(response.status, answer?.error ?? `status ${response.status}`);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export const me = () => request<{ name: string }>("/api/me");
export const signOut = () => request<void>("/auth/sign-out", {});
export const waitingHolds = () => request<Hold[]>("/api/holds?list=waiting");
export const digestHolds = () => request<Hold[]>("/api/holds?list=digest");
export const answeredHolds = () => request<Hold[]>("/api/holds?list=answered");
export const answer = (hold: Hold, how: "approve" | "reject", note: string) =>
  request<void>(`/api/holds/${hold.id}/${how}`, { argsHash: hold.argsHash, note });
export const answerMany = (holds: Hold[], how: "approve" | "reject", note: string) =>
  request<{ done: number; missed: number }>(`/api/digest/${how}`, {
    holds: holds.map(({ id, argsHash }) => ({ id, argsHash })),
    note,
  });
export const logEntries = (search: string, before?: number) =>
  request<Entry[]>(`/api/log?${new URLSearchParams({ search, ...(before && { before: String(before) }) })}`);
export const checkLog = () => request<Check>("/api/log/check");
