/**
 * Circuit Breaker and Timeout fetch wrapper for Supabase and provider network calls.
 *
 * Rules:
 * - Caller-configured timeouts (3s for Supabase, 10s for NGN Market, 8s for iTick/Finnhub/Twelve Data).
 * - Circuit breaker: trip a host for 60 seconds only after 2 network/timeout failures within 30 seconds,
 *   then skip that host during cooldown and rely on cached/fallback data.
 * - Log circuit tripping once per cooldown, never exposing API keys or query secrets.
 */

const FAILURE_THRESHOLD = 2;
const FAILURE_WINDOW_MS = 30_000; // 30 seconds
const COOLDOWN_MS = 60_000; // 60 seconds

interface CircuitState {
  trippedUntil: number; // timestamp in ms (0 when not tripped)
  hasLogged: boolean;
  failureTimestamps: number[];
}

// Global state to survive Next.js module reloads in dev/edge
interface GlobalCircuitBreakerState {
  circuitMap: Map<string, CircuitState>;
}

const g = globalThis as unknown as { __stocklensCircuitBreakerState?: GlobalCircuitBreakerState };
if (!g.__stocklensCircuitBreakerState) {
  g.__stocklensCircuitBreakerState = {
    circuitMap: new Map(),
  };
}

const circuitMap = g.__stocklensCircuitBreakerState.circuitMap;

function sanitizeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "unknown_error");
  return raw
    .replace(/\s+/g, " ")
    .replace(/\?[^\s"']+/g, "")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b(token|apikey|api_key|key|authorization)\s*[:=]\s*\S+/gi, "$1=[redacted]")
    .trim()
    .slice(0, 140);
}

export function getHostFromUrl(input: string | URL | Request): string {
  try {
    if (typeof input === "string") {
      if (input.startsWith("http://") || input.startsWith("https://")) {
        return new URL(input).hostname.toLowerCase();
      }
      return "";
    }
    if (input instanceof URL) {
      return input.hostname.toLowerCase();
    }
    if (typeof input === "object" && "url" in input) {
      return new URL(input.url).hostname.toLowerCase();
    }
  } catch {
    // Ignore URL parse errors
  }
  return "";
}

/**
 * Checks whether the host is currently in a 60-second cooldown due to repeated failures.
 * Logs once when the breaker is active.
 */
export function isHostCircuitOpen(host: string): boolean {
  if (!host) return false;
  const state = circuitMap.get(host);
  if (!state) return false;

  const now = Date.now();
  if (state.trippedUntil > 0) {
    if (now < state.trippedUntil) {
      if (!state.hasLogged) {
        const remainingSec = Math.max(1, Math.round((state.trippedUntil - now) / 1000));
        console.warn(
          `[CircuitBreaker] Host "${host}" is temporarily unreachable. Skipping calls for ${remainingSec}s and using cached/fallback data.`
        );
        state.hasLogged = true;
      }
      return true;
    }

    // Cooldown period elapsed
    circuitMap.delete(host);
    return false;
  }

  // Not currently tripped; prune expired failure timestamps outside the 30s window
  const recent = (state.failureTimestamps ?? []).filter((ts) => now - ts <= FAILURE_WINDOW_MS);
  if (recent.length === 0) {
    circuitMap.delete(host);
  } else {
    state.failureTimestamps = recent;
  }
  return false;
}

/**
 * Records a network failure or timeout for a host.
 * Trips the circuit breaker for 60 seconds only after 2 failures within 30 seconds.
 */
export function recordHostFailure(host: string, error?: unknown): void {
  if (!host) return;
  const now = Date.now();
  const existing = circuitMap.get(host);

  if (existing && existing.trippedUntil > 0 && now < existing.trippedUntil) {
    // Already tripped, extend cooldown quietly without spamming logs
    existing.trippedUntil = now + COOLDOWN_MS;
    return;
  }

  const recentFailures = (existing?.failureTimestamps ?? []).filter(
    (ts) => now - ts <= FAILURE_WINDOW_MS
  );
  recentFailures.push(now);

  if (recentFailures.length >= FAILURE_THRESHOLD) {
    const errStr = sanitizeErrorMessage(error);
    console.warn(
      `[CircuitBreaker] ${recentFailures.length} failures within 30s connecting to "${host}" (${errStr}). Tripping circuit breaker for 60s.`
    );

    circuitMap.set(host, {
      trippedUntil: now + COOLDOWN_MS,
      hasLogged: true,
      failureTimestamps: [],
    });
    return;
  }

  circuitMap.set(host, {
    trippedUntil: 0,
    hasLogged: false,
    failureTimestamps: recentFailures,
  });
}

/**
 * Resets the circuit breaker and failure window upon successful network call.
 */
export function recordHostSuccess(host: string): void {
  if (!host) return;
  circuitMap.delete(host);
}

/**
 * Standard fetch with configurable timeout and 2-failures-in-30s host circuit breaker.
 */
export async function fetchWithCircuitBreaker(
  input: string | URL | Request,
  init?: RequestInit & { timeoutMs?: number }
): Promise<Response> {
  const host = getHostFromUrl(input);

  if (host && isHostCircuitOpen(host)) {
    throw new Error(`[CircuitBreaker] Circuit is currently open for host "${host}". Skipping call.`);
  }

  const { timeoutMs = 8000, signal: callerSignal, ...fetchInit } = init ?? {};
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Network timeout after ${timeoutMs}ms connecting to ${host || "remote"}`));
  }, timeoutMs);

  const signal: AbortSignal = controller.signal;
  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason);
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      clearTimeout(timer);
      throw callerSignal.reason || new Error("Aborted");
    }
    callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }

  try {
    const res = await fetch(input, {
      ...fetchInit,
      signal,
    });
    if (host) {
      recordHostSuccess(host);
    }
    return res;
  } catch (err: unknown) {
    if (host && !callerSignal?.aborted) {
      recordHostFailure(host, err);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (callerSignal) {
      callerSignal.removeEventListener("abort", onCallerAbort);
    }
  }
}
