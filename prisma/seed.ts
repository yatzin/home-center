import { PrismaClient } from "../app/generated/prisma/client"
import { PrismaLibSql } from "@prisma/adapter-libsql"
import bcrypt from "bcryptjs"
import { adminSeed } from "../lib/install/admin-seed"

const url = process.env.DATABASE_URL ?? "file:./prisma/dev.db"
const adapter = new PrismaLibSql({ url })
const prisma = new PrismaClient({ adapter })

async function main() {
  const existing = await prisma.user.findFirst({ where: { role: "ADMIN" } })
  if (existing) {
    console.log("Admin user already exists — skipping seed.")
    return
  }

  const { name, email, password, mustResetPassword: mustReset } = adminSeed(process.env)

  const passwordHash = await bcrypt.hash(password, 12)
  const admin = await prisma.user.create({
    data: { name, email, passwordHash, role: "ADMIN", mustResetPassword: mustReset },
  })

  console.log(`Created admin: ${admin.email}`)
  if (mustReset) {
    // The default is documented in the README; it is not echoed to the log.
    console.log("The default password from the README was used — you will be prompted to change it on first login.")
    console.log("Tip: set ADMIN_NAME, ADMIN_EMAIL, ADMIN_PASSWORD env vars before seeding to skip this.")
  } else {
    console.log("Admin created with the password you provided.")
  }
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect())
