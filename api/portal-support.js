// Client-portal support request handler.
//
// Two jobs, in order:
//   1. LOG  — persist the ticket to public.portal_support_requests (service role, RLS bypassed).
//   2. PUSH — dogfood Beacon: fan a real push notification out to the Web-ly agency's own
//             paired devices so we get pinged the instant a client asks for help.
//
// POST { message, access_token }
//   -> 200 { ok:true } once the ticket is logged (the Beacon push is best-effort and never
//      fails the request), 4xx/5xx with { error } otherwise.
//
// HOW THE BEACON PUSH ACTUALLY REACHES A DEVICE (verified against the Beacon repo + live DB):
//   The only code that pings a device is the fan-out to Expo Push (exp.host). In Beacon's own
//   `beacon-ingest` edge function that happens when a record lands in a collection whose
//   `notify_on_new` is true: it writes a `beacon_notifications` row, then POSTs to
//   https://exp.host/--/api/v2/push/send for every `beacon_devices.expo_push_token` on the
//   tenant. There is NO database trigger that fans out — a bare insert would log a notification
//   but never reach a phone. The mobile app has no realtime subscription either; it relies on
//   the Expo push. So this handler reproduces that path exactly.
//
//   Canonical external path is a POST to the beacon-ingest edge function with a `bcn_live_`
//   token. That token's plaintext is only shown once at creation and is not stored, so it is
//   only usable here if provided as the OPTIONAL env var BEACON_INGEST_TOKEN. When it is set we
//   use the edge function (keeps us in lock-step with Beacon's own delivery logic). When it is
//   NOT set (the current state) we fall back to doing the same work directly with the service
//   role key: resolve tenant+collection by name, insert the record + notification, and run the
//   Expo fan-out ourselves. Either way the paired devices get pinged with no new required env var.
//
// Target (resolved at runtime by stable NAME — no hardcoded UUIDs):
//   tenant     = beacon_tenants.slug  = BEACON_TENANT_SLUG        (default 'beacon-demo' — the
//                Web-ly agency's own dogfood tenant; the other tenant, 'horizn', is a client)
//   collection = beacon_collections.key = BEACON_ENQUIRIES_COLLECTION (default 'enquiries', the
//                inbound notify_on_new path)
//
// Required env (all already set in Vercel): SUPABASE_URL, SUPABASE_ANON_KEY,
//   SUPABASE_SERVICE_ROLE_KEY.
// Optional env: BEACON_INGEST_TOKEN, BEACON_TENANT_SLUG, BEACON_ENQUIRIES_COLLECTION.

const MAX_MESSAGE_LEN = 2000;

// ---- Beacon push (best-effort; never throws) -------------------------------

