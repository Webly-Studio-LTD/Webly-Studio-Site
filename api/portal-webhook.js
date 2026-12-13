// Stripe webhook receiver for the client portal. Verifies the Stripe-Signature header
// against PORTAL_STRIPE_WEBHOOK_SECRET using Node crypto (no SDK), then keeps the Supabase
// `portal_subscriptions` table in sync via the REST API with the service role key.
//
// Body parsing is disabled so we can read the RAW request body for signature checks.

const crypto = require("crypto");

module.exports.config = { api: { bodyParser: false } };

// Reverse-map a Stripe price id back to a plan key from the STRIPE_PRICE_* env vars.
function planFromPrice(priceId) {
  if (!priceId) return "custom";
  const map = {
    [process.env.STRIPE_PRICE_MAINTENANCE]: "maintenance",
    [process.env.STRIPE_PRICE_MAX]: "max",
    [process.env.STRIPE_PRICE_SEO]: "seo",
    [process.env.STRIPE_PRICE_BEACON]: "beacon",
    [process.env.STRIPE_PRICE_MAILBOX]: "mailbox",
  };
  return map[priceId] || "custom";
}

// Collect the raw request body from the stream.
function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// Verify Stripe's signature: header is "t=<ts>,v1=<sig>,v1=<sig>...".
// signed_payload = `${t}.${rawBody}`; v1 = HMAC-SHA256(signed_payload, secret).
function verifySignature(rawBody, header, secret) {
  if (!header || !secret) return false;
  const parts = {};
  const v1 = [];
  for (const kv of header.split(",")) {
    const [k, v] = kv.split("=");
    if (k === "t") parts.t = v;
    if (k === "v1") v1.push(v);
  }
  if (!parts.t || v1.length === 0) return false;

  const signedPayload = `${parts.t}.${rawBody.toString("utf8")}`;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(signedPayload, "utf8")
    .digest("hex");
  const expectedBuf = Buffer.from(expected, "hex");

  return v1.some((sig) => {
    let sigBuf;
    try {
      sigBuf = Buffer.from(sig, "hex");
    } catch {
      return false;
    }
    return (
      sigBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(sigBuf, expectedBuf)
    );
  });
}

// Authenticated Supabase REST with the service role key.
function sb(path, opts = {}) {
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return fetch(`${SUPABASE_URL}${path}`, {
    ...opts,
    headers: {
      apikey: SERVICE,
      Authorization: `Bearer ${SERVICE}`,
      "Content-Type": "application/json",
      ...(opts.headers || {}),
    },
  });
}

