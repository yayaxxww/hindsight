import { NextRequest, NextResponse } from "next/server";
import { localizeApiErrorPayload } from "@/lib/i18n/api-errors";

import { API_KEY_COOKIE } from "@/lib/auth/session";
import { DATAPLANE_URL } from "@/lib/hindsight-client";

/** POST /api/auth/users/[username]/key — rotate API key (self or lower role). */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ username: string }> }
) {
  const { username } = await params;
  const apiKey = request.cookies.get(API_KEY_COOKIE)?.value;
  if (!apiKey) {
    return NextResponse.json(
      localizeApiErrorPayload(request, { error: "Unauthorized", errorKey: "api.errors.auth.unauthorized" }),
      { status: 401 }
    );
  }
  const res = await fetch(
    `${DATAPLANE_URL}/ext/auth/users/${encodeURIComponent(username)}/key`,
    { method: "POST", headers: { Authorization: `Bearer ${apiKey}` } }
  );
  return NextResponse.json(await res.json(), { status: res.status });
}
