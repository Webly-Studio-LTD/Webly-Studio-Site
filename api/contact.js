// Every enquiry and lead from the Web-ly site is emailed to the Web-ly inbox through Resend:
// the contact form, free idea check call-backs, newsletter sign-ups and free audit leads.
// These have their own env names on purpose: setting RESEND_API_KEY and RESEND_FROM
// would also switch on the portal's client quote emails (portal-onboard-link.js).
//
// Beacon CRM is switched off here (29 Nov 2026): its Supabase project is blocked for
// exceeding its egress quota, so every beacon-ingest call failed. To switch it back on,
// restore the beacon-ingest block from `git show 662a905:api/contact.js`.
const NOTIFY_TO = process.env.CONTACT_NOTIFY_TO || 'admin@web-ly.co.uk';

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}

function oneLine(s) {
  return String(s).replace(/[\r\n]+/g, ' ');
}

function validPhone(phone) {
  if (typeof phone !== 'string') return false;
  const digits = phone.replace(/\D/g, '');
  return /^\+?[0-9 ()-]+$/.test(phone) && digits.length >= 9 && digits.length <= 15;
}

function validEmail(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// Resolves true only when Resend accepted the email.
async function sendNotifyEmail({ subject, lines }) {
  const KEY = process.env.CONTACT_RESEND_API_KEY;
  const FROM = process.env.CONTACT_RESEND_FROM;
  if (!KEY || !FROM) return false;

  const html = `
    <div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1a1a1a;max-width:520px">
      ${lines.filter(Boolean).join('\n      ')}
    </div>`;

  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: FROM, to: [NOTIFY_TO], subject: oneLine(subject), html }),
    });
    return r.ok;
  } catch (e) {
    return false;
  }
}

function mailto(email) {
  return `<a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>`;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { name, email, interest, message, phone, domain, type, website } = req.body || {};
  const isCallback = type === 'idea-check';
  const isNewsletter = type === 'newsletter';
  const isAudit = type === 'free-audit';

  // JSON can carry arrays and objects. Only strings are accepted, so nothing odd reaches
  // the email (or the CRM dashboard, which calls string methods on these, if Beacon returns).
  const fields = [name, email, interest, message, phone, domain];
  if (fields.some((v) => v != null && typeof v !== 'string')) {
    return res.status(400).json({ error: 'Invalid request' });
  }

  // Honeypot: the field is hidden from people, so only bots fill it in.
  if (website) return res.status(200).json({ success: true });

  const safeName = String(name || '').slice(0, 120);
  const safeEmail = String(email || '').trim().slice(0, 254);
  const safeInterest = String(interest || '').slice(0, 120);
  // Call-backs keep their short note; contact-form briefs get room (the textarea has no limit).
  const safeMessage = String(message || '').slice(0, isCallback ? 1000 : 5000);
  const safePhone = String(phone || '').trim();
  const safeDomain = String(domain || '').trim().slice(0, 253);

  let mail;
  if (isCallback) {
    if (!name || !validPhone(safePhone)) {
      return res.status(400).json({ error: 'Name and a valid phone number are required' });
    }
    const tel = safePhone.replace(/[^+0-9]/g, '');
    mail = {
      subject: `Call back: ${safeName} on ${safePhone}`,
      lines: [
        `<p><strong>${escapeHtml(safeName)}</strong> asked for a free 30-minute idea check.</p>`,
        `<p style="font-size:22px;margin:16px 0"><a href="tel:${escapeHtml(tel)}">${escapeHtml(safePhone)}</a></p>`,
        safeMessage && `<p>${escapeHtml(safeMessage)}</p>`,
      ],
    };
  } else if (isNewsletter) {
    if (!validEmail(safeEmail)) {
      return res.status(400).json({ error: 'A valid email address is required' });
    }
    mail = {
      subject: `Newsletter sign-up: ${safeEmail}`,
      lines: [`<p>${mailto(safeEmail)} signed up to the Web-ly newsletter.</p>`],
    };
  } else if (isAudit) {
    if (!safeDomain) {
      return res.status(400).json({ error: 'A website address is required' });
    }
    // The email is optional on the free audit form. If what they typed doesn't look like
    // an address, still show it as plain text rather than lose it.
    const auditEmail = validEmail(safeEmail) ? safeEmail : '';
    mail = {
      subject: `Free audit lead: ${safeDomain}`,
      lines: [
        `<p>Someone asked for a free SEO &amp; AI teardown of <strong>${escapeHtml(safeDomain)}</strong>.</p>`,
        auditEmail
          ? `<p>Send the full teardown to ${mailto(auditEmail)}.</p>`
          : safeEmail
            ? `<p>They typed this as their email, but it doesn't look valid: ${escapeHtml(safeEmail)}</p>`
            : `<p>They didn't leave an email address.</p>`,
      ],
    };
  } else {
    if (!name || !email) {
      return res.status(400).json({ error: 'Name and email are required' });
    }
    mail = {
      subject: `Enquiry: ${safeName}${safeInterest ? ` (${safeInterest})` : ''}`,
      lines: [
        `<p><strong>${escapeHtml(safeName)}</strong> sent an enquiry from the contact form.</p>`,
        `<p>${mailto(safeEmail)}</p>`,
        safeInterest && `<p>Interested in: ${escapeHtml(safeInterest)}</p>`,
        safeMessage && `<p style="white-space:pre-wrap">${escapeHtml(safeMessage)}</p>`,
      ],
    };
  }

  // Never say it was received unless it reached the inbox.
  if (!(await sendNotifyEmail(mail))) {
    return res.status(502).json({ error: 'Could not send' });
  }
  return res.status(200).json({ success: true });
};
