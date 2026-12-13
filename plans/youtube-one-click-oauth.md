# Plan: One-Click YouTube Sign-In (Built-In Verified Google Desktop OAuth + Paced RSS)

Status: Parked for later recall (written December 13, 2026).

## Goal

Make connecting YouTube a single click ("Sign in with Google") for every `fn internet` user at $0 cost, with no Google Cloud Console setup, no Google Takeout `.zip` wait, native support for YouTube Brand Accounts, no "unverified app" warning, and no 7-day token expiration, while keeping all user data strictly local between the user's Mac and Google.

## Why This Works on YouTube

Unlike X (which bills the developer app owner per post and per follow), YouTube Data API v3 is free and grants 10,000 quota units per day per Google Cloud project by default. Furthermore, `https://www.googleapis.com/auth/youtube.readonly` is classified by Google as a **Sensitive** scope (not Restricted), so Google OAuth verification is free and requires no paid CASA security audit.

The only catch is protecting the shared 10,000 units/day project quota so a growing user base does not exhaust it.

## Quota-Safe Split Architecture

Today, `src/connectors/youtube.ts` uses an available OAuth token to call `channels.list` and `playlistItems.list` for every channel on every refresh. If 100 users each have 70 YouTube channels refreshed 3 times a day through a shared built-in OAuth client, that consumes ~21,000 units/day and breaks the default quota immediately.

To scale to thousands of daily users on the free quota, split built-in OAuth behavior from user-supplied keys:

