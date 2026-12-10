-- CSV import with publication (020-6): `npm run test:db`.
--
-- cms_texts_import_publish writes the rows of a file as Apply does and, only
-- when every agreed row of an item was written and the item did not change
-- since Review, puts the item on the site through the gate of every
-- publication. One transaction, rolled back. Concurrency (two sessions):
-- cms_texts_import_publish_concurrency.test.sql.

begin;

create extension if not exists pgtap with schema extensions;

select plan(39);

-- Fixture, written as the migration owner -------------------------------------

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-000000026001', 'owner-0206@example.test'),
  ('00000000-0000-4000-8000-000000026002', 'editor-0206@example.test'),
  ('00000000-0000-4000-8000-000000026003', 'admin-0206@example.test');

insert into public.cms_users (user_id, role, status)
values
  ('00000000-0000-4000-8000-000000026001', 'owner', 'active'),
  ('00000000-0000-4000-8000-000000026002', 'editor', 'active'),
  ('00000000-0000-4000-8000-000000026003', 'admin', 'active');

delete from public.cms_page_fields;
delete from public.cms_text_groups;
update public.cms_entries set archived_at = now() where archived_at is null;
delete from public.cms_site_settings_translations;
delete from public.cms_languages;

insert into public.cms_languages (code, name, native_name, is_default, active, sort_order)
values
  ('wa', 'Original', 'Original', true, true, 0),
  ('wb', 'Live', 'Live', false, true, 1),
  ('wc', 'Hidden', 'Hidden', false, false, 2);

insert into public.cms_schema (id, spec, hash, build_id, built_at)
values (
  1,
  '{"types": {"wtype": {"route": false, "fields": {"title": {"type": "text"}, "summary": {"type": "text"}}}}, "texts": []}',
  repeat('d', 64),
  'build-0206',
  now()
)
on conflict (id) do update set spec = excluded.spec, hash = excluded.hash, build_id = excluded.build_id, built_at = excluded.built_at;

-- Pages p1..p8: on the site in the original; `wb` has the title (the lead is an old gap).
insert into public.cms_pages (id, key)
select ('00000000-0000-4000-8000-0000000260a' || n)::uuid, 'imp-' || n from generate_series(1, 8) as n;

insert into public.cms_page_fields (page_id, address, kind, default_text, position)
select p.id, f.address, 'text', null, f.n
  from public.cms_pages p, (values ('hero.title', 1), ('hero.lead', 2), ('hero.note', 3)) as f (address, n)
  where p.key like 'imp-%';

insert into public.cms_page_published (page_id, locale, content)
select p.id, 'wa', '{"hero": {"title": "Title", "lead": "Lead"}}' from public.cms_pages p where p.key like 'imp-%';
insert into public.cms_page_published (page_id, locale, content)
select p.id, 'wb', '{"hero.title": "Title B"}' from public.cms_pages p where p.key like 'imp-%';

-- An entry never published (only a draft of its original).
insert into public.cms_entries (id, type) values ('00000000-0000-4000-8000-0000000260c1', 'wtype');
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000260c1', 'wa', '{"title": "New", "summary": "Sum"}');

create function pg_temp.as_user(user_id text)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', user_id, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end;
$$;

-- The marker of an item, read as the migration owner (Review reads it through the preview).
create function pg_temp.remember(name text, page_key text)
returns void
language sql
as $$
  select set_config('cms_test.' || name, public.cms_item_marker((select id from public.cms_pages where key = page_key)), true);
$$;

-- One document of a file for `wb`: its lead, as Review planned it.
create function pg_temp.doc(page_key text, marker text, version text, value text default 'Lead B', previous jsonb default 'null')
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'target', jsonb_build_object('page', page_key),
    'marker', marker,
    'versionId', version,
    'rows', jsonb_build_array(jsonb_build_object('i', 2, 'address', 'hero.lead', 'leaf', 'text', 'original', 'Lead', 'value', value, 'previous', previous))
  );
$$;

create function pg_temp.import(docs jsonb)
returns jsonb
language sql
as $$
  select public.cms_texts_import_publish('wb', docs, false, repeat('d', 64));
$$;

-- 1. A live item, nothing changed since Review: written and published, one version ----------

select pg_temp.remember('m1', 'imp-1');
select pg_temp.as_user('00000000-0000-4000-8000-000000026001');

select set_config('cms_test.r1', pg_temp.import(jsonb_build_array(pg_temp.doc('imp-1', current_setting('cms_test.m1'), '00000000-0000-4000-8000-00000026f001')))::text, true);

