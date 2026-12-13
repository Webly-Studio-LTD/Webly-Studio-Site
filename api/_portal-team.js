// Team and settings actions for the portal. NOT a Vercel function — the leading
// underscore excludes it from the function count, which matters because api/ is
// already at 12 functions against a Hobby cap of 12.
//
// Every handler here is reached only after portal-onboard-link.js has resolved the
// signed-in user and checked tenantAccess(), which returns the tenant row itself.
// Handlers scope every read and write to tenant.id — never to a body field.

async function handleTeam({ res, body, sb, action, user, isAdmin, tenant, ORIGIN }) {
  // Access was already resolved and enforced by the router; `tenant` is the real row.
  if (action === "team-list") return teamList({ res, sb, tenant });
  if (action === "team-add") return teamAdd({ res, body, sb, tenant, ORIGIN });
  if (action === "team-perms")  return teamPerms({ res, body, sb, tenant });
  if (action === "team-remove") return teamRemove({ res, body, sb, tenant });
  if (action === "team-resend") return teamResend({ res, body, sb, tenant, ORIGIN });
  if (action === "settings-save") return settingsSave({ res, body, sb, tenant });
  if (action === "branding-save") return brandingSave({ res, body, sb, tenant });

  return res.status(400).json({ error: `Unknown action '${action}'.` });
}

const isUuid = (v) => /^[0-9a-f-]{36}$/i.test(String(v || ""));

// A password nobody will ever know or use. The account must be valid for the
// recovery flow to work, but no credential is ever returned, shown or logged —
// the only way in is the set-password email. Because the account is created
// with email_confirm:true plus this password, it is a real working credential
// until the recipient sets their own — so it must come from a CSPRNG, not
// Math.random().
function unusablePassword() {
  const c = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*";
  const bytes = require("crypto").randomBytes(32);
  let s = "";
  for (let i = 0; i < 32; i++) s += c[bytes[i] % c.length];
  return s;
}

// Create the auth user, or report that it already existed.
//
// ORDER MATTERS: admin-create FIRST, never /auth/v1/invite. Invite is an UPSERT —
// for an existing email it returns 200 with THAT USER'S id and no duplicate
// signal, so an invite-first flow combined with rollback and
// beacon_tenants.owner_id ON DELETE CASCADE can delete a real user and every
// tenant they own. Admin-create 422s on a duplicate instead.
async function createPortalUser({ sb, email, firstName, lastName, businessName }) {
  const meta = {};
  if (firstName) meta.first_name = firstName;
  if (lastName) meta.last_name = lastName;
  if (businessName) meta.business_name = businessName;

  const cr = await sb(`/auth/v1/admin/users`, {
    method: "POST",
    body: JSON.stringify({
      email, password: unusablePassword(), email_confirm: true, user_metadata: meta,
    }),
  });

  if (cr.ok) {
    const cu = await cr.json().catch(() => ({}));
    const id = cu && (cu.id || (cu.user && cu.user.id));
    if (!id) throw new Error("auth-create: no user id returned");
    return { userId: id, created: true };
  }

  const cj = await cr.json().catch(() => ({}));
  const msg = (cj && (cj.msg || cj.message || cj.error_description || cj.error)) || "";
  const code = cj && (cj.error_code || cj.code);
  const duplicate = cr.status === 422 || code === "email_exists" || /already|registered|exist/i.test(msg);
  if (!duplicate) throw new Error("auth-create: " + (msg || `HTTP ${cr.status}`));

  // The person already has a login. Find them — do NOT create, do NOT error.
  // Adding an existing person to a second CRM is a legitimate operation.
  const fr = await sb(`/auth/v1/admin/users?filter=${encodeURIComponent(email)}`);
  const fj = fr.ok ? await fr.json().catch(() => null) : null;
  const list = (fj && (fj.users || fj)) || [];
  const found = Array.isArray(list)
    ? list.find((u) => String(u.email || "").toLowerCase() === email.toLowerCase())
    : null;
  if (found && found.id) return { userId: found.id, created: false };

  const pr = await sb(`/rest/v1/profiles?email=eq.${encodeURIComponent(email)}&select=id`);
  const pRows = pr.ok ? await pr.json().catch(() => null) : null;
  // profiles.email is NOT unique on this database — only trust this fallback when it
  // resolves to exactly one row, otherwise fall through to the throw below rather than
  // risk granting access on an ambiguous match.
  if (Array.isArray(pRows) && pRows.length === 1 && pRows[0] && pRows[0].id) {
    return { userId: pRows[0].id, created: false };
  }
  throw new Error("auth-create: the email is taken but the account could not be found");
}

