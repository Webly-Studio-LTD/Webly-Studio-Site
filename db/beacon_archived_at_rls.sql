-- Migration: make archived_at an ACCESS boundary, not just a display filter
-- Supabase project: ylyzzukmqbptolcdlwna (Web-ly hub)
-- Written 2026-07-29. Follows db/beacon_tenants_archived_at.sql, which added the
-- column but deliberately changed no policy.
--
-- IMPORTANT: apply this MANUALLY via the Supabase dashboard SQL editor (or the
-- Supabase MCP apply_migration tool). It is NOT applied by any deploy step.
--
--
-- WHY THIS EXISTS.
--
-- Archiving a CRM today is a presentation state only. client-dashboard.html's
-- resolvePrimaryTenant() puts archived_at=is.null in the QUERY, so an archived
-- tenant never reaches the browser and its people land in the ordinary "no CRM
-- yet" state. That is correct as far as it goes, but it is the only thing
-- standing between an archived client and their data. Underneath it:
--
--   * Not one policy on beacon_tenants / beacon_collections / beacon_records /
--     beacon_members mentions archived_at. Membership and ownership are the
--     whole test.
--   * Archiving does not touch the client's session. Their JWT keeps working.
--   * `authenticated` holds column-level UPDATE on every column of
--     beacon_tenants, archived_at included.
--
-- So an archived client who opens devtools, copies their access_token and
-- re-issues that same request WITHOUT the filter gets the tenant back, and
-- beacon_is_member(tenant_id) then hands over every collection and record in
-- it. Worse, because beacon_tenants_update is `owner_id = auth.uid()` and
-- clients own their own tenant, the owner can PATCH archived_at back to NULL
-- and un-archive themselves — the CRM would simply reappear in the Web-ly
-- client list as "CRM live", with nothing to say it had ever been archived.
--
--
-- THE RULE THIS MIGRATION ESTABLISHES.
--
--   An archived tenant is FROZEN and INVISIBLE to its own people.
--   No read, no write, no membership change, no restore, no delete — for
--   owners and members alike, through RLS.
--
-- Web-ly staff are unaffected. Every admin action (archive, restore, export,
-- delete, and the whole of api/portal-onboard-link.js) runs through the
-- service-role `sb` helper defined at portal-onboard-link.js:89, which bypasses
-- RLS entirely. Restore therefore still works after this migration — that was
-- checked before writing it, and it is the reason archiving can safely be made
-- a one-way door for the client without becoming one for us.
--
--
-- SAFETY NOTES FOR THE REVIEWER.
--
--  1. No recursion. beacon_is_member is about to read beacon_tenants, whose own
--     SELECT policy calls beacon_is_member. That would loop if the function did
--     not bypass RLS — it does: all three functions are SECURITY DEFINER owned
--     by `postgres`, all four tables are owned by `postgres`, and none has
--     FORCE ROW LEVEL SECURITY set, so the table owner is exempt from RLS
--     inside the function body. beacon_is_owner already reads beacon_tenants
--     this way today and is proof the shape works.
--  2. No client write path is lost. The only direct RLS touch the browser makes
--     on beacon_tenants is the single SELECT at client-dashboard.html:830.
--     settings-save and branding-save go through the service key, not RLS.
--  3. Nothing here is destructive and nothing is one-way. Every statement is a
--     policy or function redefinition; the rollback at the foot of this file
--     restores the exact prior definitions verbatim.
--
--
-- WHAT THIS MIGRATION DOES **NOT** FIX.
--
-- RLS cannot reach anything holding the service-role key. Three such paths
-- still ignore archived_at, and each needs a separate code change:
--
--   a. api/portal-onboard-link.js — tenantAccess() (~line 125) resolves the
--      tenant with `select=id,name,slug,plan,flags,owner_id`, which does not
--      even fetch archived_at. Every TENANT_ACTION (team-list, team-add,
--      team-perms, team-remove, team-resend, settings-save, branding-save) is
--      therefore still runnable by an archived tenant's owner against their own
--      archived CRM, over the service key, with RLS never consulted. team-add
--      creates real auth users. This is the biggest remaining hole and the one
--      to close next.
--   b. api/beacon-tokens.js — authenticates the user with the anon key, then
--      does all its real work with SERVICE (line 68) and never checks
--      archived_at. An archived tenant's member can still list, mint and revoke
--      that CRM's API tokens.
--   c. The `beacon-ingest` edge function (ACTIVE, verify_jwt=false) is token-
--      authenticated and service-role backed. Existing API tokens for an
--      archived tenant keep accepting inbound records, so an archived CRM
--      quietly keeps filling up.
--
-- Applying this migration alone is still a strict improvement — it closes the
-- data-read and self-restore holes, which are the ones that matter for an
-- offboarded client — but it should not be mistaken for archive being airtight.


