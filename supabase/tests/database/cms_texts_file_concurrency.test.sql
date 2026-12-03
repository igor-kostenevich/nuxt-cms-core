-- Concurrency of the import of a translation file (010c-4, C-125): `npm run test:db`.
-- Real sessions over dblink, as cms_field_discovery_concurrency does:
--   - an import batch waits for a text write of the same document (the
--     document mutex), then sees the new translation: a conflict, nothing
--     overwritten;
--   - Edit Mode opening the document waits for the batch, then opens it.
-- The fixture is committed through a separate session and removed at the end.

begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;

select plan(5);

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
  delete from public.cms_pages where key = 'file-cc';
  delete from public.cms_users where user_id in ('00000000-0000-4000-8000-000000004e11', '00000000-0000-4000-8000-000000004e12');
  delete from auth.users where id in ('00000000-0000-4000-8000-000000004e11', '00000000-0000-4000-8000-000000004e12');

  insert into auth.users (id, email) values
    ('00000000-0000-4000-8000-000000004e11', 'editor-a-010c4-cc@example.test'),
    ('00000000-0000-4000-8000-000000004e12', 'editor-b-010c4-cc@example.test');
  insert into public.cms_users (user_id, role, status) values
    ('00000000-0000-4000-8000-000000004e11', 'editor', 'active'),
    ('00000000-0000-4000-8000-000000004e12', 'editor', 'active');
  insert into public.cms_pages (key) values ('file-cc');
  insert into public.cms_page_fields (page_id, address, kind, position)
    select id, 'hero.title', 'text', 0 from public.cms_pages where key = 'file-cc';
  insert into public.cms_page_published (page_id, locale, content)
    select id, public.cms_default_locale(null), '{"hero": {"title": "Original"}}' from public.cms_pages where key = 'file-cc';
$sql$);

-- The translation language of the stack (not the original).
select set_config('cms_test.locale', (select code from public.cms_languages where not is_default order by sort_order limit 1), true);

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

select pg_temp.open_session('cms_a', '00000000-0000-4000-8000-000000004e11');
select pg_temp.open_session('cms_b', '00000000-0000-4000-8000-000000004e12');

create function pg_temp.busy(name text)
returns integer
language sql
as $$
  select pg_sleep(0.3);
  select dblink_is_busy(name);
$$;

-- 1. A batch waits for a text write of the document, then does not overwrite it ---------

select dblink_exec('cms_b', 'begin');
select * from dblink('cms_b', format(
  $$ select (public.cms_texts_set('{"page": "file-cc"}', %L, '{"hero.title": "From the editor"}', null, null))::text $$,
  current_setting('cms_test.locale')
)) as t (r text);
select dblink_send_query('cms_a', format(
  $$ select public.cms_texts_import_apply(%L, '[{ "target": {"page": "file-cc"}, "rows": [
       { "i": 1, "address": "hero.title", "original": "Original", "value": "From the file", "previous": null } ] }]', true, null)::text $$,
  current_setting('cms_test.locale')
));

select is(pg_temp.busy('cms_a'), 1, 'an import batch waits for a text write of the same document');

select dblink_exec('cms_b', 'commit');

select results_eq(
  $$ select (r::jsonb -> 0 ->> 'status') || '/' || (r::jsonb -> 0 ->> 'reason') from dblink_get_result('cms_a') as t (r text) $$,
  $$ values ('conflict/changed') $$,
  'then the translation it did not see is a conflict, even with Overwrite'
);
select * from dblink_get_result('cms_a') as t (r text);

select is(
  (select r from dblink('cms_setup', format($sql$
    select d.content ->> 'hero.title' from public.cms_page_draft d join public.cms_pages p on p.id = d.page_id
      where p.key = 'file-cc' and d.locale = %L
  $sql$, current_setting('cms_test.locale'))) as t (r text)),
  'From the editor',
  'the editor''s translation stays'
);

-- 2. Edit Mode opening the document waits for the batch ------------------------------------

select dblink_exec('cms_a', 'begin');
select * from dblink('cms_a', format(
  $$ select public.cms_texts_import_apply(%L, '[{ "target": {"page": "file-cc"}, "rows": [
       { "i": 1, "address": "hero.title", "original": "Original", "value": "From the file", "previous": "From the editor" } ] }]', true, null)::text $$,
  current_setting('cms_test.locale')
)) as t (r text);
select dblink_send_query('cms_b', $$ select public.cms_page_lock_acquire('file-cc')::text $$);

select is(pg_temp.busy('cms_b'), 1, 'Edit Mode opening the document waits for the batch (no global lock: this document only)');

select dblink_exec('cms_a', 'commit');

select isnt(
  (select r from dblink_get_result('cms_b') as t (r text)),
  null,
  'then it opens the document'
);
select * from dblink_get_result('cms_b') as t (r text);

-- Cleanup -------------------------------------------------------------------------

select dblink_disconnect('cms_a');
select dblink_disconnect('cms_b');

select dblink_exec('cms_setup', $sql$
  delete from public.cms_page_locks where page_id in (select id from public.cms_pages where key = 'file-cc');
  delete from public.cms_pages where key = 'file-cc';
  delete from public.cms_users where user_id in ('00000000-0000-4000-8000-000000004e11', '00000000-0000-4000-8000-000000004e12');
  delete from auth.users where id in ('00000000-0000-4000-8000-000000004e11', '00000000-0000-4000-8000-000000004e12');
$sql$);

select dblink_disconnect('cms_setup');

select * from finish();

rollback;