// Fire the set-password email. Returns false rather than throwing: a created
// account must never be rolled back because an email did not send — the row shows
// as Invited and Resend is the remedy.
async function sendSetPassword({ sb, email, ORIGIN }) {
  try {
    // The redirect MUST be the `redirect_to` QUERY PARAMETER. GoTrue reads it from
    // there (or from a `redirect_to` underscore header); a `redirect-to` hyphenated
    // header is silently ignored, and the recipient lands on the Site URL root with a
    // recovery token in the fragment instead of on a set-password screen — with the
    // server still reporting success. That URL must also be on Supabase's redirect
    // allow-list or GoTrue discards it regardless.
    const r = await sb(`/auth/v1/recover?redirect_to=${encodeURIComponent(`${ORIGIN}/portal`)}`, {
      method: "POST",
      body: JSON.stringify({ email, gotrue_meta_security: {} }),
    });
    return r.ok;
  } catch {
    return false;
  }
}

// A username that is not already taken, derived from the email.
async function uniqueUsername({ sb, email }) {
  const base = String(email).split("@")[0].toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "user";
  const rand = () => Math.random().toString(36).slice(2, 6);
  let candidate = base;
  for (let i = 0; i < 6; i++) {
    const r = await sb(`/rest/v1/profiles?username=eq.${encodeURIComponent(candidate)}&select=id`);
    if (r.ok) {
      const rows = await r.json().catch(() => null);
      if (!Array.isArray(rows) || rows.length === 0) return candidate;
    }
    candidate = `${base}-${rand()}`;
  }
  return `${base}-${rand()}${rand()}`;
}

// --- action: 'team-list' -----------------------------------------------------
async function teamList({ res, sb, tenant }) {
  const mr = await sb(
    `/rest/v1/beacon_members?tenant_id=eq.${tenant.id}&select=user_id,role,perms,created_at&order=created_at.asc`
  );
  if (!mr.ok) return res.status(500).json({ error: "Could not read this CRM's people." });
  const members = (await mr.json().catch(() => [])) || [];

  // Above the early return so both the empty and populated paths carry the same
  // response shape — the Settings page needs tenant/details/branding either way.
  const br = await sb(`/rest/v1/beacon_branding?tenant_id=eq.${tenant.id}&select=display_name,logo_url,primary_color`);
  const bRows = br.ok ? await br.json().catch(() => []) : [];
  const branding = (Array.isArray(bRows) && bRows[0]) || { display_name: null, logo_url: null, primary_color: null };

  const or_ = await sb(`/rest/v1/profiles?id=eq.${tenant.owner_id}&select=email,phone`);
  const oRows = or_.ok ? await or_.json().catch(() => []) : [];
  const owner = (Array.isArray(oRows) && oRows[0]) || { email: "", phone: "" };

  if (!members.length) {
    return res.status(200).json({
      ok: true,
      members: [],
      tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug, plan: tenant.plan },
      details: { contact_email: owner.email || "", phone: owner.phone || "" },
      branding: branding,
    });
  }

  const ids = members.map((m) => m.user_id);
  const inList = `(${ids.join(",")})`;

  const pr = await sb(`/rest/v1/profiles?id=in.${inList}&select=id,email,first_name,last_name`);
  const profiles = pr.ok ? (await pr.json().catch(() => [])) || [] : [];
  const byId = {};
  profiles.forEach((p) => { byId[p.id] = p; });

  // 'Invited' means the account exists but has never been signed into — that is the
  // set-password email still outstanding. Derived, so there is no second state to
  // drift out of sync. One admin call per member: these lists are a handful of rows.
  const states = {};
  await Promise.all(ids.map(async (id) => {
    try {
      const ur = await sb(`/auth/v1/admin/users/${id}`);
      const u = ur.ok ? await ur.json().catch(() => null) : null;
      states[id] = u && u.last_sign_in_at ? "active" : "invited";
      if (u && u.email && !byId[id]) byId[id] = { email: u.email };
    } catch { states[id] = "invited"; }
  }));

  return res.status(200).json({
    ok: true,
    members: members.map((m) => {
      const p = byId[m.user_id] || {};
      return {
        user_id: m.user_id,
        email: p.email || "",
        first_name: p.first_name || "",
        last_name: p.last_name || "",
        role: m.role,
        perms: m.perms || {},
        is_owner: m.user_id === tenant.owner_id,
        state: states[m.user_id] || "invited",
      };
    }),
    tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug, plan: tenant.plan },
    details: { contact_email: owner.email || "", phone: owner.phone || "" },
    branding: branding,
  });
}

