import type { AddressProblem } from "./address"

// Kept apart from availability.ts so the browser can show these without its server code.

export type GoogleBlock = AddressProblem | "auth-url-differs" | "opened-elsewhere" | "https-hidden" | "no-client-id" | "no-secret" | "secret-unreadable" | "not-tested"

export const BLOCK_TEXT: Record<GoogleBlock, string> = {
  missing: "HomeCenter doesn't know its public address. Enter it under Settings → Mail server → Public address, then save there.",
  http: "Your public address starts with http://. Google needs https://, which a reverse proxy or tunnel in front of HomeCenter can add.",
  ip: "Your public address is an IP address. Google only accepts a domain name with HTTPS, such as https://home.example.com.",
  "single-word": "Your public address is a one-word name. Google only accepts a full domain name with HTTPS, such as https://home.example.com.",
  "local-name": "Your public address only exists on your own network. Google only accepts a real domain name with HTTPS, such as https://home.example.com.",
  "auth-url-differs": "The AUTH_URL setting on the server is a different address from your public address. Change one so they match. After changing AUTH_URL, restart HomeCenter.",
  "opened-elsewhere": "You opened HomeCenter at a different address. Open it at its public address to test or use Google.",
  "https-hidden": "HomeCenter can't tell that you're using HTTPS. Open it with https://. If you already did, set AUTH_URL on the server to your public address and restart, or have your reverse proxy send X-Forwarded-Proto.",
  "no-client-id": "Enter the client ID from Google.",
  "no-secret": "Enter the client secret from Google.",
  "secret-unreadable": "The saved client secret can't be read, usually because AUTH_SECRET changed. Enter it again, or add a new one at Google.",
  "not-tested": "This setup hasn't passed a test yet. Press Test with Google.",
}
