/**
 * Shared Hindsight API client for the control plane.
 *
 * Multi-user mode: the API key is read from the current request's cookies
 * (set at login) so every dataplane call is scoped to the logged-in user's
 * schema. Falls back to the legacy single-key env var when no per-user key is
 * present, preserving existing deployments.
 */

import { cookies } from "next/headers";
import {
  HindsightClient,
  HindsightError,
  createClient,
  createConfig,
  sdk,
  type Client,
} from "@vectorize-io/hindsight-client";

import { API_KEY_COOKIE } from "@/lib/auth/session";

export const DATAPLANE_URL = process.env.HINDSIGHT_CP_DATAPLANE_API_URL || "http://localhost:8888";
const LEGACY_DATAPLANE_API_KEY = process.env.HINDSIGHT_CP_DATAPLANE_API_KEY || "";

/** Resolve the API key for the current request (per-user cookie → legacy env). */
async function getCurrentApiKey(): Promise<string> {
  try {
    const store = await cookies();
    const perUser = store.get(API_KEY_COOKIE)?.value;
    if (perUser) return perUser;
  } catch {
    // cookies() outside a request context (e.g. module eval) — fall through.
  }
  return LEGACY_DATAPLANE_API_KEY;
}

/**
 * Auth headers for direct fetch calls to the dataplane API.
 * Now per-request: the key comes from the logged-in user's cookie.
 */
export async function await getDataplaneHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...extra };
  const apiKey = await getCurrentApiKey();
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }
  return headers;
}

/**
 * Build a dataplane URL for a bank-scoped endpoint with the bank id properly encoded.
 */
export function dataplaneBankUrl(bankId: string, suffix = ""): string {
  return `${DATAPLANE_URL}/v1/default/banks/${encodeURIComponent(bankId)}${suffix}`;
}

// Cache one client per API key (clients are stateless config wrappers).
const _clientCache = new Map<string, Client>();

/**
 * Low-level client for the current request's user. Cached per API key.
 */
export async function getLowLevelClient(): Promise<Client> {
  const apiKey = await getCurrentApiKey();
  let client = _clientCache.get(apiKey);
  if (!client) {
    client = createClient(
      createConfig({
        baseUrl: DATAPLANE_URL,
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
      })
    );
    _clientCache.set(apiKey, client);
  }
  return client;
}

/**
 * High-level client with convenience methods (per-request).
 */
export async function getHindsightClient(): Promise<HindsightClient> {
  const apiKey = await getCurrentApiKey();
  return new HindsightClient({
    baseUrl: DATAPLANE_URL,
    apiKey: apiKey || undefined,
  });
}

/**
 * Export SDK functions for direct API access
 */
export { sdk };

/**
 * Export HindsightError for error handling
 */
export { HindsightError };