// --- action: 'team-add' ------------------------------------------------------
async function teamAdd({ res, body, sb, tenant, ORIGIN }) {
  const email = (body.email || "").toString().trim().toLowerCase();
  const firstName = (body.first_name || "").toString().trim();
  const lastName = (body.last_name || "").toString().trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: "A valid email address is required." });
  }

  // An absent perms object means the "Full access" preset, by design. But a PRESENT
  // areas field that is not an array is a caller bug, and defaulting it to full access
  // would silently grant everything including `settings`. Refuse it instead.
  if (body.perms && "areas" in body.perms && !Array.isArray(body.perms.areas)) {
    return res.status(400).json({ error: "Permissions must be a list of areas." });
  }

  // Only ever store known area keys, and only from the request's own perms object.
  const PERMS = require("../js/portal-perms.js");
  const asked = body.perms && Array.isArray(body.perms.areas) ? body.perms.areas : null;
  const perms = asked === null ? {} : { areas: PERMS.areasOf({ areas: asked }) };

  let created = false, userId = null;
  try {
    const u = await createPortalUser({ sb, email, firstName, lastName, businessName: tenant.name });
    userId = u.userId;
    created = u.created;

    if (created) {
      const username = await uniqueUsername({ sb, email });
      const prof = await sb(`/rest/v1/profiles?on_conflict=id`, {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({
          id: userId, username, email,
          first_name: firstName || null, last_name: lastName || null,
        }),
      });
      if (!prof.ok) throw new Error("profiles: " + (await prof.text().catch(() => "")));
    }

    // Adding someone twice is a no-op, not an error. But a FAILED pre-check must not
    // be treated as "not a member" — that would fall through to a merge-duplicates
    // upsert and could overwrite an existing row's role/perms (e.g. resetting an
    // owner to 'member'). Fail closed: let it hit the catch block instead.
    const already = await sb(
      `/rest/v1/beacon_members?tenant_id=eq.${tenant.id}&user_id=eq.${userId}&select=user_id`
    );
    if (!already.ok) throw new Error("beacon_members: could not check existing membership");
    const aRows = await already.json().catch(() => []);
    const alreadyMember = Array.isArray(aRows) && aRows.length > 0;

    if (!alreadyMember) {
      const mr = await sb(`/rest/v1/beacon_members?on_conflict=tenant_id,user_id`, {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ tenant_id: tenant.id, user_id: userId, role: "member", perms }),
      });
      if (!mr.ok) throw new Error("beacon_members: " + (await mr.text().catch(() => "")));
    }

    const emailed = created ? await sendSetPassword({ sb, email, ORIGIN }) : false;

    return res.status(200).json({
      ok: true,
      user_id: userId,
      state: created ? "invited" : "active",
      emailed,
      already_member: alreadyMember,
    });
  } catch (err) {
    // Roll back ONLY what this call created. `created` guards the auth-user delete:
    // deleting a user cascades to every tenant they own, so it must never run
    // against an account we merely found.
    if (created && isUuid(userId)) {
      await sb(`/rest/v1/beacon_members?tenant_id=eq.${tenant.id}&user_id=eq.${userId}`, { method: "DELETE" }).catch(() => {});
      await sb(`/rest/v1/profiles?id=eq.${userId}`, { method: "DELETE" }).catch(() => {});
      await sb(`/auth/v1/admin/users/${userId}`, { method: "DELETE" }).catch(() => {});
    }
    return res.status(500).json({
      error: "Could not add that person: " + String(err.message || "unknown").slice(0, 300),
    });
  }
}

