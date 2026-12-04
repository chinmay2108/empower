/* session.js: sign in as New York test user A or B from Node, for the live
   checks in tests/live/. Live only: it needs the project's secret key and the
   network, so nothing here runs in CI (tests/live/ is outside both test globs).

   Run a live check from the Mac, with the secret key supplied by the wrapper:
     mcp-run.sh <bws-id> SB_KEY -- npm run test:live

   The route (Supabase Auth docs, read through Context7, /supabase/auth):
   1. POST /auth/v1/admin/generate_link, body { type: "magiclink", email },
      sent with the secret key. The docs: "Returns the corresponding email
      action link based on the type specified" and the response carries
      `hashed_token`. It sends no email; it only makes the link.
      https://github.com/supabase/auth/blob/master/README.md
   2. POST /auth/v1/verify, body { type: "magiclink", token_hash: <hashed_token> },
      sent with the publishable key. The docs (internal/api/verify.go):
      VerifyParams takes `type` plus either `token` or `token_hash`, and on
      success "exchanges the OTP/confirmation token for a fresh session" with
      HTTP 200 (access_token, refresh_token, user). The field is token_hash;
      the hashed_token of step 1 goes in it.
      https://github.com/supabase/auth/blob/master/internal/api/verify.go
   Unverified on this project until the controller runs it live.

   The session lives in memory. Nothing here prints a token, and no error
   message carries one: errors name the step and the HTTP status only. */

const fs = require("node:fs");
const path = require("node:path");
const sync = require("../../js/sync.js");
const { EMAILS } = require("../../scripts/seed_test_users.js");

const CLOUD_JS = path.join(__dirname, "..", "..", "js", "cloud.js");

/* A value that js/cloud.js ships, read at run time, so there is one copy. */
function fromCloudJs(field) {
  const match = new RegExp(field + ':\\s*"([^"]+)"').exec(fs.readFileSync(CLOUD_JS, "utf8"));
  if (!match) throw new Error("session: could not find " + field + " in js/cloud.js.");
  return match[1];
}

const supabaseUrl = () => process.env.SUPABASE_URL || fromCloudJs("url");
const publishableKey = () => process.env.SB_PUBLISHABLE_KEY || fromCloudJs("anonKey");

function headersFor(key) {
  const headers = { apikey: key, "Content-Type": "application/json" };
  if (key.slice(0, 3) === "eyJ") headers.Authorization = "Bearer " + key;
  return headers;
}

/* POST JSON; on failure throw the step and the status, never the body's tokens. */
async function post(step, path, key, body) {
  const res = await fetch(supabaseUrl() + path, { method: "POST", headers: headersFor(key), body: JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch (err) { data = null; }
  if (!res.ok) {
    const why = data && (data.msg || data.error_code || data.error) || "no detail";
    throw new Error("session: " + step + " failed: HTTP " + res.status + " (" + why + ")");
  }
  return data || {};
}

/*
 * signIn("a" | "b"): { userId, accessToken, refreshToken, expiresAt }
 * expiresAt is in milliseconds, as js/cloud.js keeps it.
 */
async function signIn(which) {
  const email = EMAILS[which];
  if (!email) throw new Error('session: signIn takes "a" or "b".');
  const secret = process.env.SB_KEY;
  if (!secret) throw new Error("session: SB_KEY is not set. Run it as: mcp-run.sh <bws-id> SB_KEY -- npm run test:live");

  const link = await post("generate_link", "/auth/v1/admin/generate_link", secret, { type: "magiclink", email });
  if (!link.hashed_token) throw new Error("session: generate_link returned no hashed_token.");

  const grant = await post("verify", "/auth/v1/verify", publishableKey(), { type: "magiclink", token_hash: link.hashed_token });
  if (!grant.access_token || !grant.refresh_token) throw new Error("session: verify returned no session.");
  const claims = sync.decodeJwt(grant.access_token) || {};
  return {
    userId: (grant.user && grant.user.id) || claims.sub || null,
    accessToken: grant.access_token,
    refreshToken: grant.refresh_token,
    expiresAt: grant.expires_at ? Number(grant.expires_at) * 1000 : Date.now() + Number(grant.expires_in || 3600) * 1000
  };
}

/* The exact object js/store.js keeps under localStorage "empower.session"
   (what Empower.sync.parseAuthHash makes from a sign-in link), for the
   browser live test to place there. */
function asStoredSession(session) {
  const claims = sync.decodeJwt(session.accessToken) || {};
  return {
    accessToken: session.accessToken, refreshToken: session.refreshToken, expiresAt: session.expiresAt,
    userId: session.userId || claims.sub || null, email: claims.email || null
  };
}

module.exports = { signIn, asStoredSession, supabaseUrl, publishableKey };
