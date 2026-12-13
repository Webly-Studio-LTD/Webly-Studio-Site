-- Migration: beacon_members.perms
-- Supabase project: ylyzzukmqbptolcdlwna (Web-ly hub)
--
-- IMPORTANT: apply this MANUALLY via the Supabase dashboard SQL editor (or the
-- Supabase MCP apply_migration tool). It is NOT applied by any deploy step.
--
-- perms.areas ABSENT  -> every area. Every pre-existing row (including every owner)
--                        keeps full access, so no backfill is needed.
-- perms.areas = [...]  -> exactly those areas. An empty array means none.
--
-- No RLS policy is added. beacon_members already carries beacon_members_select
-- ((user_id = auth.uid()) OR beacon_is_member(tenant_id)), which is what lets the
-- portal read its own perms on boot, and beacon_members_write (owner-only writes).
-- Listing OTHER members still goes through the service-role endpoint, because that
-- needs profiles and auth.users data a client may not read.

alter table public.beacon_members
  add column if not exists perms jsonb not null default '{}'::jsonb;