-- ---------------------------------------------------------------------------
-- 1. The three membership helpers.
--
-- These are the chokepoints. Teaching them about archived_at closes the data
-- paths in one edit each, rather than repeating the condition across six
-- policies and hoping a seventh added later remembers it.
-- ---------------------------------------------------------------------------

-- Used by: beacon_collections_select, beacon_records_select,
--          beacon_members_select (member branch), beacon_tenants_select
--          (member branch).
create or replace function public.beacon_is_member(_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select exists(
    select 1
    from public.beacon_members m
    join public.beacon_tenants t on t.id = m.tenant_id
    where m.tenant_id = _tenant
      and m.user_id = auth.uid()
      and t.archived_at is null
  );
$function$;

-- Used by: beacon_collections_mutate, beacon_records_mutate.
-- Without this, a member could still WRITE into a CRM they can no longer read.
create or replace function public.beacon_has_write(_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select exists(
    select 1
    from public.beacon_members m
    join public.beacon_tenants t on t.id = m.tenant_id
    where m.tenant_id = _tenant
      and m.user_id = auth.uid()
      and m.role in ('owner', 'admin', 'member')
      and t.archived_at is null
  );
$function$;

-- Used by: beacon_members_write. Stops the owner of an archived CRM adding or
-- removing people on it.
create or replace function public.beacon_is_owner(_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select exists(
    select 1
    from public.beacon_tenants t
    where t.id = _tenant
      and t.owner_id = auth.uid()
      and t.archived_at is null
  );
$function$;


-- ---------------------------------------------------------------------------
-- 2. The beacon_tenants policies.
--
-- Each of these tests owner_id = auth.uid() DIRECTLY rather than going through
-- a helper, so step 1 does not cover them. They are the self-restore hole.
-- ---------------------------------------------------------------------------

-- SELECT: the owner branch needs the same guard the member branch just gained.
-- After this, an archived tenant's row is invisible to its own owner, so the
-- filter at client-dashboard.html:830 stops being load-bearing — it becomes a
-- tidy default rather than the only defence.
drop policy if exists beacon_tenants_select on public.beacon_tenants;
create policy beacon_tenants_select on public.beacon_tenants
  for select
  using (
    (owner_id = auth.uid() or public.beacon_is_member(id))
    and archived_at is null
  );

-- UPDATE: this is the one that mattered. USING stops the owner acting on an
-- already-archived row (no self-restore); WITH CHECK stops them archiving
-- themselves in the first place, which is deliberate — archiving is a Web-ly
-- act, listed in ADMIN_ACTIONS and never in TENANT_ACTIONS.
--
-- Note the prior policy had no explicit WITH CHECK, so Postgres reused USING
-- for the check. Both are spelled out here so the behaviour is stated, not
-- inherited.
drop policy if exists beacon_tenants_update on public.beacon_tenants;
create policy beacon_tenants_update on public.beacon_tenants
  for update
  using (owner_id = auth.uid() and archived_at is null)
  with check (owner_id = auth.uid() and archived_at is null);

-- DELETE: same freeze, for consistency — an archived CRM should not be
-- destroyable by its own owner while Web-ly still holds it for restore.
--
-- Left deliberately unchanged: this policy still lets an owner DELETE their own
-- LIVE tenant outright. That predates archiving and is a separate question
-- (there is no Point-in-Time Recovery on this project, so it is unrecoverable).
-- Raising it here rather than fixing it silently, because tightening it would
-- change behaviour nobody asked about in this round.
drop policy if exists beacon_tenants_delete on public.beacon_tenants;
create policy beacon_tenants_delete on public.beacon_tenants
  for delete
  using (owner_id = auth.uid() and archived_at is null);


-- ---------------------------------------------------------------------------
-- 3. Deliberate residual: beacon_members_select.
--
-- Its first branch is `user_id = auth.uid()`, which is NOT guarded above. A
-- person can therefore still see their own membership row for an archived
-- tenant, and learn that tenant's id from it. That id buys them nothing — every
-- table it could be used against now goes through beacon_is_member — and the
-- branch is what lets anyone see their own memberships at all, so guarding it
-- risks more than it gains. Documented rather than changed.
-- ---------------------------------------------------------------------------


-- ---------------------------------------------------------------------------
-- VERIFY (run after applying).
--
-- "Live Like Kings" is archived in production as of 2026-07-29, so it is the
-- natural subject. Run as the tenant OWNER, not as service role — the SQL
-- editor runs as postgres and will bypass RLS, showing you a false pass.
-- The honest check is from the browser: sign in as the client and re-issue
-- the read without the filter.
--
--   -- 1. Confirm the helpers now carry the join (expect archived_at in all 3):
--   select proname, pg_get_functiondef(oid) ilike '%archived_at%' as guarded
--   from pg_proc where proname in
--     ('beacon_is_member','beacon_has_write','beacon_is_owner');
--
--   -- 2. Confirm all three beacon_tenants policies carry the condition:
--   select policyname, cmd, qual, with_check from pg_policies
--   where schemaname='public' and tablename='beacon_tenants' order by policyname;
--
--   -- 3. From the client's browser console, signed in as the archived tenant's
--   --    owner. Both must come back empty AFTER this migration:
--   --      GET  /rest/v1/beacon_tenants?select=*           -> []   (no filter)
--   --      PATCH /rest/v1/beacon_tenants?id=eq.<id>        -> 0 rows
--   --           body {"archived_at": null}
--
--   -- 4. Confirm Web-ly's own paths still work: archive, then RESTORE the same
--   --    CRM from the client's person page. Restore is service-role and must be
--   --    unaffected; if it fails, this migration is wrong, not the portal.
-- ---------------------------------------------------------------------------


-- ---------------------------------------------------------------------------
-- ROLLBACK (verbatim prior definitions, captured from the live database
-- 2026-07-29 before any change).
--
--   create or replace function public.beacon_is_member(_tenant uuid)
--   returns boolean language sql stable security definer set search_path to 'public'
--   as $$
--     select exists(select 1 from public.beacon_members m
--       where m.tenant_id = _tenant and m.user_id = auth.uid());
--   $$;
--
--   create or replace function public.beacon_has_write(_tenant uuid)
--   returns boolean language sql stable security definer set search_path to 'public'
--   as $$
--     select exists(
--       select 1 from public.beacon_members m
--       where m.tenant_id = _tenant
--         and m.user_id = auth.uid()
--         and m.role in ('owner', 'admin', 'member')
--     );
--   $$;
--
--   create or replace function public.beacon_is_owner(_tenant uuid)
--   returns boolean language sql stable security definer set search_path to 'public'
--   as $$
--     select exists(select 1 from public.beacon_tenants t
--       where t.id = _tenant and t.owner_id = auth.uid());
--   $$;
--
--   drop policy if exists beacon_tenants_select on public.beacon_tenants;
--   create policy beacon_tenants_select on public.beacon_tenants
--     for select using (owner_id = auth.uid() or public.beacon_is_member(id));
--
--   drop policy if exists beacon_tenants_update on public.beacon_tenants;
--   create policy beacon_tenants_update on public.beacon_tenants
--     for update using (owner_id = auth.uid());
--
--   drop policy if exists beacon_tenants_delete on public.beacon_tenants;
--   create policy beacon_tenants_delete on public.beacon_tenants
--     for delete using (owner_id = auth.uid());
-- ---------------------------------------------------------------------------
