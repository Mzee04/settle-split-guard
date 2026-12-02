/**
 * In-memory request limits and a daily credit budget for /api/review.
 * Per process: on a single Render instance that is the whole service. Behind several instances
 * each one has its own counters, so the effective limit multiplies; use a shared store then.
 */
export type LimitConfig = {
  livePerMinute: number;
  livePerHour: number;
  demoPerMinute: number;
  maxConcurrentLive: number;
  dailyLiveReviews: number;
  dailyTokenBudget: number;
};

export function limitConfigFromEnv(env: Record<string, string | undefined> = process.env): LimitConfig {
  const num = (key: string, fallback: number) => {
    const value = Number(env[key]);
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
  };
  return {
    livePerMinute: num("REVIEW_LIVE_PER_MINUTE", 3),
    livePerHour: num("REVIEW_LIVE_PER_HOUR", 20),
    demoPerMinute: num("REVIEW_DEMO_PER_MINUTE", 30),
    maxConcurrentLive: num("REVIEW_MAX_CONCURRENT_LIVE", 2),
    dailyLiveReviews: num("SERV_DAILY_LIVE_REVIEWS", 150),
    dailyTokenBudget: num("SERV_DAILY_TOKEN_BUDGET", 4_000_000),
  };
}

export type LimitDecision = { ok: true; release: () => void } | { ok: false; status: 429 | 503; error: string; retryAfterSeconds: number };

export class ReviewLimiter {
  private hits = new Map<string, number[]>();
  private concurrent = 0;
  private day = "";
  private liveToday = 0;
  private tokensToday = 0;

  constructor(
    private readonly config: LimitConfig,
    private readonly now: () => number = Date.now,
  ) {}

  /** Call before doing any work. On ok, call release() when the request finishes. */
  admit(client: string, live: boolean): LimitDecision {
    const t = this.now();
    this.rollDay(t);
    if (live) {
      if (this.liveToday >= this.config.dailyLiveReviews || this.tokensToday >= this.config.dailyTokenBudget) {
        return { ok: false, status: 503, error: "Today's live SERV budget for this deployment is used up. Review in demo mode, or try again tomorrow (UTC).", retryAfterSeconds: secondsToUtcMidnight(t) };
      }
      const minute = this.count(`live-m:${client}`, t, 60_000);
      const hour = this.count(`live-h:${client}`, t, 3_600_000);
      if (minute >= this.config.livePerMinute || hour >= this.config.livePerHour) {
        return { ok: false, status: 429, error: "Too many live reviews from this connection. Wait a minute, or review in demo mode.", retryAfterSeconds: minute >= this.config.livePerMinute ? 60 : 600 };
      }
      if (this.concurrent >= this.config.maxConcurrentLive) {
        return { ok: false, status: 429, error: "Other live reviews are running. Try again in a moment.", retryAfterSeconds: 15 };
      }
      this.push(`live-m:${client}`, t);
      this.push(`live-h:${client}`, t);
      this.concurrent += 1;
      this.liveToday += 1;
      let released = false;
      return {
        ok: true,
        release: () => {
          if (released) return;
          released = true;
          this.concurrent = Math.max(0, this.concurrent - 1);
        },
      };
    }
    if (this.count(`demo:${client}`, t, 60_000) >= this.config.demoPerMinute) {
      return { ok: false, status: 429, error: "Too many reviews from this connection. Wait a minute.", retryAfterSeconds: 60 };
    }
    this.push(`demo:${client}`, t);
    return { ok: true, release: () => {} };
  }

  /** Record spend from every attempt, successful or not. */
  recordTokens(tokens: number | null | undefined): void {
    this.rollDay(this.now());
    if (typeof tokens === "number" && Number.isFinite(tokens) && tokens > 0) this.tokensToday += tokens;
  }

  snapshot() {
    return { day: this.day, liveToday: this.liveToday, tokensToday: this.tokensToday, concurrent: this.concurrent };
  }

  private rollDay(t: number) {
    const day = new Date(t).toISOString().slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.liveToday = 0;
      this.tokensToday = 0;
    }
  }

  private count(key: string, t: number, windowMs: number): number {
    const list = (this.hits.get(key) ?? []).filter((at) => t - at < windowMs);
    if (list.length) this.hits.set(key, list);
    else this.hits.delete(key);
    if (this.hits.size > 10_000) this.hits.clear();
    return list.length;
  }

  private push(key: string, t: number) {
    const list = this.hits.get(key) ?? [];
    list.push(t);
    this.hits.set(key, list);
  }
}

function secondsToUtcMidnight(t: number): number {
  const d = new Date(t);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - t) / 1000));
}

/** First hop of x-forwarded-for (Render sets it), else x-real-ip, else one shared bucket. */
export function clientKey(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (forwarded || headers.get("x-real-ip")?.trim() || "unknown").slice(0, 64);
}

/** Largest request body the review accepts. A full 40-person, 80-expense group fits well inside it. */
export const MAX_REVIEW_BODY_BYTES = 256 * 1024;
