// Response headers that tell browsers how to treat HomeCenter: never inside
// another site's frame, HTTPS only, no guessing file types, and scripts only
// from this site. Applied from next.config.ts.
//
// Scripts and styles allow 'unsafe-inline' because Next.js inlines its own
// bootstrapping; nonces would force every page to render per request. See
// node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md.

/**
 * `wasm` is for the in-app file viewer (app/view): the PDF renderer decodes some images with
 * WebAssembly, which needs 'wasm-unsafe-eval'. It allows compiling .wasm files only, not eval()
 * of strings, and no other page gets it.
 */
export function contentSecurityPolicy(isDev: boolean, { wasm = false }: { wasm?: boolean } = {}): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${wasm ? " 'wasm-unsafe-eval'" : ""}${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    // Sign in with Google is a form that ends up there; Chrome checks the redirect as well.
    "form-action 'self' https://accounts.google.com",
    "frame-ancestors 'none'",
  ].join("; ")
}

type HeaderRule = { source: string; headers: { key: string; value: string }[] }

export function securityHeaderRules(isDev: boolean): HeaderRule[] {
  return [
    {
      source: "/:path*",
      headers: [
        // Ignored by browsers over plain HTTP, so a LAN address still works.
        { key: "Strict-Transport-Security", value: "max-age=15552000" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      ],
    },
    {
      // Uploaded files open straight in a tab; a page policy on them can break
      // the browser's built-in PDF viewer, and they are never HTML anyway.
      source: "/((?!api/files/|view$).*)",
      headers: [{ key: "Content-Security-Policy", value: contentSecurityPolicy(isDev) }],
    },
    {
      source: "/view",
      headers: [{ key: "Content-Security-Policy", value: contentSecurityPolicy(isDev, { wasm: true }) }],
    },
  ]
}