select is(current_setting('cms_test.r1')::jsonb -> 'items' -> 0 ->> 'status', 'published', 'The item is published');
select is(current_setting('cms_test.r1')::jsonb -> 'rows' -> 0 ->> 'status', 'applied', 'Its row is written');

reset role;
select is(
  (select content ->> 'hero.lead' from public.cms_page_published where page_id = '00000000-0000-4000-8000-0000000260a1' and locale = 'wb'),
  'Lead B',
  'The translation is on the site'
);
select is(
  (select count(*) from public.cms_page_draft where page_id = '00000000-0000-4000-8000-0000000260a1'),
  0::bigint,
  'No draft left'
);
select is(
  (select count(distinct version_marker) from public.cms_page_revisions where version_id = '00000000-0000-4000-8000-00000026f001'),
  1::bigint,
  'One version'
);
select ok(
  (select version_marker like 'csv:%' from public.cms_page_revisions where version_id = '00000000-0000-4000-8000-00000026f001' limit 1),
  'The version records the agreed state (M0 + rows), not the state after the write'
);
select is(
  (select details ->> 'source' from public.cms_activity where action = 'publish' and entity_id = '00000000-0000-4000-8000-0000000260a1' order by created_at desc limit 1),
  'csv',
  'Activity: one publication, from a CSV import'
);

-- 2. The same call again (a retry after a lost answer) --------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-000000026001');
select set_config('cms_test.r2', pg_temp.import(jsonb_build_array(pg_temp.doc('imp-1', current_setting('cms_test.m1'), '00000000-0000-4000-8000-00000026f001')))::text, true);

select is(current_setting('cms_test.r2')::jsonb -> 'items' -> 0 ->> 'status', 'already_published', 'A retry is recognised: already published');
select is(current_setting('cms_test.r2')::jsonb -> 'rows' -> 0 ->> 'status', 'already_applied', 'Its row: already applied');

reset role;
select is(
  (select count(distinct created_at) from public.cms_page_revisions where version_id = '00000000-0000-4000-8000-00000026f001'),
  1::bigint,
  'No second version'
);

-- 3. The same version id with other rows, or for another item ------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-000000026001');
select is(
  pg_temp.import(jsonb_build_array(pg_temp.doc('imp-1', current_setting('cms_test.m1'), '00000000-0000-4000-8000-00000026f001', 'Other lead'))) -> 'items' -> 0 ->> 'reason',
  'version_conflict',
  'Same version, other rows: not a retry'
);

select is(
  (public.cms_texts_import_publish('wb', jsonb_build_array(pg_temp.doc('imp-1', current_setting('cms_test.m1'), '00000000-0000-4000-8000-00000026f001')), true, repeat('d', 64))) -> 'items' -> 0 ->> 'reason',
  'version_conflict',
  'Same version and rows, but with Overwrite: not a retry'
);
select is(
  (public.cms_texts_import_publish('wc', jsonb_build_array(pg_temp.doc('imp-1', current_setting('cms_test.m1'), '00000000-0000-4000-8000-00000026f001')), false, repeat('d', 64))) -> 'items' -> 0 ->> 'reason',
  'version_conflict',
  'Same version and rows, but in another language: not a retry'
);

reset role;
select pg_temp.remember('m2', 'imp-2');
select pg_temp.as_user('00000000-0000-4000-8000-000000026001');
select is(
  pg_temp.import(jsonb_build_array(pg_temp.doc('imp-2', current_setting('cms_test.m2'), '00000000-0000-4000-8000-00000026f001'))) -> 'items' -> 0 ->> 'reason',
  'invalid_version',
  'A version of another item'
);

reset role;
select is(
  (select count(*) from public.cms_page_draft where page_id = '00000000-0000-4000-8000-0000000260a2'),
  0::bigint,
  'Nothing of a refused version is written'
);

-- 4. Changed since Review: the rows go to the draft (with `expected`), nothing is published --

select pg_temp.remember('m3', 'imp-3');
-- Someone saves a draft of the original after Review.
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000260a3', 'wa', '{"hero": {"title": "Title 2", "lead": "Lead"}}');

select pg_temp.as_user('00000000-0000-4000-8000-000000026001');
select set_config('cms_test.r4', pg_temp.import(jsonb_build_array(pg_temp.doc('imp-3', current_setting('cms_test.m3'), '00000000-0000-4000-8000-00000026f003')))::text, true);
select is(current_setting('cms_test.r4')::jsonb -> 'items' -> 0 ->> 'status', 'changed', 'Changed since Review: not published');
select is(current_setting('cms_test.r4')::jsonb -> 'rows' -> 0 ->> 'status', 'applied', 'The row is written into the draft');

