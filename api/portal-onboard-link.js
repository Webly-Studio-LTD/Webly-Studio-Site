// Portal operations, served by a SINGLE serverless function (the Vercel Hobby
// project is at its 12-function limit). All actions run through the REST/fetch
// path — no SDK — matching portal-checkout.js. The signed-in user is resolved
// first and a `webly_admins` flag (`isAdmin`) is computed for every action, but
// that flag is no longer an unconditional gate: TENANT_ACTIONS (team and
// settings actions) are gated by `tenantAccess`, which admits the tenant's
// owner, a member holding the 'settings' area, or Web-ly staff. Every other
// action — including the default `onboard-link` path when `action` is absent —
// still requires Web-ly staff. We then branch on `action`:
//
//   action 'invoice-send'           -> raise an onboarding invoice against a client and
//                                       send them a link to their quote page.
//   action 'invoice-void'           -> cancel an unpaid invoice.
//   action 'billing-detail'         -> one client's invoice, subscription and the month
//                                       history read live from Stripe.
//   action 'create-account'         -> create a full client account (auth user +
//                                       profile + beacon tenant + enquiries
//                                       collection + owner membership), inviting
//                                       the client to set their own password.
//   action 'create-crm'             -> create an additional Beacon CRM/tenant
//                                       for an existing client.
//   action 'client-record-write'    -> write to a client's account/profile record.
//   action 'list-accounts'          -> list recently created client accounts.
//   action 'client-detail'          -> one client's full profile + their Beacon
//                                       tenant, plan and CRM counts.
//   action 'client-enquiries'       -> that client's enquiries, so an admin can
//                                       open a client's CRM from the portal.
//   action 'set-tenant-comp'        -> set a tenant's comp/plan override flags.
//
// POST { action?, access_token, ...(per-action fields) } -> 2xx/4xx/5xx { ... }

