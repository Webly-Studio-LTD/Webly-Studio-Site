// Returns Search Console analytics for a given client.
// POST body: { access_token, client_id, start_date, end_date, dimensions }
// Handles token refresh automatically.

async function refreshAccessToken(refreshToken) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) throw new Error("Token refresh failed");
  return res.json();
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const { access_token, client_id, start_date, end_date, dimensions = ["query"] } = req.body || {};
  if (!access_token || !client_id) {
    return res.status(400).json({ error: "access_token and client_id are required" });
  }

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const ANON = process.env.SUPABASE_ANON_KEY;
  const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

  // Verify user is admin or has access to this client
  const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: ANON, Authorization: `Bearer ${access_token}` },
  });
  if (!userRes.ok) return res.status(401).json({ error: "Unauthorised" });
  const user = await userRes.json();

  const [adminCheck, accessCheck] = await Promise.all([
    fetch(`${SUPABASE_URL}/rest/v1/webly_admins?user_id=eq.${user.id}&select=id`, {
      headers: { apikey: ANON, Authorization: `Bearer ${access_token}` },
    }),
    fetch(
      `${SUPABASE_URL}/rest/v1/client_user_access?user_id=eq.${user.id}&client_id=eq.${client_id}&select=id`,
      { headers: { apikey: ANON, Authorization: `Bearer ${access_token}` } }
    ),
  ]);

  const isAdmin = adminCheck.ok && (await adminCheck.json()).length > 0;
  const hasAccess = accessCheck.ok && (await accessCheck.json()).length > 0;

  if (!isAdmin && !hasAccess) {
    return res.status(403).json({ error: "Access denied" });
  }

  // Fetch client + token using service key
  const clientRes = await fetch(
    `${SUPABASE_URL}/rest/v1/gsc_clients?id=eq.${client_id}&select=*,gsc_tokens(*)`,
    { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } }
  );
  const clients = await clientRes.json();
  if (!clients || clients.length === 0) return res.status(404).json({ error: "Client not found" });

  const client = clients[0];
  const tokenRow = client.gsc_tokens?.[0];
  if (!tokenRow) return res.status(400).json({ error: "No GSC token — connect Google Search Console first" });

  // Refresh token if expired or near expiry
  let gscToken = tokenRow.access_token;
  const expiry = new Date(tokenRow.token_expiry);
  if (!gscToken || expiry < new Date(Date.now() + 60_000)) {
    const refreshed = await refreshAccessToken(tokenRow.refresh_token);
    gscToken = refreshed.access_token;
    const newExpiry = new Date(Date.now() + refreshed.expires_in * 1000).toISOString();
    await fetch(`${SUPABASE_URL}/rest/v1/gsc_tokens?client_id=eq.${client_id}`, {
      method: "PATCH",
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ access_token: gscToken, token_expiry: newExpiry, updated_at: new Date().toISOString() }),
    });
  }

  const today = new Date();
  const defaultEnd = today.toISOString().split("T")[0];
  const defaultStart = new Date(today - 28 * 86400_000).toISOString().split("T")[0];

  const siteUrl = encodeURIComponent(client.gsc_property_url);
  const apiBase = `https://searchconsole.googleapis.com/webmasters/v3/sites/${siteUrl}`;

  // Fetch query analytics + index coverage summary in parallel
  const [analyticsRes, indexRes] = await Promise.all([
    fetch(`${apiBase}/searchAnalytics/query`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${gscToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        startDate: start_date || defaultStart,
        endDate: end_date || defaultEnd,
        dimensions,
        rowLimit: 50,
      }),
    }),
    fetch(`${apiBase}/searchAnalytics/query`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${gscToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        startDate: start_date || defaultStart,
        endDate: end_date || defaultEnd,
        dimensions: ["date"],
        rowLimit: 90,
      }),
    }),
  ]);

  const [analytics, timeSeries] = await Promise.all([analyticsRes.json(), indexRes.json()]);

  if (analytics.error) {
    return res.status(502).json({ error: analytics.error.message || "GSC API error", details: analytics.error });
  }

  res.json({
    client: { id: client.id, name: client.name, website_url: client.website_url },
    date_range: { start: start_date || defaultStart, end: end_date || defaultEnd },
    rows: analytics.rows || [],
    time_series: timeSeries.rows || [],
  });
};