1. **Built-in verified Google Desktop OAuth handles account identity and subscriptions only:**
   - Sign-in identity check (`channels.list?part=snippet&mine=true`): 1 unit once on sign-in.
   - Daily subscription sync (`subscriptions.list?part=snippet&mine=true&maxResults=50`): 1 unit per 50 subscriptions (~2 units/user/day).
   - Optional `@handle` channel resolution when pasting a channel link (`channels.list?part=snippet&forHandle=...`): 1 unit on demand.
   - Total typical footprint: **2 to 3 units per user per day**, allowing the default 10,000-unit quota to serve ~3,000+ daily active users for $0. (If usage ever approaches that limit, submit Google's free YouTube API Services Audit and Quota Extension Form.)
2. **Video polling for built-in OAuth stays on free public Atom RSS feeds:**
   - Each subscribed channel collects uploads from `https://www.youtube.com/feeds/videos.xml?channel_id=UC...`, consuming 0 YouTube Data API quota units.
   - Update `src/connectors/youtube.ts` and `src/core/service.ts` so `context.accessToken` is only passed to YouTube channel video sync when the user configured their own Google OAuth client (not the built-in app), or when the user saved their own `youtube.apiKey`.
3. **YouTube keyword search (`search.list`, 100 units/call) remains BYOK:**
   - Searching YouTube by keyword in Connections stays unlocked only when the user adds their own YouTube Data API key or own OAuth client, preventing search calls from burning shared quota.

## Google OAuth Client Type and Secret Handling

- Create a Google OAuth client with application type **Desktop app** (not Web application).
- Google's Desktop app flow natively allows loopback redirects (`http://127.0.0.1:<port>/api/v1/accounts/youtube/callback`) on any local port without registering every port separately. (`src/core/accounts.ts` already allows `http://127.0.0.1` loopback redirect URIs.)
- Google still requires sending `client_secret` during token exchange even for Desktop app clients (Google treats Desktop app secrets as non-confidential installed-app identifiers).
- Never commit the client ID or client secret to public git source. Inject `FN_INTERNET_YOUTUBE_CLIENT_ID` and `FN_INTERNET_YOUTUBE_CLIENT_SECRET` at release build time via GitHub Actions Secrets when packaging signed desktop builds, following the same pattern as `FN_INTERNET_X_CLIENT_ID`.
- Extend `BuiltInApp` and `builtInAppsFromEnv()` in `src/core/accounts.ts` to accept an optional `clientSecret` and `owners: 'everyone'` for `youtube`.

## RSS Reliability Improvements (Required Alongside Built-In OAuth)

Because built-in OAuth users collect channel uploads over public RSS feeds, fix the two known YouTube RSS rough edges at the same time:

1. **Retry temporary HTTP 503 responses:** `src/connectors/youtube.ts` currently retries `HTTP 404` once after 2 seconds (`YOUTUBE_FEED_RETRY_MS`), but does not retry `HTTP 503` rate-limit responses. Add bounded backoff retries for `503` (and `429` if returned).
2. **Polite pacing on bulk refreshes:** When refreshing many YouTube RSS sources in one run, cap concurrent YouTube feed requests (e.g., concurrency 2 with a brief pause between requests) so refreshing 70+ channels does not trigger YouTube's burst `503` throttling.

## Google OAuth Verification Checklist

### Already Completed (December 12, 2026)

- Published `https://fninter.net/privacy` with the required Google API Services User Data Policy (Limited Use) disclosure and third-party AI CLI / optional API provider privacy disclosures.
- Published `https://fninter.net/terms`.
- Added visible Privacy Policy and Terms of Service footer links on `https://fninter.net/`.
- Updated `server-assets/privacy.html` with the same Google Limited Use wording.

### Remaining Owner Steps in Google Cloud and Search Console

1. **Verify `fninter.net` ownership in Google Search Console** using the same Google account that owns the Google Cloud OAuth project. Add the Search Console DNS TXT record to Cloudflare for `fninter.net`.
2. **Complete Google Auth Platform -> Branding & Audience** in Google Cloud Console:
   - App name: `fn internet`
   - Homepage: `https://fninter.net`
   - Privacy policy: `https://fninter.net/privacy`
   - Terms of service: `https://fninter.net/terms`
   - Authorized domain: `fninter.net`
   - Data Access scopes: `https://www.googleapis.com/auth/youtube.readonly` only
   - Switch Publishing Status from **Testing** to **In production**.
3. **Create the Desktop app OAuth client** in **Google Auth Platform -> Clients** (application type: **Desktop app**) and save its `client_id` and `client_secret` as GitHub Actions release secrets.
4. **Record a 1 to 2 minute unlisted YouTube demo video** showing:
   - Starting "Sign in with Google" from `fn internet`.
   - The Google OAuth consent screen with the browser URL bar visible (showing the `client_id` parameter) and the `youtube.readonly` permission prompt.
   - Selecting a Google / YouTube account (or Brand Account) and returning to `fn internet`.
   - `fn internet` displaying the imported YouTube subscriptions in the library.
5. **Submit for Google OAuth Verification** (`youtube.readonly` Sensitive scope only; free, no CASA assessment required).

## Fallback and Power-User Improvements (BYOK)

Keep existing fallback paths for local developers, open-source self-builders, and users who want YouTube keyword search or API-based video polling:

- **Google `client_secret_*.json` drag-and-drop import:** Allow dropping the JSON file downloaded directly from Google Cloud Console onto the YouTube BYOK form to auto-populate `clientId` and `clientSecret` and validate `installed` vs. `web` redirect compatibility.
- **Google Takeout `.zip` / `subscriptions.csv` import:** Keep working with zero Google sign-in.
- **YouTube Data API key (`youtube.apiKey`):** Keep as the simple path for unlocking YouTube channel search and API polling.

## Code Touchpoints When Recalled

- `src/core/accounts.ts`: Extend `BuiltInApp` with optional `clientSecret`, load `FN_INTERNET_YOUTUBE_CLIENT_ID` and `FN_INTERNET_YOUTUBE_CLIENT_SECRET` in `builtInAppsFromEnv()` with `owners: 'everyone'`, and expose whether a provider is currently using the built-in app.
- `src/core/service.ts`: Skip passing `accessToken` into `youtubeConnector.sync()` and `DirectorySearch` (`search.list`) when `accounts.usesBuiltIn('youtube')` is true (unless the user also configured `youtube.apiKey`), while still allowing `accounts.listFollowing('youtube')` and `planConnection` `@handle` lookup (`channels.list?forHandle=...`).
- `src/connectors/youtube.ts`: Add bounded retry/backoff on `HTTP 503` / `429` alongside `HTTP 404` and pace bulk YouTube RSS fetches.
- `scripts/build-sidecar.mjs` and `.github/workflows/desktop.yml`: Pass `FN_INTERNET_YOUTUBE_CLIENT_ID` and `FN_INTERNET_YOUTUBE_CLIENT_SECRET` into release builds from GitHub Actions Secrets when present.
- `ui/src/views/ConnectionDetail.tsx` and `ui/src/components/onboarding/ContentSteps.tsx`: Offer one-click **Sign in with Google** when `account.builtInApp` is active for YouTube, plus optional `client_secret_*.json` drop in the BYOK disclosure.
- `test/`: Add unit tests covering built-in YouTube OAuth quota gating (built-in token used for subscriptions/handles, not `playlistItems.list` or `search.list`), `HTTP 503` RSS retry, and `client_secret_*.json` parsing.
