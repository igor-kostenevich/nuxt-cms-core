-- CSV import with publication against concurrent work (020-6): `npm run test:db`.
--
-- Real sessions over dblink, as cms_item_concurrency does; the fixture commits
-- through a separate session and is removed at the end, with the Activity
-- events this run wrote. Checked:
--   1. two imports of the same items in opposite orders do not deadlock (items
--      by id, as every publication): the first publishes, the second sees the
--      items changed and publishes nothing;
--   2. an import waits for an autosave of the item and, after it, writes its
--      rows into the draft but does not publish (the item changed);
--   3. an import waits for a publication of the item (Item Publish) and does
--      not publish after it; a publication waits for an import and is refused
--      after it.

begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;

select plan(12);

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

-- The language of the file: the first active translation of the database.
select set_config('cms_test.lang', (
  select l.code from public.cms_languages l where l.active and not l.is_default order by l.sort_order, l.code limit 1
), true);
select set_config('cms_test.original', public.cms_default_locale(null), true);

create function pg_temp.cleanup()
returns text
language sql
as $$
  select format($sql$
    drop trigger if exists cms_test_import_slow on public.cms_page_revisions;
    drop function if exists public.cms_test_import_slow();
    delete from public.cms_pages where key like 'imp-cc%%';
    delete from public.cms_activity where created_at >= %L and entity_label like 'imp-cc%%';
    delete from public.cms_users where user_id in ('00000000-0000-4000-8000-000000026101', '00000000-0000-4000-8000-000000026102');
    delete from auth.users where id in ('00000000-0000-4000-8000-000000026101', '00000000-0000-4000-8000-000000026102');
  $sql$, current_setting('cms_test.started'))
$$;

select dblink_exec('cms_setup', pg_temp.cleanup());

select dblink_exec('cms_setup', format($sql$
  insert into auth.users (id, email) values
    ('00000000-0000-4000-8000-000000026101', 'owner-0206-cc@example.test'),
    ('00000000-0000-4000-8000-000000026102', 'editor-0206-cc@example.test');
  insert into public.cms_users (user_id, role, status) values
    ('00000000-0000-4000-8000-000000026101', 'owner', 'active'),
    ('00000000-0000-4000-8000-000000026102', 'editor', 'active');

  insert into public.cms_pages (key) values ('imp-cc'), ('imp-cc2');
  insert into public.cms_page_fields (page_id, address, kind, position)
    select p.id, f.address, 'text', f.n
      from public.cms_pages p, (values ('hero.title', 1), ('hero.lead', 2), ('hero.note', 3)) as f (address, n)
      where p.key like 'imp-cc%%';
  insert into public.cms_page_published (page_id, locale, content)
    select p.id, %1$L, '{"hero": {"title": "Title", "lead": "Lead", "note": "Note"}}' from public.cms_pages p where p.key like 'imp-cc%%';
  -- Every active translation has the title; the lead and the note are old gaps.
  insert into public.cms_page_published (page_id, locale, content)
    select p.id, l.code, '{"hero.title": "Title tr"}'
      from public.cms_pages p, public.cms_languages l
      where p.key like 'imp-cc%%' and l.active and not l.is_default;

  -- A pause after each snapshot of a publication, only in a session that asks for it.
  create function public.cms_test_import_slow() returns trigger language plpgsql as $f$
  begin
    if current_setting('cms_test.slow', true) = 'on' then
      perform pg_sleep(0.6);
    end if;
    return null;
  end;
  $f$;
  create trigger cms_test_import_slow after insert on public.cms_page_revisions
    for each statement execute function public.cms_test_import_slow();
$sql$, current_setting('cms_test.original')));

create function pg_temp.open_session(name text, user_id text)
returns void
language plpgsql
as $$
begin
  perform dblink_connect(name, current_setting('cms_test.conn'));
  perform dblink_exec(name, 'set role authenticated');
  perform dblink_exec(name, format('set request.jwt.claims = %L', json_build_object('sub', user_id, 'role', 'authenticated')::text));
end;
$$;

