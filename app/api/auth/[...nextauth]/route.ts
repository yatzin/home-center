import type { NextRequest } from "next/server"
import { handlers } from "@/auth"
import { googleCallback } from "@/lib/google/auth"

export const { POST } = handlers

/** Google comes back here with a GET. Everything else is the main instance's. */
export async function GET(req: NextRequest) {
  return req.nextUrl.pathname === "/api/auth/callback/google" ? googleCallback(req) : handlers.GET(req)
}
