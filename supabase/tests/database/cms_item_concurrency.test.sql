-- Publication of an item against concurrent work (020-1, 020-2): `npm run test:db`.
--
-- Real sessions over dblink, as cms_texts_concurrency does; the fixture commits
-- through a separate session and is removed at the end, with the Activity
-- events this run wrote. Checked:
--   1. a publication waits for an autosave of the item and is refused after it
--      (the marker changed): nothing the person did not confirm goes live;
--   2. two publications of one item: the second waits and is refused;
--   3. the same version sent twice at once is published once;
--   4. a language activation waits for a publication and checks what it put
--      on the site (no untranslated item appears between check and activation);
--   5. adding a language waits for a publication (SHARE vs SHARE ROW EXCLUSIVE);
--   6. deleting a language waits for a publication; nothing of it is left;
--   7. two batches of the same items in opposite orders do not deadlock (the
--      items are locked in the order of their ids);
--   8. putting an entry back waits for its publication and, confirmed with the
--      state before it, is refused (a stale Undo);
--   9. two batches of entries of one type that share an entry do not deadlock
--      (the address lock of the type is taken before any document).

begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;

select plan(26);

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

-- Events written from here on are this run's.
select set_config('cms_test.started', clock_timestamp()::text, true);

create function pg_temp.cleanup()
returns text
language sql
as $$
  select format($sql$
    drop trigger if exists cms_test_item_slow on public.cms_page_revisions;
    drop function if exists public.cms_test_item_slow();
    delete from public.cms_page_locks where page_id in (select id from public.cms_pages where key like 'item-cc%%');
    delete from public.cms_pages where key like 'item-cc%%';
    delete from public.cms_entries where id in ('00000000-0000-4000-8000-0000000202e1', '00000000-0000-4000-8000-0000000202e2', '00000000-0000-4000-8000-0000000202e3');
    delete from public.cms_page_draft where locale in ('qz', 'qy');
    delete from public.cms_page_published where locale in ('qz', 'qy');
    delete from public.cms_page_revisions where locale in ('qz', 'qy');
    delete from public.cms_languages where code in ('qz', 'qy');
    delete from public.cms_activity where created_at >= %L
      and (entity_id in ('00000000-0000-4000-8000-0000000202e1', '00000000-0000-4000-8000-0000000202e2', '00000000-0000-4000-8000-0000000202e3', 'qz', 'qy')
        or entity_label like 'item-cc%%');
    delete from public.cms_schema where build_id = 'item-cc-schema';
    delete from public.cms_users where user_id in ('00000000-0000-4000-8000-000000020201', '00000000-0000-4000-8000-000000020202');
    delete from auth.users where id in ('00000000-0000-4000-8000-000000020201', '00000000-0000-4000-8000-000000020202');
  $sql$, current_setting('cms_test.started'))
$$;

select dblink_exec('cms_setup', pg_temp.cleanup());

-- An entry type the deployed schema declares (entries are judged by it, C-121);
-- a database without a synced schema gets one for this run (removed at the end).
select dblink_exec('cms_setup', $sql$
  insert into public.cms_schema (id, spec, hash, build_id, built_at)
    values (1, '{"types": {"cctype": {"route": false, "fields": {"title": {"type": "text"}}}}, "texts": []}', repeat('c', 64), 'item-cc-schema', now())
    on conflict (id) do nothing;
$sql$);

select set_config('cms_test.type', coalesce((
  select t.key from public.cms_schema s, jsonb_each(s.spec -> 'types') t
    order by (t.value ->> 'route')::boolean nulls first, t.key limit 1
), ''), true);
select set_config('cms_test.hash', coalesce((select s.hash from public.cms_schema s), ''), true);

