-- Analytics (013): `npm run test:db`.
-- The permissions, the owner-only switch and its Activity event.
-- One transaction, rolled back at the end.

begin;

create extension if not exists pgtap with schema extensions;

select plan(13);

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-000000013004', 'customer-013@example.test'),
  ('00000000-0000-4000-8000-000000013001', 'owner-013@example.test'),
  ('00000000-0000-4000-8000-000000013002', 'admin-013@example.test'),
  ('00000000-0000-4000-8000-000000013003', 'editor-013@example.test');

insert into public.cms_users (user_id, role, status)
values
  ('00000000-0000-4000-8000-000000013001', 'owner', 'active'),
  ('00000000-0000-4000-8000-000000013002', 'admin', 'active'),
  ('00000000-0000-4000-8000-000000013003', 'editor', 'active');

update public.cms_site_settings set analytics_enabled = true where id = 1;
delete from public.cms_activity;

create function pg_temp.as_user(user_id text)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', user_id, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end;
$$;

create function pg_temp.analytics_events()
returns setof jsonb
language sql
security definer
as $$
  select details from public.cms_activity where action = 'update' and entity_type = 'settings' order by created_at
$$;

-- Permissions ------------------------------------------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-000000013001');
select ok(public.cms_can('analytics.view') and public.cms_can('analytics.manage'), 'owner may view and manage analytics');

select pg_temp.as_user('00000000-0000-4000-8000-000000013002');
select ok(public.cms_can('analytics.view'), 'admin may view analytics');
select ok(not public.cms_can('analytics.manage'), 'admin may not manage analytics');

select pg_temp.as_user('00000000-0000-4000-8000-000000013003');
select ok(not public.cms_can('analytics.view') and not public.cms_can('analytics.manage'), 'editor has no analytics');

-- Owner-only switch ------------------------------------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-000000013002');
select throws_ok(
  $$ update public.cms_site_settings set analytics_enabled = false where id = 1 $$,
  '42501',
  'Only the owner may switch analytics collection',
  'admin cannot switch analytics collection'
);
select lives_ok(
  $$ update public.cms_site_settings set maintenance_mode = maintenance_mode, analytics_enabled = true where id = 1 $$,
  'admin still updates the other direct column when the switch keeps its value'
);

select pg_temp.as_user('00000000-0000-4000-8000-000000013001');
select lives_ok(
  $$ update public.cms_site_settings set analytics_enabled = false where id = 1 $$,
  'owner switches analytics collection off'
);

reset role;

select is(
  (select analytics_enabled from public.cms_site_settings where id = 1),
  false,
  'the switch is stored'
);

select ok(
  exists (
    select 1 from pg_temp.analytics_events() d, jsonb_array_elements(d -> 'changes') c
    where c ->> 'field' = 'analytics_enabled' and (c ->> 'from')::boolean and not (c ->> 'to')::boolean
  ),
  'switching is written to Activity with the values'
);

set local role anon;
select is(
  (select analytics_enabled from public.cms_site_settings where id = 1),
  false,
  'the public site reads the switch'
);
reset role;

-- No write path for anon or a signed-in user without a CMS role -------------------
-- The owner turned the switch off above: set it back so a change would show.
update public.cms_site_settings set analytics_enabled = true where id = 1;

set local role anon;
select throws_ok(
  $$ update public.cms_site_settings set analytics_enabled = false where id = 1 $$,
  '42501',
  null,
  'anon cannot write the switch'
);
reset role;

select pg_temp.as_user('00000000-0000-4000-8000-000000013004');
update public.cms_site_settings set analytics_enabled = false where id = 1;
reset role;
select is(
  (select analytics_enabled from public.cms_site_settings where id = 1),
  true,
  'a signed-in user without a CMS role changes nothing'
);

-- Without a signed-in user (migration, secret key) the guard does not apply.
select lives_ok(
  $$ update public.cms_site_settings set analytics_enabled = true where id = 1 $$,
  'a write without a CMS user is not guarded'
);

select * from finish();

rollback;
