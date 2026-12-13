// Creates a Stripe Checkout Session (mode=subscription) for the client portal via the
// REST API (no SDK — matches checkout.js). The signed-in Supabase user IS the Stripe
// customer; one customer can carry multiple client line items.
//
// POST { plan, addons?: { seo?:bool, beacon?:bool, mailbox?:number }, access_token }
//
// It also serves the two UNAUTHENTICATED actions behind the onboarding quote page, which
// has no login and is keyed only by its token:
//
//   action 'quote-get'  -> what to show on /quote/<token>
//   action 'quote-pay'  -> a Checkout Session for the choices they made
//
// ...and the signed-in client's Stripe Billing Portal:
//
//   action 'billing-portal' -> manage/cancel their own subscription
//
// billing-portal was api/portal-billing.js until the deployment hit the Hobby plan's
// 12-function ceiling. It is the same product area, the same auth and the same shape of
// response, so it multiplexes here exactly as PORTAL-SPEC §2 requires.
//
// These live here rather than on api/portal-onboard-link.js deliberately: that function
// is admin-gated top to bottom, and an unauthenticated path must never be added to it.
// Both are named explicitly below; anything else, including an absent action, falls
// through to the login-required subscription path — the stricter side, not the looser.

const PLAN_PRICE = {
  maintenance: () => process.env.STRIPE_PRICE_MAINTENANCE,
  max: () => process.env.STRIPE_PRICE_MAX,
};

// The version of /sentinel-agreement.html currently in force. Bump this — and insert a
// matching row into sentinel_agreement_versions — whenever the terms change; existing
// acceptances keep pointing at the version they actually agreed to.
const SENTINEL_AGREEMENT_VERSION = "2026-11-04";

// A value matched with PostgREST ilike must not act as a pattern: escape its wildcards.
function likeLiteral(v) {
  return String(v).replace(/[\\%_*]/g, (c) => "\\" + c);
}

function clientIp(req) {
  const xf = req.headers && req.headers["x-forwarded-for"];
  if (xf) return String(xf).split(",")[0].trim();
  return (req.socket && req.socket.remoteAddress) || null;
}

