import { createHash, randomBytes } from "node:crypto"

// A browser someone has signed in on before is "known" for that person. Its wrong
// guesses are counted separately, so a stranger guessing from elsewhere can't lock
// the household out. Being known never replaces the password or a sign-in code.

export const BROWSER_COOKIE = "hc_browser"
/** The longest browsers keep a cookie. */
export const BROWSER_MAX_AGE_DAYS = 400

export const newBrowserToken = () => randomBytes(32).toString("base64url")

/** Only this is stored, so a copy of the database can't be used to pose as a known browser. */
export const hashBrowserToken = (token: string) => createHash("sha256").update(token).digest("hex")

export const readBrowserToken = (cookieHeader: string | null) => readToken(cookieHeader, BROWSER_COOKIE)

function readToken(cookieHeader: string | null, name: string): string | null {
  for (const part of cookieHeader?.split(";") ?? []) {
    const eq = part.indexOf("=")
    if (eq < 0 || part.slice(0, eq).trim() !== name) continue
    const value = part.slice(eq + 1).trim()
    return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null
  }
  return null
}

/** Holds a sign-in ticket (lib/two-factor/challenge.ts) between the password and the code. */
export const TICKET_COOKIE = "hc_ticket"

export const readTicketToken = (cookieHeader: string | null) => readToken(cookieHeader, TICKET_COOKIE)

// Order matters: Edge and Opera also say Chrome, Chrome also says Safari, phones also name a desktop system.
const BROWSERS: [RegExp, string][] = [[/Edg(e|A|iOS)?\//, "Edge"], [/OPR\//, "Opera"], [/Firefox\/|FxiOS\//, "Firefox"], [/Chrome\/|CriOS\//, "Chrome"], [/Safari\//, "Safari"]]
const SYSTEMS: [RegExp, string][] = [[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Windows/, "Windows"], [/Mac OS X/, "Mac"], [/CrOS/, "ChromeOS"], [/Linux/, "Linux"]]

/** "Chrome on Windows", or null when it can't be told. */
export function browserLabel(userAgent: string | null): string | null {
  const find = (list: [RegExp, string][]) => list.find(([re]) => re.test(userAgent ?? ""))?.[1]
  const browser = find(BROWSERS)
  const system = find(SYSTEMS)
  return browser && system ? `${browser} on ${system}` : (browser ?? null)
}
