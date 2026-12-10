-- Concurrency of text writes on entries and of the schema (010c-1, C-119, C-121):
-- `npm run test:db`. Real sessions over dblink, as cms_texts_concurrency
-- (010d) does for pages. What they show:
--   - the editor of an entry waits for a write from the Texts screen, and the
--     Texts screen then gets "open in Edit Mode";
--   - Publish waits for a write and skips a draft that changed meanwhile;
--   - a schema sync waits for a write that relies on the schema.
-- The fixture is committed through a separate session and removed at the
-- end; the schema row of the database is put back as it was.

begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;

select plan(9);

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
select set_config('cms_test.started', clock_timestamp()::text, true);

-- The schema row as it is, to put back at the end. This test's own row left by
-- an interrupted run is not the site's: it is not kept (the server's next sync
-- writes the deployed schema again), so an interrupted run cannot make the
-- fixture permanent.
select set_config('cms_test.schema', coalesce(
  (select r from dblink('cms_setup', $sql$ select (select row_to_json(s)::text from public.cms_schema s where s.build_id <> 'pgtap-cc') $sql$) as t (r text)),
  ''
), true);

select dblink_exec('cms_setup', $sql$
  delete from public.cms_entries where id = '00000000-0000-4000-8000-00000000dd01';
  delete from public.cms_users where user_id in ('00000000-0000-4000-8000-00000000dd11', '00000000-0000-4000-8000-00000000dd12');
  delete from auth.users where id in ('00000000-0000-4000-8000-00000000dd11', '00000000-0000-4000-8000-00000000dd12');

  insert into auth.users (id, email) values
    ('00000000-0000-4000-8000-00000000dd11', 'editor-010c-concurrency@example.test'),
    ('00000000-0000-4000-8000-00000000dd12', 'admin-010c-concurrency@example.test');
  insert into public.cms_users (user_id, role, status) values
    ('00000000-0000-4000-8000-00000000dd11', 'editor', 'active'),
    ('00000000-0000-4000-8000-00000000dd12', 'admin', 'active');

  insert into public.cms_schema (id, spec, hash, build_id, built_at)
    values (1, '{"types": {"ccvacancy": {"route": false, "fields": {"title": {"type": "text", "required": true}, "summary": {"type": "textarea"}}}}, "texts": []}',
            repeat('c', 64), 'pgtap-cc', '1970-01-01')
    on conflict (id) do update set spec = excluded.spec, hash = excluded.hash, build_id = excluded.build_id, built_at = excluded.built_at;

  insert into public.cms_entries (id, type) values ('00000000-0000-4000-8000-00000000dd01', 'ccvacancy');
  insert into public.cms_page_published (page_id, locale, content)
    values ('00000000-0000-4000-8000-00000000dd01', coalesce(public.cms_default_locale(null), 'en'), '{"title": "T", "summary": "S"}');
$sql$);

select set_config('cms_test.locale', coalesce(public.cms_default_locale(null), 'en'), true);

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

select pg_temp.open_session('cms_a', '00000000-0000-4000-8000-00000000dd11');
select pg_temp.open_session('cms_b', '00000000-0000-4000-8000-00000000dd11');
select pg_temp.open_session('cms_p', '00000000-0000-4000-8000-00000000dd12');
select dblink_connect('cms_s', current_setting('cms_test.conn'));
select dblink_exec('cms_s', 'set role service_role');

create function pg_temp.set_texts(entries text)
returns text
language sql
as $$
  select format(
    'select public.cms_texts_set(%L, %L, %L, null, %L)::text',
    json_build_object('entry', '00000000-0000-4000-8000-00000000dd01', 'type', 'ccvacancy')::text,
    current_setting('cms_test.locale'), entries, repeat('c', 64)
  )
$$;

create function pg_temp.busy(name text)
returns integer
language sql
as $$
  select pg_sleep(0.3);
  select dblink_is_busy(name);
$$;

-- 1. The editor of the entry waits for a write from the Texts screen ---------------------

select dblink_exec('cms_a', 'begin');
select * from dblink('cms_a', pg_temp.set_texts('{"summary": "A"}')) as t (r text);
select dblink_send_query('cms_b', $$ select public.cms_entry_lock_acquire('ccvacancy', '00000000-0000-4000-8000-00000000dd01')::text $$);

select is(pg_temp.busy('cms_b'), 1, 'taking the lock of an entry waits for a text write (entry mutex)');

select dblink_exec('cms_a', 'commit');
select set_config('cms_test.token', (select r from dblink_get_result('cms_b') as t (r text)), true);
select * from dblink_get_result('cms_b') as t (r text);

select isnt(current_setting('cms_test.token'), '', 'the editor gets the lock after the write');

-- 2. While the editor holds the lock, the Texts screen is refused ----------------------------

