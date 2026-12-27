"use client"

import { toast } from "sonner"
import { ExternalLink } from "lucide-react"
import { Button } from "@/components/ui/button"

const CONSOLE = "https://console.developers.google.com/auth"

function Out({ to, children }: { to: string; children: React.ReactNode }) {
  return (
    <a href={`${CONSOLE}/${to}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-2">
      {children}
      <ExternalLink className="h-3 w-3" aria-hidden="true" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  )
}

/** Something written on Google's screen. */
const G = ({ children }: { children: React.ReactNode }) => <strong className="font-medium text-foreground">{children}</strong>

export function CopyAddress({ value }: { value: string }) {
  const copy = () => (navigator.clipboard ? navigator.clipboard.writeText(value) : Promise.reject()).then(() => toast.success("Copied."), () => toast.error("Couldn't copy here. Select the address and copy it."))
  return (
    <span className="mt-1.5 flex items-center gap-2 rounded-lg border bg-muted/40 py-1 pr-1 pl-3">
      <code className="min-w-0 flex-1 select-all break-all text-xs text-foreground">{value}</code>
      <Button type="button" variant="outline" size="sm" onClick={copy}>Copy</Button>
    </span>
  )
}

function Step({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <li className="pl-1 marker:font-medium marker:text-foreground">
      <p className="font-medium text-foreground">{title}</p>
      <div className="mt-1 space-y-1.5">{children}</div>
    </li>
  )
}

/** Follows Google's own screens. `redirectUri` is null while the address can't be used. */
export function GoogleGuide({ redirectUri }: { redirectUri: string | null }) {
  return (
    <details className="rounded-lg border text-sm">
      <summary className="cursor-pointer px-4 py-3 font-medium">How to get the client ID and secret from Google</summary>
      <div className="space-y-5 border-t px-4 py-4 text-muted-foreground">
        <p>
          Google needs to know about your HomeCenter before people can sign in with it. You do this once, for free, with any Google account. Keep this page open: you&apos;ll copy one
          address from here to Google, and two values from Google to here.
        </p>
        <p>HomeCenter needs a domain name with HTTPS, but it doesn&apos;t have to be open to the internet. Your browser has to reach that address; Google doesn&apos;t.</p>
        <ol className="list-decimal space-y-4 pl-5">
          <Step title="Open Google's sign-in setup">
            <p>Go to <Out to="overview">Google Auth Platform</Out> and sign in with the Google account that should own this setup.</p>
            <p>If it asks for a project, create one. Any name works, such as HomeCenter. If you already have projects, check that the right one is chosen at the top of the page.</p>
          </Step>
          <Step title="Fill in the short form">
            <p>Click <G>Get started</G>, then:</p>
            <ul className="list-disc space-y-1 pl-5">
              <li><G>App name</G>: HomeCenter, or any name without “Google” in it.</li>
              <li><G>User support email</G>: your own address. Then <G>Next</G>.</li>
              <li><G>Audience</G>: choose <G>External</G>, then <G>Next</G>. (Internal only works for people in one Google Workspace organization.)</li>
              <li><G>Contact information</G>: your own address, then <G>Next</G>.</li>
              <li>Tick the box to agree to Google&apos;s policy, then <G>Continue</G> and <G>Create</G>.</li>
            </ul>
            <p>If Google offers a setup for personal use, skip it. It lets only you sign in, and can&apos;t be changed later.</p>
          </Step>
          <Step title="Create the client">
            <p>Open <Out to="clients">Clients</Out> and click <G>Create client</G>.</p>
            <ul className="list-disc space-y-1 pl-5">
              <li><G>Application type</G>: Web application.</li>
              <li>The name is only for you. HomeCenter is fine.</li>
              <li>Leave <G>Authorized JavaScript origins</G> empty.</li>
            </ul>
          </Step>
          <Step title="Give Google this address">
            {redirectUri ? (
              <>
                <p>On the same page, add a line under <G>Authorized redirect URIs</G> and paste this. It has to match exactly.</p>
                <CopyAddress value={redirectUri} />
                <p>Then click <G>Create</G>.</p>
              </>
            ) : (
              <p>The address to paste under <G>Authorized redirect URIs</G> appears here once the public address above is sorted out.</p>
            )}
          </Step>
          <Step title="Copy the two values into the boxes below">
            <ul className="list-disc space-y-1 pl-5">
              <li><G>Client ID</G>: ends in <code className="break-all">.apps.googleusercontent.com</code>.</li>
              <li><G>Client secret</G>: usually starts with <code>GOCSPX-</code>. Google shows it only once, so copy it before you close that window.</li>
            </ul>
            <p>Press <G>Save</G> here. If you lost the secret, open the client at Google and click <G>Add secret</G> to get a new one.</p>
          </Step>
          <Step title="Test it, then turn it on">
            <p>Press <G>Test with Google</G> and choose any Google account. Testing doesn&apos;t connect that account. When it passes, turn on Sign in with Google.</p>
            <p>After that, each person connects their own Google account on this page. Until they do, Google doesn&apos;t let them in.</p>
          </Step>
        </ol>
        <div className="space-y-2 border-t pt-4">
          <p className="font-medium text-foreground">If Google shows an error</p>
          <p>Several of Google&apos;s error pages have the same heading, so look for the short code after “Error”.</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li><G>redirect_uri_mismatch</G>: the address at Google isn&apos;t exactly the one in step 4. After you fix it, Google can take from 5 minutes to a few hours to notice.</li>
            <li><G>invalid_client</G>: the client ID is wrong, or the client was deleted at Google.</li>
            <li>
              <G>access_denied</G>, or only some people get in: open <Out to="audience">Audience</Out> and add their Google addresses under <G>Test users</G>, or click <G>Publish app</G>.
              Most setups need neither, because HomeCenter only asks for a name and email address.
            </li>
          </ul>
        </div>
        <div className="space-y-2 border-t pt-4">
          <p className="font-medium text-foreground">Good to know</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Skip the logo, the scopes and Google&apos;s verification. HomeCenter doesn&apos;t need them, and adding a logo starts a review.</li>
            <li>Google deletes a client nobody has used for six months, and emails the owner 30 days before. Signing in with Google counts as use.</li>
            <li>Signing in with Google skips HomeCenter&apos;s own two-factor code, so everyone who uses it should turn on 2-Step Verification in their Google account.</li>
          </ul>
        </div>
      </div>
    </details>
  )
}
