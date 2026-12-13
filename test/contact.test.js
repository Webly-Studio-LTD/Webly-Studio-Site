const test = require("node:test");
const assert = require("node:assert");

// No real email is ever sent: fetch is replaced before each call.
process.env.CONTACT_RESEND_API_KEY = "test-key";
process.env.CONTACT_RESEND_FROM = "Web-ly <test@example.com>";
delete process.env.CONTACT_NOTIFY_TO;
const handler = require("../api/contact.js");

function fakeRes() {
  return {
    statusCode: 0, body: undefined, headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    end() { return this; },
  };
}

async function post(body, { ok = true, throws = false } = {}) {
  const calls = [];
  global.fetch = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    if (throws) throw new Error("network down");
    return { ok };
  };
  const res = fakeRes();
  await handler({ method: "POST", body }, res);
  return { res, calls };
}

test("contact form is emailed and nothing goes to Beacon", async () => {
  const { res, calls } = await post({ name: "Ann", email: "ann@example.com", interest: "Web Design", message: "Hi" });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].url, "https://api.resend.com/emails");
  assert.deepStrictEqual(calls[0].body.to, ["admin@web-ly.co.uk"]);
  assert.match(calls[0].body.subject, /^Enquiry: Ann \(Web Design\)$/);
  assert.match(calls[0].body.html, /ann@example\.com/);
});

test("call-back is emailed with a Call back subject", async () => {
  const { res, calls } = await post({ type: "idea-check", name: "Bob", phone: "07700 900123" });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].body.subject, "Call back: Bob on 07700 900123");
});

test("newsletter sign-up is emailed", async () => {
  const { res, calls } = await post({ type: "newsletter", email: "c@example.com" });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(calls[0].body.subject, "Newsletter sign-up: c@example.com");
});

test("free audit lead is emailed, with or without an email", async () => {
  let r = await post({ type: "free-audit", domain: "shop.co.uk", email: "d@example.com" });
  assert.strictEqual(r.res.statusCode, 200);
  assert.strictEqual(r.calls[0].body.subject, "Free audit lead: shop.co.uk");
  assert.match(r.calls[0].body.html, /d@example\.com/);
  r = await post({ type: "free-audit", domain: "shop.co.uk" });
  assert.strictEqual(r.res.statusCode, 200);
  assert.match(r.calls[0].body.html, /didn't leave an email/);
  r = await post({ type: "free-audit", domain: "shop.co.uk", email: "jo@shop<x>" });
  assert.strictEqual(r.res.statusCode, 200);
  assert.match(r.calls[0].body.html, /doesn't look valid: jo@shop&lt;x&gt;/);
});

test("a failed or refused send is an error, never success", async () => {
  for (const opt of [{ ok: false }, { throws: true }]) {
    for (const body of [
      { name: "Ann", email: "ann@example.com" },
      { type: "idea-check", name: "Bob", phone: "07700 900123" },
      { type: "newsletter", email: "c@example.com" },
      { type: "free-audit", domain: "shop.co.uk" },
    ]) {
      const { res } = await post(body, opt);
      assert.strictEqual(res.statusCode, 502, JSON.stringify(body));
      assert.ok(!res.body.success);
    }
  }
});

test("missing Resend settings is an error and makes no request", async () => {
  const key = process.env.CONTACT_RESEND_API_KEY;
  delete process.env.CONTACT_RESEND_API_KEY;
  try {
    const { res, calls } = await post({ name: "Ann", email: "ann@example.com" });
    assert.strictEqual(res.statusCode, 502);
    assert.strictEqual(calls.length, 0);
  } finally {
    process.env.CONTACT_RESEND_API_KEY = key;
  }
});

test("validation rejects bad input without sending", async () => {
  for (const body of [
    { name: "Ann" },
    { email: "ann@example.com" },
    { type: "idea-check", name: "Bob", phone: "123" },
    { type: "newsletter", email: "not-an-email" },
    { type: "free-audit", domain: "  " },
    { name: ["Ann"], email: "ann@example.com" },
    { type: "free-audit", domain: { x: 1 } },
  ]) {
    const { res, calls } = await post(body);
    assert.strictEqual(res.statusCode, 400, JSON.stringify(body));
    assert.strictEqual(calls.length, 0);
  }
});

test("honeypot quietly drops bots without sending", async () => {
  const { res, calls } = await post({ type: "newsletter", email: "c@example.com", website: "spam" });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(calls.length, 0);
});

test("user text is HTML-escaped, length-capped and kept off new lines in the subject", async () => {
  const { calls } = await post({
    name: "<b>Ann</b>\r\nBcc: x@y.z" + "a".repeat(200),
    email: "ann@example.com",
    message: "<script>alert(1)</script>" + "m".repeat(6000),
  });
  const { subject, html } = calls[0].body;
  assert.ok(!/[\r\n]/.test(subject));
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(!html.includes("<b>Ann</b>"));
  assert.ok(html.includes("m".repeat(4000)));
  assert.ok(!html.includes("m".repeat(5000)));
  assert.ok(subject.length < 160);
});

test("call-back notes are still capped at 1,000 characters", async () => {
  const { calls } = await post({ type: "idea-check", name: "Bob", phone: "07700 900123", message: "n".repeat(3000) });
  assert.ok(calls[0].body.html.includes("n".repeat(1000)));
  assert.ok(!calls[0].body.html.includes("n".repeat(1001)));
});

test("non-POST methods are refused", async () => {
  const res = fakeRes();
  await handler({ method: "GET" }, res);
  assert.strictEqual(res.statusCode, 405);
});