select dblink_exec('cms_setup', format($sql$
  insert into auth.users (id, email) values
    ('00000000-0000-4000-8000-000000020201', 'owner-020-cc@example.test'),
    ('00000000-0000-4000-8000-000000020202', 'editor-020-cc@example.test');
  insert into public.cms_users (user_id, role, status) values
    ('00000000-0000-4000-8000-000000020201', 'owner', 'active'),
    ('00000000-0000-4000-8000-000000020202', 'editor', 'active');

  -- A hidden language, complete on the site for these pages.
  insert into public.cms_languages (code, name, native_name, active, is_default, sort_order)
    values ('qz', 'Concurrency', 'Concurrency', false, false, 97);

  insert into public.cms_pages (key) values ('item-cc'), ('item-cc2');
  insert into public.cms_page_fields (page_id, address, kind, position)
    select p.id, f.address, 'text', f.n
      from public.cms_pages p, (values ('hero.title', 1), ('hero.lead', 2)) as f (address, n)
      where p.key like 'item-cc%%';
  insert into public.cms_page_published (page_id, locale, content)
    select p.id, public.cms_default_locale(null), '{"hero": {"title": "Title"}}' from public.cms_pages p where p.key like 'item-cc%%';
  insert into public.cms_page_published (page_id, locale, content)
    select p.id, l.code, '{"hero.title": "Title tr"}'
      from public.cms_pages p, public.cms_languages l
      where p.key like 'item-cc%%' and not l.is_default and (l.active or l.code = 'qz');

  -- An entry taken off the site, complete in every active language.
  insert into public.cms_entries (id, type, archived_at)
    values ('00000000-0000-4000-8000-0000000202e1', %1$L, now());
  insert into public.cms_page_published (page_id, locale, content)
    select e.id, public.cms_default_locale(null), '{"title": "Entry", "slug": "item-cc-entry"}' from public.cms_entries e
      where e.id = '00000000-0000-4000-8000-0000000202e1';
  insert into public.cms_page_published (page_id, locale, content)
    select e.id, l.code, '{"title": "Entry tr"}' from public.cms_entries e, public.cms_languages l
      where e.id = '00000000-0000-4000-8000-0000000202e1' and not l.is_default and l.active;
  insert into public.cms_entry_slugs (entry_id, locale, type, slug)
    select e.id, public.cms_default_locale(null), e.type, 'item-cc-entry' from public.cms_entries e
      where e.id = '00000000-0000-4000-8000-0000000202e1';

  -- Two live entries of the type, complete in every active language.
  insert into public.cms_entries (id, type) values
    ('00000000-0000-4000-8000-0000000202e2', %1$L), ('00000000-0000-4000-8000-0000000202e3', %1$L);
  insert into public.cms_page_published (page_id, locale, content)
    select e.id, public.cms_default_locale(null), jsonb_build_object('title', 'Live', 'slug', 'item-cc-' || right(e.id::text, 2)) from public.cms_entries e
      where e.id in ('00000000-0000-4000-8000-0000000202e2', '00000000-0000-4000-8000-0000000202e3');
  insert into public.cms_page_published (page_id, locale, content)
    select e.id, l.code, '{"title": "Live tr"}' from public.cms_entries e, public.cms_languages l
      where e.id in ('00000000-0000-4000-8000-0000000202e2', '00000000-0000-4000-8000-0000000202e3') and not l.is_default and l.active;
  insert into public.cms_entry_slugs (entry_id, locale, type, slug)
    select e.id, public.cms_default_locale(null), e.type, 'item-cc-' || right(e.id::text, 2) from public.cms_entries e
      where e.id in ('00000000-0000-4000-8000-0000000202e2', '00000000-0000-4000-8000-0000000202e3');

  -- A pause after each snapshot of a publication, only in a session that asks for it.
  create function public.cms_test_item_slow() returns trigger language plpgsql as $f$
  begin
    if current_setting('cms_test.slow', true) = 'on' then
      perform pg_sleep(0.6);
    end if;
    return null;
  end;
  $f$;
  create trigger cms_test_item_slow after insert on public.cms_page_revisions
    for each statement execute function public.cms_test_item_slow();
$sql$, current_setting('cms_test.type')));

create function pg_temp.open_session(name text, user_id text, as_owner boolean default false)
returns void
language plpgsql
as $$
begin
  perform dblink_connect(name, current_setting('cms_test.conn'));

  if not as_owner then
    perform dblink_exec(name, 'set role authenticated');
  end if;

  perform dblink_exec(name, format(
    'set request.jwt.claims = %L',
    json_build_object('sub', user_id, 'role', 'authenticated')::text
  ));
