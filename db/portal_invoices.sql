-- Migration: public.portal_invoices (+ portal_subscriptions.past_due_since)
-- Supabase project: ylyzzukmqbptolcdlwna (Web-ly hub)
--
-- Backs the onboarding invoice flow: Web-ly presses Invoice on a client's profile, the
-- client receives a link to /quote/<token>, amends their subscriptions, and pays. The
-- webhook (api/portal-webhook.js) flips the row to 'paid' and files the setup task.
--
-- RLS is enabled with NO POLICIES on purpose. Only the service role reads or writes this
-- table; Web-ly admins reach it through admin-gated actions on api/portal-onboard-link.js.
-- No policy means there is no client-side path to get wrong, rather than a policy that
-- could be written wrong.
--
-- ALREADY APPLIED to the live project on 2026-07-24. Kept here as the record. If it is
-- ever re-applied, do so via the Supabase dashboard SQL editor or the MCP apply_migration
-- tool — no deploy step runs it.

create table if not exists public.portal_invoices (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid not null references auth.users (id) on delete cascade,
  token                  text not null unique,          -- 32 hex; the quote page's only key
  setup_fee_pence        integer not null default 0,    -- LOCKED once sent
  setup_price_id         text,                          -- the Stripe one-time price
  plan                   text not null,                 -- what we quoted
  addons                 jsonb not null default '{}',   -- what we quoted
  status                 text not null default 'draft', -- draft | sent | paid | void
  purchased              jsonb,                         -- what they ACTUALLY chose
  sent_at                timestamptz,
  emailed_at             timestamptz,
  paid_at                timestamptz,
  expires_at             timestamptz,
  stripe_session_id      text,
  stripe_subscription_id text,
  created_at             timestamptz not null default now()
);

create index if not exists portal_invoices_user_created_idx
  on public.portal_invoices (user_id, created_at desc);

alter table public.portal_invoices enable row level security;

-- When the current run of failed payments began. Set on the first invoice.payment_failed
-- and cleared on every invoice.paid, so a re-decline starts a fresh 14 days and the
-- column self-heals rather than drifting.
alter table public.portal_subscriptions
  add column if not exists past_due_since timestamptz;