const ADDON_PRICE = {
  seo: () => process.env.STRIPE_PRICE_SEO,
  beacon: () => process.env.STRIPE_PRICE_BEACON,
  mailbox: () => process.env.STRIPE_PRICE_MAILBOX,
};

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const action = (req.body || {}).action;
  if (action === "quote-get") return handleQuoteGet({ req, res });
  if (action === "quote-pay") return handleQuotePay({ req, res });
  if (action === "billing-portal") return handleBillingPortal({ req, res });

  const { plan, addons = {}, access_token } = req.body || {};
  const planPrice = PLAN_PRICE[plan] && PLAN_PRICE[plan]();
  if (!planPrice) return res.status(400).json({ error: "Unknown or unconfigured plan." });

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

  // Resolve the signed-in user — subscriptions require login.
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
    return res.status(401).json({ error: "Please sign in to subscribe." });
  }

  // Build the line items: chosen plan (qty 1) + any add-ons (mailbox is quantity-based).
  // Max is a bundle that already includes SEO + Beacon, so those add-ons are ignored on
  // Max to avoid double-charging; mailboxes are a separate add-on on any plan.
  const bundlesSeoBeacon = plan === "max";
  const form = new URLSearchParams();
  let li = 0;
  form.set(`line_items[${li}][price]`, planPrice);
  form.set(`line_items[${li}][quantity]`, "1");
  li++;

  if (addons.seo && !bundlesSeoBeacon) {
    const p = ADDON_PRICE.seo();
    if (p) {
      form.set(`line_items[${li}][price]`, p);
      form.set(`line_items[${li}][quantity]`, "1");
      li++;
    }
  }
  if (addons.beacon && !bundlesSeoBeacon) {
    const p = ADDON_PRICE.beacon();
    if (p) {
      form.set(`line_items[${li}][price]`, p);
      form.set(`line_items[${li}][quantity]`, "1");
      li++;
    }
  }
  const mailboxQty = parseInt(addons.mailbox, 10);
  if (Number.isFinite(mailboxQty) && mailboxQty > 0) {
    const p = ADDON_PRICE.mailbox();
    if (p) {
      form.set(`line_items[${li}][price]`, p);
      form.set(`line_items[${li}][quantity]`, String(mailboxQty));
      li++;
    }
  }

  form.set("mode", "subscription");
  form.set("subscription_data[metadata][user_id]", user.id);
  form.set("allow_promotion_codes", "true");
  form.set("success_url", `${ORIGIN}/portal?billing=success`);
  form.set("cancel_url", `${ORIGIN}/portal?billing=cancelled`);

  // Reuse the stored Stripe customer if we have one; otherwise let Checkout create one
  // from customer_email so this account maps to a single customer going forward.
  let customerId = null;
  if (SERVICE) {
    try {
      const cr = await fetch(
        `${SUPABASE_URL}/rest/v1/portal_subscriptions?user_id=eq.${user.id}&select=stripe_customer_id`,
        { headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` } }
      );
      if (cr.ok) {
        const rows = await cr.json();
        if (Array.isArray(rows) && rows[0] && rows[0].stripe_customer_id) {
          customerId = rows[0].stripe_customer_id;
        }
      }
    } catch {
      /* ignore — fall back to customer_email */
    }
  }

  if (customerId) {
    form.set("customer", customerId);
  } else if (user.email) {
    form.set("customer_email", user.email);
  }

  try {
    const sres = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${SK}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form,
    });
    const session = await sres.json();
    if (session.error) return res.status(500).json({ error: session.error.message });
    return res.status(200).json({ url: session.url });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};

// ---------------------------------------------------------------------------
// The quote page's back end. Both actions are public: the token IS the access
// control, so it is looked up exactly and never pattern-matched, and an unknown
// token is answered identically to an expired one — never confirm what exists.
// ---------------------------------------------------------------------------

const SB = () => ({
  url: process.env.SUPABASE_URL,
  key: process.env.SUPABASE_SERVICE_ROLE_KEY,
});

function sbFetch(path, opts = {}) {
  const { url, key } = SB();
  return fetch(`${url}${path}`, {
    ...opts,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      ...(opts.headers || {}),
    },
  });
}

// Tokens are 32 hex characters and nothing else. Shape-checked before the value is ever
// interpolated into a PostgREST filter.
function cleanToken(t) {
  const s = String(t || "").trim();
  return /^[0-9a-f]{32}$/i.test(s) ? s : null;
}

async function loadQuote(token) {
  const r = await sbFetch(
    `/rest/v1/portal_invoices?token=eq.${token}` +
      `&select=id,user_id,setup_fee_pence,setup_price_id,plan,addons,status,expires_at&limit=1`
  );
  if (!r.ok) return null;
  const rows = await r.json().catch(() => []);
  return (Array.isArray(rows) ? rows[0] : null) || null;
}

// Read the live unit_amount of each price from Stripe so the page never shows a number
// that has drifted away from what the customer will actually be charged.
async function livePrices(SK) {
  const ids = {
    maintenance: process.env.STRIPE_PRICE_MAINTENANCE,
    max: process.env.STRIPE_PRICE_MAX,
    seo: process.env.STRIPE_PRICE_SEO,
    beacon: process.env.STRIPE_PRICE_BEACON,
    mailbox: process.env.STRIPE_PRICE_MAILBOX,
  };
  const out = {};
  await Promise.all(
    Object.entries(ids).map(async ([k, id]) => {
      if (!id) {
        out[k] = null;
        return;
      }
      try {
        const r = await fetch(`https://api.stripe.com/v1/prices/${id}`, {
          headers: { Authorization: `Bearer ${SK}` },
        });
        const p = await r.json();
        out[k] = p && Number.isFinite(p.unit_amount) ? p.unit_amount : null;
      } catch {
        out[k] = null;
      }
    })
  );
  return out;
}

