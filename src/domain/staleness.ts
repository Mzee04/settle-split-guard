import { canonicalJson } from "./normalize";
import type { ReviewInput } from "./types";

/** Stable key of the exact draft a review covered. Same function on both sides, so no false "outdated". */
export function reviewKey(input: ReviewInput): string | null {
  try {
    return canonicalJson(input);
  } catch {
    return null;
  }
}

/** True when an audit exists and the current draft is not the draft it reviewed. */
export function approvalOutdated(reviewedKey: string | null, draft: ReviewInput | null): boolean {
  if (reviewedKey === null) return false;
  if (!draft) return true;
  return reviewKey(draft) !== reviewedKey;
}

/**
 * Latest-request-wins guard for async reviews. Starting a request aborts the previous one;
 * a response is applied only if its ticket is still current.
 */
export class RequestSequencer {
  private seq = 0;
  private controller: AbortController | null = null;

  start(): { id: number; signal: AbortSignal } {
    this.controller?.abort();
    this.controller = new AbortController();
    this.seq += 1;
    return { id: this.seq, signal: this.controller.signal };
  }

  /** Invalidate whatever is in flight (draft replaced, component unmounted). */
  cancel(): void {
    this.controller?.abort();
    this.controller = null;
    this.seq += 1;
  }

  isCurrent(id: number): boolean {
    return id === this.seq;
  }
}
