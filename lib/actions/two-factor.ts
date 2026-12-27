"use server"

import { auth, authWithPendingSteps } from "@/auth"
import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { forgetComputers } from "@/lib/known-browser-server"
import * as enroll from "@/lib/two-factor/enroll-server"
import { saveSignInPolicy } from "@/lib/two-factor/policy-server"

// Everything here acts on the signed-in person's own account; ids never come from the browser.

async function userId() {
  const session = await auth()
  if (!session) redirect("/login")
  return session.user.id
}

/** Also lets in someone who is signed in but still has to set two-factor up. */
async function settingUpUserId() {
  const session = await authWithPendingSteps()
  if (!session || session.user.mustResetPassword) redirect("/login")
  return session.user.id
}

// The setup actions don't refresh the page: that would take the recovery codes off the screen.
export async function startAppSetup(password: string) {
  return enroll.startApp(await settingUpUserId(), password)
}

export async function confirmAppSetup(code: string) {
  return enroll.confirmApp(await settingUpUserId(), code)
}

export async function startEmailSetup(password: string) {
  return enroll.startEmail(await settingUpUserId(), password)
}

export async function confirmEmailSetup(code: string) {
  return enroll.confirmEmail(await settingUpUserId(), code)
}

export async function turnOffApp(password: string) {
  return enroll.disableApp(await userId(), password)
}

export async function turnOffEmail(password: string) {
  return enroll.disableEmail(await userId(), password)
}

export async function makeRecoveryCodes(password: string) {
  return enroll.replaceRecoveryCodes(await userId(), password)
}

export async function confirmNewEmail(code: string) {
  const result = await enroll.confirmEmailChange(await userId(), code)
  revalidatePath("/settings")
  return result
}

/** One remembered computer, or all of them. */
export async function forgetRememberedComputer(id?: string) {
  await forgetComputers(await userId(), typeof id === "string" ? id : undefined)
  revalidatePath("/settings")
  return { success: true }
}

export async function updateSignInPolicy(input: { requireTwoFactor: string; rememberDays: number | string }) {
  const session = await auth()
  if (!session) redirect("/login")
  if (session.user.role !== "ADMIN") redirect("/")
  const result = await saveSignInPolicy(session.user.id, input)
  revalidatePath("/settings")
  return result
}
