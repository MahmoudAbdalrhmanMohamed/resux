# Images on a deployment that requires a login

A deployment behind authentication answers a request that carries no session with a login page. Vercel's preview
protection does this, and so does a staging site behind basic auth. The media endpoints fetch the app's own origin to
read a source image, so on such a deployment that fetch was answered with the login page: the bytes were HTML, the
transform had nothing to transform, and `/__resux/image` answered `501` with
`{"error":"Image transform failed. Verify source format and requested modifiers."}` - for a visitor who could see the
page perfectly well. Production is public, which is why this showed up on previews and not on the live site.

Two ways to make the endpoint work there. Both are implemented; neither sends anything to another origin.

## 1. The visitor's own credentials (on by default)

A source on the app's own origin is fetched with the same `cookie` header the browser sent to the endpoint. The browser
addressed those cookies to this origin, so the fetch carries exactly what the visitor's own request carried. A source on
any other origin, and any redirect to another origin, is fetched with no cookie at all.

Nothing to configure. A signed-in visitor on a protected preview sees its images.

## 2. Protection Bypass for Automation (for builds and checks with no session)

A build, a smoke test or a CI check has no cookie, so it cannot use the first route. Vercel issues a bypass secret for a
project with **Deployment Protection -> Protection Bypass for Automation** turned on, and exposes it to the deployment as
`VERCEL_AUTOMATION_BYPASS_SECRET`.

Set that variable in the deployment's environment and Resux sends it as `x-vercel-protection-bypass` on a media fetch
whose origin is the app's own. Nothing else changes, and the header never goes to another origin.

```sh
# Vercel project -> Settings -> Environment Variables
VERCEL_AUTOMATION_BYPASS_SECRET=<the value Vercel issued>
```

Reading the preview without a browser then works:

```sh
curl -sS -o /dev/null -w '%{http_code}\n' \
  "$PREVIEW_URL/__resux/image?src=%2Fimages%2Fhero.webp&w=1536&h=1024"
# 200
```

Without the variable the header is simply absent, so an app that never sets it behaves exactly as before.