// --- action: 'team-perms' ----------------------------------------------------
async function teamPerms({ res, body, sb, tenant }) {
  const PERMS = require("../js/portal-perms.js");
  const userId = String(body.user_id || "");
  if (!isUuid(userId)) return res.status(400).json({ error: "A valid user id is required." });
  // An owner cannot be locked out of their own CRM.
  if (userId === tenant.owner_id) {
    return res.status(400).json({ error: "The CRM's owner always has full access." });
  }

  // Same fail-closed rule as teamAdd: an absent perms object means the "Full access"
  // preset by design, but a PRESENT areas field that is not an array is a caller bug,
  // and defaulting it to `{}` would silently grant full access including `settings`.
  if (body.perms && "areas" in body.perms && !Array.isArray(body.perms.areas)) {
    return res.status(400).json({ error: "Permissions must be a list of areas." });
  }

  const asked = body.perms && Array.isArray(body.perms.areas) ? body.perms.areas : null;
  const perms = asked === null ? {} : { areas: PERMS.areasOf({ areas: asked }) };

  const r = await sb(`/rest/v1/beacon_members?tenant_id=eq.${tenant.id}&user_id=eq.${userId}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ perms }),
  });
  if (!r.ok) return res.status(500).json({ error: "Could not update those permissions." });
  return res.status(200).json({ ok: true });
}

// --- action: 'team-remove' ---------------------------------------------------
async function teamRemove({ res, body, sb, tenant }) {
  const userId = String(body.user_id || "");
  if (!isUuid(userId)) return res.status(400).json({ error: "A valid user id is required." });
  if (userId === tenant.owner_id) {
    return res.status(400).json({ error: "The CRM's owner cannot be removed from it." });
  }
  // Membership ONLY. Never auth.users — deleting a user cascades to every tenant
  // they own. Their login survives and simply resolves to no tenant.
  const r = await sb(`/rest/v1/beacon_members?tenant_id=eq.${tenant.id}&user_id=eq.${userId}`, {
    method: "DELETE",
  });
  if (!r.ok) return res.status(500).json({ error: "Could not remove that person." });
  return res.status(200).json({ ok: true });
}

// --- action: 'team-resend' ---------------------------------------------------
async function teamResend({ res, body, sb, tenant, ORIGIN }) {
  const userId = String(body.user_id || "");
  if (!isUuid(userId)) return res.status(400).json({ error: "A valid user id is required." });
  // Only for someone who is actually on this CRM.
  const mr = await sb(`/rest/v1/beacon_members?tenant_id=eq.${tenant.id}&user_id=eq.${userId}&select=user_id`);
  const mRows = mr.ok ? await mr.json().catch(() => []) : [];
  if (!Array.isArray(mRows) || !mRows.length) {
    return res.status(404).json({ error: "That person is not on this CRM." });
  }
  const ur = await sb(`/auth/v1/admin/users/${userId}`);
  const u = ur.ok ? await ur.json().catch(() => null) : null;
  if (!u || !u.email) return res.status(404).json({ error: "That account no longer exists." });

  const emailed = await sendSetPassword({ sb, email: u.email, ORIGIN });
  return res.status(200).json({ ok: true, emailed });
}

// --- action: 'settings-save' -------------------------------------------------
async function settingsSave({ res, body, sb, tenant }) {
  const name = (body.name || "").toString().trim();
  const contactEmail = (body.contact_email || "").toString().trim();
  const phone = (body.phone || "").toString().trim();
  if (!name) return res.status(400).json({ error: "The CRM needs a name." });
  if (name.length > 80) return res.status(400).json({ error: "That name is too long (80 characters maximum)." });
  if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
    return res.status(400).json({ error: "That contact email does not look right." });
  }

  // The slug is the tenant's stable identity and is referenced by env vars and
  // ingest URLs — renaming the CRM must never change it.
  const tr = await sb(`/rest/v1/beacon_tenants?id=eq.${tenant.id}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ name }),
  });
  if (!tr.ok) return res.status(500).json({ error: "Could not save those details." });

  const patch = {};
  if (contactEmail) patch.email = contactEmail;
  if (phone) patch.phone = phone;
  if (Object.keys(patch).length && isUuid(tenant.owner_id)) {
    await sb(`/rest/v1/profiles?id=eq.${tenant.owner_id}`, {
      method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(patch),
    }).catch(() => {});
  }
  return res.status(200).json({ ok: true, name });
}

