import { setTimeout as delay } from "node:timers/promises";

export class HttpError extends Error {
  constructor(status, url, retryAfter = 0) {
    super(`HTTP ${status} for ${url}`);
    this.name = "HttpError";
    this.status = status;
    this.url = url;
    this.retryAfter = retryAfter;
  }
}

export class BlockedError extends Error {
  constructor(message) {
    super(message);
    this.name = "BlockedError";
  }
}

export const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/120.0 Safari/537.36";

/**
 * Serial, politely throttled fetcher.
 *
 * Rules:
 *  - one request in flight at a time (never wrap this in Promise.all)
 *  - fixed gap + random jitter between request starts
 *  - exponential backoff on errors, honour Retry-After on 429
 *  - after N consecutive failed URLs, raise BlockedError and let the run stop
 */
export class PoliteFetcher {
  constructor(opts = {}) {
    this.minIntervalMs = opts.minIntervalMs ?? 4000;
    this.jitterMs = opts.jitterMs ?? 2000;
    this.timeoutMs = opts.timeoutMs ?? 30000;
    this.maxRetries = opts.maxRetries ?? 4;
    this.maxConsecutiveFailures = opts.maxConsecutiveFailures ?? 3;
    this.userAgent = opts.userAgent ?? DEFAULT_UA;
    this.referer = opts.referer ?? "https://www.gdgame.org/";

    this.nextAt = 0;
    this.consecutiveFailures = 0;
    this.requests = 0;
    this.failures = 0;
  }

  async #throttle() {
    const now = performance.now();
    if (now < this.nextAt) await delay(this.nextAt - now);
    this.nextAt = performance.now() + this.minIntervalMs + Math.random() * this.jitterMs;
  }

  async #request(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": this.userAgent,
          Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
          "Accept-Language": "zh-CN,zh;q=0.9",
          Referer: this.referer,
        },
        redirect: "follow",
        signal: controller.signal,
      });
      if (!res.ok) {
        const parsed = Number(res.headers.get("retry-after") || 0);
        throw new HttpError(res.status, url, Number.isFinite(parsed) ? parsed : 0);
      }
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  }

  async get(url) {
    let lastErr;
    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      await this.#throttle();
      this.requests++;
      try {
        const text = await this.#request(url);
        this.consecutiveFailures = 0;
        return text;
      } catch (err) {
        this.failures++;
        lastErr = err;
        if (err instanceof HttpError) {
          if (err.status === 429) {
            await delay(Math.max(err.retryAfter * 1000, 60000));
          } else if (err.status === 403 || err.status === 503) {
            await delay(300000);
          } else {
            await delay(Math.min(30000 * 2 ** (attempt - 1), 600000));
          }
        } else {
          await delay(Math.min(30000 * 2 ** (attempt - 1), 600000));
        }
      }
    }

    this.consecutiveFailures++;
    if (this.consecutiveFailures >= this.maxConsecutiveFailures) {
      throw new BlockedError(
        `${this.consecutiveFailures} consecutive URLs failed; stopping to avoid a ban. ` +
          `Last error: ${lastErr?.message ?? lastErr}`,
      );
    }
    throw new Error(`fetch failed after ${this.maxRetries} tries: ${url}: ${lastErr?.message ?? lastErr}`);
  }

  async getJson(url) {
    return JSON.parse(await this.get(url));
  }
}

/** Cheap heuristic for rate-limit / challenge pages. */
export function looksBlocked(text) {
  return /访问过于频繁|访问频繁|请输入验证码|安全验证|人机验证|cf-chl|Just a moment|Attention Required/i.test(
    text || "",
  );
}
