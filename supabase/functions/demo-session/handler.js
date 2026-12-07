/* ==========================================================================
   demo-session: sign a visitor in to one of the demo accounts, no email.
   POST { persona: "maya" | "rick" | "priya" | "sam" } ->
     200 { access_token, refresh_token, expires_at, expires_in }
   The route is the one tests/live/session.js proves: admin generate_link
   (magiclink, sends no email) with the service key, then /auth/v1/verify with
   the token_hash, which returns a fresh session. Only the accounts in
   accounts.js can be reached; anything else is a 400. Tokens are returned to
   the caller and never logged. Errors are { message, next_step }.
   ========================================================================== */
(function (root) {
  var CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
  };

  function json(status, body) {
    return new Response(JSON.stringify(body), { status: status, headers: Object.assign({ "Content-Type": "application/json" }, CORS) });
  }
  function problem(status, message, nextStep) { return json(status, { message: message, next_step: nextStep }); }
  function keyHeaders(key) {
    var h = { apikey: key, "Content-Type": "application/json" };
    if (key.slice(0, 3) === "eyJ") h.Authorization = "Bearer " + key;
    return h;
  }

  async function handle(request, deps) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: Object.assign({ "Access-Control-Max-Age": "86400" }, CORS) });
    if (request.method !== "POST") return problem(405, "Demo sign-in only answers POST requests.", "Send POST { persona }.");
    var body = null;
    try { body = await request.json(); } catch (e) { body = null; }
    var persona = body && typeof body.persona === "string" ? body.persona.trim().toLowerCase() : "";
    var accounts = root.Empower.demoAccounts;
    var email = Object.prototype.hasOwnProperty.call(accounts, persona) ? accounts[persona] : null;
    if (!email) return problem(400, "That isn't a demo user.", "Pick one of: " + Object.keys(accounts).join(", ") + ".");

    var url = deps.env.SUPABASE_URL, service = deps.env.SUPABASE_SERVICE_ROLE_KEY;
    var publicKey = deps.env.SUPABASE_ANON_KEY || service;
    if (!url || !service) {
      deps.log("demo.not_configured", { url: !!url, service: !!service });
      return problem(503, "Demo sign-in isn't set up on the server.", "Sign in with your email for now, and tell the team the demo-session function is missing its keys.");
    }
    try {
      var linkRes = await deps.fetch(url + "/auth/v1/admin/generate_link", { method: "POST", headers: keyHeaders(service), body: JSON.stringify({ type: "magiclink", email: email }) });
      var link = await linkRes.json().catch(function () { return {}; });
      var hashed = link.hashed_token || (link.properties && link.properties.hashed_token);
      if (!linkRes.ok || !hashed) {
        deps.log("demo.link_failed", { persona: persona, status: linkRes.status });
        return problem(502, "The demo account couldn't be opened (step 1, HTTP " + linkRes.status + ").", "Try again in a moment. If it keeps failing, re-run scripts/seed_test_users.js.");
      }
      var grantRes = await deps.fetch(url + "/auth/v1/verify", { method: "POST", headers: keyHeaders(publicKey), body: JSON.stringify({ type: "magiclink", token_hash: hashed }) });
      var grant = await grantRes.json().catch(function () { return {}; });
      if (!grantRes.ok || !grant.access_token || !grant.refresh_token) {
        deps.log("demo.verify_failed", { persona: persona, status: grantRes.status });
        return problem(502, "The demo account couldn't be opened (step 2, HTTP " + grantRes.status + ").", "Try again in a moment.");
      }
      deps.log("demo.signed_in", { persona: persona });
      return json(200, { access_token: grant.access_token, refresh_token: grant.refresh_token,
        expires_at: grant.expires_at || null, expires_in: grant.expires_in || 3600 });
    } catch (e) {
      deps.log("demo.failed", { persona: persona, error: e && e.name ? e.name : "error" });
      return problem(502, "Demo sign-in couldn't reach the sign-in service.", "Check your connection and try again.");
    }
  }

  root.Empower = root.Empower || {};
  root.Empower.demoSessionHandler = { handle: handle };
  if (typeof module !== "undefined") module.exports = root.Empower.demoSessionHandler;
})(typeof globalThis !== "undefined" ? globalThis : this);
