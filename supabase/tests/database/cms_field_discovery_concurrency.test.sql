-- Concurrency of field discovery (010c-2, C-123): `npm run test:db`.
-- Real sessions over dblink, as cms_texts_concurrency does. What they show:
--   - two scans of one page: the second waits for the page mutex, then is busy;
--   - Edit Mode writing the registry while a scan saves: the save waits, then
--     is superseded (the live render wins);
--   - a scan waits for a text write of the same page (the same page mutex).
-- The fixture is committed through a separate session and removed at the end.

begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;

select plan(7);

select set_config(
  'cms_test.conn',
  format(
    'host=%s port=%s dbname=%s user=postgres password=postgres',
    coalesce(host(inet_server_addr()), 'db'),
    coalesce(inet_server_port(), 5432),
    current_database()
  ),
  true
);

select dblink_connect('cms_setup', current_setting('cms_test.conn'));

select dblink_exec('cms_setup', $sql$
  delete from public.cms_field_scans where scope = 'page' and key = 'disc-cc';
  delete from public.cms_pages where key = 'disc-cc';
  delete from public.cms_users where user_id in ('00000000-0000-4000-8000-000000003c11', '00000000-0000-4000-8000-000000003c12');
  delete from auth.users where id in ('00000000-0000-4000-8000-000000003c11', '00000000-0000-4000-8000-000000003c12');

  insert into auth.users (id, email) values
    ('00000000-0000-4000-8000-000000003c11', 'editor-a-010c2-cc@example.test'),
    ('00000000-0000-4000-8000-000000003c12', 'editor-b-010c2-cc@example.test');
  insert into public.cms_users (user_id, role, status) values
    ('00000000-0000-4000-8000-000000003c11', 'editor', 'active'),
    ('00000000-0000-4000-8000-000000003c12', 'editor', 'active');
  insert into public.cms_pages (key) values ('disc-cc');
$sql$);

create function pg_temp.open_session(name text, user_id text)
returns void
language plpgsql
as $$
begin
  perform dblink_connect(name, current_setting('cms_test.conn'));
  perform dblink_exec(name, 'set role authenticated');
  perform dblink_exec(name, format(
    'set request.jwt.claims = %L',
    json_build_object('sub', user_id, 'role', 'authenticated')::text
  ));
end;
$$;

select pg_temp.open_session('cms_a', '00000000-0000-4000-8000-000000003c11');
select pg_temp.open_session('cms_b', '00000000-0000-4000-8000-000000003c12');

create function pg_temp.busy(name text)
returns integer
language sql
as $$
  select pg_sleep(0.3);
  select dblink_is_busy(name);
$$;

-- 1. Two scans of one page ---------------------------------------------------------------

select dblink_exec('cms_a', 'begin');
select set_config('cms_test.token', (
  select r from dblink('cms_a', $$ select public.cms_fields_discover_claim('{"page": "disc-cc"}', 'cc-build', 'infinity') ->> 'token' $$) as t (r text)
), true);
select dblink_send_query('cms_b', $$ select public.cms_fields_discover_claim('{"page": "disc-cc"}', 'cc-build', 'infinity') ->> 'status' $$);

select is(pg_temp.busy('cms_b'), 1, 'a second scan of the page waits for the first claim (page mutex)');

select dblink_exec('cms_a', 'commit');

select results_eq(
  $$ select r from dblink_get_result('cms_b') as t (r text) $$,
  $$ values ('busy') $$,
  'then it sees the lease and does not scan'
);
select * from dblink_get_result('cms_b') as t (r text);

-- 2. Edit Mode writes the registry while the scan saves ----------------------------------

select dblink_exec('cms_b', 'begin');
select * from dblink('cms_b', $$
  select public.cms_fields_register('{"page": "disc-cc"}', '/cc', 'cc-build', '[{ "address": "hero.title", "kind": "text", "label": "Live" }]', 'infinity')::text
$$) as t (r text);
select dblink_send_query('cms_a', format(
  $$ select public.cms_fields_discover_save('{"page": "disc-cc"}', %L, 'cc-build', null, '[{ "address": "hero.title", "kind": "text", "label": "Scan" }]', 'infinity') $$,
  current_setting('cms_test.token')
));

select is(pg_temp.busy('cms_a'), 1, 'the scan save waits for Edit Mode');

select dblink_exec('cms_b', 'commit');

select results_eq(
  $$ select r from dblink_get_result('cms_a') as t (r text) $$,
  $$ values ('superseded') $$,
  'then it is superseded: the live render is newer'
);
select * from dblink_get_result('cms_a') as t (r text);

select is(
  (select r from dblink('cms_setup', $sql$
    select f.label from public.cms_page_fields f join public.cms_pages p on p.id = f.page_id
      where p.key = 'disc-cc' and f.address = 'hero.title'
  $sql$) as t (r text)),
  'Live',
  'the registry holds what Edit Mode saw'
);

-- 3. A scan waits for a text write of the page --------------------------------------------

select dblink_exec('cms_b', 'begin');
select * from dblink('cms_b', $$ select (public.cms_texts_set('{"page": "disc-cc"}', coalesce(public.cms_default_locale(null), 'en'), '{"hero.title": "Hi"}', null, null) ->> 'updatedAt')::text $$) as t (r text);
select dblink_send_query('cms_a', $$ select public.cms_fields_discover_claim('{"page": "disc-cc"}', 'cc-build', 'infinity', true) ->> 'status' $$);

select is(pg_temp.busy('cms_a'), 1, 'a claim waits for a text write of the same page');

select dblink_exec('cms_b', 'commit');

select results_eq(
  $$ select r from dblink_get_result('cms_a') as t (r text) $$,
  $$ values ('claimed') $$,
  'then it starts, with the marker of the written content'
);
select * from dblink_get_result('cms_a') as t (r text);

-- Cleanup -------------------------------------------------------------------------

select dblink_disconnect('cms_a');
select dblink_disconnect('cms_b');

select dblink_exec('cms_setup', $sql$
  delete from public.cms_field_scans where scope = 'page' and key = 'disc-cc';
  delete from public.cms_pages where key = 'disc-cc';
  delete from public.cms_users where user_id in ('00000000-0000-4000-8000-000000003c11', '00000000-0000-4000-8000-000000003c12');
  delete from auth.users where id in ('00000000-0000-4000-8000-000000003c11', '00000000-0000-4000-8000-000000003c12');
$sql$);

select dblink_disconnect('cms_setup');

select * from finish();

rollback;