const PERMS = require("../js/portal-perms.js");
const { handleTeam, createPortalUser, sendSetPassword, handleTenantAdmin } = require("./_portal-team.js");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const body = req.body || {};
  const { action, access_token } = body;

  const ORIGIN =
    process.env.PORTAL_SITE_URL ||
    (req.headers &&
      (req.headers.origin ||
        (req.headers["x-forwarded-proto"] && req.headers.host
          ? req.headers["x-forwarded-proto"] + "://" + req.headers.host
          : null))) ||
    process.env.SITE_URL ||
    "https://www.web-ly.co.uk";

  const SK = process.env.PORTAL_STRIPE_SECRET_KEY;
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const ANON = process.env.SUPABASE_ANON_KEY;
  const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;

  // --- Auth: resolve the signed-in user. ---
  let user = null;
  if (access_token) {
    try {
      const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        headers: { apikey: ANON, Authorization: `Bearer ${access_token}` },
      });
      if (r.ok) user = await r.json();
    } catch {
      /* ignore — treated as not signed in below */
    }
  }
  if (!user || !user.id) {
    return res.status(401).json({ error: "Please sign in." });
  }

  // --- Is this user Web-ly staff? A flag now, not a gate: tenant-scoped actions
  //     below are reachable by a client's own owner too. ---
  let isAdmin = false;
  try {
    const ar = await fetch(
      `${SUPABASE_URL}/rest/v1/webly_admins?user_id=eq.${user.id}&select=id`,
      { headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` } }
    );
    if (ar.ok) {
      const rows = await ar.json();
      isAdmin = Array.isArray(rows) && rows.length > 0;
    }
  } catch {
    /* ignore — treated as not an admin */
  }

  // --- Shared helper: authenticated REST/auth-admin calls with the service key. ---
  const sb = (path, opts = {}) =>
    fetch(`${SUPABASE_URL}${path}`, {
      ...opts,
      headers: {
        apikey: SERVICE,
        Authorization: `Bearer ${SERVICE}`,
        "Content-Type": "application/json",
        ...(opts.headers || {}),
      },
    });

  // Actions that require Web-ly staff. The default action (absent / 'onboard-link')
  // is admin-only too, and is handled by the fall-through at the end.
  // NOTE: this Set documents which actions are admin-only; it is not itself the
  // enforcement mechanism. The gate is the unconditional `if (!isAdmin)` below,
  // which is the safer construction — do not switch to checking membership here.
  const ADMIN_ACTIONS = new Set([
    "create-account", "create-crm", "client-record-write", "client-record-delete",
    "list-accounts", "client-detail", "client-enquiries", "set-tenant-comp",
    // Archive/restore/export/delete a client's CRM. Deliberately admin-only —
    // NOT in TENANT_ACTIONS below — a client must never reach these against
    // their own tenant. See the block comment above handleTenantAdmin in
    // _portal-team.js for why they cannot share tenantAccess()'s resolution.
    "tenant-archive", "tenant-restore", "tenant-export", "tenant-delete",
  ]);
  // Actions a tenant's own people may run against their own tenant.
  const TENANT_ACTIONS = new Set([
    "team-list", "team-add", "team-perms", "team-remove",
    "team-resend", "settings-save", "branding-save",
  ]);

  const isUuid = (v) => /^[0-9a-f-]{36}$/i.test(String(v || ""));

  // May this user act on this tenant? Web-ly staff may act on any; otherwise the
  // caller must be the tenant's owner, or hold the 'settings' area on it. The
  // tenant is resolved server-side and returned, so no handler ever trusts the
  // browser's claim about which tenant it is in.
  const tenantAccess = async (tenantId) => {
    if (!isUuid(tenantId)) return { ok: false, status: 400, error: "A valid tenant id is required." };
    const tr = await sb(`/rest/v1/beacon_tenants?id=eq.${tenantId}&select=id,name,slug,plan,flags,owner_id`);
    const rows = tr.ok ? await tr.json().catch(() => null) : null;
    const tenant = Array.isArray(rows) ? rows[0] : null;
    if (!tenant) return { ok: false, status: 404, error: "That CRM no longer exists." };
    if (isAdmin) return { ok: true, tenant };
    if (tenant.owner_id === user.id) return { ok: true, tenant };
    const mr = await sb(
      `/rest/v1/beacon_members?tenant_id=eq.${tenantId}&user_id=eq.${user.id}&select=perms`
    );
    const mRows = mr.ok ? await mr.json().catch(() => null) : null;
    const member = Array.isArray(mRows) ? mRows[0] : null;
    if (member && PERMS.hasArea(member.perms, "settings")) return { ok: true, tenant };
    return { ok: false, status: 403, error: "You do not have access to this CRM's settings." };
  };

  if (TENANT_ACTIONS.has(action)) {
    // The gate is enforced HERE, not delegated to the callee. handleTeam receives an
    // already-resolved tenant and the RLS-bypassing service-role `sb`, so a handler
    // added later cannot forget to check and drive a service-role query against an
    // arbitrary body.tenant_id.
    const access = await tenantAccess(body.tenant_id);
    if (!access.ok) return res.status(access.status).json({ error: access.error });
    return handleTeam({ res, body, sb, action, user, isAdmin, tenant: access.tenant, ORIGIN });
  }
  if (!isAdmin) {
    return res.status(403).json({ error: "Admin access required." });
  }

  // --- Branch on action. ---
  if (action === "create-account") {
    return handleCreateAccount({ res, body, sb, ORIGIN });
  }
  if (action === "create-crm") {
    return handleCreateCrm({ res, body, sb });
  }
  if (action === "client-record-delete") {
    return handleClientRecordDelete({ res, body, sb });
  }
  if (action === "client-record-write") {
    return handleClientRecordWrite({ res, body, sb });
  }
  if (action === "list-accounts") {
    return handleListAccounts({ res, sb });
  }
  if (action === "client-detail") {
    return handleClientDetail({ res, body, sb });
  }
  if (action === "client-enquiries") {
    return handleClientEnquiries({ res, body, sb });
  }
  if (action === "set-tenant-comp") {
    return handleSetTenantComp({ res, body, sb });
  }
  if (
    action === "tenant-archive" ||
    action === "tenant-restore" ||
    action === "tenant-export" ||
    action === "tenant-delete"
  ) {
    // Reached this line only after the unconditional `if (!isAdmin)` gate
    // above — a tenant's own owner can never get here, unlike the
    // TENANT_ACTIONS branch further up which deliberately admits them.
    return handleTenantAdmin({ res, body, sb, action });
  }
  if (action === "invoice-send") {
    return handleInvoiceSend({ res, body, sb, ORIGIN, SK });
  }
  if (action === "invoice-void") {
    return handleInvoiceVoid({ res, body, sb, SK });
  }
  if (action === "billing-detail") {
    return handleBillingDetail({ res, body, sb, SK });
  }
  // Unrecognised, or absent. This used to fall through to the payment-link generator,
  // which made a typo mint a live payment link attached to nobody. Every action is now
  // named explicitly and anything else is refused.
  return res.status(400).json({ error: "Unknown action." });
};

// ---------------------------------------------------------------------------
// action: 'create-account'
// ---------------------------------------------------------------------------
async function handleCreateAccount({ res, body, sb, ORIGIN }) {
  const businessName = (body.businessName || "").toString().trim();
  // Lowercased for the same reason teamAdd lowercases it: createPortalUser's
  // duplicate-detection fallback (the profiles lookup) filters with `email=eq.`,
  // which is case-sensitive in Postgres — a mixed-case address could otherwise
  // miss that lookup and surface a confusing 500 instead of the clean 409 below.
  const email = (body.email || "").toString().trim().toLowerCase();
  const firstName = (body.firstName || "").toString().trim();
  const lastName = (body.lastName || "").toString().trim();
  const phone = (body.phone || "").toString().trim();
  const plan = (body.plan || "").toString().trim();

  // --- Validate. ---
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  if (!email || !emailOk) return res.status(400).json({ error: "A valid email is required." });
  if (!businessName) return res.status(400).json({ error: "Business name is required." });
  if (plan !== "maintenance" && plan !== "max") {
    return res.status(400).json({ error: "Plan must be 'maintenance' or 'max'." });
  }

  // Same mechanism as team-add: no password is ever minted for the admin to hand
  // over. createPortalUser gives the account an unusable random password (valid,
  // but never returned or logged) and sendSetPassword below is the only way in.
  const step = (name, detail) => {
    const e = new Error(name);
    e.step = name;
    e.detail = detail;
    return e;
  };
  const slugify = (s) =>
    String(s || "")
      .toLowerCase()
      .trim()
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "client";
  const rand = () => Math.random().toString(36).slice(2, 6);

  // Find a slug/username not already taken (append a short suffix if needed).
  const uniqueValue = async (table, column, base) => {
    let candidate = base;
    for (let i = 0; i < 6; i++) {
      const r = await sb(
        `/rest/v1/${table}?${column}=eq.${encodeURIComponent(candidate)}&select=id`
      );
      if (r.ok) {
        const rows = await r.json().catch(() => null);
        if (!Array.isArray(rows) || rows.length === 0) return candidate;
      }
      candidate = `${base}-${rand()}`;
    }
    return `${base}-${rand()}${rand()}`;
  };

  // Roll back only what THIS call created, in reverse order (best-effort).
  //
  // `ownUser` guards the auth-user delete: deleting a user cascades to every
  // beacon_tenant they own (and its collections, records, members), so this must
  // never run against an account we merely found. Both ids are shape-checked —
  // a malformed id would otherwise become an unfiltered DELETE path.
  const isUuid = (v) => /^[0-9a-f-]{36}$/i.test(String(v || ""));
  const rollback = async (userId, tenantId, ownUser) => {
    if (isUuid(tenantId)) {
      await sb(`/rest/v1/beacon_members?tenant_id=eq.${tenantId}`, { method: "DELETE" }).catch(() => {});
      await sb(`/rest/v1/beacon_collections?tenant_id=eq.${tenantId}`, { method: "DELETE" }).catch(() => {});
      await sb(`/rest/v1/beacon_branding?tenant_id=eq.${tenantId}`, { method: "DELETE" }).catch(() => {});
      await sb(`/rest/v1/beacon_tenants?id=eq.${tenantId}`, { method: "DELETE" }).catch(() => {});
    }
    if (isUuid(userId) && ownUser) {
      await sb(`/rest/v1/profiles?id=eq.${userId}`, { method: "DELETE" }).catch(() => {});
      await sb(`/auth/v1/admin/users/${userId}`, { method: "DELETE" }).catch(() => {});
    }
  };

  // Steps a–e: fully created, or rolled back to nothing. Nothing is created before
  // this try, so a throw here needs no rollback — the isUuid guards below make that
  // safe regardless.
  let newUserId, createdUser = false;
  let tenantId = null;
  let slug = null;
  try {
    // (a) Create the auth user, or detect that the email already has one.
    //
    //     ORDER MATTERS. createPortalUser calls admin-create FIRST, never
    //     /auth/v1/invite first: invite is an UPSERT — for an email that already
    //     exists it returns 200 with the EXISTING user's id and no "already exists"
    //     signal. This function's rollback deletes the returned user id, and
    //     beacon_tenants.owner_id is ON DELETE CASCADE, so an invite-first flow
    //     could delete a real user and every tenant they own if any later step
    //     failed. Admin-create 422s on a duplicate instead, so an existing account
    //     is reported (409) and never touched.
    let created;
    try {
      created = await createPortalUser({ sb, email, firstName, lastName, businessName });
    } catch (e) {
      throw step("auth-create", String(e.message || e));
    }
    // Unlike team-add, an existing email here is refused rather than reused: this
    // action creates a *client account*, and creating one for an email that already
    // has one is a mistake — whereas team-add adding an existing person to a second
    // CRM is a legitimate, everyday operation. Nothing was created, so no rollback.
    if (!created.created) {
      return res.status(409).json({ error: "An account with this email already exists." });
    }
    newUserId = created.userId;
    createdUser = true;

    // (b) profiles — username is NOT NULL + UNIQUE, so derive a unique one.
    const usernameBase = slugify(email.split("@")[0]) || slugify(businessName) || "user";
    const username = await uniqueValue("profiles", "username", usernameBase);
    const pRes = await sb(`/rest/v1/profiles`, {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({
        id: newUserId,
        username,
        email,
        first_name: firstName,
        last_name: lastName,
        phone,
        business_name: businessName,
      }),
    });
    if (!pRes.ok) throw step("profiles", await pRes.text().catch(() => ""));

    // NOTE: client accounts are now created WITHOUT a CRM. Provisioning the Beacon
    // workspace (tenant + enquiries collection + owner membership) is a deliberate,
    // separate step — the 'create-crm' action, triggered from the client's profile.
    // This keeps "add a client" cheap, and means a rollback here has no tenant to
    // cascade through.

    // (c) Seed a manual enquiry in Web-ly's OWN agency inbox so the new client shows up
    //     immediately in the admin's Enquiries and on the Clients page. Best-effort only:
    //     a failure here must never fail creation or trigger a rollback.
    try {
      const agencySlug = process.env.BEACON_TENANT_SLUG || "beacon-demo";
      const enquiriesKey = process.env.BEACON_ENQUIRIES_COLLECTION || "enquiries";
      const atRes = await sb(`/rest/v1/beacon_tenants?slug=eq.${encodeURIComponent(agencySlug)}&select=id`);
      const agencyTenant = atRes.ok ? (await atRes.json().catch(() => []))[0] : null;
      if (agencyTenant && agencyTenant.id) {
        const acRes = await sb(
          `/rest/v1/beacon_collections?tenant_id=eq.${agencyTenant.id}&key=eq.${encodeURIComponent(enquiriesKey)}&select=id`
        );
        const agencyColl = acRes.ok ? (await acRes.json().catch(() => []))[0] : null;
        if (agencyColl && agencyColl.id) {
          const fullName = [firstName, lastName].filter(Boolean).join(" ").trim() || businessName;
          await sb(`/rest/v1/beacon_records`, {
            method: "POST",
            headers: { Prefer: "return=minimal" },
            body: JSON.stringify({
              tenant_id: agencyTenant.id,
              collection_id: agencyColl.id,
              status: "new",
              data: {
                name: fullName,
                business_name: businessName,
                email,
                phone,
                source: "Manual entry",
                message: `Client added via the portal — ${businessName}. CRM not created yet.`,
                status: "new",
              },
            }),
          });
        }
      }
    } catch (_) {
      /* convenience only — the client account itself is already created */
    }

    // A failed send must never roll back a created account — the row is already
    // real, and Settings → People → Resend is the remedy. That is why this call
    // sits after every step that can still throw, not before.
    const emailed = await sendSetPassword({ sb, email, ORIGIN });

    return res.status(200).json({
      ok: true,
      account: {
        user_id: newUserId,
        email,
        business_name: businessName,
        tenant_id: tenantId,
        slug,
        plan,
        emailed,
      },
    });
  } catch (err) {
    await rollback(newUserId, tenantId, createdUser);
    return res.status(500).json({
      error: `Account creation failed at step '${err.step || "unknown"}'. Rolled back — no partial account was left.`,
      detail: typeof err.detail === "string" ? err.detail.slice(0, 500) : undefined,
    });
  }
}

// ---------------------------------------------------------------------------
// What a client BOUGHT, as beacon_tenants.flags.paid. Mirrors billingFor() in
// client-dashboard.html: a product is on if the plan bundles it, they bought it, or we
// comped it — and paid beats comped for pricing, so nobody is charged and shown £0.
//
// On Max, seo and beacon are recorded false: the plan bundles them, they were not bought
// separately, and recording them true would imply add-on charges nobody paid.
//
// NOTE: api/portal-webhook.js carries an identical copy. These are separate serverless
// functions with no shared module; if you change one, change the other.
// ---------------------------------------------------------------------------
// How long a client has to put a failed payment right before we are told about it.
// Stripe's own retry schedule must be configured to match (Revenue Recovery -> Retries,
// spanning 14 days, ending in "Mark the subscription as unpaid") — that is what actually
// fires the event. This constant only drives the countdown we show.
const DUNNING_DAYS = 14;

// One client's payment standing, from their newest invoice and their subscription.
// Used by both 'list-accounts' and 'billing-detail' so a row and a profile can never
// disagree about whether someone has paid.
function billingStanding(invoice, sub) {
  if (!invoice) return { state: "none" };
  if (invoice.status !== "paid") return { state: "unpaid", since: invoice.sent_at || null };

  const s = sub && sub.status;
  if (sub && sub.past_due_since) {
    const started = Date.parse(sub.past_due_since);
    const elapsed = Number.isFinite(started) ? (Date.now() - started) / 86400000 : 0;
    return {
      state: "overdue",
      since: sub.past_due_since,
      days_left: Math.max(0, Math.ceil(DUNNING_DAYS - elapsed)),
    };
  }
  if (s === "past_due" || s === "unpaid") return { state: "overdue", days_left: null };
  if (s === "canceled") return { state: "cancelled" };
  return { state: "paid", since: invoice.paid_at || null };
}

function paidEntitlements(purchased) {
  const p = purchased && typeof purchased === "object" ? purchased : {};
  const isMax = p.plan === "max";
  const n = parseInt(p.mailbox, 10);
  return {
    seo: !isMax && !!p.seo,
    beacon: !isMax && !!p.beacon,
    mailbox: Math.max(0, Math.min(20, isNaN(n) ? 0 : n)),
  };
}

// ---------------------------------------------------------------------------
// action: 'create-crm'
//   Provision a Beacon CRM (tenant + enquiries collection + owner membership) for an
//   EXISTING client account. This is the deliberate second step after 'create-account'.
//   Idempotent: if the user already owns a tenant, that tenant is returned unchanged.
//   Rollback here only ever deletes the tenant it just made — never the auth user.
// ---------------------------------------------------------------------------
async function handleCreateCrm({ res, body, sb }) {
  const userId = (body.user_id || "").toString().trim();
  const isUuid = (v) => /^[0-9a-f-]{36}$/i.test(String(v || ""));
  if (!isUuid(userId)) return res.status(400).json({ error: "A valid client is required." });

  // What the client actually bought, if they were invoiced and paid before their CRM
  // existed — which is the normal order. The tenant is seeded from it, so a client who
  // paid for Sentinel gets Sentinel the moment their CRM appears rather than hitting the
  // paywall. An explicit `plan` in the body still wins; nothing else can set flags.paid.
  let paidFlags = null;
  let paidPlan = null;
  try {
    const ir = await sb(
      `/rest/v1/portal_invoices?user_id=eq.${userId}&status=eq.paid` +
        `&select=plan,purchased&order=paid_at.desc&limit=1`
    );
    const inv = ir.ok ? (await ir.json().catch(() => []))[0] : null;
    if (inv) {
      const p = inv.purchased && typeof inv.purchased === "object" ? inv.purchased : {};
      paidPlan = p.plan === "max" || p.plan === "maintenance" ? p.plan : inv.plan;
      paidFlags = paidEntitlements(p);
    }
  } catch (_) {
    /* seeding is a convenience — never block CRM creation on it */
  }

  const planRaw = (body.plan || paidPlan || "maintenance").toString().trim();
  const plan = planRaw === "max" ? "max" : "maintenance";

  const slugify = (s) =>
    String(s || "").toLowerCase().trim().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "client";
  const rand = () => Math.random().toString(36).slice(2, 6);
  const uniqueValue = async (table, column, base) => {
    let candidate = base;
    for (let i = 0; i < 6; i++) {
      const r = await sb(`/rest/v1/${table}?${column}=eq.${encodeURIComponent(candidate)}&select=id`);
      if (r.ok) {
        const rows = await r.json().catch(() => null);
        if (!Array.isArray(rows) || rows.length === 0) return candidate;
      }
      candidate = `${base}-${rand()}`;
    }
    return `${base}-${rand()}${rand()}`;
  };

  // Business name for the tenant comes from the client's profile.
  const pr = await sb(`/rest/v1/profiles?id=eq.${userId}&select=business_name,first_name,last_name,email`);
  const prof = pr.ok ? (await pr.json().catch(() => []))[0] : null;
  if (!prof) return res.status(404).json({ error: "No client profile found for that account." });
  const businessName =
    (prof.business_name || [prof.first_name, prof.last_name].filter(Boolean).join(" ").trim() || prof.email || "Client").trim();

  // Idempotent: never make a second tenant for a user who already owns one.
  try {
    const ex = await sb(`/rest/v1/beacon_tenants?owner_id=eq.${userId}&select=id,slug,plan,name&limit=1`);
    if (ex.ok) {
      const rows = await ex.json().catch(() => []);
      if (Array.isArray(rows) && rows[0]) {
        return res.status(200).json({ ok: true, alreadyExisted: true, tenant: rows[0] });
      }
    }
  } catch (_) {
    /* fall through and attempt creation */
  }

  let tenantId = null;
  try {
    const slug = await uniqueValue("beacon_tenants", "slug", slugify(businessName));
    const tenantRow = { owner_id: userId, name: businessName, slug, plan };
    if (paidFlags) tenantRow.flags = { paid: paidFlags };
    const tRes = await sb(`/rest/v1/beacon_tenants`, {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(tenantRow),
    });
    if (!tRes.ok) throw new Error("beacon_tenants: " + (await tRes.text().catch(() => "")));
    const tRows = await tRes.json().catch(() => null);
    tenantId = Array.isArray(tRows) ? tRows[0] && tRows[0].id : tRows && tRows.id;
    if (!tenantId) throw new Error("beacon_tenants: no id returned");

    const cRes = await sb(`/rest/v1/beacon_collections`, {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ tenant_id: tenantId, key: "enquiries", label: "Enquiries", notify_on_new: true, fields: [] }),
    });
    if (!cRes.ok) throw new Error("beacon_collections: " + (await cRes.text().catch(() => "")));

    // The beacon_tenants AFTER INSERT trigger already adds the owner membership; upsert to be sure.
    const mRes = await sb(`/rest/v1/beacon_members?on_conflict=tenant_id,user_id`, {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ tenant_id: tenantId, user_id: userId, role: "owner" }),
    });
    if (!mRes.ok) throw new Error("beacon_members: " + (await mRes.text().catch(() => "")));

    return res.status(200).json({ ok: true, tenant: { id: tenantId, slug, plan, name: businessName } });
  } catch (err) {
    // Roll back ONLY the tenant we just made (cascades to its collection + membership). Never the user.
    if (isUuid(tenantId)) {
      await sb(`/rest/v1/beacon_members?tenant_id=eq.${tenantId}`, { method: "DELETE" }).catch(() => {});
      await sb(`/rest/v1/beacon_collections?tenant_id=eq.${tenantId}`, { method: "DELETE" }).catch(() => {});
      await sb(`/rest/v1/beacon_tenants?id=eq.${tenantId}`, { method: "DELETE" }).catch(() => {});
    }
    return res.status(500).json({ error: "Could not create the CRM: " + String(err.message || "unknown").slice(0, 300) });
  }
}

// ---------------------------------------------------------------------------
// action: 'client-record-write'
//   Create or amend a lead in a client's enquiries collection. Web-ly admins are
//   deliberately NOT members of client tenants, so RLS blocks a direct write while
//   impersonating — this is the service-key path, always scoped by tenant_id.
//   With record_id it updates that lead; without one it creates a new lead.
// ---------------------------------------------------------------------------
async function handleClientRecordWrite({ res, body, sb }) {
  const isUuid = (v) => /^[0-9a-f-]{36}$/i.test(String(v || ""));
  const tenantId = (body.tenant_id || "").toString().trim();
  const recordId = (body.record_id || "").toString().trim();
  const data = body.data && typeof body.data === "object" ? body.data : null;
  // Whitelisted so a caller can never write an arbitrary string into the status column —
  // the client reads these back to pick a badge, and tasks share this column with
  // 'open'/'done', so a stray value would render as an unknown state in both places.
  const STATUSES = ["new", "contacted", "won", "lost"];
  const status = STATUSES.includes(String(body.status || "")) ? String(body.status) : null;
  if (!isUuid(tenantId)) return res.status(400).json({ error: "A valid client workspace is required." });
  if (!data) return res.status(400).json({ error: "Lead details are required." });

  try {
    if (recordId) {
      if (!isUuid(recordId)) return res.status(400).json({ error: "Invalid lead reference." });
      // tenant_id in the filter is the security boundary — never patch by id alone.
      const r = await sb(`/rest/v1/beacon_records?id=eq.${recordId}&tenant_id=eq.${tenantId}`, {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(status ? { data, status } : { data }),
      });
      if (!r.ok) throw new Error(await r.text().catch(() => ""));
      const rows = await r.json().catch(() => []);
      if (!Array.isArray(rows) || !rows.length) {
        return res.status(404).json({ error: "That lead no longer exists in this workspace." });
      }
      return res.status(200).json({ ok: true, record: rows[0] });
    }

    const key = process.env.BEACON_ENQUIRIES_COLLECTION || "enquiries";
    const cr = await sb(
      `/rest/v1/beacon_collections?tenant_id=eq.${tenantId}&key=eq.${encodeURIComponent(key)}&select=id`
    );
    const coll = cr.ok ? (await cr.json().catch(() => []))[0] : null;
    if (!coll || !coll.id) return res.status(404).json({ error: "That client has no enquiries collection yet." });

    const r = await sb(`/rest/v1/beacon_records`, {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        tenant_id: tenantId,
        collection_id: coll.id,
        data,
        status: status || data.status || "new",
      }),
    });
    if (!r.ok) throw new Error(await r.text().catch(() => ""));
    const rows = await r.json().catch(() => []);
    return res.status(200).json({ ok: true, record: Array.isArray(rows) ? rows[0] : rows });
  } catch (err) {
    return res.status(500).json({ error: "Could not save the lead: " + String(err.message || "unknown").slice(0, 300) });
  }
}

// ---------------------------------------------------------------------------
// action: 'client-record-delete'
//   Remove one lead from a client's CRM while Web-ly is impersonating it. Same
//   reason as client-record-write for needing the service key: admins are not
//   members of client tenants, so RLS blocks the direct DELETE.
//
//   tenant_id is in the filter, not just validated — it is the security boundary.
//   Deleting by id alone would let a mis-scoped call reach another tenant's row,
//   and there is NO Point-in-Time Recovery on this project, so a wrong delete is
//   permanent. The 404 below is deliberate: a filter that matched nothing means
//   the record is not in the tenant the caller claimed, which is a failure worth
//   surfacing rather than reporting as a no-op success.
// ---------------------------------------------------------------------------
async function handleClientRecordDelete({ res, body, sb }) {
  const isUuid = (v) => /^[0-9a-f-]{36}$/i.test(String(v || ""));
  const tenantId = (body.tenant_id || "").toString().trim();
  const recordId = (body.record_id || "").toString().trim();
  if (!isUuid(tenantId)) return res.status(400).json({ error: "A valid client workspace is required." });
  if (!isUuid(recordId)) return res.status(400).json({ error: "Invalid lead reference." });

  try {
    const r = await sb(`/rest/v1/beacon_records?id=eq.${recordId}&tenant_id=eq.${tenantId}`, {
      method: "DELETE",
      headers: { Prefer: "return=representation" },
    });
    if (!r.ok) throw new Error(await r.text().catch(() => ""));
    const rows = await r.json().catch(() => []);
    if (!Array.isArray(rows) || !rows.length) {
      return res.status(404).json({ error: "That lead no longer exists in this workspace." });
    }
    return res.status(200).json({ ok: true, deleted: rows.length });
  } catch (err) {
    return res.status(500).json({ error: "Could not delete the lead: " + String(err.message || "unknown").slice(0, 300) });
  }
}

// ---------------------------------------------------------------------------
// action: 'list-accounts'
// ---------------------------------------------------------------------------
async function handleListAccounts({ res, sb }) {
  try {
    const r = await sb(
      `/rest/v1/profiles?is_admin=not.is.true` +
        `&select=id,email,username,business_name,first_name,last_name,phone,created_at` +
        `&order=created_at.desc&limit=50`
    );
    if (!r.ok) {
      return res.status(500).json({ error: "Failed to list accounts." });
    }
    const accounts = await r.json();
    const list = Array.isArray(accounts) ? accounts : [];

    // Attach each client's CRM (the tenant they own) so the switcher can jump
    // straight in without a round-trip per client.
    if (list.length) {
      const ids = list.map((a) => a.id).join(",");
      // archived_at travels WITH the tenant rather than being filtered out here —
      // the UI needs it to tell an admin their client is archived and offer Restore
      // (design §3.5); it is the front end's job (client-dashboard.html) to hide an
      // archived tenant from the switcher and the everyday client-list browse, not
      // this query's job to make it invisible outright (that would also hide the
      // one route back to Restore). See the archived-tenant filtering comments in
      // renderBizSwitcher()/paintClientList()/resolvePrimaryTenant().
      const tr = await sb(
        `/rest/v1/beacon_tenants?owner_id=in.(${ids})&select=id,name,slug,plan,flags,owner_id,archived_at`
      );
      const tenants = tr.ok ? await tr.json() : [];
      const byOwner = {};
      (Array.isArray(tenants) ? tenants : []).forEach((t) => {
        if (!byOwner[t.owner_id]) byOwner[t.owner_id] = t;
      });
      list.forEach((a) => {
        const t = byOwner[a.id];
        a.tenant_id = t ? t.id : null;
        a.tenant_name = t ? t.name : null;
        a.tenant_slug = t ? t.slug : null;
        a.tenant_plan = t ? t.plan : null;
        // Comped products are an entitlement like the plan is — the switcher and the
        // client profile both gate on them, so they travel with it.
        a.tenant_flags = t ? t.flags || {} : null;
        a.tenant_archived_at = t ? t.archived_at || null : null;
      });

      // Payment standing for the whole list in two queries, not two per client. The
      // badge is: no invoice -> nothing; invoice sent -> unpaid; paid -> follow the
      // subscription, so a decline six months later still shows red.
      const ir = await sb(
        `/rest/v1/portal_invoices?user_id=in.(${ids})&status=in.(sent,paid)` +
          `&select=user_id,status,paid_at,sent_at&order=created_at.desc`
      );
      const invoices = ir.ok ? await ir.json().catch(() => []) : [];
      const invByUser = {};
      (Array.isArray(invoices) ? invoices : []).forEach((i) => {
        if (!invByUser[i.user_id]) invByUser[i.user_id] = i;   // newest wins
      });

      const subr = await sb(
        `/rest/v1/portal_subscriptions?user_id=in.(${ids})&select=user_id,status,past_due_since`
      );
      const subs = subr.ok ? await subr.json().catch(() => []) : [];
      const subByUser = {};
      (Array.isArray(subs) ? subs : []).forEach((s) => (subByUser[s.user_id] = s));

      list.forEach((a) => {
        const inv = invByUser[a.id];
        const sub = subByUser[a.id];
        a.billing = billingStanding(inv, sub);
      });
    }
    return res.status(200).json({ accounts: list });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

// ---------------------------------------------------------------------------
// action: 'client-detail' — one client's profile plus the Beacon tenant they own
// (beacon_tenants.owner_id = profiles.id), their plan and CRM counts.
// body: { user_id }
// ---------------------------------------------------------------------------
async function handleClientDetail({ res, body, sb }) {
  const userId = (body.user_id || "").toString().trim();
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    return res.status(400).json({ error: "A valid client id is required." });
  }
  try {
    const pr = await sb(
      `/rest/v1/profiles?id=eq.${userId}` +
        `&select=id,email,username,business_name,first_name,last_name,phone,created_at,client_tag`
    );
    const prof = pr.ok ? (await pr.json())[0] : null;
    if (!prof) return res.status(404).json({ error: "Client not found." });

    // The tenant this client owns — their CRM.
    const tr = await sb(
      `/rest/v1/beacon_tenants?owner_id=eq.${userId}&select=id,name,slug,plan,flags,created_at&order=created_at.asc`
    );
    const tenant = tr.ok ? (await tr.json())[0] || null : null;

    let counts = { enquiries: 0, tasks: 0, devices: 0 };
    if (tenant) {
      const cr = await sb(`/rest/v1/beacon_collections?tenant_id=eq.${tenant.id}&select=id,key`);
      const cols = cr.ok ? await cr.json() : [];
      const byKey = {};
      cols.forEach((c) => (byKey[c.key] = c.id));
      const countIn = async (collId) => {
        if (!collId) return 0;
        const r = await sb(`/rest/v1/beacon_records?collection_id=eq.${collId}&select=id`, {
          headers: { Prefer: "count=exact", Range: "0-0" },
        });
        const cr2 = r.headers.get("content-range") || "";
        const n = parseInt(cr2.split("/")[1], 10);
        return isNaN(n) ? 0 : n;
      };
      counts.enquiries = await countIn(byKey.enquiries);
      counts.tasks = await countIn(byKey.tasks);
      const dr = await sb(`/rest/v1/beacon_devices?tenant_id=eq.${tenant.id}&select=id`, {
        headers: { Prefer: "count=exact", Range: "0-0" },
      });
      const dcr = dr.headers.get("content-range") || "";
      const dn = parseInt(dcr.split("/")[1], 10);
      counts.devices = isNaN(dn) ? 0 : dn;
    }
    return res.status(200).json({ client: prof, tenant, counts });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

// ---------------------------------------------------------------------------
// action: 'set-tenant-comp' — give a client a product free of charge, or take it
// back. Comps are entitlements Web-ly grants directly: the product switches fully
// on, shows on the client's plan as included at £0, and never reaches Stripe.
//
// They live in beacon_tenants.flags.comp so a new one is an UPDATE, not a deploy:
//   { "comp": { "beacon": true, "seo": false, "mailbox": 2 } }
//
// body: { tenant_id, comp: { beacon?, seo?, mailbox? } }
// ---------------------------------------------------------------------------
async function handleSetTenantComp({ res, body, sb }) {
  const tenantId = (body.tenant_id || "").toString().trim();
  // Shape-check before this id is ever interpolated into a PostgREST filter.
  if (!/^[0-9a-f-]{36}$/i.test(tenantId)) {
    return res.status(400).json({ error: "A valid CRM id is required." });
  }
  const incoming = body.comp && typeof body.comp === "object" ? body.comp : null;
  if (!incoming) return res.status(400).json({ error: "Nothing to change." });

  // Only these keys, only these shapes. The mailbox ceiling matches the Plans UI.
  const patch = {};
  if ("beacon" in incoming) patch.beacon = !!incoming.beacon;
  if ("seo" in incoming) patch.seo = !!incoming.seo;
  if ("mailbox" in incoming) {
    const n = parseInt(incoming.mailbox, 10);
    patch.mailbox = Math.max(0, Math.min(20, isNaN(n) ? 0 : n));
  }
  if (!Object.keys(patch).length) {
    return res.status(400).json({ error: "No recognised products to change." });
  }

  try {
    // Read-merge-write: flags is shared with any other per-tenant switch, so a comp
    // change must never replace the whole object.
    const cur = await sb(`/rest/v1/beacon_tenants?id=eq.${tenantId}&select=id,flags`);
    const row = cur.ok ? (await cur.json())[0] : null;
    if (!row) return res.status(404).json({ error: "That CRM no longer exists." });

    const flags = row.flags && typeof row.flags === "object" ? row.flags : {};
    const comp = { ...(flags.comp || {}), ...patch };
    const next = { ...flags, comp };

    const up = await sb(`/rest/v1/beacon_tenants?id=eq.${tenantId}`, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ flags: next }),
    });
    if (!up.ok) {
      return res.status(500).json({ error: "Could not save that change." });
    }
    const saved = (await up.json())[0] || {};
    return res.status(200).json({ flags: saved.flags || next, comp });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

// ---------------------------------------------------------------------------
// action: 'client-enquiries' — the client's own CRM inbox, read with the service
// key so an admin can view it without being a member of the client's tenant.
// body: { tenant_id }
// ---------------------------------------------------------------------------
async function handleClientEnquiries({ res, body, sb }) {
  const tenantId = (body.tenant_id || "").toString().trim();
  if (!/^[0-9a-f-]{36}$/i.test(tenantId)) {
    return res.status(400).json({ error: "A valid tenant id is required." });
  }
  try {
    const cr = await sb(
      `/rest/v1/beacon_collections?tenant_id=eq.${tenantId}&key=eq.enquiries&select=id`
    );
    const cols = cr.ok ? await cr.json() : [];
    if (!cols.length) return res.status(200).json({ enquiries: [] });
    const rr = await sb(
      `/rest/v1/beacon_records?collection_id=eq.${cols[0].id}` +
        `&select=id,data,status,created_at&order=created_at.desc&limit=100`
    );
    const rows = rr.ok ? await rr.json() : [];
    return res.status(200).json({ enquiries: Array.isArray(rows) ? rows : [] });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

// The recurring plan prices. Checked at invoice time so a missing env var surfaces as a
// clear refusal here rather than a broken quote page in front of a client.
const PLAN_PRICE = () => ({
  maintenance: process.env.STRIPE_PRICE_MAINTENANCE,
  max: process.env.STRIPE_PRICE_MAX,
});

// ---------------------------------------------------------------------------
// action: 'invoice-send'
//   Raise the onboarding invoice for a client and send them their quote page.
//   The upfront fee is turned into a one-time Stripe price HERE, once, and the
//   invoice row stores its id — which is what makes the upfront amount unamendable
//   later: the quote page never sees a number it could change.
//
//   body: { user_id, setup_fee (POUNDS), plan:'maintenance'|'max',
//           addons:{ seo?, beacon?, mailbox? }, replace? }
// ---------------------------------------------------------------------------
async function handleInvoiceSend({ res, body, sb, ORIGIN, SK }) {
  const userId = (body.user_id || "").toString().trim();
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    return res.status(400).json({ error: "A valid client is required." });
  }

  const planRaw = (body.plan || "").toString().trim();
  const plan = planRaw === "max" ? "max" : planRaw === "maintenance" ? "maintenance" : null;
  if (!plan) return res.status(400).json({ error: "Choose Standard or Max." });
  if (!PLAN_PRICE()[plan]) {
    return res.status(400).json({ error: "That plan has no Stripe price configured." });
  }

  const fee = Number(body.setup_fee);
  if (!Number.isFinite(fee) || fee < 0) {
    return res.status(400).json({ error: "The upfront cost must be a number, 0 or more." });
  }
  const feePence = Math.round(fee * 100);

  const inAddons = body.addons && typeof body.addons === "object" ? body.addons : {};
  const mbox = parseInt(inAddons.mailbox, 10);
  // Max bundles Sentinel and Beacon, so they are never separately quoted on Max.
  const addons = {
    seo: plan === "maintenance" && !!inAddons.seo,
    beacon: plan === "maintenance" && !!inAddons.beacon,
    mailbox: Math.max(0, Math.min(20, Number.isFinite(mbox) ? mbox : 0)),
  };

  try {
    const pr = await sb(
      `/rest/v1/profiles?id=eq.${userId}&select=id,email,first_name,last_name,business_name`
    );
    const prof = pr.ok ? (await pr.json().catch(() => []))[0] : null;
    if (!prof) return res.status(404).json({ error: "Client not found." });
    if (!prof.email) {
      return res.status(400).json({ error: "That client has no email address to invoice." });
    }

    const businessName =
      (prof.business_name ||
        [prof.first_name, prof.last_name].filter(Boolean).join(" ").trim() ||
        prof.email).trim();

    // Already paid? Reissuing an invoice to someone who has paid is a mistake, not an
    // operation. Refuse rather than quietly take a second payment.
    const exr = await sb(
      `/rest/v1/portal_invoices?user_id=eq.${userId}&status=in.(sent,paid)` +
        `&select=id,token,status,setup_fee_pence,plan,addons,setup_price_id` +
        `&order=created_at.desc&limit=1`
    );
    const existing = exr.ok ? (await exr.json().catch(() => []))[0] : null;
    if (existing && existing.status === "paid") {
      return res.status(409).json({ error: "This client has already paid their invoice." });
    }
    // A live unpaid invoice exists. Without an explicit replace, hand back the link we
    // already sent so the UI can offer Resend — never mint a second live link silently.
    if (existing && !body.replace) {
      return res.status(200).json({
        reused: true,
        invoice_id: existing.id,
        url: `${ORIGIN}/quote/${existing.token}`,
      });
    }
    if (existing && body.replace) {
      await voidInvoice({ sb, SK, invoice: existing });
    }

    // The upfront fee as a one-time Stripe price. Skipped entirely when £0.
    let setupPriceId = null;
    if (feePence > 0) {
      const pform = new URLSearchParams();
      pform.set("currency", "gbp");
      pform.set("unit_amount", String(feePence));
      pform.set("product_data[name]", `Web-ly website setup — ${businessName}`);
      const prs = await fetch("https://api.stripe.com/v1/prices", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${SK}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: pform,
      });
      const price = await prs.json();
      if (price.error) return res.status(500).json({ error: price.error.message });
      setupPriceId = price.id;
    }

    const token = require("crypto").randomBytes(16).toString("hex");
    const expires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    const ins = await sb(`/rest/v1/portal_invoices`, {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        user_id: userId,
        token,
        setup_fee_pence: feePence,
        setup_price_id: setupPriceId,
        plan,
        addons,
        status: "sent",
        sent_at: new Date().toISOString(),
        expires_at: expires,
      }),
    });
    if (!ins.ok) {
      return res.status(500).json({ error: "Could not save the invoice." });
    }
    const invoice = (await ins.json().catch(() => []))[0] || {};
    const url = `${ORIGIN}/quote/${token}`;

    // The email is a convenience; the link is the deliverable. A send failure never
    // rolls the invoice back, because the link in the admin's hands already works.
    const mail = await sendQuoteEmail({
      to: prof.email,
      firstName: prof.first_name,
      businessName,
      url,
      feePence,
    });

    if (mail.sent) {
      await sb(`/rest/v1/portal_invoices?id=eq.${invoice.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ emailed_at: new Date().toISOString() }),
      }).catch(() => {});
    }

    return res.status(200).json({
      ok: true,
      invoice_id: invoice.id,
      url,
      email: prof.email,
      emailed: mail.sent,
      email_error: mail.sent ? undefined : mail.error,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

// Deactivate an unpaid invoice's Stripe price and mark the row void. Shared by
// 'invoice-void' and by the replace path of 'invoice-send'.
async function voidInvoice({ sb, SK, invoice }) {
  if (invoice.setup_price_id) {
    // Prices cannot be deleted, only deactivated — enough to stop it being reused.
    await fetch(`https://api.stripe.com/v1/prices/${invoice.setup_price_id}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${SK}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ active: "false" }),
    }).catch(() => {});
  }
  await sb(`/rest/v1/portal_invoices?id=eq.${invoice.id}&status=eq.sent`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ status: "void" }),
  }).catch(() => {});
}

// ---------------------------------------------------------------------------
// action: 'invoice-void' — cancel an unpaid invoice. body: { invoice_id }
// ---------------------------------------------------------------------------
async function handleInvoiceVoid({ res, body, sb, SK }) {
  const id = (body.invoice_id || "").toString().trim();
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: "A valid invoice is required." });
  }
  try {
    const r = await sb(`/rest/v1/portal_invoices?id=eq.${id}&select=id,status,setup_price_id`);
    const invoice = r.ok ? (await r.json().catch(() => []))[0] : null;
    if (!invoice) return res.status(404).json({ error: "That invoice no longer exists." });
    if (invoice.status === "paid") {
      return res.status(409).json({ error: "That invoice has been paid — it can't be cancelled here." });
    }
    await voidInvoice({ sb, SK, invoice });
    return res.status(200).json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

// ---------------------------------------------------------------------------
// action: 'billing-detail' — one client's standing. The month-by-month history is
// read live from Stripe rather than mirrored into a table, so it can never disagree
// with what actually happened. body: { user_id }
// ---------------------------------------------------------------------------
async function handleBillingDetail({ res, body, sb, SK }) {
  const userId = (body.user_id || "").toString().trim();
  if (!/^[0-9a-f-]{36}$/i.test(userId)) {
    return res.status(400).json({ error: "A valid client is required." });
  }
  try {
    const ir = await sb(
      `/rest/v1/portal_invoices?user_id=eq.${userId}&status=in.(sent,paid)` +
        `&select=*&order=created_at.desc&limit=1`
    );
    const invoice = ir.ok ? (await ir.json().catch(() => []))[0] || null : null;

    const sr = await sb(`/rest/v1/portal_subscriptions?user_id=eq.${userId}&select=*`);
    const sub = sr.ok ? (await sr.json().catch(() => []))[0] || null : null;

    let history = [];
    if (sub && sub.stripe_customer_id && SK) {
      try {
        const hr = await fetch(
          `https://api.stripe.com/v1/invoices?customer=${encodeURIComponent(sub.stripe_customer_id)}&limit=24`,
          { headers: { Authorization: `Bearer ${SK}` } }
        );
        const hj = await hr.json();
        history = (hj.data || []).map((i) => ({
          id: i.id,
          amount_pence: i.amount_due,
          paid: i.status === "paid",
          status: i.status,
          created: i.created,
          url: i.hosted_invoice_url || null,
        }));
      } catch {
        /* history is a nicety — the badge does not depend on it */
      }
    }

    return res.status(200).json({
      invoice,
      subscription: sub,
      history,
      billing: billingStanding(invoice, sub),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

// ---------------------------------------------------------------------------
// The quote email. Resend is not configured yet, so this degrades: with no key the
// caller is told the email did not send and shows the link for sending by hand.
// It never throws and it never blocks the invoice.
// ---------------------------------------------------------------------------
async function sendQuoteEmail({ to, firstName, businessName, url, feePence }) {
  const KEY = process.env.RESEND_API_KEY;
  const FROM = process.env.RESEND_FROM;
  if (!KEY || !FROM) return { sent: false, error: "Email is not configured yet." };

  const gbp = (p) => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: 0 });
  const hello = firstName ? `Hi ${escapeHtml(firstName)},` : "Hello,";
  const html = `
    <div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1a1a1a;max-width:520px">
      <p>${hello}</p>
      <p>Thanks for your time on the call. Here's your proposal for
         <strong>${escapeHtml(businessName)}</strong>.</p>
      ${feePence > 0 ? `<p>The upfront cost for the build is <strong>${gbp(feePence)}</strong>.</p>` : ""}
      <p>You can review it, adjust the monthly plan and extras to suit you, and pay securely here:</p>
      <p><a href="${url}" style="display:inline-block;background:#1a1a1a;color:#fff;text-decoration:none;padding:12px 22px;border-radius:6px;font-weight:600">View your proposal</a></p>
      <p style="font-size:14px;color:#666">Or copy this link: ${url}</p>
      <p>Any questions at all, just reply to this email.</p>
      <p>Web-ly</p>
    </div>`;

  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: FROM,
        to: [to],
        subject: `Your Web-ly proposal — ${businessName}`,
        html,
      }),
    });
    if (!r.ok) {
      const t = await r.text().catch(() => "");
      return { sent: false, error: `Resend returned ${r.status}. ${t.slice(0, 160)}` };
    }
    return { sent: true };
  } catch (err) {
    return { sent: false, error: String(err.message || "Could not reach Resend.") };
  }
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}
