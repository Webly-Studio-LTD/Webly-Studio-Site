// Admin API for managing GSC clients and user assignments.
// GET  ?action=list            — list all clients (admin only)
// POST action=add              — add a new client (admin only)
// POST action=remove           — remove a client (admin only)
// POST action=assign_user      — assign a user to a client (admin only)
// POST action=remove_user      — remove user from a client (admin only)
// GET  ?action=my_clients      — list clients for the current user

module.exports = async function handler(req, res) {
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const ANON = process.env.SUPABASE_ANON_KEY;
  const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

  const body = req.method === "POST" ? req.body || {} : {};
  const action = req.query.action || body.action;
  const access_token = req.query.access_token || body.access_token;

  if (!access_token) return res.status(401).json({ error: "access_token required" });

  // Resolve user
  const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: ANON, Authorization: `Bearer ${access_token}` },
  });
  if (!userRes.ok) return res.status(401).json({ error: "Unauthorised" });
  const user = await userRes.json();

  // Check admin status
  const adminRes = await fetch(
    `${SUPABASE_URL}/rest/v1/webly_admins?user_id=eq.${user.id}&select=id`,
    { headers: { apikey: ANON, Authorization: `Bearer ${access_token}` } }
  );
  const isAdmin = adminRes.ok && (await adminRes.json()).length > 0;

  // ── my_clients (any authenticated user) ──────────────────────────────────────
  if (action === "my_clients") {
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/client_user_access?user_id=eq.${user.id}&select=client_id,gsc_clients(*)`,
      { headers: { apikey: ANON, Authorization: `Bearer ${access_token}` } }
    );
    const rows = await r.json();
    return res.json({ clients: rows.map((r) => r.gsc_clients) });
  }

  // All actions below require admin
  if (!isAdmin) return res.status(403).json({ error: "Admin access required" });

  // ── list ──────────────────────────────────────────────────────────────────────
  if (action === "list") {
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/gsc_clients?select=*,gsc_tokens(connected_at,updated_at),client_user_access(user_id)&order=name.asc`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } }
    );
    return res.json(await r.json());
  }

  // ── add ───────────────────────────────────────────────────────────────────────
  if (action === "add") {
    const { name, website_url, gsc_property_url, notes } = body;
    if (!name || !website_url || !gsc_property_url) {
      return res.status(400).json({ error: "name, website_url, and gsc_property_url are required" });
    }
    const r = await fetch(`${SUPABASE_URL}/rest/v1/gsc_clients`, {
      method: "POST",
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify({ name, website_url, gsc_property_url, notes, created_by: user.id }),
    });
    const result = await r.json();
    return res.status(r.ok ? 201 : 400).json(result);
  }

  // ── remove ────────────────────────────────────────────────────────────────────
  if (action === "remove") {
    const { client_id } = body;
    if (!client_id) return res.status(400).json({ error: "client_id required" });
    await fetch(`${SUPABASE_URL}/rest/v1/gsc_clients?id=eq.${client_id}`, {
      method: "DELETE",
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
    });
    return res.json({ ok: true });
  }

  // ── assign_user ───────────────────────────────────────────────────────────────
  if (action === "assign_user") {
    const { client_id, email } = body;
    if (!client_id || !email) return res.status(400).json({ error: "client_id and email required" });

    // Look up user by email via admin API
    const usersRes = await fetch(`${SUPABASE_URL}/auth/v1/admin/users?email=${encodeURIComponent(email)}`, {
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
    });
    const usersData = await usersRes.json();
    const targetUser = usersData?.users?.[0];
    if (!targetUser) return res.status(404).json({ error: "User not found — they must sign up first" });

    const r = await fetch(`${SUPABASE_URL}/rest/v1/client_user_access`, {
      method: "POST",
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "resolution=ignore-duplicates,return=representation",
      },
      body: JSON.stringify({ user_id: targetUser.id, client_id, assigned_by: user.id }),
    });
    return res.status(r.ok ? 201 : 400).json(await r.json());
  }

  // ── remove_user ───────────────────────────────────────────────────────────────
  if (action === "remove_user") {
    const { client_id, user_id: target_user_id } = body;
    if (!client_id || !target_user_id) return res.status(400).json({ error: "client_id and user_id required" });
    await fetch(
      `${SUPABASE_URL}/rest/v1/client_user_access?client_id=eq.${client_id}&user_id=eq.${target_user_id}`,
      { method: "DELETE", headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } }
    );
    return res.json({ ok: true });
  }

  return res.status(400).json({ error: "Unknown action" });
};