end;
$$;

-- Two publishers and an editor (API roles); a session for the languages (the
-- owner role with the claims of a CMS owner: it also leaves the documents of
-- the database out of the activation check, in its own transaction).
select pg_temp.open_session('cms_p1', '00000000-0000-4000-8000-000000020201');
select pg_temp.open_session('cms_p2', '00000000-0000-4000-8000-000000020201');
select pg_temp.open_session('cms_e', '00000000-0000-4000-8000-000000020202');
select pg_temp.open_session('cms_l', '00000000-0000-4000-8000-000000020201', true);

create function pg_temp.busy(name text)
returns integer
language sql
as $$
  select pg_sleep(0.4);
  select dblink_is_busy(name);
$$;

create function pg_temp.page_id(page_key text)
returns uuid
language sql
as $$
  select p.id from public.cms_pages p where p.key = page_key
$$;

-- A publication of items as SQL text: `status:reason` per item, by key.
create function pg_temp.publish_sql(items jsonb)
returns text
language sql
as $$
  select format(
    'select string_agg(v.item, %L order by v.item) from (
       select coalesce(r.target ->> %L, r.target ->> %L) || %L || r.status || %L || coalesce(r.reason, %L) as item
         from public.cms_item_publish(%L, %L) r
     ) v',
    ',', 'page', 'entry', '=', ':', '', items::text, nullif(current_setting('cms_test.hash'), '')
  )
$$;

create function pg_temp.item(target jsonb, document uuid, version uuid default gen_random_uuid())
returns jsonb
language sql
as $$
  select jsonb_build_object('target', target, 'marker', public.cms_item_marker(document), 'versionId', version)
$$;

create function pg_temp.draft(page_key text, target_locale text, content jsonb)
returns void
language sql
as $$
  select dblink_exec('cms_setup', format(
    'insert into public.cms_page_draft (page_id, locale, content) values (%L, %L, %L)
       on conflict (page_id, locale) do update set content = excluded.content, updated_at = clock_timestamp()',
    pg_temp.page_id(page_key), target_locale, content
  ))
$$;

-- 1. A publication waits for an autosave and is refused after it ---------------------------

select pg_temp.draft('item-cc', public.cms_default_locale(null), '{"hero": {"title": "Title 1"}}');
select set_config('cms_test.item', pg_temp.item('{"page": "item-cc"}', pg_temp.page_id('item-cc'))::text, true);

select dblink_exec('cms_e', 'begin');
select * from dblink('cms_e', format(
  'select public.cms_texts_set(%L, %L, %L, null, null)::text',
  '{"page": "item-cc"}', public.cms_default_locale(null), '{"hero.title": "Title 2"}'
)) as t (r text);
select dblink_send_query('cms_p1', pg_temp.publish_sql(jsonb_build_array(current_setting('cms_test.item')::jsonb)));

select is(pg_temp.busy('cms_p1'), 1, 'a publication waits for an autosave of the item');
select dblink_exec('cms_e', 'commit');
select is(
  (select r from dblink_get_result('cms_p1') as t (r text)),
  'item-cc=skipped:changed',
  'then refuses: the draft is not the one confirmed'
);
select * from dblink_get_result('cms_p1') as t (r text);
select is(
  (select pub.content #>> '{hero,title}' from public.cms_page_published pub
    where pub.page_id = pg_temp.page_id('item-cc') and pub.locale = public.cms_default_locale(null)),
  'Title',
  'and nothing went on the site'
);

-- 2. Two publications of one item ----------------------------------------------------------

select set_config('cms_test.item', pg_temp.item('{"page": "item-cc"}', pg_temp.page_id('item-cc'))::text, true);

select dblink_exec('cms_p1', 'begin');
select is(
  (select r from dblink('cms_p1', pg_temp.publish_sql(jsonb_build_array(current_setting('cms_test.item')::jsonb))) as t (r text)),
  'item-cc=published:',
  'the first publication goes'
);
select dblink_send_query('cms_p2', pg_temp.publish_sql(jsonb_build_array(
  jsonb_set(current_setting('cms_test.item')::jsonb, '{versionId}', to_jsonb(gen_random_uuid()))
)));
select is(pg_temp.busy('cms_p2'), 1, 'a second publication of the item waits for it');
select dblink_exec('cms_p1', 'commit');
select is(
  (select r from dblink_get_result('cms_p2') as t (r text)),
  'item-cc=skipped:changed',
  'and is refused: what it confirmed is gone'
);
select * from dblink_get_result('cms_p2') as t (r text);

