import { NextRequest, NextResponse } from "next/server";
import { localizeApiErrorPayload } from "@/lib/i18n/api-errors";

import {
  ACCESS_KEY_COOKIE,
  API_KEY_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  createSessionToken,
  sessionCookieOptions,
} from "@/lib/auth/session";
import { DATAPLANE_URL } from "@/lib/hindsight-client";

export async function POST(request: NextRequest) {
  let body: { username?: string; password?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      localizeApiErrorPayload(request, {
        error: "Invalid request body",
        errorKey: "api.errors.auth.invalidRequestBody",
      }),
      { status: 400 }
    );
  }

  const { username, password } = body;
  if (!username || !password) {
    return NextResponse.json(
      localizeApiErrorPayload(request, {
        error: "Username and password are required",
        errorKey: "api.errors.auth.invalidRequestBody",
      }),
      { status: 400 }
    );
  }

  // Authenticate against the dataplane's /ext/auth/login endpoint. On success
  // it returns the user's API key + schema name; the API key is what scopes
  // all subsequent dataplane calls to this user's schema.
  let auth: { api_key?: string; schema_name?: string };
  try {
    const res = await fetch(`${DATAPLANE_URL}/ext/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) {
      return NextResponse.json(
        localizeApiErrorPayload(request, {
          error: "Invalid username or password",
          errorKey: "api.errors.auth.invalidAccessKey",
        }),
        { status: 401 }
      );
    }
    auth = await res.json();
  } catch {
    return NextResponse.json(
      localizeApiErrorPayload(request, {
        error: "Authentication service unavailable",
        errorKey: "api.errors.auth.connectFailed",
      }),
      { status: 503 }
    );
  }

  const apiKey = auth.api_key;
  if (!apiKey) {
    return NextResponse.json(
      localizeApiErrorPayload(request, {
        error: "Authentication service returned no API key",
        errorKey: "api.errors.auth.accessKeyNotConfigured",
      }),
      { status: 503 }
    );
  }

  const response = NextResponse.json({ success: true });

  const cookieOpts = {
    ...sessionCookieOptions(request),
    maxAge: SESSION_MAX_AGE_SECONDS,
  };

  // Per-user API key (httpOnly — never exposed to browser JS, read by the
  // control-plane server to scope dataplane calls).
  response.cookies.set({
    name: API_KEY_COOKIE,
    value: apiKey,
    ...cookieOpts,
  });

  // Signed session token, keyed off the user's API key so it can't be forged
  // and rotating the key invalidates the session.
  response.cookies.set({
    name: ACCESS_KEY_COOKIE,
    value: await createSessionToken(apiKey),
    ...cookieOpts,
  });

  return response;
}
