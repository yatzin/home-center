-- AlterTable
ALTER TABLE "SignInSettings" ADD COLUMN "googleEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "SignInSettings" ADD COLUMN "googleClientId" TEXT;
ALTER TABLE "SignInSettings" ADD COLUMN "googleSecretEnc" TEXT;
ALTER TABLE "SignInSettings" ADD COLUMN "googleTested" TEXT;

-- CreateTable
CREATE TABLE "GoogleConnection" (
    "userId" TEXT NOT NULL PRIMARY KEY,
    "googleId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "connectedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GoogleConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "GoogleConnection_googleId_key" ON "GoogleConnection"("googleId");