// --- action: 'branding-save' -------------------------------------------------
async function brandingSave({ res, body, sb, tenant }) {
  const displayName = (body.display_name || "").toString().trim();
  const logoUrl = (body.logo_url || "").toString().trim();
  const colour = (body.primary_color || "").toString().trim();
  if (logoUrl && !/^https:\/\//i.test(logoUrl)) {
    return res.status(400).json({ error: "The logo address must start with https://" });
  }
  if (colour && !/^#[0-9a-f]{6}$/i.test(colour)) {
    return res.status(400).json({ error: "The colour must be a hex value such as #22d3ee." });
  }
  const r = await sb(`/rest/v1/beacon_branding?on_conflict=tenant_id`, {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({
      tenant_id: tenant.id,
      display_name: displayName || null,
      logo_url: logoUrl || null,
      primary_color: colour || null,
    }),
  });
  if (!r.ok) return res.status(500).json({ error: "Could not save the branding." });
  return res.status(200).json({ ok: true });
}

// ============================================================================
// ADMIN tenant actions: archive / restore / export / delete.
//
// THESE ARE NOT TENANT ACTIONS. handleTeam above is reached after
// portal-onboard-link.js calls tenantAccess(), which DELIBERATELY admits a
// tenant's own owner (and members holding the 'settings' area) — that is
// correct for team/branding/settings management, but a client must never be
// able to archive, export or delete their own CRM. So handleTenantAdmin is a
// separate exported entry point, routed by portal-onboard-link.js through
// ADMIN_ACTIONS + the unconditional `isAdmin` gate, NEVER through
// tenantAccess/TENANT_ACTIONS. Every handler below resolves the tenant itself
// straight from body.tenant_id — there is no owner/member fallback to reuse.
//
// tenant-delete is the most dangerous handler in this codebase. Point-in-Time
// Recovery is NOT enabled on this Supabase project, so its delete is
// permanent — not slow to reverse, gone. Read db/beacon_tenants_archived_at.sql
// and the design doc before changing anything here.
// ============================================================================

// Internal Web-ly tenants that must never be archived or deleted through this
// feature. Checked case-insensitively. There is no flag on the tenant row that
// marks a tenant as internal — an internal tenant with a non-admin owner looks,
// from every list/switcher/person-page view, EXACTLY like a real client that
// has churned. This set is the only thing standing between "tidying the client
// book" and destroying it. Add a new internal tenant's slug here BEFORE it can
// ever be reached by an admin — do not rely on anyone remembering by eye.
//
//   'web-ly' — the agency's own CRM: enquiries inbox, client book, diary.
//   'horizn' — the Horizn app's tenant, owned by hello@horiznapp.com (a
//              non-admin profiles row), so it is returned by list-accounts,
//              appears in the CRM switcher and is badged like a live client in
//              the client list. This is the same tenant that lost 2,055
//              records in July 2026 — see the design doc's §1.
//
// A future improvement would drive this off a column on beacon_tenants (e.g.
// `internal boolean`) so a new internal tenant is protected by construction
// rather than by someone remembering to edit this file — see the Task A/B
// review report for why that is deferred rather than done in this round.
const PROTECTED_TENANT_SLUGS = new Set(["web-ly", "horizn"]);
const isProtectedTenant = (tenant) =>
  PROTECTED_TENANT_SLUGS.has(String((tenant && tenant.slug) || "").toLowerCase());

// Entry point for the four admin tenant actions. Resolves and shape-checks the
// tenant ONCE so every action below shares the same guard instead of each
// re-deriving it slightly differently.
async function handleTenantAdmin({ res, body, sb, action }) {
  const tenantId = String(body.tenant_id || "").trim();
  // GUARD (shape): checked before this id reaches ANY read or DELETE path.
  if (!isUuid(tenantId)) return res.status(400).json({ error: "A valid CRM id is required." });

  const tr = await sb(
    `/rest/v1/beacon_tenants?id=eq.${tenantId}&select=id,name,slug,owner_id,archived_at`
  );
  const rows = tr.ok ? await tr.json().catch(() => null) : null;
  const tenant = Array.isArray(rows) ? rows[0] : null;
  if (!tenant) return res.status(404).json({ error: "That CRM no longer exists." });

  if (action === "tenant-archive") return tenantArchive({ res, sb, tenant });
  if (action === "tenant-restore") return tenantRestore({ res, sb, tenant });
  if (action === "tenant-export") return tenantExport({ res, sb, tenant });
  if (action === "tenant-delete") return tenantDelete({ res, body, sb, tenant });

  return res.status(400).json({ error: `Unknown action '${action}'.` });
}