async function handleQuoteGet({ req, res }) {
  const token = cleanToken((req.body || {}).token);
  // An unknown token and an expired one get the same answer, so this can't be used to
  // discover which tokens are real.
  const gone = () => res.status(200).json({ state: "expired" });
  if (!token) return gone();

  try {
    const q = await loadQuote(token);
    if (!q) return gone();
    if (q.status === "paid") return res.status(200).json({ state: "paid" });
    if (q.status !== "sent") return gone();
    if (q.expires_at && Date.parse(q.expires_at) < Date.now()) return gone();

    const pr = await sbFetch(
      `/rest/v1/profiles?id=eq.${q.user_id}&select=business_name,first_name,last_name,email`
    );
    const prof = pr.ok ? (await pr.json().catch(() => []))[0] : null;
    const businessName =
      (prof &&
        (prof.business_name ||
          [prof.first_name, prof.last_name].filter(Boolean).join(" ").trim())) ||
      "your business";

    const prices = await livePrices(process.env.PORTAL_STRIPE_SECRET_KEY);

    return res.status(200).json({
      state: "live",
      business_name: businessName,
      first_name: (prof && prof.first_name) || null,
      setup_fee_pence: q.setup_fee_pence,
      quoted: { plan: q.plan, ...(q.addons || {}) },
      prices,
    });
  } catch {
    return gone();
  }
}

