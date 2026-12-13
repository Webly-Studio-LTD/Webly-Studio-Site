# Web-ly Studio website

[![CI](https://github.com/Webly-Studio-LTD/Webly-Studio-Site/actions/workflows/ci.yml/badge.svg)](https://github.com/Webly-Studio-LTD/Webly-Studio-Site/actions/workflows/ci.yml)

The website of Web-ly, a Berkshire studio that builds software, apps and websites from concept to production. Live at **[web-ly.co.uk](https://www.web-ly.co.uk)**.

![The web-ly.co.uk home page](.github/readme/home.png)

## Features

- **Marketing site:** home, portfolio, software and web design pages, five case studies (ALICE, Horizn, Sentinel, Vondr and a trading backtester), product pages, and 130 local landing pages for towns across Berkshire and the surrounding area (173 HTML files in all).
- **Free SEO Audit:** a visitor enters their website and gets an instant teardown: an opportunity score, quick fixes and competitors to watch. The page sends the address to the teardown API of [Sentinel](https://www.web-ly.co.uk/sentinel), Web-ly's SEO platform (a separate app), which fetches the home page and has Claude analyse it through the Anthropic API. The lead is also emailed to the team through `api/contact.js` and Resend, which handles the contact form, call-back requests and newsletter sign-ups too.
- **Client portal** (`/portal`): clients and Web-ly staff sign in with Supabase Auth (email and password, or Google). Clients see their own CRM workspace (records, collections and team members with per-area permissions) and their plan, and can raise support requests. Staff can create client accounts, send invoices and quotes, and connect a client's Google Search Console data. Billing runs on Stripe Checkout and webhooks. The portal can be installed as a web app.
- **Blog:** articles on web design, SEO, AI search visibility and app development. The index reads its list of posts from `blog/posts.json`.

## Tech stack

| Layer | What it uses |
|---|---|
| Pages | Hand-written HTML, vanilla JavaScript, no front-end framework |
| Styling | Tailwind CSS 3 (`src/input.css` and `tailwind.config.js` compiled to `style.css`) |
| Shared layout | `scripts/layout.mjs` stamps the header and footer from `partials/` into every page |
| Server code | Node.js serverless functions on Vercel (`api/`) |
| Data and sign-in | Supabase: Postgres with row-level security, Auth, an edge function |
| Payments | Stripe Checkout and webhooks |
| Email | Resend |
| Search data | Google Search Console API (OAuth) |
| AI | Claude via the Anthropic API, for the Free SEO Audit (called through Sentinel) |
| Tests | Node's built-in test runner (`node:test`) |
| Hosting | Vercel |

## Architecture

```mermaid
flowchart LR
    B["Browser"] -->|"pages, CSS, JS"| CDN["Vercel CDN<br/>(static files)"]
    B -->|"forms and portal actions"| FN["Vercel functions<br/>api/"]
    B -->|"sign-in, then the user's own rows<br/>(anon key + RLS)"| SB[("Supabase<br/>Auth + Postgres")]
    FN -->|"service-role key,<br/>server-side only"| SB
    FN --> RS["Resend<br/>(email)"]
    FN --> ST["Stripe<br/>(billing)"]
    FN --> GSC["Google Search Console API"]
    ST -->|"webhooks"| FN
    B -->|"Free SEO Audit"| SEN["Sentinel teardown API<br/>(separate app)"]
    SEN --> AN["Anthropic API<br/>(Claude)"]
```

## Running it locally

Needs Node.js 24.

```sh
npm ci
npm run build                     # stamp the shared header and footer, then build style.css
npm test                          # the test suite
npm run lint                      # ESLint
node scripts/layout.mjs --check   # fails if a page's header or footer is out of date
```

To browse the static pages, serve the folder, for example with `python3 -m http.server 8080`. Clean URLs such as `/contact` only work on Vercel, so open `/contact.html` and so on.

The functions in `api/` need their settings. Copy `.env.example` to `.env`, fill in the values, and run `vercel dev` from a folder linked to a Vercel project. The static pages and the tests need no settings.

## Deployment

The site is hosted on Vercel. Vercel runs `npm run build`, serves the repository root as static files (`vercel.json` sets `outputDirectory` to `.`), and deploys each file in `api/` as a Node.js function. `.vercelignore` keeps tests, scripts and other internal files out of the deployment.

Every push and pull request runs the CI workflow in `.github/workflows/ci.yml`: install, ESLint, the layout check, the tests and the build.

## Security

- **Secrets stay out of the code.** Keys live in Vercel's environment variables. `.env.example` lists every setting with no real values, and `.gitignore` keeps `.env` files out of git.
- **Row-level security.** Every table in the Supabase database has row-level security switched on. The browser only ever holds Supabase's public anon key and the signed-in user's own session, so what a visitor can read or change is decided by the database's policies.
- **The service-role key never reaches the browser.** It is used only inside the `api/` functions. The portal's functions check the caller's Supabase session (and, for staff actions, that the caller is Web-ly staff) before acting, and the Stripe webhook checks Stripe's signature.
- **No tracking.** There are no analytics or advertising scripts and no tracking cookies. The portal keeps only what it needs to keep a user signed in.

## Project status

Live and maintained by Webly Studio Ltd. Internal plans and specifications are kept outside this repository.

---

© Webly Studio Ltd. All rights reserved. See [LICENSE](LICENSE).