select pg_temp.open_session('cms_i1', '00000000-0000-4000-8000-000000026101');
select pg_temp.open_session('cms_i2', '00000000-0000-4000-8000-000000026101');
select pg_temp.open_session('cms_e', '00000000-0000-4000-8000-000000026102');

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

-- One item of a file: one untranslated text, with the marker read now (Review) and a new version id.
create function pg_temp.doc(page_key text, value text, address text default 'hero.lead', original text default 'Lead')
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'target', jsonb_build_object('page', page_key),
    'marker', public.cms_item_marker(pg_temp.page_id(page_key)),
    'versionId', gen_random_uuid(),
    'rows', jsonb_build_array(jsonb_build_object('i', 1, 'address', address, 'leaf', 'text', 'original', original, 'value', value, 'previous', null))
  )
$$;

-- An import with publication as SQL text: `page=status` per item, by key.
create function pg_temp.import_sql(docs jsonb)
returns text
language sql
as $$
  select format(
    'select string_agg((i -> %L ->> %L) || %L || (i ->> %L), %L order by i -> %L ->> %L)
       from jsonb_array_elements(public.cms_texts_import_publish(%L, %L, false, null) -> %L) as i',
    'target', 'page', '=', 'status', ',', 'target', 'page', current_setting('cms_test.lang'), docs::text, 'items'
  )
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

create function pg_temp.published_lead(page_key text)
returns text
language sql
as $$
  select r from dblink('cms_setup', format(
    'select content ->> %L from public.cms_page_published where page_id = %L and locale = %L',
    'hero.lead', pg_temp.page_id(page_key), current_setting('cms_test.lang'))) as t (r text)
$$;

-- 1. Two imports of the same items in opposite orders: no deadlock ---------------------------

select set_config('cms_test.a', jsonb_build_array(pg_temp.doc('imp-cc', 'Lead 1'), pg_temp.doc('imp-cc2', 'Lead 1'))::text, true);
select set_config('cms_test.b', jsonb_build_array(pg_temp.doc('imp-cc2', 'Lead 2'), pg_temp.doc('imp-cc', 'Lead 2'))::text, true);

-- i1 publishes slowly: i2 starts between its items.
select dblink_exec('cms_i1', 'set cms_test.slow = on');
select dblink_send_query('cms_i1', format('%s %s', pg_temp.import_sql(current_setting('cms_test.a')::jsonb), ''));
select pg_sleep(0.3);
select dblink_send_query('cms_i2', pg_temp.import_sql(current_setting('cms_test.b')::jsonb));

select is(
  (select r from dblink_get_result('cms_i1') as t (r text)),
  'imp-cc=published,imp-cc2=published',
  'the first import publishes both'
);
select * from dblink_get_result('cms_i1') as t (r text);
select is(
  (select r from dblink_get_result('cms_i2') as t (r text)),
  'imp-cc=changed,imp-cc2=changed',
  'the second, in the other order, waits and publishes nothing: no deadlock'
);
select * from dblink_get_result('cms_i2') as t (r text);
select dblink_exec('cms_i1', 'set cms_test.slow = off');
select is(pg_temp.published_lead('imp-cc'), 'Lead 1', 'the site has what the first import confirmed');

-- 2. An import waits for an autosave and does not publish after it ---------------------------

select set_config('cms_test.a', jsonb_build_array(pg_temp.doc('imp-cc', 'Note 3', 'hero.note', 'Note'))::text, true);

