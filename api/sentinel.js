// Real Sentinel data for Web-ly's own CRM (owner-only) — replaces the mock preview
// natively instead of iframing the separate Sentinel app. Mirrors the merge logic in
// webly-sentinel's lib/activity.ts (tasks + changes -> one feed) since that TypeScript
// lives in a different repo/deploy and can't be imported directly here.
//
// GET ?action=summary&access_token=...            — every sentinel_sites row + open-item counts
// GET ?action=tasks&access_token=...&site_id=...   — the merged task/approval feed for one site

async function requireAdmin(access_token) {
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const ANON = process.env.SUPABASE_ANON_KEY;
  if (!access_token) return { error: [401, "access_token required"] };

  const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: ANON, Authorization: `Bearer ${access_token}` },
  });
  if (!userRes.ok) return { error: [401, "Unauthorised"] };
  const user = await userRes.json();

  const adminRes = await fetch(
    `${SUPABASE_URL}/rest/v1/webly_admins?user_id=eq.${user.id}&select=id`,
    { headers: { apikey: ANON, Authorization: `Bearer ${access_token}` } }
  );
  const isAdmin = adminRes.ok && (await adminRes.json()).length > 0;
  if (!isAdmin) return { error: [403, "Admin access required"] };
  return { user };
}

function svcHeaders() {
  const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` };
}

function changeTitle(c) {
  const where = c.target && c.target !== "/" ? c.target : "homepage";
  switch (c.kind) {
    case "title":
      return `Improve the ${where} page title`;
    case "meta":
      return `Improve the ${where} meta description`;
    case "link":
      return `Add an internal link on ${where}`;
    case "content": {
      const t = c.after && c.after.title;
      return `Publish article: ${typeof t === "string" ? t : "new blog post"}`;
    }
    default:
      return "Site improvement";
  }
}

function changeStatus(c) {
  switch (c.status) {
    case "pending":
      return "open";
    case "approved":
    case "revert_requested":
      return "in_progress";
    case "published":
      return "done";
    default:
      return null; // reverted / unknown — not surfaced
  }
}

async function buildActivity(siteId) {
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const [tasksRes, changesRes] = await Promise.all([
    fetch(`${SUPABASE_URL}/rest/v1/sentinel_tasks?site_id=eq.${siteId}&order=created_at.desc`, {
      headers: svcHeaders(),
    }),
    fetch(`${SUPABASE_URL}/rest/v1/sentinel_changes?site_id=eq.${siteId}&order=created_at.desc`, {
      headers: svcHeaders(),
    }),
  ]);
  const tasks = tasksRes.ok ? await tasksRes.json() : [];
  const changes = changesRes.ok ? await changesRes.json() : [];

  const fromTasks = tasks.map((t) => ({
    id: `task:${t.id}`,
    category: t.kind && t.kind.startsWith("perf:") ? "performance" : "check",
    title: t.title,
    detail: t.detail || undefined,
    status: t.status === "done" ? "done" : "open",
    doneAt: t.done_at,
    auto: t.auto,
    source: "task",
  }));

  const fromChanges = changes
    .map((c) => {
      const status = changeStatus(c);
      if (!status) return null;
      return {
        id: `change:${c.id}`,
        category: c.kind === "content" ? "content" : c.kind === "link" ? "link" : "seo",
        title: changeTitle(c),
        status,
        doneAt: c.published_at || null,
        auto: false,
        source: "change",
      };
    })
    .filter(Boolean);

  return [...fromTasks, ...fromChanges];
}

module.exports = async function handler(req, res) {
  const action = req.query.action;
  const access_token = req.query.access_token;

  const auth = await requireAdmin(access_token);
  if (auth.error) return res.status(auth.error[0]).json({ error: auth.error[1] });

  const SUPABASE_URL = process.env.SUPABASE_URL;

  if (action === "summary") {
    const sitesRes = await fetch(
      `${SUPABASE_URL}/rest/v1/sentinel_sites?select=id,url,gsc_connected,wp_connected&order=created_at`,
      { headers: svcHeaders() }
    );
    if (!sitesRes.ok) return res.status(502).json({ error: "Could not load sites" });
    const sites = await sitesRes.json();

    const withCounts = await Promise.all(
      sites.map(async (s) => {
        const items = await buildActivity(s.id);
        return { ...s, open: items.filter((i) => i.status !== "done").length };
      })
    );
    return res.status(200).json({ sites: withCounts });
  }

  if (action === "tasks") {
    const site_id = req.query.site_id;
    if (!site_id) return res.status(400).json({ error: "site_id required" });
    const items = await buildActivity(site_id);
    return res.status(200).json({ items });
  }

  return res.status(400).json({ error: "Unknown action" });
};
