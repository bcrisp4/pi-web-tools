const endpoints = {
  web: "https://api.search.brave.com/res/v1/llm/context",
  image: "https://api.search.brave.com/res/v1/images/search",
  news: "https://api.search.brave.com/res/v1/news/search",
  place: "https://api.search.brave.com/res/v1/local/place_search",
} as const;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 2;
const MAX_RETRY_DELAY_MS = 10_000;

function retryDelayMs(response: Response, attempt: number): number {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);
    }

    const retryAt = Date.parse(retryAfter);
    if (Number.isFinite(retryAt)) {
      return Math.min(Math.max(0, retryAt - Date.now()), MAX_RETRY_DELAY_MS);
    }
  }

  return Math.min(1000 * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
}

async function waitForRetry(delayMs: number, label: string, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new Error(`${label} request aborted.`);
  }

  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error(`${label} request aborted.`));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function requireApiKey(): string {
  const apiKey = process.env.BRAVE_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "BRAVE_API_KEY is not set. Set it in the environment and reload pi.",
    );
  }
  return apiKey;
}

function errorDetail(data: unknown): string | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const obj = data as Record<string, unknown>;
  if (typeof obj.message === "string" && obj.message) return obj.message;
  if (typeof obj.detail === "string" && obj.detail) return obj.detail;
  if (Array.isArray(obj.detail) && obj.detail.length > 0) {
    const first = obj.detail[0];
    if (typeof first === "string") return first;
    if (typeof first === "object" && first !== null) {
      const item = first as Record<string, unknown>;
      if (typeof item.msg === "string") return item.msg;
      if (typeof item.message === "string") return item.message;
    }
  }
  if (typeof obj.error === "string" && obj.error) return obj.error;
  if (typeof obj.error === "object" && obj.error !== null) {
    const nested = obj.error as Record<string, unknown>;
    if (typeof nested.detail === "string" && nested.detail) return nested.detail;
    if (typeof nested.message === "string" && nested.message) return nested.message;
    if (typeof nested.code === "string" && nested.code) return nested.code;
  }
  if (typeof obj.type === "string" && obj.type) return obj.type;
  return undefined;
}

export async function braveSearch<T>(
  kind: keyof typeof endpoints,
  label: string,
  params: URLSearchParams,
  signal?: AbortSignal,
): Promise<T> {
  const apiKey = requireApiKey();
  const url = `${endpoints[kind]}?${params}`;
  let response: Response | undefined;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (signal?.aborted) throw new Error(`${label} request aborted.`);

    const timeoutSignal = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
    try {
      const requestSignal = signal
        ? AbortSignal.any([signal, timeoutSignal])
        : timeoutSignal;
      response = await fetch(url, {
        redirect: "error",
        headers: {
          Accept: "application/json",
          "X-Subscription-Token": apiKey,
        },
        signal: requestSignal,
      });
    } catch (error) {
      if (signal?.aborted) throw new Error(`${label} request aborted.`);
      if (timeoutSignal.aborted || (error instanceof DOMException && error.name === "TimeoutError")) {
        throw new Error(`${label} timed out after ${DEFAULT_TIMEOUT_MS / 1000}s.`);
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${label} request failed: ${message}`);
    }

    if (response.status !== 429 || attempt === MAX_ATTEMPTS) break;

    const delayMs = retryDelayMs(response, attempt);
    await response.body?.cancel();
    await waitForRetry(delayMs, label, signal);
  }

  if (!response) throw new Error(`${label} did not return a response.`);
  return parseJson<T>(response, label);
}

async function parseJson<T>(response: Response, label: string): Promise<T> {
  let data: T;
  try {
    data = (await response.json()) as T;
  } catch {
    throw new Error(`${label} returned non-JSON response (HTTP ${response.status}).`);
  }

  if (!response.ok) {
    const detail = errorDetail(data) ?? response.statusText;
    throw new Error(`${label} failed (HTTP ${response.status}): ${detail}`);
  }

  return data;
}