-- 3. The same version twice at once ----------------------------------------------------------

select pg_temp.draft('item-cc', public.cms_default_locale(null), '{"hero": {"title": "Title 3"}}');
select set_config('cms_test.item', pg_temp.item('{"page": "item-cc"}', pg_temp.page_id('item-cc'))::text, true);

select dblink_exec('cms_p1', 'begin');
select * from dblink('cms_p1', pg_temp.publish_sql(jsonb_build_array(current_setting('cms_test.item')::jsonb))) as t (r text);
select dblink_send_query('cms_p2', pg_temp.publish_sql(jsonb_build_array(current_setting('cms_test.item')::jsonb)));
select is(pg_temp.busy('cms_p2'), 1, 'a repeat of a version in flight waits for it');
select dblink_exec('cms_p1', 'commit');
select is(
  (select r from dblink_get_result('cms_p2') as t (r text)),
  'item-cc=already_published:',
  'and is recognised as the same publication'
);
select * from dblink_get_result('cms_p2') as t (r text);
-- Revisions are read through the setup session: this one must not hold the
-- table (the cleanup drops a test trigger on it).
select is(
  (select r from dblink('cms_setup', format(
    'select count(distinct r.created_at)::text from public.cms_page_revisions r where r.version_id = %L',
    current_setting('cms_test.item')::jsonb ->> 'versionId')) as t (r text)),
  '1',
  'one version was written'
);

-- 4. A language activation checks what a publication put on the site ------------------------

-- The other documents of the database are left out of the check, in the
-- language session's transaction only (rolled back).
select dblink_exec('cms_l', 'begin');
select dblink_exec('cms_l', $sql$
  delete from public.cms_page_fields where page_id not in (select id from public.cms_pages where key like 'item-cc%');
  delete from public.cms_text_groups;
  update public.cms_entries set archived_at = now() where archived_at is null;
  savepoint before_activation;
$sql$);

select is(
  (select r from dblink('cms_l', $$ select public.cms_language_set_active('qz', true)::text $$) as t (r text)),
  '',
  'control: the hidden language is complete on the site and could go live now'
);
select dblink_exec('cms_l', 'rollback to savepoint before_activation');

-- A new text of the original, translated in every active language but not in qz (hidden).
select pg_temp.draft('item-cc', public.cms_default_locale(null), '{"hero": {"title": "Title 3", "lead": "New lead"}}');
select pg_temp.draft('item-cc', l.code, '{"hero.title": "Title tr", "hero.lead": "Lead tr"}')
  from public.cms_languages l where l.active and not l.is_default;
select set_config('cms_test.item', pg_temp.item('{"page": "item-cc"}', pg_temp.page_id('item-cc'))::text, true);

select dblink_exec('cms_p1', 'begin');
select is(
  (select r from dblink('cms_p1', pg_temp.publish_sql(jsonb_build_array(current_setting('cms_test.item')::jsonb))) as t (r text)),
  'item-cc=published:',
  'a publication adds a text the hidden language lacks (hidden languages do not block)'
);
select dblink_send_query('cms_l', $$ select public.cms_language_set_active('qz', true)::text $$);
select is(pg_temp.busy('cms_l'), 1, 'the activation waits for the publication');
select dblink_exec('cms_p1', 'commit');
select throws_like(
  $$ select * from dblink_get_result('cms_l') as t (r text) $$,
  '%not translated completely%',
  'and checks the new state: the language is refused'
);
select * from dblink_get_result('cms_l', false) as t (r text);
select dblink_exec('cms_l', 'rollback');
select is(
  (select active from public.cms_languages where code = 'qz'),
  false,
  'it stays hidden'
);

-- 5. Adding a language waits for a publication ----------------------------------------------