// --- action: 'tenant-archive' ------------------------------------------------
// Reversible. Sets archived_at and touches nothing else — every row survives.
async function tenantArchive({ res, sb, tenant }) {
  // GUARD (never an internal tenant): archiving is not the destructive half of
  // this feature, but for Web-ly specifically there would be no way back
  // through the UI — its owner_id has no matching profiles row, so it never
  // appears in list-accounts or on any person page, meaning the Restore
  // control does not exist for it anywhere in the portal. Combined with
  // archived tenants dropping out of resolvePrimaryTenant, archiving it would
  // make the agency's own enquiries inbox, client book and diary vanish for
  // every admin with no in-app way back. See PROTECTED_TENANT_SLUGS above.
  if (isProtectedTenant(tenant)) {
    return res.status(400).json({
      error: "This is an internal Web-ly tenant and can never be archived here.",
    });
  }
  if (tenant.archived_at) {
    return res.status(200).json({ ok: true, already: true, archived_at: tenant.archived_at });
  }
  const now = new Date().toISOString();
  const r = await sb(`/rest/v1/beacon_tenants?id=eq.${tenant.id}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ archived_at: now }),
  });
  if (!r.ok) return res.status(500).json({ error: "Could not archive that CRM." });
  return res.status(200).json({ ok: true, archived_at: now });
}

// --- action: 'tenant-restore' ------------------------------------------------
// The reverse of archive. No data was ever moved, so there is nothing to
// restore beyond this column.
async function tenantRestore({ res, sb, tenant }) {
  if (!tenant.archived_at) {
    return res.status(200).json({ ok: true, already: true });
  }
  const r = await sb(`/rest/v1/beacon_tenants?id=eq.${tenant.id}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ archived_at: null }),
  });
  if (!r.ok) return res.status(500).json({ error: "Could not restore that CRM." });
  return res.status(200).json({ ok: true });
}

// --- action: 'tenant-export' -------------------------------------------------
// Every query below is scoped to tenant.id. It must be impossible for another
// tenant's rows to appear in the output — that is a data leak between clients,
// not just a bug — so nothing here is fetched by any id that did not come from
// the tenant row resolved in handleTenantAdmin.
async function tenantExport({ res, sb, tenant }) {
  try {
    const cr = await sb(`/rest/v1/beacon_collections?tenant_id=eq.${tenant.id}&select=*`);
    if (!cr.ok) return res.status(500).json({ error: "Could not read this CRM's collections." });
    const collections = (await cr.json().catch(() => [])) || [];

    const rr = await sb(
      `/rest/v1/beacon_records?tenant_id=eq.${tenant.id}&select=*&order=created_at.asc`
    );
    if (!rr.ok) return res.status(500).json({ error: "Could not read this CRM's records." });
    const records = (await rr.json().catch(() => [])) || [];

    return res.status(200).json({
      ok: true,
      exported_at: new Date().toISOString(),
      tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug },
      collections,
      records,
    });
  } catch (err) {
    return res.status(500).json({
      error: "Export failed: " + String(err.message || "unknown").slice(0, 300),
    });
  }
}

