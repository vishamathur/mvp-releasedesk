/**
 * Idempotent dispatch key for Lead specialist sends (handoff.v1).
 * Same key already recorded = do not send a second distinct message.
 * A missing-return resend reuses the key; it is not a new dispatch.
 */
export type DispatchKeyInput = {
  requestId: string;
  to: string;
  kind: string;
  stage: string;
  action: string;
  scopeSha256?: string | null;
  commitSha?: string | null;
};

export function dispatchKey(input: DispatchKeyInput): string {
  return [
    input.requestId,
    input.to,
    input.kind,
    input.stage,
    input.action,
    input.scopeSha256 ?? "",
    input.commitSha ?? "",
  ].join("|");
}

/** True when this send should go out. */
export function shouldDispatch(recorded: Iterable<string>, key: string): boolean {
  const set = recorded instanceof Set ? recorded : new Set(recorded);
  return !set.has(key);
}