reset role;
select is(
  (select content ->> 'hero.lead' from public.cms_page_draft where page_id = '00000000-0000-4000-8000-0000000260a3' and locale = 'wb'),
  'Lead B',
  'The imported text is in the draft'
);
select is(
  (select content ->> 'hero.title' from public.cms_page_published where page_id = '00000000-0000-4000-8000-0000000260a3' and locale = 'wb'),
  'Title B',
  'The site is as it was'
);
select ok(
  not exists (select 1 from public.cms_page_revisions where version_id = '00000000-0000-4000-8000-00000026f003'),
  'No version'
);

-- 5. A row not written as agreed (changed after Review): no publication of a part ---------

select pg_temp.remember('m4', 'imp-4');
select pg_temp.as_user('00000000-0000-4000-8000-000000026001');
select set_config('cms_test.r5', pg_temp.import(jsonb_build_array(
  pg_temp.doc('imp-4', current_setting('cms_test.m4'), '00000000-0000-4000-8000-00000026f004', 'Lead B', '"Seen at Review"')
))::text, true);
select is(current_setting('cms_test.r5')::jsonb -> 'rows' -> 0 ->> 'status', 'conflict', 'The row is a conflict');
select is(current_setting('cms_test.r5')::jsonb -> 'items' -> 0 ->> 'status', 'partial', 'The item is not published');

-- 6. Nothing new written: other people's drafts are not published for the file -----------

reset role;
update public.cms_page_published set content = content || '{"hero.lead": "Lead B"}'
  where page_id = '00000000-0000-4000-8000-0000000260a5' and locale = 'wb';
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000260a5', 'wa', '{"hero": {"title": "Someone else", "lead": "Lead"}}');
select pg_temp.remember('m5', 'imp-5');

select pg_temp.as_user('00000000-0000-4000-8000-000000026001');
select set_config('cms_test.r6', pg_temp.import(jsonb_build_array(
  pg_temp.doc('imp-5', current_setting('cms_test.m5'), '00000000-0000-4000-8000-00000026f005', 'Lead B', '"Lead B"')
))::text, true);
select is(current_setting('cms_test.r6')::jsonb -> 'rows' -> 0 ->> 'status', 'already_applied', 'The file changes nothing');
select is(current_setting('cms_test.r6')::jsonb -> 'items' -> 0 ->> 'status', 'nothing_written', 'Nothing written: not published');

reset role;
select is(
  (select content -> 'hero' ->> 'title' from public.cms_page_published where page_id = '00000000-0000-4000-8000-0000000260a5' and locale = 'wa'),
  'Title',
  'Another person''s draft stays a draft'
);

-- 7. The gate: the item would get a new gap → the texts stay in the draft -----------------

-- The original fills its empty note: a new text `wb` does not translate.
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000260a6', 'wa', '{"hero": {"title": "Title", "lead": "Lead", "note": "New note"}}');
select pg_temp.remember('m6', 'imp-6');

select pg_temp.as_user('00000000-0000-4000-8000-000000026001');
select set_config('cms_test.r7', pg_temp.import(jsonb_build_array(pg_temp.doc('imp-6', current_setting('cms_test.m6'), '00000000-0000-4000-8000-00000026f006')))::text, true);
select is(current_setting('cms_test.r7')::jsonb -> 'items' -> 0 ->> 'reason', 'incomplete', 'A new gap: refused by the gate');
select is(current_setting('cms_test.r7')::jsonb -> 'items' -> 0 -> 'details' -> 'gaps' -> 0 ->> 'locale', 'wb', 'With the gap it would add');

reset role;
select is(
  (select content ->> 'hero.lead' from public.cms_page_draft where page_id = '00000000-0000-4000-8000-0000000260a6' and locale = 'wb'),
  'Lead B',
  'The imported text stays in the draft (the savepoint only is rolled back)'
);

-- 8. Changes other than texts in any language ------------------------------------------------

insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000260a7', 'wa', '{"hero": {"title": "Title", "lead": "Lead"}, "heroImage": {"mediaId": "00000000-0000-4000-8000-00000000aaaa"}}');
select pg_temp.remember('m7', 'imp-7');

