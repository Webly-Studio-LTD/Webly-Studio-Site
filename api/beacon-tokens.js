// Beacon API tokens — real issuing for the client portal.
//
// Replaces the front-end `genKeyStr()` mock, which minted a decorative string
// (literally containing an ellipsis) that no endpoint would ever accept.
//
// A token here is the credential for the `beacon-ingest` Edge Function: a
// client's website POSTs enquiries to
//   {SUPABASE_URL}/functions/v1/beacon-ingest/v1/{collection}
// with `Authorization: Bearer bcn_live_…`. beacon-ingest sha256-hashes the
// presented token and looks it up in beacon_api_tokens.
//
// Only the HASH is stored, so the plaintext is shown exactly once at creation
// and can never be recovered — regenerating is the only remedy for a lost key.
//
// POST { action, access_token, [tenant_slug], [collection], [token_id] }
//   action 'list'    -> { ok, endpoint, tokens:[{id,name,prefix,created_at,last_used_at}] }
//   action 'create'  -> { ok, endpoint, token }   // token = plaintext, ONCE
//   action 'revoke'  -> { ok }
//
// Tokens are scoped to one tenant AND one collection, so a leaked key cannot
// write outside the collection it was minted for.
//
// Required env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.

const crypto = require("crypto");

const TOKEN_PREFIX = "bcn_live_";
const DEFAULT_COLLECTION = "enquiries";

function sha256hex(s) {
  return crypto.createHash("sha256").update(s).digest("hex");
}

function mintToken() {
  const plaintext = TOKEN_PREFIX + crypto.randomBytes(24).toString("hex");
  return { plaintext, hash: sha256hex(plaintext), prefix: plaintext.slice(0, 13) };
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "content-type");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const SUPABASE_URL = process.env.SUPABASE_URL || "https://ylyzzukmqbptolcdlwna.supabase.co";
  const ANON = process.env.SUPABASE_ANON_KEY;
  const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!ANON || !SERVICE) return res.status(500).json({ error: "Server not configured." });

  const { action, access_token, tenant_slug, collection, token_id } = req.body || {};
  const collectionKey = typeof collection === "string" && collection ? collection : DEFAULT_COLLECTION;

  // --- Who is asking? ---
  let user = null;
  if (access_token) {
    try {
      const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        headers: { apikey: ANON, Authorization: `Bearer ${access_token}` },
      });
      if (r.ok) user = await r.json();
    } catch {
      /* treated as signed out below */
    }
  }
  if (!user || !user.id) return res.status(401).json({ error: "Please sign in." });

  const rest = {
    apikey: SERVICE,
    Authorization: `Bearer ${SERVICE}`,
    "Content-Type": "application/json",
  };

  const q = async (path) => {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: rest });
    if (!r.ok) throw new Error(`${path} -> ${r.status}`);
    return r.json();
  };

  try {
    // --- Which tenant? Membership is the authority; never trust a slug alone. ---
    const members = await q(
      `beacon_members?user_id=eq.${user.id}&select=tenant_id,role,beacon_tenants(id,slug,name)`,
    );
    if (!members.length) {
      return res.status(403).json({ error: "No Beacon account is linked to this login." });
    }

    let member = members[0];
    if (tenant_slug) {
      const match = members.find((m) => m.beacon_tenants && m.beacon_tenants.slug === tenant_slug);
      if (!match) return res.status(403).json({ error: "Not a member of that account." });
      member = match;
    }
    const tenantId = member.tenant_id;

    const endpoint = `${SUPABASE_URL}/functions/v1/beacon-ingest/v1/${collectionKey}`;

    // --- Which collection? Tokens are scoped to exactly one. ---
    const colls = await q(
      `beacon_collections?tenant_id=eq.${tenantId}&key=eq.${encodeURIComponent(collectionKey)}&select=id,key,label`,
    );
    const coll = colls[0];
    if (!coll) return res.status(404).json({ error: `No '${collectionKey}' collection on this account.` });

    if (action === "list") {
      const tokens = await q(
        `beacon_api_tokens?tenant_id=eq.${tenantId}&collection_id=eq.${coll.id}&revoked_at=is.null&select=id,name,prefix,created_at,last_used_at&order=created_at.desc`,
      );
      return res.status(200).json({ ok: true, endpoint, collection: coll.key, tokens });
    }

    if (action === "create") {
      // One live key per collection: regenerating must invalidate the old one,
      // otherwise "Regenerate" would silently leave the previous key working.
      await fetch(
        `${SUPABASE_URL}/rest/v1/beacon_api_tokens?tenant_id=eq.${tenantId}&collection_id=eq.${coll.id}&revoked_at=is.null`,
        {
          method: "PATCH",
          headers: { ...rest, Prefer: "return=minimal" },
          body: JSON.stringify({ revoked_at: new Date().toISOString() }),
        },
      );

      const { plaintext, hash, prefix } = mintToken();
      const insert = await fetch(`${SUPABASE_URL}/rest/v1/beacon_api_tokens`, {
        method: "POST",
        headers: { ...rest, Prefer: "return=representation" },
        body: JSON.stringify({
          tenant_id: tenantId,
          collection_id: coll.id,
          name: `Website → ${coll.label || coll.key}`,
          token_hash: hash,
          prefix,
        }),
      });
      if (!insert.ok) {
        const detail = await insert.text().catch(() => "");
        return res.status(500).json({ error: `Could not create key: ${detail.slice(0, 200)}` });
      }
      const [row] = await insert.json();

      // The only time the plaintext ever leaves this function.
      return res.status(200).json({
        ok: true,
        endpoint,
        collection: coll.key,
        token: plaintext,
        id: row && row.id,
        prefix,
      });
    }

    if (action === "revoke") {
      if (!token_id) return res.status(400).json({ error: "token_id required." });
      const r = await fetch(
        `${SUPABASE_URL}/rest/v1/beacon_api_tokens?id=eq.${token_id}&tenant_id=eq.${tenantId}`,
        {
          method: "PATCH",
          headers: { ...rest, Prefer: "return=minimal" },
          body: JSON.stringify({ revoked_at: new Date().toISOString() }),
        },
      );
      if (!r.ok) return res.status(500).json({ error: "Could not revoke that key." });
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: "Unknown action." });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
