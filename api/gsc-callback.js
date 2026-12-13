// Google OAuth for Search Console access: starts the flow (?action=start) and handles
// the callback (default). Merged into one file to stay under the Vercel Hobby
// 12-function limit — the redirect_uri below must keep this exact path, since it's
// registered as-is in the Google Cloud OAuth client.

async function start(req, res) {
  const { client_id, admin_token } = req.query;

  if (!client_id || !admin_token) {
    return res.status(400).json({ error: "client_id and admin_token are required" });
  }

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const ANON = process.env.SUPABASE_ANON_KEY;

  // Verify admin
  const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: ANON, Authorization: `Bearer ${admin_token}` },
  });
  if (!userRes.ok) return res.status(401).json({ error: "Unauthorised" });
  const user = await userRes.json();

  const adminCheck = await fetch(
    `${SUPABASE_URL}/rest/v1/webly_admins?user_id=eq.${user.id}&select=id`,
    { headers: { apikey: ANON, Authorization: `Bearer ${admin_token}` } }
  );
  const admins = await adminCheck.json();
  if (!Array.isArray(admins) || admins.length === 0) {
    return res.status(403).json({ error: "Admin access required" });
  }

  const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
  const SITE = process.env.SITE_URL || "https://www.web-ly.co.uk";
  const redirectUri = `${SITE}/api/gsc-callback`;

  const scopes = [
    "https://www.googleapis.com/auth/webmasters.readonly",
    "https://www.googleapis.com/auth/webmasters",
  ].join(" ");

  const state = Buffer.from(JSON.stringify({ client_id, admin_token })).toString("base64url");

  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: scopes,
    access_type: "offline",
    prompt: "consent",
    state,
  });

  res.redirect(302, `https://accounts.google.com/o/oauth2/v2/auth?${params}`);
}

async function callback(req, res) {
  const { code, state, error } = req.query;
  const SITE = process.env.SITE_URL || "https://www.web-ly.co.uk";

  if (error) {
    return res.redirect(302, `${SITE}/seo-dashboard?error=${encodeURIComponent(error)}`);
  }
  if (!code || !state) {
    return res.redirect(302, `${SITE}/seo-dashboard?error=missing_params`);
  }

  let clientId, adminToken;
  try {
    const decoded = JSON.parse(Buffer.from(state, "base64url").toString());
    clientId = decoded.client_id;
    adminToken = decoded.admin_token;
  } catch {
    return res.redirect(302, `${SITE}/seo-dashboard?error=invalid_state`);
  }

  const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
  const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
  const redirectUri = `${SITE}/api/gsc-callback`;
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const ANON = process.env.SUPABASE_ANON_KEY;
  const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

  // Exchange code for tokens
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });

  if (!tokenRes.ok) {
    const err = await tokenRes.text();
    console.error("Token exchange failed:", err);
    return res.redirect(302, `${SITE}/seo-dashboard?error=token_exchange_failed`);
  }

  const tokens = await tokenRes.json();
  const expiry = new Date(Date.now() + tokens.expires_in * 1000).toISOString();

  // Upsert tokens using service role key (bypasses RLS)
  const upsertRes = await fetch(`${SUPABASE_URL}/rest/v1/gsc_tokens?on_conflict=client_id`, {
    method: "POST",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates",
    },
    body: JSON.stringify({
      client_id: clientId,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      token_expiry: expiry,
      scope: tokens.scope,
      updated_at: new Date().toISOString(),
    }),
  });

  if (!upsertRes.ok) {
    console.error("Token storage failed:", await upsertRes.text());
    return res.redirect(302, `${SITE}/seo-dashboard?error=storage_failed`);
  }

  res.redirect(302, `${SITE}/seo-dashboard?connected=${encodeURIComponent(clientId)}`);
}

module.exports = async function handler(req, res) {
  if (req.query.action === "start") return start(req, res);
  return callback(req, res);
};
