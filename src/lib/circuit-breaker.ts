/**
 * Circuit Breaker and 3-second Timeout fetch wrapper for Supabase and provider network calls.
 *
 * Rules:
 * - 3-second timeout on Supabase and provider calls.
 * - Simple circuit breaker: after a network/DNS failure or timeout, skip that host for 60 seconds
 *   and use cached and in-memory fallbacks.
 * - Log circuit tripping once per cooldown, not on every request.
 */

interface CircuitState {
  trippedUntil: number; // timestamp in ms
  hasLogged: boolean;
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
 * Checks whether the host is currently in a 60-second cooldown due to network failure.
 * Logs once when the breaker is active.
 */
export function isHostCircuitOpen(host: string): boolean {
  if (!host) return false;
  const state = circuitMap.get(host);
  if (!state) return false;

  const now = Date.now();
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

/**
 * Trips the circuit breaker for 60 seconds following a network failure or timeout.
 * Logs once.
 */
export function recordHostFailure(host: string, error?: unknown): void {
  if (!host) return;
  const now = Date.now();
  const existing = circuitMap.get(host);

  if (existing && now < existing.trippedUntil) {
    // Already tripped, extend timeout quietly without spamming logs
    existing.trippedUntil = now + 60_000;
    return;
  }

  const errStr = error instanceof Error ? error.message : String(error);
  console.warn(
    `[CircuitBreaker] Network failure connecting to "${host}" (${errStr}). Tripping circuit breaker for 60s.`
  );

  circuitMap.set(host, {
    trippedUntil: now + 60_000,
    hasLogged: true,
  });
}

/**
 * Resets the circuit breaker upon successful network call.
 */
export function recordHostSuccess(host: string): void {
  if (!host) return;
  circuitMap.delete(host);
}

/**
 * Standard fetch with 3-second timeout and 60-second host circuit breaker.
 */
export async function fetchWithCircuitBreaker(
  input: string | URL | Request,
  init?: RequestInit & { timeoutMs?: number }
): Promise<Response> {
  const host = getHostFromUrl(input);

  if (host && isHostCircuitOpen(host)) {
    throw new Error(`[CircuitBreaker] Circuit is currently open for host "${host}". Skipping call.`);
  }

  const timeoutMs = init?.timeoutMs ?? 3000;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Network timeout after ${timeoutMs}ms connecting to ${host || "remote"}`));
  }, timeoutMs);

  const signal: AbortSignal = controller.signal;
  if (init?.signal) {
    const callerSignal = init.signal;
    if (callerSignal.aborted) {
      clearTimeout(timer);
      throw callerSignal.reason || new Error("Aborted");
    }
    callerSignal.addEventListener("abort", () => {
      controller.abort(callerSignal.reason);
    });
  }

  try {
    const res = await fetch(input, {
      ...init,
      signal,
    });
    if (host) {
      recordHostSuccess(host);
    }
    return res;
  } catch (err: unknown) {
    if (host) {
      recordHostFailure(host, err);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
