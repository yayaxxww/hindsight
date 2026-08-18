import { NextRequest, NextResponse } from "next/server";
import { localizeApiErrorPayload } from "@/lib/i18n/api-errors";

import { API_KEY_COOKIE } from "@/lib/auth/session";
import { DATAPLANE_URL } from "@/lib/hindsight-client";

/** POST /api/auth/register — admin creates a user (proxies to /ext/auth/register). */
export async function POST(request: NextRequest) {
  const apiKey = request.cookies.get(API_KEY_COOKIE)?.value;
  if (!apiKey) {
    return NextResponse.json(
      localizeApiErrorPayload(request, { error: "Unauthorized", errorKey: "api.errors.auth.unauthorized" }),
      { status: 401 }
    );
  }
  let body: { username?: string; password?: string; role?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  const res = await fetch(`${DATAPLANE_URL}/ext/auth/register`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      username: body.username,
      password: body.password,
      role: body.role || "member",
    }),
  });
  return NextResponse.json(await res.json(), { status: res.status });
}
