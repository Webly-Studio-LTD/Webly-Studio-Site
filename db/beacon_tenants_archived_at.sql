-- Migration: beacon_tenants.archived_at
-- Supabase project: ylyzzukmqbptolcdlwna (Web-ly hub)
--
-- IMPORTANT: apply this MANUALLY via the Supabase dashboard SQL editor (or the
-- Supabase MCP apply_migration tool). It is NOT applied by any deploy step.
--
-- WHAT THIS COLUMN MEANS.
--
--   archived_at IS NULL      -> the CRM is live. This is every existing row's
--                               state today, so no backfill is needed.
--   archived_at IS a timestamp -> the CRM is archived: hidden from the CRM
--                               switcher, the client list and its members'
--                               tenant resolution, but every row survives
--                               untouched and restoring is a single UPDATE
--                               back to NULL.
--
-- There is no separate status enum. The column answers one question — live or
-- archived — and that is unambiguous on its own. (PORTAL-SPEC's documented
-- `beacon_tenants.status` column does not exist in this database and is not
-- being added here; nothing reads it.)
--
-- Archiving is reversible and touches only this column. Permanent deletion is
-- a separate, later, one-way action that is only reachable once a tenant is
-- archived (archived_at is NOT NULL) — see api/_portal-team.js's tenant-delete
-- action. Point-in-Time Recovery is NOT enabled on this project, so that
-- delete is unrecoverable; archived_at is what makes it a deliberate second
-- act rather than a single click away from a live CRM.

alter table public.beacon_tenants
  add column if not exists archived_at timestamptz;