select pg_temp.draft('item-cc', public.cms_default_locale(null), '{"hero": {"title": "Title 5", "lead": "New lead"}}');
select set_config('cms_test.item', pg_temp.item('{"page": "item-cc"}', pg_temp.page_id('item-cc'))::text, true);

select dblink_exec('cms_p1', 'begin');
select * from dblink('cms_p1', pg_temp.publish_sql(jsonb_build_array(current_setting('cms_test.item')::jsonb))) as t (r text);
select dblink_send_query('cms_l', $$ select public.cms_language_add('qy', 'Added', 'Added')::text $$);
select is(pg_temp.busy('cms_l'), 1, 'adding a language waits for a publication');
select dblink_exec('cms_p1', 'commit');
select is(
  (select r from dblink_get_result('cms_l') as t (r text)),
  '',
  'then it is added'
);
select * from dblink_get_result('cms_l') as t (r text);
select is((select active from public.cms_languages where code = 'qy'), false, 'hidden');

-- 6. Deleting a language waits for a publication; nothing of it is left --------------------------

select pg_temp.draft('item-cc', 'qz', '{"hero.title": "qz draft", "hero.lead": "qz lead"}');
select set_config('cms_test.item', pg_temp.item('{"page": "item-cc"}', pg_temp.page_id('item-cc'))::text, true);

select dblink_exec('cms_p1', 'begin');
select * from dblink('cms_p1', pg_temp.publish_sql(jsonb_build_array(current_setting('cms_test.item')::jsonb))) as t (r text);
select dblink_send_query('cms_l', $$ select public.cms_language_delete('qz')::text $$);
select is(pg_temp.busy('cms_l'), 1, 'deleting a language waits for a publication that holds the languages');
select dblink_exec('cms_p1', 'commit');
select * from dblink_get_result('cms_l') as t (r text);
select * from dblink_get_result('cms_l') as t (r text);
select is(
  (select r from dblink('cms_setup', $q$
    select ((select count(*) from public.cms_page_published where locale = 'qz')
      + (select count(*) from public.cms_page_revisions where locale = 'qz')
      + (select count(*) from public.cms_page_draft where locale = 'qz'))::text
  $q$) as t (r text)),
  '0',
  'and removes everything of it, the publication included'
);

-- 7. Two batches in opposite orders: no deadlock ------------------------------------------------

select pg_temp.draft('item-cc', public.cms_default_locale(null), '{"hero": {"title": "Title 7", "lead": "New lead"}}');
select pg_temp.draft('item-cc2', public.cms_default_locale(null), '{"hero": {"title": "Title 7"}}');

-- p1 publishes slowly (a pause after each snapshot): p2 starts between its items.
select dblink_exec('cms_p1', 'set cms_test.slow = on');
select dblink_send_query('cms_p1', pg_temp.publish_sql(jsonb_build_array(
  pg_temp.item('{"page": "item-cc"}', pg_temp.page_id('item-cc')),
  pg_temp.item('{"page": "item-cc2"}', pg_temp.page_id('item-cc2'))
)));
select pg_sleep(0.3);
select dblink_send_query('cms_p2', pg_temp.publish_sql(jsonb_build_array(
  pg_temp.item('{"page": "item-cc2"}', pg_temp.page_id('item-cc2')),
  pg_temp.item('{"page": "item-cc"}', pg_temp.page_id('item-cc'))
)));

select is(
  (select r from dblink_get_result('cms_p1') as t (r text)),
  'item-cc=published:,item-cc2=published:',
  'the first batch publishes both'
);
select * from dblink_get_result('cms_p1') as t (r text);
select is(
  (select r from dblink_get_result('cms_p2') as t (r text)),
  'item-cc=skipped:changed,item-cc2=skipped:changed',
  'the second, in the other order, waits and is refused per item: no deadlock'
);
select * from dblink_get_result('cms_p2') as t (r text);
select dblink_exec('cms_p1', 'set cms_test.slow = off');

-- 8. Putting an entry back waits for its publication --------------------------------------------

select dblink_exec('cms_setup', $sql$
  insert into public.cms_page_draft (page_id, locale, content)
    select '00000000-0000-4000-8000-0000000202e1', public.cms_default_locale(null), '{"title": "Entry 2", "slug": "item-cc-entry"}'
      where exists (select 1 from public.cms_entries where id = '00000000-0000-4000-8000-0000000202e1');
$sql$);

