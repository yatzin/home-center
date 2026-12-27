"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { auth } from "@/auth"
import { startGoogle } from "@/lib/google/auth"
import { disconnectGoogle } from "@/lib/google/connect-server"
import { loginPath, settingsMessage } from "@/lib/google/results"
import { saveGoogleClient, setGoogleEnabled } from "@/lib/google/settings-server"
import { passwordError } from "@/lib/two-factor/enroll-server"

async function userId() {
  const session = await auth()
  if (!session) redirect("/login")
  return session.user.id
}

async function adminId() {
  const session = await auth()
  if (!session || session.user.role !== "ADMIN") redirect("/")
  return session.user.id
}

/** The address to send the browser to, or why not. */
async function trip(want: Parameters<typeof startGoogle>[0]): Promise<{ url: string } | { error: string }> {
  const r = await startGoogle(want)
  return "url" in r ? r : { error: settingsMessage(r.problem)!.text }
}

/** From the sign-in page, for someone who isn't signed in yet. */
export async function signInWithGoogle() {
  const r = await startGoogle({ purpose: "sign-in" })
  redirect("url" in r ? r.url : loginPath(r.problem))
}

export async function saveGoogleSettings(input: { clientId: string; clientSecret: string }) {
  await adminId()
  const result = await saveGoogleClient({ clientId: input?.clientId, clientSecret: input?.clientSecret })
  revalidatePath("/settings")
  return result
}

export async function testGoogle() {
  return trip({ purpose: "test", userId: await adminId() })
}

export async function switchGoogle(on: boolean) {
  await adminId()
  const result = await setGoogleEnabled(on === true)
  revalidatePath("/settings")
  return result
}

/** The password first: a browser left open must not be enough to add another way in. */
export async function connectMyGoogle(password: string) {
  const id = await userId()
  return (await passwordError(id, password)) ?? trip({ purpose: "connect", userId: id })
}

/** Signs them out everywhere, this browser included. */
export async function disconnectMyGoogle(password: string): Promise<{ success: true } | { error: string }> {
  const id = await userId()
  const denied = await passwordError(id, password)
  if (denied) return denied
  await disconnectGoogle(id)
  return { success: true }
}

export async function disconnectUserGoogle(id: string): Promise<{ success: true } | { error: string }> {
  if (id === (await adminId())) return { error: "Use Settings → Sign-in for your own account." }
  await disconnectGoogle(String(id))
  revalidatePath("/settings")
  return { success: true }
}