async function handleQuotePay({ req, res }) {
  const body = req.body || {};
  const token = cleanToken(body.token);
  if (!token) return res.status(400).json({ error: "This proposal is no longer available." });

  const SK = process.env.PORTAL_STRIPE_SECRET_KEY;
  const ORIGIN =
    process.env.PORTAL_SITE_URL ||
    (req.headers &&
      (req.headers.origin ||
        (req.headers["x-forwarded-proto"] && req.headers.host
          ? req.headers["x-forwarded-proto"] + "://" + req.headers.host
          : null))) ||
    process.env.SITE_URL ||
    "https://www.web-ly.co.uk";

  try {
    const q = await loadQuote(token);
    if (!q) return res.status(404).json({ error: "This proposal is no longer available." });
    if (q.status === "paid") {
      return res.status(409).json({ error: "This proposal has already been paid." });
    }
    if (q.status !== "sent") {
      return res.status(404).json({ error: "This proposal is no longer available." });
    }
    if (q.expires_at && Date.parse(q.expires_at) < Date.now()) {
      return res.status(410).json({ error: "This proposal has expired." });
    }

    // THE CUSTOMER SENDS CHOICES, NEVER AMOUNTS. Every line below is rebuilt from the
    // STRIPE_PRICE_* env vars and this row's own setup_price_id. That is precisely why
    // the upfront cost cannot be amended: it is not a number this request can influence.
    const plan = body.plan === "max" ? "max" : "maintenance";
    const planPrice = PLAN_PRICE[plan]();
    if (!planPrice) return res.status(500).json({ error: "That plan is not available right now." });

    const isMax = plan === "max";
    const mboxRaw = parseInt(body.mailbox, 10);
    if (body.mailbox != null && (!Number.isFinite(mboxRaw) || mboxRaw < 0 || mboxRaw > 20)) {
      return res.status(400).json({ error: "Choose between 0 and 20 mailboxes." });
    }
    const mailbox = Number.isFinite(mboxRaw) ? Math.max(0, Math.min(20, mboxRaw)) : 0;
    // Max bundles Sentinel and Beacon — never charge for them on top of it.
    const wantSeo = !isMax && !!body.seo;
    const wantBeacon = !isMax && !!body.beacon;

    const pr = await sbFetch(
      `/rest/v1/profiles?id=eq.${q.user_id}&select=email,business_name,first_name,last_name`
    );
    const prof = pr.ok ? (await pr.json().catch(() => []))[0] : null;
    const businessName =
      (prof && (prof.business_name || [prof.first_name, prof.last_name].filter(Boolean).join(" ").trim())) ||
      null;

    // The Sentinel SEO Services Agreement only applies when Sentinel is actually part
    // of this order — Standard-only clients never need to accept it.
    const needsContract = isMax || wantSeo;
    let acceptanceId = null;
    let promotionCodeId = null;
    let freePeriodClaimed = false;

    let signerName = "";
    if (needsContract) {
      signerName = typeof body.signer_name === "string" ? body.signer_name.trim() : "";
      if (body.agree !== true || !signerName) {
        return res
          .status(400)
          .json({ error: "Please read and agree to the Sentinel SEO Services Agreement to continue." });
      }
    }

    // Every discount code is validated here, for every order. Stripe's hosted page is
    // never allowed to take a code of its own, or the free-period checks below could be
    // skipped by simply typing the code there instead.
    const discountCode = typeof body.discount_code === "string" ? body.discount_code.trim() : "";
    if (discountCode) {
      const cr = await fetch(
        `https://api.stripe.com/v1/promotion_codes?code=${encodeURIComponent(discountCode)}&active=true&limit=1`,
        { headers: { Authorization: `Bearer ${SK}` } }
      );
      const cj = await cr.json().catch(() => null);
      const promo = cj && Array.isArray(cj.data) ? cj.data[0] : null;
      if (!promo) {
        return res.status(400).json({ error: "That discount code isn't valid." });
      }

      // The free-period offer is the configured coupon, or failing that any 100%-off
      // coupon, so an unset env var fails closed rather than handing out free months.
      const coupon = promo.coupon || {};
      const freeCoupon = process.env.PORTAL_STRIPE_COUPON_SENTINEL_FREE3;
      const isFreeOffer = (freeCoupon && coupon.id === freeCoupon) || coupon.percent_off === 100;
      if (isFreeOffer) {
        if (!needsContract) {
          return res
            .status(400)
            .json({ error: "That code only applies to orders that include Sentinel SEO." });
        }
        // Once only per business, even across a cancel and re-sign-up under a different
        // account. Business name is the only stable identifier before a company number is
        // on file, and it is editable, so the account and email are checked too. Claims
        // on this same proposal don't count, so an abandoned checkout can be retried.
        const prior = `/rest/v1/contract_acceptances?free_period_claimed=eq.true&invoice_id=neq.${q.id}&select=id&limit=1`;
        const checks = [`${prior}&user_id=eq.${q.user_id}`];
        if (prof && prof.email) checks.push(`${prior}&signer_email=ilike.${encodeURIComponent(likeLiteral(prof.email))}`);
        if (businessName) checks.push(`${prior}&business_name=ilike.${encodeURIComponent(likeLiteral(businessName))}`);
        for (const path of checks) {
          const dr = await sbFetch(path);
          if (!dr.ok) {
            return res.status(500).json({ error: "We couldn't check that code right now. Please try again." });
          }
          const rows = await dr.json().catch(() => null);
          if (!Array.isArray(rows)) {
            return res.status(500).json({ error: "We couldn't check that code right now. Please try again." });
          }
          if (rows.length) {
            return res.status(400).json({ error: "This business has already used its free trial period." });
          }
        }
        freePeriodClaimed = true;
      }
      promotionCodeId = promo.id;
    }

    if (needsContract) {
      const ar = await sbFetch(`/rest/v1/contract_acceptances`, {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          user_id: q.user_id,
          invoice_id: q.id,
          agreement_key: "sentinel-seo-services",
          agreement_version: SENTINEL_AGREEMENT_VERSION,
          signer_name: signerName,
          signer_email: (prof && prof.email) || null,
          business_name: businessName,
          ip_address: clientIp(req),
          user_agent: (req.headers && req.headers["user-agent"]) || null,
          free_period_claimed: freePeriodClaimed,
        }),
      });
      if (!ar.ok) {
        return res
          .status(500)
          .json({ error: "Something went wrong recording your agreement. Please try again." });
      }
      const acceptanceRows = await ar.json().catch(() => []);
      acceptanceId = Array.isArray(acceptanceRows) && acceptanceRows[0] && acceptanceRows[0].id;
    }

    const form = new URLSearchParams();
    let li = 0;
    const line = (price, qty) => {
      if (!price) return;
      form.set(`line_items[${li}][price]`, price);
      form.set(`line_items[${li}][quantity]`, String(qty));
      li++;
    };

    line(planPrice, 1);
    if (wantSeo) line(ADDON_PRICE.seo(), 1);
    if (wantBeacon) line(ADDON_PRICE.beacon(), 1);
    if (mailbox > 0) line(ADDON_PRICE.mailbox(), mailbox);
    // The upfront fee: a one-time price created when the invoice was raised.
    if (q.setup_fee_pence > 0 && q.setup_price_id) line(q.setup_price_id, 1);

    form.set("mode", "subscription");
    // Only a code validated above is ever applied. allow_promotion_codes is deliberately
    // never set: it would let the customer type the free-period code into Stripe's page
    // and skip the once-per-business check.
    if (promotionCodeId) form.set("discounts[0][promotion_code]", promotionCodeId);
    form.set("success_url", `${ORIGIN}/quote/${token}?paid=1`);
    form.set("cancel_url", `${ORIGIN}/quote/${token}`);

    // What they actually chose, recorded on the session so the webhook can write it
    // back without re-deriving it from line items.
    const purchased = {
      plan,
      seo: wantSeo,
      beacon: wantBeacon,
      mailbox,
      setup_fee_pence: q.setup_fee_pence,
    };
    form.set("metadata[invoice_id]", q.id);
    form.set("metadata[user_id]", q.user_id);
    form.set("metadata[purchased]", JSON.stringify(purchased));
    // On the subscription too: Stripe copies a subscription's metadata onto every
    // invoice it ever raises, so a decline eighteen months from now still identifies
    // its client with no lookup.
    form.set("subscription_data[metadata][invoice_id]", q.id);
    form.set("subscription_data[metadata][user_id]", q.user_id);
    form.set("subscription_data[metadata][onboarding]", "1");
    if (acceptanceId) {
      form.set("metadata[contract_acceptance_id]", acceptanceId);
      form.set("subscription_data[metadata][contract_acceptance_id]", acceptanceId);
    }

    if (prof && prof.email) form.set("customer_email", prof.email);

    const sres = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${SK}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form,
    });
    const session = await sres.json();
    if (session.error) return res.status(500).json({ error: session.error.message });
    return res.status(200).json({ url: session.url });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

