import { NextRequest, NextResponse } from "next/server";
import { localizeApiErrorPayload } from "@/lib/i18n/api-errors";

import { API_KEY_COOKIE } from "@/lib/auth/session";
import { DATAPLANE_URL } from "@/lib/hindsight-client";

/** GET /api/auth/users — list all users (admin/superadmin). */
export async function GET(request: NextRequest) {
  const apiKey = request.cookies.get(API_KEY_COOKIE)?.value;
  if (!apiKey) {
    return NextResponse.json(
      localizeApiErrorPayload(request, { error: "Unauthorized", errorKey: "api.errors.auth.unauthorized" }),
      { status: 401 }
    );
  }
  const res = await fetch(`${DATAPLANE_URL}/ext/auth/users`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  return NextResponse.json(await res.json(), { status: res.status });
}