select dblink_send_query('cms_a', pg_temp.set_texts('{"summary": "A2"}'));
select count(*) from dblink_get_result('cms_a', false) as t (r text);
select set_config('cms_test.error', dblink_error_message('cms_a'), true);
select count(*) from dblink_get_result('cms_a', false) as t (r text);

select ok(
  current_setting('cms_test.error') like '%is open in Edit Mode%',
  'the Texts screen gets "open in Edit Mode"'
);

select * from dblink('cms_b', format(
  $$ select public.cms_entry_lock_release('ccvacancy', '00000000-0000-4000-8000-00000000dd01', %L)::text $$,
  current_setting('cms_test.token')
)) as t (r text);

-- 3. Publish waits for a write and skips a draft that changed --------------------------------

-- The marker the admin's screen read before the write.
select set_config('cms_test.marker', (
  select r from dblink('cms_p', format(
    $sql$ select p.preview ->> 'marker' from public.cms_item_preview(%L, %L) p $sql$,
    '[{"entry": "00000000-0000-4000-8000-00000000dd01", "type": "ccvacancy"}]', repeat('c', 64))) as t (r text)
), true);

select dblink_exec('cms_a', 'begin');
select * from dblink('cms_a', pg_temp.set_texts('{"summary": "A3"}')) as t (r text);
select dblink_send_query('cms_p', format(
  'select r.status || %L || coalesce(r.reason, %L) from public.cms_item_publish(%L, %L, %L) r',
  ':', '',
  json_build_array(json_build_object(
    'target', json_build_object('entry', '00000000-0000-4000-8000-00000000dd01', 'type', 'ccvacancy'),
    'marker', current_setting('cms_test.marker'), 'versionId', gen_random_uuid()
  ))::text,
  repeat('c', 64), 'texts'
));

select is(pg_temp.busy('cms_p'), 1, 'publishing waits for a write of the entry');

select dblink_exec('cms_a', 'commit');

select results_eq(
  $$ select r from dblink_get_result('cms_p') as t (r text) $$,
  $$ values ('skipped:changed') $$,
  'the draft changed while publishing waited: skipped, not published half-way'
);
select * from dblink_get_result('cms_p') as t (r text);

-- 4. A schema sync waits for a write that relies on the schema -------------------------------

select dblink_exec('cms_a', 'begin');
select * from dblink('cms_a', pg_temp.set_texts('{"summary": "A4"}')) as t (r text);
select dblink_send_query('cms_s', format(
  'select public.cms_schema_sync(%L, %L, %L, %L)',
  '{"types": {"ccvacancy": {"route": false, "fields": {"title": {"type": "text", "required": true}}}}, "texts": []}',
  repeat('d', 64), 'pgtap-cc-2', '1970-01-02'
));

select is(pg_temp.busy('cms_s'), 1, 'a schema sync waits for a write that holds the schema');

select dblink_exec('cms_a', 'commit');

select results_eq(
  $$ select r from dblink_get_result('cms_s') as t (r text) $$,
  $$ values ('updated') $$,
  'then the newer schema is written'
);
select * from dblink_get_result('cms_s') as t (r text);

select dblink_send_query('cms_a', pg_temp.set_texts('{"summary": "A5"}'));
select count(*) from dblink_get_result('cms_a', false) as t (r text);
select set_config('cms_test.error', dblink_error_message('cms_a'), true);
select count(*) from dblink_get_result('cms_a', false) as t (r text);

select ok(
  current_setting('cms_test.error') like '%schema of the site changed%',
  'a write with the old hash is refused afterwards'
);

-- Cleanup -------------------------------------------------------------------------

select dblink_disconnect('cms_a');
select dblink_disconnect('cms_b');
select dblink_disconnect('cms_p');
select dblink_disconnect('cms_s');

select dblink_exec('cms_setup', format($sql$
  delete from public.cms_activity
    where created_at >= %L::timestamptz
      and entity_id = '00000000-0000-4000-8000-00000000dd01';
  delete from public.cms_entries where id = '00000000-0000-4000-8000-00000000dd01';
  delete from public.cms_users where user_id in ('00000000-0000-4000-8000-00000000dd11', '00000000-0000-4000-8000-00000000dd12');
  delete from auth.users where id in ('00000000-0000-4000-8000-00000000dd11', '00000000-0000-4000-8000-00000000dd12');
  delete from public.cms_schema;
$sql$, current_setting('cms_test.started')));

select dblink_exec('cms_setup', format(
  $sql$ insert into public.cms_schema select * from json_populate_record(null::public.cms_schema, %L::json) where %L <> '' $sql$,
  nullif(current_setting('cms_test.schema'), ''), current_setting('cms_test.schema')
));

select is(
  (select r from dblink('cms_setup', $sql$ select (select row_to_json(s)::text from public.cms_schema s) $sql$) as t (r text)),
  nullif(current_setting('cms_test.schema'), ''),
  'the schema row is back as it was'
);

select dblink_disconnect('cms_setup');

select * from finish();

rollback;
