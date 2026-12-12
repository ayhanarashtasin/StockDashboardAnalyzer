// Small fetch wrapper: browser-like User-Agent, timeout, retry on 429/5xx.
// Both upstreams (TradingView scanner, Yahoo chart) are unofficial/undocumented,
// so failures are expected now and then and are surfaced as UpstreamError.

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

export class UpstreamError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'UpstreamError';
    this.status = status;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fetchJson(url, { method = 'GET', headers = {}, body, retries = 2, timeoutMs = 15000 } = {}) {
  const host = new URL(url).hostname;
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method,
        body,
        headers: { 'user-agent': UA, accept: 'application/json', ...headers },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return await res.json();
      lastError = new UpstreamError(`${host} responded ${res.status}`, res.status);
      if (res.status !== 429 && res.status < 500) break; // permanent failure, do not retry
    } catch (err) {
      lastError =
        err.name === 'TimeoutError' || err.name === 'AbortError'
          ? new UpstreamError(`${host} timed out`, 504)
          : new UpstreamError(`${host} unreachable (${err.cause?.code ?? err.message})`, 502);
    }
    if (attempt < retries) await sleep(400 * 2 ** attempt);
  }
  throw lastError;
}