-- What an Undo confirms: the state before the publication.
select set_config('cms_test.undo', public.cms_item_marker('00000000-0000-4000-8000-0000000202e1'), true);

select dblink_exec('cms_p1', 'begin');
select is(
  (select r from dblink('cms_p1', pg_temp.publish_sql(jsonb_build_array(pg_temp.item(
    jsonb_build_object('entry', '00000000-0000-4000-8000-0000000202e1', 'type', current_setting('cms_test.type')),
    '00000000-0000-4000-8000-0000000202e1'
  )))) as t (r text)),
  '00000000-0000-4000-8000-0000000202e1=published:',
  'Publish of an entry taken off the site puts it back'
);
select dblink_send_query('cms_p2', format(
  'select (public.cms_item_unarchive(%L, %L, %L) ->> %L)',
  jsonb_build_object('entry', '00000000-0000-4000-8000-0000000202e1', 'type', current_setting('cms_test.type')),
  current_setting('cms_test.undo'), nullif(current_setting('cms_test.hash'), ''), 'status'
));
select is(pg_temp.busy('cms_p2'), 1, 'Unarchive waits for it');
select dblink_exec('cms_p1', 'commit');
select throws_like(
  $$ select * from dblink_get_result('cms_p2') as t (r text) $$,
  '%changed since it was confirmed%',
  'and, confirmed with the state before it (a stale Undo), is refused'
);
select * from dblink_get_result('cms_p2', false) as t (r text);

-- 9. Two batches of entries of one type sharing an entry: no deadlock ------------------------

select dblink_exec('cms_setup', $sql$
  insert into public.cms_page_draft (page_id, locale, content)
    select pub.page_id, pub.locale, pub.content || '{"title": "Live 2"}' from public.cms_page_published pub
      where pub.page_id in ('00000000-0000-4000-8000-0000000202e2', '00000000-0000-4000-8000-0000000202e3')
        and pub.locale = public.cms_default_locale(null);
$sql$);

-- p1 publishes both slowly; p2 publishes the second of them meanwhile.
select dblink_exec('cms_p1', 'set cms_test.slow = on');
select dblink_send_query('cms_p1', pg_temp.publish_sql(jsonb_build_array(
  pg_temp.item(jsonb_build_object('entry', '00000000-0000-4000-8000-0000000202e2', 'type', current_setting('cms_test.type')), '00000000-0000-4000-8000-0000000202e2'),
  pg_temp.item(jsonb_build_object('entry', '00000000-0000-4000-8000-0000000202e3', 'type', current_setting('cms_test.type')), '00000000-0000-4000-8000-0000000202e3')
)));
select pg_sleep(0.3);
select dblink_send_query('cms_p2', pg_temp.publish_sql(jsonb_build_array(
  pg_temp.item(jsonb_build_object('entry', '00000000-0000-4000-8000-0000000202e3', 'type', current_setting('cms_test.type')), '00000000-0000-4000-8000-0000000202e3')
)));

select is(
  (select r from dblink_get_result('cms_p1') as t (r text)),
  '00000000-0000-4000-8000-0000000202e2=published:,00000000-0000-4000-8000-0000000202e3=published:',
  'the first batch publishes both entries'
);
select * from dblink_get_result('cms_p1') as t (r text);
select is(
  (select r from dblink_get_result('cms_p2') as t (r text)),
  '00000000-0000-4000-8000-0000000202e3=skipped:changed',
  'the second waits for the addresses of the type and is refused per item: no deadlock'
);
select * from dblink_get_result('cms_p2') as t (r text);
select dblink_exec('cms_p1', 'set cms_test.slow = off');

-- Cleanup -------------------------------------------------------------------------------

select dblink_disconnect('cms_p1');
select dblink_disconnect('cms_p2');
select dblink_disconnect('cms_e');
select dblink_disconnect('cms_l');

select dblink_exec('cms_setup', pg_temp.cleanup());
select dblink_disconnect('cms_setup');

select * from finish();

rollback;
