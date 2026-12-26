import { defineConfig } from "vitest/config"
import { fileURLToPath } from "url"

// Logic only, with scratch SQLite files where the database matters. The
// alias mirrors tsconfig's "@/*" so modules import exactly as they do in the app.
const root = fileURLToPath(new URL(".", import.meta.url))

export default defineConfig({
  resolve: { alias: [{ find: /^@\//, replacement: root }] },
  // next-auth imports "next/server" without an extension, which only Vite resolves.
  test: { include: ["lib/**/*.test.ts"], environment: "node", server: { deps: { inline: [/next-auth/, /@auth\/core/] } } },
})
