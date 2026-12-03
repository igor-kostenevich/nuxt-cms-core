-- Lock order of text writes and language deletion (010c, review C-11, C-14, C-15):
-- `npm run test:db`. Real sessions over dblink, as cms_texts_concurrency does; the
-- fixture commits through a separate session and is removed at the end.
--
-- The order everywhere: the schema row, the languages, the document, its lock
-- row, its draft. Deleting a language takes its row FIRST (FOR UPDATE), so:
--   1. it waits for a text write that holds the language and takes nothing of
--      the page meanwhile (no cycle with the writer's lock row);
--   2. no draft of the deleted language is left behind by that write;
--   3. a write that starts after it does not find the language;
--   4. a write that starts while the deletion is half done (the drafts deleted,
--      the language row not yet) waits for it and is refused: no draft of the
--      deleted language is written behind it (an orphan);
--   5. two cold reads of the counters at once finish both (the memo rows are
--      written in one order: no deadlock).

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

select dblink_exec('cms_setup', $sql$
  delete from public.cms_pages where key like 'lang-cc%';
  delete from public.cms_languages where code in ('cc', 'dd');
  drop trigger if exists cms_test_slow_delete on public.cms_page_revisions;
  drop function if exists public.cms_test_slow_delete();
  delete from public.cms_users where user_id in ('00000000-0000-4000-8000-000000004f11', '00000000-0000-4000-8000-000000004f12');
  delete from auth.users where id in ('00000000-0000-4000-8000-000000004f11', '00000000-0000-4000-8000-000000004f12');

  insert into auth.users (id, email) values
    ('00000000-0000-4000-8000-000000004f11', 'editor-lang-cc@example.test'),
    ('00000000-0000-4000-8000-000000004f12', 'admin-lang-cc@example.test');
  insert into public.cms_users (user_id, role, status) values
    ('00000000-0000-4000-8000-000000004f11', 'editor', 'active'),
    ('00000000-0000-4000-8000-000000004f12', 'owner', 'active');
  insert into public.cms_languages (code, name, native_name, active, is_default, sort_order)
    values ('cc', 'Concurrency', 'Concurrency', true, false, 99), ('dd', 'Concurrency 2', 'Concurrency 2', true, false, 98);
  -- A pause inside the deletion of a language (only in a session that asks for it), after its drafts are deleted.
  create function public.cms_test_slow_delete() returns trigger language plpgsql as $f$
  begin
    if current_setting('cms_test.slow', true) = 'on' then
      perform pg_sleep(2);
    end if;
    return null;
  end;
  $f$;
  create trigger cms_test_slow_delete before delete on public.cms_page_revisions
    for each statement execute function public.cms_test_slow_delete();
  insert into public.cms_pages (key) values ('lang-cc');
  insert into public.cms_page_fields (page_id, address, kind, position)
    select id, 'hero.title', 'text', 0 from public.cms_pages where key = 'lang-cc';
  insert into public.cms_page_published (page_id, locale, content)
    select id, public.cms_default_locale(null), '{"hero": {"title": "Original"}}' from public.cms_pages where key = 'lang-cc';
  -- A lock row of the page (a stale one): the writer takes it, as a deletion would.
  insert into public.cms_page_locks (page_id, user_id, heartbeat_at)
    select id, '00000000-0000-4000-8000-000000004f11', now() - interval '1 day' from public.cms_pages where key = 'lang-cc';
  -- Many pages: a cold read of the counters has real work to interleave.
  insert into public.cms_pages (key) select 'lang-cc-' || n from generate_series(1, 150) n;
  insert into public.cms_page_fields (page_id, address, kind, position)
    select id, 'hero.title', 'text', 0 from public.cms_pages where key like 'lang-cc-%';
  insert into public.cms_page_published (page_id, locale, content)
    select id, public.cms_default_locale(null), '{"hero": {"title": "Original"}}' from public.cms_pages where key like 'lang-cc-%';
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

select pg_temp.open_session('cms_editor', '00000000-0000-4000-8000-000000004f11');
select pg_temp.open_session('cms_admin', '00000000-0000-4000-8000-000000004f12');
select pg_temp.open_session('cms_admin2', '00000000-0000-4000-8000-000000004f12');

create function pg_temp.busy(name text)
returns integer
language sql
as $$
  select pg_sleep(0.4);
  select dblink_is_busy(name);
$$;

-- 1. The deletion of a language waits for a write that holds it ---------------------------

select dblink_exec('cms_editor', 'begin');
select * from dblink('cms_editor', $$ select (public.cms_texts_set('{"page": "lang-cc"}', 'cc', '{"hero.title": "In cc"}', null, null))::text $$) as t (r text);
select dblink_send_query('cms_admin', $$ select public.cms_language_delete('cc')::text $$);

select is(pg_temp.busy('cms_admin'), 1, 'the deletion of a language waits for a text write of that language');

select dblink_exec('cms_editor', 'commit');

select lives_ok(
  $$ select * from dblink_get_result('cms_admin') as t (r text) $$,
  'then it deletes the language (no deadlock, no error)'
);
select * from dblink_get_result('cms_admin') as t (r text);

select is(
  (select r from dblink('cms_setup', $$ select count(*)::text from public.cms_page_draft d join public.cms_pages p on p.id = d.page_id where p.key = 'lang-cc' and d.locale = 'cc' $$) as t (r text)),
  '0',
  'and the draft the write made is gone with the language (nothing orphaned)'
);

-- 2. A write after the deletion does not find the language -----------------------------------

select throws_ok(
  $$ select * from dblink('cms_editor', $q$ select (public.cms_texts_set('{"page": "lang-cc"}', 'cc', '{"hero.title": "Late"}', null, null))::text $q$) as t (r text) $$,
  null, null, 'a write after the deletion is refused (the language does not exist)'
);
select dblink_exec('cms_editor', 'rollback');

select is(
  (select r from dblink('cms_setup', $$ select count(*)::text from public.cms_page_draft d where d.locale = 'cc' $$) as t (r text)),
  '0',
  'no draft of the deleted language anywhere'
);

-- 3. A write that starts while the deletion is half done ---------------------------------------

select dblink_exec('cms_admin', 'set cms_test.slow = on');
select dblink_send_query('cms_admin', $$ select public.cms_language_delete('dd')::text $$);
select pg_sleep(0.8);
select dblink_send_query('cms_editor', $$ select (public.cms_texts_set('{"page": "lang-cc"}', 'dd', '{"hero.title": "In dd"}', null, null))::text $$);

select is(pg_temp.busy('cms_editor'), 1, 'a write that starts while the language is being deleted waits for the deletion');

select * from dblink_get_result('cms_admin') as t (r text);
select * from dblink_get_result('cms_admin') as t (r text);
select pg_sleep(2.5);
-- The write was refused (the language is gone): its error is collected, not raised here.
select count(*) from dblink_get_result('cms_editor', false) as t (r text);
select count(*) from dblink_get_result('cms_editor', false) as t (r text);

select is(
  (select r from dblink('cms_setup', $$ select count(*)::text from public.cms_page_draft d where d.locale = 'dd' $$) as t (r text)),
  '0',
  'and writes nothing: no draft of the deleted language is left behind (an orphan)'
);
select dblink_exec('cms_editor', 'rollback');

-- 4. Two cold reads of the counters at once: both finish -----------------------------------

select dblink_exec('cms_setup', $$ delete from public.cms_texts_counts $$);
select dblink_send_query('cms_admin', $$ select count(*)::text from public.cms_texts_progress(public.cms_default_locale(null), null) $$);
select dblink_send_query('cms_admin2', $$ select count(*)::text from public.cms_texts_progress(public.cms_default_locale(null), null) $$);

select is(
  (select r from dblink_get_result('cms_admin') as t (r text)),
  (select count(*)::text from public.cms_pages),
  'a cold read of the counters finishes'
);
select * from dblink_get_result('cms_admin') as t (r text);
select is(
  (select r from dblink_get_result('cms_admin2') as t (r text)),
  (select count(*)::text from public.cms_pages),
  'and the one that ran with it too (no deadlock on the memo rows)'
);
select * from dblink_get_result('cms_admin2') as t (r text);

-- Cleanup -------------------------------------------------------------------------

select dblink_disconnect('cms_editor');
select dblink_disconnect('cms_admin');
select dblink_disconnect('cms_admin2');

select dblink_exec('cms_setup', $sql$
  delete from public.cms_page_locks where page_id in (select id from public.cms_pages where key like 'lang-cc%');
  delete from public.cms_pages where key like 'lang-cc%';
  delete from public.cms_languages where code in ('cc', 'dd');
  drop trigger if exists cms_test_slow_delete on public.cms_page_revisions;
  drop function if exists public.cms_test_slow_delete();
  delete from public.cms_users where user_id in ('00000000-0000-4000-8000-000000004f11', '00000000-0000-4000-8000-000000004f12');
  delete from auth.users where id in ('00000000-0000-4000-8000-000000004f11', '00000000-0000-4000-8000-000000004f12');
$sql$);

select dblink_disconnect('cms_setup');

select * from finish();

rollback;