async function upsertSubscription(row) {
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!SUPABASE_URL || !SERVICE) return;

  await fetch(`${SUPABASE_URL}/rest/v1/portal_subscriptions`, {
    method: "POST",
    headers: {
      apikey: SERVICE,
      Authorization: `Bearer ${SERVICE}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify({ ...row, updated_at: new Date().toISOString() }),
  });
}

// ---------------------------------------------------------------------------
// What a client BOUGHT, as beacon_tenants.flags.paid.
//
// NOTE: api/portal-onboard-link.js carries an identical copy. These are separate
// serverless functions with no shared module; if you change one, change the other.
// ---------------------------------------------------------------------------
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

// Metadata rides on the subscription, and Stripe copies a subscription's metadata onto
// every invoice it raises — at parent.subscription_details on current API versions, and
// at the top level on older ones. Read every path before giving up and fetching.
function invoiceMeta(inv) {
  return (
    (inv &&
      inv.parent &&
      inv.parent.subscription_details &&
      inv.parent.subscription_details.metadata) ||
    (inv && inv.subscription_details && inv.subscription_details.metadata) ||
    (inv && inv.metadata) ||
    {}
  );
}

function subIdOf(inv) {
  const s =
    (inv && inv.subscription) ||
    (inv && inv.parent && inv.parent.subscription_details && inv.parent.subscription_details.subscription);
  return typeof s === "string" ? s : s && s.id;
}

// A client's user_id from an invoice, falling back to fetching the subscription when the
// event carries no metadata (an invoice raised before this code shipped, say).
async function userFromInvoice(inv) {
  const meta = invoiceMeta(inv);
  if (meta.user_id) return { userId: meta.user_id, customerId: customerOf(inv) };
  const sid = subIdOf(inv);
  if (sid) {
    try {
      const s = await fetchSubscription(sid);
      if (s && s.metadata && s.metadata.user_id) {
        return { userId: s.metadata.user_id, customerId: customerOf(inv) };
      }
    } catch {
      /* fall through */
    }
  }
  return { userId: null, customerId: customerOf(inv) };
}

function customerOf(o) {
  const c = o && o.customer;
  return typeof c === "string" ? c : (c && c.id) || null;
}

// ---------------------------------------------------------------------------
// Onboarding payment: flip the invoice to paid, record what they actually chose,
// switch on what they bought, and file the task to build their site.
//
// The flip is CONDITIONAL on status='sent'. Stripe delivers events more than once and
// does not guarantee order, so this is what stops three "Set up site and CRM" tasks
// appearing: zero rows back means another delivery already won, and every side effect
// lives inside the winning transition.
// ---------------------------------------------------------------------------
async function completeOnboardingInvoice(session) {
  const meta = session.metadata || {};
  const invoiceId = meta.invoice_id;
  if (!invoiceId || !/^[0-9a-f-]{36}$/i.test(invoiceId)) return;

  let purchased = null;
  try {
    purchased = meta.purchased ? JSON.parse(meta.purchased) : null;
  } catch {
    purchased = null;
  }

  const subId =
    typeof session.subscription === "string"
      ? session.subscription
      : session.subscription && session.subscription.id;

  const r = await sb(`/rest/v1/portal_invoices?id=eq.${invoiceId}&status=eq.sent`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      status: "paid",
      paid_at: new Date().toISOString(),
      purchased,
      stripe_session_id: session.id || null,
      stripe_subscription_id: subId || null,
    }),
  });
  if (!r.ok) return;
  const rows = await r.json().catch(() => []);
  const invoice = Array.isArray(rows) ? rows[0] : null;
  if (!invoice) return; // another delivery already won — do nothing else.

  const userId = invoice.user_id;

  // Close the loop between what they signed and what they're now being charged. Never
  // fails a payment over it — the acceptance still exists, just without these two ids.
  if (meta.contract_acceptance_id && /^[0-9a-f-]{36}$/i.test(meta.contract_acceptance_id)) {
    try {
      await sb(`/rest/v1/contract_acceptances?id=eq.${meta.contract_acceptance_id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          stripe_checkout_session_id: session.id || null,
          stripe_subscription_id: subId || null,
        }),
      });
    } catch {
      /* recoverable from the session id on the invoice row itself */
    }
  }

  // Switch on what they bought. If their CRM doesn't exist yet — the normal order —
  // there is nowhere to write it, and create-crm seeds flags.paid from this invoice
  // instead. Both paths exist, or a client who paid for Sentinel quietly loses it.
  if (purchased) {
    try {
      const tr = await sb(`/rest/v1/beacon_tenants?owner_id=eq.${userId}&select=id,flags&limit=1`);
      const tenant = tr.ok ? (await tr.json().catch(() => []))[0] : null;
      if (tenant) {
        const flags = tenant.flags && typeof tenant.flags === "object" ? tenant.flags : {};
        await sb(`/rest/v1/beacon_tenants?id=eq.${tenant.id}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          // Read-merge-write: flags is shared with comps and any other per-tenant switch.
          body: JSON.stringify({
            flags: { ...flags, paid: paidEntitlements(purchased) },
            plan: purchased.plan === "max" ? "max" : "maintenance",
          }),
        });
      }
    } catch {
      /* entitlements are recoverable from the invoice; never fail a payment over them */
    }
  }

  const who = await clientName(userId);
  const bits = [purchased && purchased.plan === "max" ? "Max" : "Standard"];
  if (purchased && purchased.seo) bits.push("Sentinel");
  if (purchased && purchased.beacon) bits.push("Beacon");
  if (purchased && purchased.mailbox) bits.push(`${purchased.mailbox} mailboxes`);
  const fee = invoice.setup_fee_pence
    ? `Paid £${(invoice.setup_fee_pence / 100).toLocaleString("en-GB")} upfront · `
    : "";

  await fileTask({
    title: `Set up site and CRM — ${who}`,
    notes: `${fee}${bits.join(" + ")}`,
    at: new Date(Date.now() + 48 * 60 * 60 * 1000),
    userId,
  });
}

async function clientName(userId) {
  try {
    const r = await sb(
      `/rest/v1/profiles?id=eq.${userId}&select=business_name,first_name,last_name,email`
    );
    const p = r.ok ? (await r.json().catch(() => []))[0] : null;
    if (!p) return "client";
    return (
      p.business_name ||
      [p.first_name, p.last_name].filter(Boolean).join(" ").trim() ||
      p.email ||
      "client"
    );
  } catch {
    return "client";
  }
}

// ---------------------------------------------------------------------------
// File a task in WEB-LY'S OWN diary. Tasks are ordinary records in the tasks
// collection (PORTAL-SPEC §3) — `m` is 0-based, and there is no task without a date
// and a time.
//
// The task is created NOW and dated for later, not created later: it is visible the
// moment it matters and needs no scheduler.
//
// Tasks normally hang off an enquiry, so we link to the client's originating enquiry
// where one matches on email; a task with a null enquiry_id still shows in the diary
// as an unlinked entry.
// ---------------------------------------------------------------------------
async function fileTask({ title, notes, at, userId }) {
  const TENANT = process.env.WEBLY_BEACON_TENANT_ID || "fb1e2671-4caf-44c5-8bcd-77bbf81ca769";
  try {
    const cr = await sb(`/rest/v1/beacon_collections?tenant_id=eq.${TENANT}&key=eq.tasks&select=id`);
    const coll = cr.ok ? (await cr.json().catch(() => []))[0] : null;
    if (!coll) return; // no tasks collection — nothing to file into

    let enquiryId = null;
    try {
      const pr = await sb(`/rest/v1/profiles?id=eq.${userId}&select=email`);
      const email = pr.ok ? ((await pr.json().catch(() => []))[0] || {}).email : null;
      if (email) {
        const er = await sb(
          `/rest/v1/beacon_collections?tenant_id=eq.${TENANT}&key=eq.enquiries&select=id`
        );
        const ec = er.ok ? (await er.json().catch(() => []))[0] : null;
        if (ec) {
          const rr = await sb(
            `/rest/v1/beacon_records?collection_id=eq.${ec.id}` +
              `&data->>email=eq.${encodeURIComponent(email)}&select=id&order=created_at.desc&limit=1`
          );
          const rec = rr.ok ? (await rr.json().catch(() => []))[0] : null;
          if (rec) enquiryId = rec.id;
        }
      }
    } catch {
      /* an unlinked task is fine; a missing task is not */
    }

    await sb(`/rest/v1/beacon_records`, {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        tenant_id: TENANT,
        collection_id: coll.id,
        data: {
          enquiry_id: enquiryId,
          title,
          notes,
          y: at.getFullYear(),
          m: at.getMonth(), // 0-based, matching the calendar
          day: at.getDate(),
          tm: "09:00",
        },
      }),
    });
  } catch {
    /* never fail a payment over a diary entry */
  }
}

// When the current run of failed payments began, decided explicitly on every path
// rather than by leaving the column out of an upsert and trusting it to be preserved.
//
// It also means the countdown starts even if only customer.subscription.updated reaches
// us: Stripe does not guarantee ordering, and past_due can arrive without us having seen
// the matching invoice.payment_failed.
async function resolvePastDue(userId, status) {
  if (status !== "past_due" && status !== "unpaid") return null;   // in good standing
  try {
    const r = await sb(
      `/rest/v1/portal_subscriptions?user_id=eq.${userId}&select=past_due_since`
    );
    const cur = r.ok ? (await r.json().catch(() => []))[0] : null;
    // Keep the FIRST failure of this run — restarting it on each retry would mean the
    // 14 days never elapse.
    if (cur && cur.past_due_since) return cur.past_due_since;
  } catch {
    /* fall through to now */
  }
  return new Date().toISOString();
}

// The 14 days are up: Stripe has exhausted its retry schedule and moved the
// subscription to unpaid. Tell us, once.
async function fileChaseTask(userId) {
  const r = await sb(
    `/rest/v1/portal_subscriptions?user_id=eq.${userId}&select=status,past_due_since`
  );
  const cur = r.ok ? (await r.json().catch(() => []))[0] : null;
  if (cur && cur.status === "unpaid") return; // already known — don't file twice
  const who = await clientName(userId);
  await fileTask({
    title: `Chase ${who} — payment overdue`,
    notes: "Stripe has stopped retrying. The subscription is unpaid.",
    at: new Date(),
    userId,
  });
}

// Fetch a subscription from Stripe (used when the event is a checkout session that
// only references the subscription id) to derive plan / customer / period end.
async function fetchSubscription(subId) {
  const SK = process.env.PORTAL_STRIPE_SECRET_KEY;
  const r = await fetch(`https://api.stripe.com/v1/subscriptions/${subId}`, {
    headers: { Authorization: `Bearer ${SK}` },
  });
  return r.json();
}

function subToRow(sub) {
  const userId =
    (sub.metadata && sub.metadata.user_id) || null;
  const item = sub.items && sub.items.data && sub.items.data[0];
  const priceId = item && item.price ? item.price.id : null;
  const customerId =
    typeof sub.customer === "string" ? sub.customer : sub.customer && sub.customer.id;
  // Stripe API 2026-05-27+ moved current_period_end onto the subscription item; fall
  // back to the legacy top-level field for older API versions.
  const periodEnd =
    (item && item.current_period_end) || sub.current_period_end || null;
  return {
    user_id: userId,
    stripe_customer_id: customerId || null,
    plan: planFromPrice(priceId),
    status: sub.status || null,
    current_period_end: periodEnd
      ? new Date(periodEnd * 1000).toISOString()
      : null,
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const secret = process.env.PORTAL_STRIPE_WEBHOOK_SECRET;

  let raw;
  try {
    raw = await readRawBody(req);
  } catch {
    return res.status(400).json({ error: "Could not read body." });
  }

  const sig = req.headers["stripe-signature"];
  if (!verifySignature(raw, sig, secret)) {
    return res.status(400).json({ error: "Invalid signature." });
  }

  let event;
  try {
    event = JSON.parse(raw.toString("utf8"));
  } catch {
    return res.status(400).json({ error: "Invalid payload." });
  }

  try {
    const obj = event.data && event.data.object;
    switch (event.type) {
      case "checkout.session.completed": {
        // An onboarding payment from the quote page carries invoice_id in its metadata.
        // Subscriptions bought from inside the portal don't, and are untouched by this.
        if (obj && obj.metadata && obj.metadata.invoice_id) {
          await completeOnboardingInvoice(obj);
        }
        // Session references the subscription id; fetch it to build the full row.
        if (obj && obj.subscription) {
          const sub = await fetchSubscription(obj.subscription);
          const row = subToRow(sub);
          // Fall back to session metadata / customer if the subscription lacked them.
          if (!row.user_id) {
            row.user_id =
              (obj.metadata && obj.metadata.user_id) ||
              (obj.subscription_data &&
                obj.subscription_data.metadata &&
                obj.subscription_data.metadata.user_id) ||
              null;
          }
          if (!row.stripe_customer_id && obj.customer) {
            row.stripe_customer_id =
              typeof obj.customer === "string" ? obj.customer : obj.customer.id;
          }
          if (row.user_id) await upsertSubscription(row);
        }
        break;
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        const row = subToRow(obj);
        if (row.user_id) {
          // Stripe's retry schedule is configured to span 14 days and end in "Mark the
          // subscription as unpaid" (Revenue Recovery -> Retries). That transition is
          // the notification: the window is up and nobody has paid.
          if (obj.status === "unpaid") await fileChaseTask(row.user_id);
          row.past_due_since = await resolvePastDue(row.user_id, obj.status);
          await upsertSubscription(row);
        }
        break;
      }

      case "invoice.paid": {
        // Back in good standing — clear the countdown so a later decline starts fresh.
        const { userId, customerId } = await userFromInvoice(obj);
        if (userId) {
          await upsertSubscription({
            user_id: userId,
            stripe_customer_id: customerId || undefined,
            status: "active",
            past_due_since: null,
          });
        }
        break;
      }

      case "invoice.payment_failed": {
        const { userId, customerId } = await userFromInvoice(obj);
        if (userId) {
          await upsertSubscription({
            user_id: userId,
            stripe_customer_id: customerId || undefined,
            status: "past_due",
            past_due_since: await resolvePastDue(userId, "past_due"),
          });
        }
        break;
      }
      default:
        // Unhandled event type — acknowledge and move on.
        break;
    }
  } catch {
    // Swallow processing errors after a verified signature so Stripe does not retry
    // forever on a transient downstream failure; still acknowledge receipt.
  }

  return res.status(200).json({ received: true });
};