select dblink_exec('cms_e', 'begin');
select * from dblink('cms_e', format(
  'select public.cms_texts_set(%L, %L, %L, null, null)::text',
  '{"page": "imp-cc"}', current_setting('cms_test.lang'), '{"hero.title": "Title by editor"}'
)) as t (r text);
select dblink_send_query('cms_i1', pg_temp.import_sql(current_setting('cms_test.a')::jsonb));
select is(pg_temp.busy('cms_i1'), 1, 'an import waits for an autosave of the item');
select dblink_exec('cms_e', 'commit');
select is(
  (select r from dblink_get_result('cms_i1') as t (r text)),
  'imp-cc=changed',
  'then does not publish: the item is not the one confirmed'
);
select * from dblink_get_result('cms_i1') as t (r text);
select is(pg_temp.published_lead('imp-cc'), 'Lead 1', 'the site is as it was');
select is(
  (select r from dblink('cms_setup', format(
    'select content ->> %L from public.cms_page_draft where page_id = %L and locale = %L',
    'hero.note', pg_temp.page_id('imp-cc'), current_setting('cms_test.lang'))) as t (r text)),
  'Note 3',
  'its text is in the draft, beside the editor''s'
);

-- 3. An import and a publication of the same item -------------------------------------------

-- a) The publication first: the import waits, then does not publish.
select pg_temp.draft('imp-cc2', current_setting('cms_test.original'), '{"hero": {"title": "Title 4", "lead": "Lead", "note": "Note"}}');
select set_config('cms_test.a', jsonb_build_array(pg_temp.doc('imp-cc2', 'Note 4', 'hero.note', 'Note'))::text, true);

select dblink_exec('cms_i2', 'begin');
select * from dblink('cms_i2', format(
  'select string_agg(status, %L) from public.cms_item_publish(%L, null)', ',',
  jsonb_build_array(jsonb_build_object('target', '{"page": "imp-cc2"}'::jsonb, 'marker', public.cms_item_marker(pg_temp.page_id('imp-cc2')), 'versionId', gen_random_uuid()))::text
)) as t (r text);
select dblink_send_query('cms_i1', pg_temp.import_sql(current_setting('cms_test.a')::jsonb));
select is(pg_temp.busy('cms_i1'), 1, 'an import waits for a publication of the item');
select dblink_exec('cms_i2', 'commit');
select is(
  (select r from dblink_get_result('cms_i1') as t (r text)),
  'imp-cc2=changed',
  'then does not publish'
);
select * from dblink_get_result('cms_i1') as t (r text);

-- b) The import first: the publication waits, then is refused.
-- (3a left its text in the draft of the language: removed, so this import writes.)
select dblink_exec('cms_setup', format('delete from public.cms_page_draft where page_id = %L and locale = %L',
  pg_temp.page_id('imp-cc2'), current_setting('cms_test.lang')));
select pg_temp.draft('imp-cc2', current_setting('cms_test.original'), '{"hero": {"title": "Title 5", "lead": "Lead", "note": "Note"}}');
select set_config('cms_test.a', jsonb_build_array(pg_temp.doc('imp-cc2', 'Note 5', 'hero.note', 'Note'))::text, true);
select set_config('cms_test.item', jsonb_build_array(jsonb_build_object(
  'target', '{"page": "imp-cc2"}'::jsonb, 'marker', public.cms_item_marker(pg_temp.page_id('imp-cc2')), 'versionId', gen_random_uuid()
))::text, true);

select dblink_exec('cms_i1', 'begin');
select is(
  (select r from dblink('cms_i1', pg_temp.import_sql(current_setting('cms_test.a')::jsonb)) as t (r text)),
  'imp-cc2=published',
  'the import publishes (with the draft of the original that was there at Review)'
);
select dblink_send_query('cms_i2', format(
  'select string_agg(coalesce(reason, status), %L) from public.cms_item_publish(%L, null)', ',', current_setting('cms_test.item')
));
select is(pg_temp.busy('cms_i2'), 1, 'a publication waits for an import of the item');
select dblink_exec('cms_i1', 'commit');
select is(
  (select r from dblink_get_result('cms_i2') as t (r text)),
  'changed',
  'then is refused: the import changed the item'
);
select * from dblink_get_result('cms_i2') as t (r text);

-- Teardown ---------------------------------------------------------------------------------------

select dblink_disconnect('cms_i1');
select dblink_disconnect('cms_i2');
select dblink_disconnect('cms_e');

select dblink_exec('cms_setup', pg_temp.cleanup());
select dblink_disconnect('cms_setup');

select * from finish();

rollback;