// ---------------------------------------------------------------------------
// action: 'billing-portal' — a Stripe Billing (Customer) Portal session so the
// signed-in client can manage or cancel their own subscription. Moved verbatim from
// api/portal-billing.js; behaviour and responses are unchanged.
// ---------------------------------------------------------------------------
async function handleBillingPortal({ req, res }) {
  const { access_token } = req.body || {};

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

  // Resolve the signed-in user.
  let user = null;
  if (access_token) {
    try {
      const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        headers: { apikey: ANON, Authorization: `Bearer ${access_token}` },
      });
      if (r.ok) user = await r.json();
    } catch {
      /* ignore — handled below */
    }
  }
  if (!user || !user.id) {
    return res.status(401).json({ error: "Please sign in to manage billing." });
  }

  // Look up their Stripe customer id (service role — bypasses RLS).
  let customerId = null;
  if (SERVICE) {
    try {
      const cr = await fetch(
        `${SUPABASE_URL}/rest/v1/portal_subscriptions?user_id=eq.${user.id}&select=stripe_customer_id`,
        { headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` } }
      );
      if (cr.ok) {
        const rows = await cr.json();
        if (Array.isArray(rows) && rows[0] && rows[0].stripe_customer_id) {
          customerId = rows[0].stripe_customer_id;
        }
      }
    } catch {
      /* ignore — treated as no account below */
    }
  }

  if (!customerId) {
    return res.status(404).json({ error: "No billing account yet — subscribe first." });
  }

  const form = new URLSearchParams();
  form.set("customer", customerId);
  form.set("return_url", `${ORIGIN}/portal`);

  try {
    const sres = await fetch("https://api.stripe.com/v1/billing_portal/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${SK}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form,
    });
    const session = await sres.json();
    if (session.error) return res.status(500).json({ error: session.error.message });
    return res.status(200).json({ url: session.url });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