// --- action: 'tenant-delete' -------------------------------------------------
// Hard delete. Only reachable via handleTenantAdmin, which already enforced
// the shape guard on tenant.id before this ran and resolved `tenant` itself —
// nothing here trusts a body field for identity. GUARD ORDER: the absolute
// refusal (Web-ly's own CRM) comes first regardless of archive state or the
// name typed, then the archive requirement, then the name match — matching
// the acceptance tests (live CRM refused before a name is even checked).
async function tenantDelete({ res, body, sb, tenant }) {
  // GUARD (never an internal Web-ly tenant): checked first — an absolute
  // refusal regardless of archive state or the name typed. See
  // PROTECTED_TENANT_SLUGS above for why this is a set, not a single literal,
  // and why it cannot be derived from the tenant row itself.
  if (isProtectedTenant(tenant)) {
    return res.status(400).json({
      error: "This is an internal Web-ly tenant and can never be deleted here.",
    });
  }
  // GUARD (must already be archived): this is what makes deletion a second,
  // deliberate act rather than a slip. A live CRM is refused outright.
  if (!tenant.archived_at) {
    return res.status(400).json({
      error: "This CRM is still live. Archive it first — permanent delete only becomes available once it is archived.",
    });
  }
  // GUARD (name must match exactly): the caller types the CRM's name back.
  const confirmName = String(body.confirm_name || "");
  if (confirmName !== tenant.name) {
    return res.status(400).json({ error: "The name typed does not match this CRM's name exactly." });
  }

  // GUARD (never auth.users): no line below this touches auth.users. The
  // tenant's owner keeps their login — it will simply resolve to no CRM,
  // exactly as teamRemove already does for a removed member.

  const tenantId = tenant.id;

  // Count everything BEFORE deleting anything, so the number reported is the
  // truth rather than a guess or a stale UI count. count=exact + Range:0-0
  // reads just the header, not the rows — the same pattern handleClientDetail
  // (in portal-onboard-link.js) already uses. `destroyed` is the ONLY surviving
  // record of what a delete took, so a count we could not obtain must refuse
  // the delete outright rather than report a guessed 0 — hence countIn throws
  // on anything but a clean 2xx with a real content-range, instead of letting
  // a failed request silently parse down to NaN -> 0.
  const countIn = async (table) => {
    const r = await sb(`/rest/v1/${table}?tenant_id=eq.${tenantId}&select=id`, {
      headers: { Prefer: "count=exact", Range: "0-0" },
    });
    if (!r.ok) throw new Error(`count ${table}: HTTP ${r.status}`);
    const cr = r.headers.get("content-range") || "";
    const n = parseInt(cr.split("/")[1], 10);
    if (isNaN(n)) throw new Error(`count ${table}: no content-range returned`);
    return n;
  };

  let destroyed;
  try {
    destroyed = {
      records: await countIn("beacon_records"),
      members: await countIn("beacon_members"),
      devices: await countIn("beacon_devices"),
      notifications: await countIn("beacon_notifications"),
      api_tokens: await countIn("beacon_api_tokens"),
      branding: await countIn("beacon_branding"),
      collections: await countIn("beacon_collections"),
      dashboards: await countIn("beacon_dashboards"),
      widgets: await countIn("beacon_widgets"),
    };
  } catch (err) {
    // Nothing has been deleted yet — refuse rather than proceed with an
    // unknown count.
    return res.status(500).json({
      error:
        "Could not count what this delete would destroy, so it was refused rather than guessed at: " +
        String(err.message || "unknown").slice(0, 300),
    });
  }

  // A single DELETE on the tenant row. All nine child tables — beacon_records,
  // beacon_members, beacon_devices, beacon_notifications, beacon_api_tokens,
  // beacon_branding, beacon_collections, beacon_dashboards, beacon_widgets —
  // carry ON DELETE CASCADE on tenant_id (verified against the live database
  // catalogue), so this one statement is atomic: either every row above goes
  // with it, or none does. Deliberately NOT issuing nine separate child
  // DELETEs first — an earlier version of this function did, and that is
  // exactly what reintroduces partial-destruction risk (e.g. beacon_records
  // succeeds, beacon_collections then times out, and the tenant row is left
  // looking live with its children silently gone). A plain cascade delete
  // cannot land in that half-destroyed state.
  const dr = await sb(`/rest/v1/beacon_tenants?id=eq.${tenantId}`, { method: "DELETE" });
  if (!dr.ok) {
    return res.status(500).json({
      error:
        "The delete did not go through: " + String((await dr.text().catch(() => "")) || "unknown").slice(0, 300),
      tenant_id: tenantId,
      destroyed,
    });
  }

  return res.status(200).json({
    ok: true,
    deleted: true,
    tenant_id: tenantId,
    name: tenant.name,
    destroyed,
  });
}

module.exports = { handleTeam, createPortalUser, sendSetPassword, handleTenantAdmin };