// Canonical path: hand the record to the beacon-ingest edge function, which files it into the
// collection and runs its own notification + Expo delivery. Requires a bcn_live_ token.
async function pushViaEdgeFunction({ SUPABASE_URL, token, collectionKey, record }) {
  const r = await fetch(
    `${SUPABASE_URL}/functions/v1/beacon-ingest/v1/${encodeURIComponent(collectionKey)}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-beacon-token": token,
      },
      body: JSON.stringify(record),
    }
  );
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`beacon-ingest ${r.status}: ${j && j.error ? j.error : "unknown"}`);
  return { via: "edge-function", response: j };
}

// Fallback path: reproduce beacon-ingest's write + Expo fan-out with the service role key.
async function pushViaServiceRole({ SUPABASE_URL, SERVICE, collectionKey, tenantSlug, record, title, body, payload }) {
  const restHeaders = {
    apikey: SERVICE,
    Authorization: `Bearer ${SERVICE}`,
    "Content-Type": "application/json",
  };

  // 1. Resolve the agency tenant by slug.
  const tRes = await fetch(
    `${SUPABASE_URL}/rest/v1/beacon_tenants?slug=eq.${encodeURIComponent(tenantSlug)}&select=id,name,slug`,
    { headers: restHeaders }
  );
  const tenants = tRes.ok ? await tRes.json() : [];
  const tenant = Array.isArray(tenants) ? tenants[0] : null;
  if (!tenant) throw new Error(`beacon tenant '${tenantSlug}' not found`);

  // 2. Resolve the enquiries collection within that tenant by key.
  const cRes = await fetch(
    `${SUPABASE_URL}/rest/v1/beacon_collections?tenant_id=eq.${tenant.id}&key=eq.${encodeURIComponent(collectionKey)}&select=id,key,label,notify_on_new`,
    { headers: restHeaders }
  );
  const colls = cRes.ok ? await cRes.json() : [];
  const collection = Array.isArray(colls) ? colls[0] : null;
  if (!collection) throw new Error(`beacon collection '${collectionKey}' not found on '${tenantSlug}'`);

  // 3. Insert the record (mirrors beacon_records: data verbatim + top-level status).
  const recRes = await fetch(`${SUPABASE_URL}/rest/v1/beacon_records`, {
    method: "POST",
    headers: { ...restHeaders, Prefer: "return=representation" },
    body: JSON.stringify({
      tenant_id: tenant.id,
      collection_id: collection.id,
      data: record,
      status: record.status || null,
    }),
  });
  if (!recRes.ok) throw new Error(`beacon_records insert failed (${recRes.status})`);
  const recRows = await recRes.json();
  const recordId = Array.isArray(recRows) && recRows[0] ? recRows[0].id : null;

  const notifPayload = { ...payload, record_id: recordId };

  // 4. Insert the notification row (pending), only if the collection notifies on new.
  let notifId = null;
  if (collection.notify_on_new) {
    const notifRes = await fetch(`${SUPABASE_URL}/rest/v1/beacon_notifications`, {
      method: "POST",
      headers: { ...restHeaders, Prefer: "return=representation" },
      body: JSON.stringify({
        tenant_id: tenant.id,
        record_id: recordId,
        collection_id: collection.id,
        title,
        body,
        payload: notifPayload,
        status: "pending",
      }),
    });
    if (notifRes.ok) {
      const notifRows = await notifRes.json();
      notifId = Array.isArray(notifRows) && notifRows[0] ? notifRows[0].id : null;
    }
  }

  // 5. Fan out to the tenant's devices via Expo Push (same as beacon-ingest deliver()).
  const delivered = await deliverExpo({
    SUPABASE_URL,
    SERVICE,
    restHeaders,
    tenantId: tenant.id,
    notifId,
    title,
    body,
    data: notifPayload,
  });

  return { via: "service-role", tenant: tenant.slug, collection: collection.key, recordId, notifId, delivered };
}

// Push to every registered Expo token on the tenant, then reconcile the notification status.
async function deliverExpo({ SUPABASE_URL, restHeaders, tenantId, notifId, title, body, data }) {
  const dRes = await fetch(
    `${SUPABASE_URL}/rest/v1/beacon_devices?tenant_id=eq.${tenantId}&expo_push_token=not.is.null&select=expo_push_token`,
    { headers: restHeaders }
  );
  const devices = dRes.ok ? await dRes.json() : [];
  const tokens = (Array.isArray(devices) ? devices : [])
    .map((d) => d && d.expo_push_token)
    .filter(Boolean);

  const setStatus = async (fields) => {
    if (!notifId) return;
    await fetch(`${SUPABASE_URL}/rest/v1/beacon_notifications?id=eq.${notifId}`, {
      method: "PATCH",
      headers: { ...restHeaders, Prefer: "return=minimal" },
      body: JSON.stringify(fields),
    }).catch(() => {});
  };

  if (tokens.length === 0) {
    await setStatus({ status: "no_devices" });
    return 0;
  }

  let delivered = 0;
  for (let i = 0; i < tokens.length; i += 100) {
    const messages = tokens.slice(i, i + 100).map((to) => ({
      to,
      title,
      body: body || undefined,
      sound: "default",
      data,
    }));
    try {
      const res = await fetch("https://exp.host/--/api/v2/push/send", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(messages),
      });
      const j = await res.json().catch(() => null);
      const tickets = (j && j.data) || [];
      delivered += tickets.filter((t) => t && t.status === "ok").length;
    } catch {
      /* keep going — partial delivery is still delivery */
    }
  }

  await setStatus({ delivered_count: delivered, status: delivered > 0 ? "sent" : "failed" });
  return delivered;
}

// ---- Handler ---------------------------------------------------------------

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const ANON = process.env.SUPABASE_ANON_KEY;
  const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!SUPABASE_URL || !ANON || !SERVICE) {
    return res.status(500).json({ error: "Server not configured." });
  }

  const { message, access_token } = req.body || {};

  // Resolve the signed-in user — support requests require login.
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
    return res.status(401).json({ error: "Please sign in to contact support." });
  }

  // Validate the message.
  if (typeof message !== "string" || message.trim() === "") {
    return res.status(400).json({ error: "A message is required." });
  }
  const cleanMessage = message.trim().slice(0, MAX_MESSAGE_LEN);
  const email = user.email || null;
  const business =
    (user.user_metadata && (user.user_metadata.business || user.user_metadata.company)) || null;

  // 1. LOG the ticket (this is the operation that must succeed).
  try {
    const logRes = await fetch(`${SUPABASE_URL}/rest/v1/portal_support_requests`, {
      method: "POST",
      headers: {
        apikey: SERVICE,
        Authorization: `Bearer ${SERVICE}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        user_id: user.id,
        email,
        business,
        message: cleanMessage,
        status: "open",
      }),
    });
    if (!logRes.ok) {
      const detail = await logRes.text().catch(() => "");
      return res.status(500).json({ error: "Could not save your request.", detail: detail.slice(0, 300) });
    }
  } catch (err) {
    return res.status(500).json({ error: "Could not save your request.", detail: err.message });
  }

  // 2. PUSH via Beacon — best-effort. A failure here must NOT fail the request; the ticket
  //    is already saved. Capture any error server-side and still return success.
  try {
    const snippet = cleanMessage.length > 140 ? `${cleanMessage.slice(0, 140)}…` : cleanMessage;
    const title = "New portal support request";
    const bodyText = email ? `${snippet} — ${email}` : snippet;
    const collectionKey = process.env.BEACON_ENQUIRIES_COLLECTION || "enquiries";
    const tenantSlug = process.env.BEACON_TENANT_SLUG || "beacon-demo";

    // Record body stored verbatim in beacon_records.data; keys chosen so Beacon's own
    // summarize() (name/title/customer/email/amount/message/label) reads well too.
    const record = {
      title,
      message: cleanMessage,
      email,
      business,
      source: "client-portal-support",
      status: "open",
    };
    const payload = { source: "client-portal-support", email, business };

    const beaconToken = process.env.BEACON_INGEST_TOKEN;
    if (beaconToken) {
      await pushViaEdgeFunction({ SUPABASE_URL, token: beaconToken, collectionKey, record });
    } else {
      await pushViaServiceRole({
        SUPABASE_URL,
        SERVICE,
        collectionKey,
        tenantSlug,
        record,
        title,
        body: bodyText,
        payload,
      });
    }
  } catch (err) {
    // Ticket is saved; Beacon delivery is non-critical. Log and move on.
    console.error("[portal-support] Beacon push failed:", err && err.message ? err.message : err);
  }

  return res.status(200).json({ ok: true });
};