select pg_temp.as_user('00000000-0000-4000-8000-000000026001');
select is(
  pg_temp.import(jsonb_build_array(pg_temp.doc('imp-7', current_setting('cms_test.m7'), '00000000-0000-4000-8000-00000026f007'))) -> 'items' -> 0 ->> 'reason',
  'other_changes',
  'Changes other than texts: not from a file'
);

-- 9. Open in the editor (a live Content Lock): not written, not published -----------------

reset role;
insert into public.cms_page_locks (page_id, user_id) values ('00000000-0000-4000-8000-0000000260a8', '00000000-0000-4000-8000-000000026003');
select pg_temp.remember('m8', 'imp-8');

select pg_temp.as_user('00000000-0000-4000-8000-000000026001');
select set_config('cms_test.r9', pg_temp.import(jsonb_build_array(pg_temp.doc('imp-8', current_setting('cms_test.m8'), '00000000-0000-4000-8000-00000026f008')))::text, true);
select is(current_setting('cms_test.r9')::jsonb -> 'rows' -> 0 ->> 'reason', 'open_in_editor', 'Open in the editor: the row is skipped, as in Apply');
select is(current_setting('cms_test.r9')::jsonb -> 'items' -> 0 ->> 'status', 'partial', 'And nothing is published');

-- 10. An entry that is not on the site ----------------------------------------------------------

reset role;
select set_config('cms_test.me', public.cms_item_marker('00000000-0000-4000-8000-0000000260c1'), true);
select pg_temp.as_user('00000000-0000-4000-8000-000000026001');
select is(
  pg_temp.import(jsonb_build_array(jsonb_build_object(
    'target', jsonb_build_object('entry', '00000000-0000-4000-8000-0000000260c1', 'type', 'wtype'),
    'marker', current_setting('cms_test.me'),
    'versionId', '00000000-0000-4000-8000-00000026f0c1',
    'rows', jsonb_build_array(jsonb_build_object('i', 9, 'address', 'title', 'leaf', 'text', 'original', 'New', 'value', 'Neu', 'previous', null))
  ))) -> 'items' -> 0 ->> 'reason',
  'entry_off_site',
  'An entry not on the site: the translation stays in the draft'
);

-- Names of items for the plan and the report ---------------------------------------------

reset role;
select pg_temp.as_user('00000000-0000-4000-8000-000000026002');
select is(
  (select array_agg(coalesce(label, '-') order by n) from (
    select l.label, row_number() over () as n from public.cms_item_labels(jsonb_build_array(
      jsonb_build_object('page', 'imp-1'),
      jsonb_build_object('entry', '00000000-0000-4000-8000-0000000260c1', 'type', 'wtype'),
      jsonb_build_object('page', 'no-such-page')
    )) as l
  ) as x),
  array['imp-1', 'New', '-'],
  'Names: a page by its key, an entry by its title, nothing for an item that is not there (an editor reads them too)'
);

-- Rights and limits -----------------------------------------------------------------------------

reset role;
select pg_temp.as_user('00000000-0000-4000-8000-000000026002');
select throws_ok(
  $$ select pg_temp.import(jsonb_build_array(pg_temp.doc('imp-2', 'x', '00000000-0000-4000-8000-00000026f0e1'))) $$,
  '42501',
  null,
  'An editor imports into drafts only'
);

reset role;
select pg_temp.as_user('00000000-0000-4000-8000-000000026001');
select throws_ok(
  $$ select pg_temp.import((select jsonb_agg(pg_temp.doc('imp-2', 'x', gen_random_uuid()::text)) from generate_series(1, 21))) $$,
  '23514',
  null,
  'Up to 20 items per call'
);
select throws_ok(
  $$ select pg_temp.import(jsonb_build_array(jsonb_build_object('target', jsonb_build_object('page', 'imp-2'), 'rows', '[]'::jsonb))) $$,
  '23514',
  null,
  'Every item needs its marker and version id'
);
select throws_ok(
  $$ select public.cms_texts_import_publish('wa', jsonb_build_array(pg_temp.doc('imp-2', 'x', '00000000-0000-4000-8000-00000026f0e2')), false, repeat('d', 64)) $$,
  '22023',
  null,
  'Not into the original'
);

reset role;
set local role anon;
select throws_ok(
  $$ select public.cms_texts_import_publish('wb', '[]'::jsonb, false, null) $$,
  '42501',
  null,
  'Anonymous: no access'
);
select throws_ok(
  $$ select * from public.cms_item_labels('[]'::jsonb) $$,
  '42501',
  null,
  'Anonymous: no names of items'
);

reset role;

select * from finish();

rollback;
