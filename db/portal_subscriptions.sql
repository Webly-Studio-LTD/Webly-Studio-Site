-- Migration: public.portal_subscriptions
-- Supabase project: ylyzzukmqbptolcdlwna (Web-ly hub)
--
-- Backs the client-portal billing backend. One row per Supabase user (the user IS the
-- Stripe customer). Written by api/portal-webhook.js using the SERVICE ROLE key, which
-- bypasses RLS — so no insert/update policy is needed for the webhook. Users may read
-- only their own row.
--
-- IMPORTANT: apply this MANUALLY via the Supabase dashboard SQL editor (or the Supabase
-- MCP apply_migration tool). It is NOT applied automatically by any deploy step.

create table if not exists public.portal_subscriptions (
  user_id             uuid primary key references auth.users (id) on delete cascade,
  stripe_customer_id  text,
  plan                text,
  status              text,
  current_period_end  timestamptz,
  updated_at          timestamptz not null default now()
);

alter table public.portal_subscriptions enable row level security;

-- A user can read (only) their own subscription row.
drop policy if exists "portal_subscriptions_select_own" on public.portal_subscriptions;
create policy "portal_subscriptions_select_own"
  on public.portal_subscriptions
  for select
  using (auth.uid() = user_id);
