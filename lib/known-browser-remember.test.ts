import path from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createMigratedDb, tempDir } from "@/lib/backup/test-support"
import { hashBrowserToken } from "./known-browser"

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 })

const saved = process.env.DATABASE_URL
let b: typeof import("./known-browser-server")
let prisma: typeof import("@/lib/prisma")["prisma"]
const DAY = 86_400_000
const ago = (days: number) => new Date(Date.now() - days * DAY)

beforeAll(async () => {
  const db = path.join(await tempDir("hc-remember-"), "test.db")
  await createMigratedDb(db)
  process.env.DATABASE_URL = "file:" + db.replace(/\\/g, "/")
  ;[b, { prisma }] = await Promise.all([import("./known-browser-server"), import("@/lib/prisma")])
})
afterAll(async () => {
  await prisma.$disconnect()
  if (saved === undefined) delete process.env.DATABASE_URL
  else process.env.DATABASE_URL = saved
})
beforeEach(async () => {
  await prisma.user.deleteMany()
  await prisma.signInSettings.deleteMany()
  for (const id of ["u1", "u2"]) await prisma.user.create({ data: { id, name: id, email: `${id}@x.com`, passwordHash: "h" } })
})
const row = (token: string, userId = "u1") => prisma.userBrowser.findUnique({ where: { tokenHash_userId: { tokenHash: hashBrowserToken(token), userId } } })
const age = (userId: string, days: number) => prisma.userBrowser.updateMany({ where: { userId }, data: { lastUsedAt: ago(days) } })

describe("remembered computers", () => {
  it("are off unless asked for, and only for that person", async () => {
    const t1 = await b.markBrowserKnown("u1", null, null)
    expect(await b.isRememberedHere("u1", t1)).toBe(false)
    const t2 = await b.markBrowserKnown("u1", t1, null, true)
    const t3 = await b.markBrowserKnown("u2", t2, null)
    expect(await b.isRememberedHere("u1", t3)).toBe(true)
    expect(await b.isRememberedHere("u2", t3)).toBe(false)
    expect(await b.isRememberedHere("u1", t2)).toBe(false)
    expect(await b.isRememberedHere("u1", null)).toBe(false)
  })

  it("stay remembered through later sign-ins, until a code is given without the tick", async () => {
    let t = await b.markBrowserKnown("u1", null, null, true)
    t = await b.markBrowserKnown("u1", t, null)
    expect(await b.isRememberedHere("u1", t)).toBe(true)
    t = await b.markBrowserKnown("u1", t, null, false)
    expect(await b.isRememberedHere("u1", t)).toBe(false)
  })

  it("run out after 90 days by default, and using one later doesn't bring it back", async () => {
    const t = await b.markBrowserKnown("u1", null, null, true)
    await age("u1", 89)
    expect(await b.isRememberedHere("u1", t)).toBe(true)
    await age("u1", 91)
    expect(await b.isRememberedHere("u1", t)).toBe(false)
    await b.touchBrowser("u1", t)
    expect(await b.isRememberedHere("u1", t)).toBe(false)
    const again = await b.markBrowserKnown("u1", t, null)
    expect(await b.isRememberedHere("u1", again)).toBe(false)
  })

  it("follow the household's setting, including forever", async () => {
    const t = await b.markBrowserKnown("u1", null, null, true)
    await age("u1", 40)
    await prisma.signInSettings.create({ data: { rememberDays: 30 } })
    expect(await b.isRememberedHere("u1", t)).toBe(false)
    await prisma.signInSettings.update({ where: { id: "singleton" }, data: { rememberDays: 0 } })
    await age("u1", 399)
    expect(await b.isRememberedHere("u1", t)).toBe(true)
  })

  it("count visits as use, at most once an hour", async () => {
    const t = await b.markBrowserKnown("u1", null, null, true)
    await age("u1", 10)
    await b.touchBrowser("u1", t)
    const used = (await row(t))!.lastUsedAt.getTime()
    expect(Date.now() - used).toBeLessThan(60_000)
    await b.touchBrowser("u1", t)
    expect((await row(t))!.lastUsedAt.getTime()).toBe(used)
  })

  it("stay remembered with daily use, even for a short period", async () => {
    await prisma.signInSettings.create({ data: { rememberDays: 1 } })
    const t = await b.markBrowserKnown("u1", null, null, true)
    for (let i = 0; i < 3; i++) {
      // 23 hours pass since whatever was last recorded.
      const { id, lastUsedAt } = (await row(t))!
      await prisma.userBrowser.update({ where: { id }, data: { lastUsedAt: new Date(lastUsedAt.getTime() - 23 * 3_600_000) } })
      await b.touchBrowser("u1", t)
    }
    expect(await b.isRememberedHere("u1", t)).toBe(true)
  })

  it("can be forgotten one at a time or all together, never someone else's", async () => {
    const mine = await b.markBrowserKnown("u1", null, "Chrome/1 Windows", true)
    const other = await b.markBrowserKnown("u1", null, null, true)
    const theirs = await b.markBrowserKnown("u2", null, null, true)
    const list = await b.listRemembered("u1", mine)
    expect(list).toHaveLength(2)
    expect(list.find((c) => c.current)).toMatchObject({ label: "Chrome on Windows" })
    await b.forgetComputers("u1", (await row(theirs, "u2"))!.id)
    expect(await b.isRememberedHere("u2", theirs)).toBe(true)
    await b.forgetComputers("u1", (await row(mine))!.id)
    expect(await b.isRememberedHere("u1", mine)).toBe(false)
    expect(await b.isRememberedHere("u1", other)).toBe(true)
    await b.forgetComputers("u1")
    expect(await b.listRemembered("u1", null)).toEqual([])
    expect(await row(other)).not.toBeNull()
  })
})
