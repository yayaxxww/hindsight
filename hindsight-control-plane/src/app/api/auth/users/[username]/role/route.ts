import { NextRequest, NextResponse } from "next/server";
import { localizeApiErrorPayload } from "@/lib/i18n/api-errors";

import { API_KEY_COOKIE } from "@/lib/auth/session";
import { DATAPLANE_URL } from "@/lib/hindsight-client";

/** PATCH /api/auth/users/[username]/role — change role (superadmin only). */
export async function PATCH(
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
  let body: { role?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  const res = await fetch(`${DATAPLANE_URL}/ext/auth/users/${encodeURIComponent(username)}`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ role: body.role }),
  });
  return NextResponse.json(await res.json(), { status: res.status });
}
