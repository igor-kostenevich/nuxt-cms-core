-- Readiness of a hidden language (020-5): `npm run test:db`.
--
-- cms_language_readiness counts, a slice at a time, what cms_language_set_active
-- checks: the same documents, on what is published; it says by address which
-- missing texts are translated in the drafts; its slices carry a marker of the
-- state they read. Self-contained, one transaction, rolled back.

begin;

create extension if not exists pgtap with schema extensions;

select plan(27);

-- Fixture, written as the migration owner -------------------------------------

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-000000025001', 'owner-0205@example.test'),
  ('00000000-0000-4000-8000-000000025002', 'admin-0205@example.test'),
  ('00000000-0000-4000-8000-000000025003', 'editor-0205@example.test');

insert into public.cms_users (user_id, role, status)
values
  ('00000000-0000-4000-8000-000000025001', 'owner', 'active'),
  ('00000000-0000-4000-8000-000000025002', 'admin', 'active'),
  ('00000000-0000-4000-8000-000000025003', 'editor', 'active');

-- Only this test's documents count (rolled back): no registered page fields,
-- no other groups, no other entry on the site.
delete from public.cms_page_fields;
delete from public.cms_text_groups;
update public.cms_entries set archived_at = now() where archived_at is null;

delete from public.cms_site_settings_translations;
delete from public.cms_languages;

insert into public.cms_languages (code, name, native_name, is_default, active, sort_order)
values
  ('ra', 'Original', 'Original', true, true, 0),
  ('rb', 'Hidden', 'Hidden', false, false, 1);

insert into public.cms_schema (id, spec, hash, build_id, built_at)
values (
  1,
  '{"types": {"rtype": {"route": false, "fields": {"title": {"type": "text"}, "summary": {"type": "text"}}}},
    "texts": ["rg.hello", "rg.bye"],
    "textDefaults": {"rg.hello": "Hello", "rg.bye": "Bye"}}',
  repeat('b', 64),
  'build-0205',
  now()
)
on conflict (id) do update set spec = excluded.spec, hash = excluded.hash, build_id = excluded.build_id, built_at = excluded.built_at;

-- A page with three registered fields, published in the original.
insert into public.cms_pages (id, key) values ('00000000-0000-4000-8000-0000000250a1', 'ready-page');
insert into public.cms_page_fields (page_id, address, kind, default_text, position)
values
  ('00000000-0000-4000-8000-0000000250a1', 'hero.title', 'text', null, 1),
  ('00000000-0000-4000-8000-0000000250a1', 'hero.lead', 'text', null, 2),
  ('00000000-0000-4000-8000-0000000250a1', 'hero.note', 'text', null, 3);
insert into public.cms_page_published (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000250a1', 'ra', '{"hero": {"title": "Title", "lead": "Lead", "note": "Note"}}'),
  -- On the site in `rb`: title and note; lead is missing.
  ('00000000-0000-4000-8000-0000000250a1', 'rb', '{"hero.title": "Title B", "hero.note": "Note B"}');
-- The draft of `rb` translates the missing lead but clears the note: by
-- counts it changes nothing (2 of 3 both ways); by address one missing text
-- is translated in the draft.
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000250a1', 'rb', '{"hero.title": "Title B", "hero.lead": "Lead B"}');

-- A group of site texts: defaults from code only.
insert into public.cms_text_groups (id, key) values ('00000000-0000-4000-8000-0000000250b1', 'rg');

-- Entries: e1 on the site, untranslated; e2 never published (not checked).
insert into public.cms_entries (id, type) values
  ('00000000-0000-4000-8000-0000000250c1', 'rtype'),
  ('00000000-0000-4000-8000-0000000250c2', 'rtype');
insert into public.cms_page_published (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000250c1', 'ra', '{"title": "Entry", "summary": "Sum"}');
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000250c2', 'ra', '{"title": "Draft only"}');

create function pg_temp.as_user(user_id text)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', user_id, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end;
$$;

-- Every slice of a size, read by its cursor, as the screen reads them.
create function pg_temp.all_slices(size integer)
returns table (doc_id uuid, total integer, translated integer, drafted integer, marker text)
language plpgsql
as $$
declare
  last_rank integer;
  last_id uuid;
  row record;
  got integer;
begin
  loop
    got := 0;

    for row in select * from public.cms_language_readiness('rb', last_rank, last_id, size) loop
      if row.doc_id is not null then
        got := got + 1;
        last_rank := row.doc_rank;
        last_id := row.doc_id;
        doc_id := row.doc_id;
        total := row.total;
        translated := row.translated;
        drafted := row.drafted;
        marker := row.marker;
        return next;
      end if;
    end loop;

    exit when got < size;
  end loop;
end;
$$;

-- The documents: the ones the activation checks ---------------------------------------

-- What the activation checks, read as the owner of the functions.
select set_config('cms_test.documents', (select count(*) from public.cms_language_documents((select spec from public.cms_schema where id = 1)))::text, true);

select pg_temp.as_user('00000000-0000-4000-8000-000000025001');

select is(
  (select count(*) from public.cms_language_readiness('rb', null, null, 200) where doc_id is not null),
  current_setting('cms_test.documents')::bigint,
  'The same documents as the activation checks'
);

select ok(
  exists (select 1 from public.cms_language_readiness('rb', null, null, 200) where doc_id = '00000000-0000-4000-8000-0000000250c1')
  and not exists (select 1 from public.cms_language_readiness('rb', null, null, 200) where doc_id = '00000000-0000-4000-8000-0000000250c2'),
  'An entry on the site is checked; one never published is not'
);

select is(
  (select row(total, translated, drafted)::text from public.cms_language_readiness('rb', null, null, 200) where doc_id = '00000000-0000-4000-8000-0000000250a1'),
  row(3, 2, 1)::text,
  'Counted on what is published (2 of 3); by address, 1 missing text is translated in the draft (not a difference of counts)'
);

select is(
  (select row(total, translated, drafted)::text from public.cms_language_readiness('rb', null, null, 200) where doc_id = '00000000-0000-4000-8000-0000000250b1'),
  row(2, 0, 0)::text,
  'Site texts: defaults from code need a translation'
);

select is(
  (select row(total, translated, drafted)::text from public.cms_language_readiness('rb', null, null, 200) where doc_id = '00000000-0000-4000-8000-0000000250c1'),
  row(2, 0, 0)::text,
  'An untranslated entry on the site'
);

select is(
  (select target from public.cms_language_readiness('rb', null, null, 200) where doc_id = '00000000-0000-4000-8000-0000000250a1'),
  '{"page": "ready-page"}'::jsonb,
  'A target the Texts screen opens'
);

-- Slices by a cursor ---------------------------------------------------------------------

select is(
  (select count(*) from pg_temp.all_slices(1)),
  (select count(*) from public.cms_language_readiness('rb', null, null, 200) where doc_id is not null),
  'Read one by one, every document comes'
);

select is(
  (select count(distinct doc_id) from pg_temp.all_slices(2)),
  (select count(*) from pg_temp.all_slices(2)),
  'No document comes twice'
);

select is(
  (select count(distinct marker) from pg_temp.all_slices(1)),
  1::bigint,
  'One state: every slice says the same marker'
);

select is(
  (select count(*) from public.cms_language_readiness('rb', 2, 'ffffffff-ffff-4fff-8fff-ffffffffffff', 10) where doc_id is null),
  1::bigint,
  'Past the end: one row without a document, with the marker'
);

-- The marker moves with what the check reads --------------------------------------------

reset role;
select set_config('cms_test.marker', public.cms_language_readiness_marker(repeat('b', 64)), true);

-- A publication.
update public.cms_page_published set published_at = now() + interval '1 second'
  where page_id = '00000000-0000-4000-8000-0000000250c1' and locale = 'ra';
select isnt(public.cms_language_readiness_marker(repeat('b', 64)), current_setting('cms_test.marker'), 'A publication moves the marker');
select set_config('cms_test.marker', public.cms_language_readiness_marker(repeat('b', 64)), true);

-- An entry taken off the site leaves the set.
update public.cms_entries set archived_at = now() where id = '00000000-0000-4000-8000-0000000250c1';
select isnt(public.cms_language_readiness_marker(repeat('b', 64)), current_setting('cms_test.marker'), 'Taking an entry off the site moves the marker');
update public.cms_entries set archived_at = null where id = '00000000-0000-4000-8000-0000000250c1';
select set_config('cms_test.marker', public.cms_language_readiness_marker(repeat('b', 64)), true);

-- A new page.
insert into public.cms_pages (id, key) values ('00000000-0000-4000-8000-0000000250a2', 'ready-new');
select isnt(public.cms_language_readiness_marker(repeat('b', 64)), current_setting('cms_test.marker'), 'A new document moves the marker');
delete from public.cms_pages where id = '00000000-0000-4000-8000-0000000250a2';
select set_config('cms_test.marker', public.cms_language_readiness_marker(repeat('b', 64)), true);

-- A field of the registry (its content, not when a scan saw it).
update public.cms_page_fields set seen_at = now() + interval '1 minute' where page_id = '00000000-0000-4000-8000-0000000250a1';
select is(public.cms_language_readiness_marker(repeat('b', 64)), current_setting('cms_test.marker'), 'A scan that only saw the fields again does not');
update public.cms_page_fields set default_text = 'From code' where page_id = '00000000-0000-4000-8000-0000000250a1' and address = 'hero.note';
select isnt(public.cms_language_readiness_marker(repeat('b', 64)), current_setting('cms_test.marker'), 'A changed field does');
update public.cms_page_fields set default_text = null where page_id = '00000000-0000-4000-8000-0000000250a1' and address = 'hero.note';

-- A draft is not what the activation reads.
select set_config('cms_test.marker', public.cms_language_readiness_marker(repeat('b', 64)), true);
update public.cms_page_draft set content = '{"hero.title": "Other"}' where page_id = '00000000-0000-4000-8000-0000000250a1' and locale = 'rb';
select is(public.cms_language_readiness_marker(repeat('b', 64)), current_setting('cms_test.marker'), 'A draft does not move the marker');
update public.cms_page_draft set content = '{"hero.title": "Title B", "hero.lead": "Lead B"}' where page_id = '00000000-0000-4000-8000-0000000250a1' and locale = 'rb';

-- The memo it keeps is the one the activation reads ----------------------------------------

select ok(
  exists (
    select 1 from public.cms_texts_counts m
      where m.document = '00000000-0000-4000-8000-0000000250a1' and m.locale = 'rb' and m.basis = 'published'
        and m.memo_key = public.cms_texts_count_key('page', '00000000-0000-4000-8000-0000000250a1', repeat('b', 64), 'rb', 'published')
  ),
  'The readiness kept the published memo under the key the activation computes'
);

-- Rights -----------------------------------------------------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-000000025002');
select ok((select count(*) from public.cms_language_readiness('rb', null, null, 200)) > 0, 'An admin reads the readiness');
select throws_ok($$ select public.cms_language_set_active('rb', true) $$, '42501', null, 'An admin does not activate');

reset role;
select pg_temp.as_user('00000000-0000-4000-8000-000000025003');
select throws_ok($$ select * from public.cms_language_readiness('rb') $$, '42501', null, 'An editor does not read it');

reset role;
set local role anon;
select throws_ok($$ select * from public.cms_language_readiness('rb') $$, '42501', null, 'Anonymous: no access');

reset role;
select pg_temp.as_user('00000000-0000-4000-8000-000000025001');
select throws_ok($$ select * from public.cms_language_readiness('ra') $$, '23514', null, 'The original has nothing to translate');
select throws_ok($$ select * from public.cms_language_readiness('zz') $$, 'P0002', null, 'An unknown language');

-- Activation: the final check is the server's -------------------------------------------

select throws_ok(
  $$ select public.cms_language_set_active('rb', true) $$,
  'CMSIG',
  null,
  'Incomplete on the site: the activation refuses, whatever the drafts hold'
);

-- Everything published in `rb`: complete.
reset role;
update public.cms_page_published set content = '{"hero.title": "Title B", "hero.lead": "Lead B", "hero.note": "Note B"}'
  where page_id = '00000000-0000-4000-8000-0000000250a1' and locale = 'rb';
insert into public.cms_page_published (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000250b1', 'rb', '{"rg.hello": "Hallo", "rg.bye": "Tschüss"}'),
  ('00000000-0000-4000-8000-0000000250c1', 'rb', '{"title": "Eintrag", "summary": "Summe"}');

select pg_temp.as_user('00000000-0000-4000-8000-000000025001');

select is(
  (select count(*) from public.cms_language_readiness('rb', null, null, 200) where doc_id is not null and translated < total),
  0::bigint,
  'Readiness: nothing missing on the site'
);

select lives_ok($$ select public.cms_language_set_active('rb', true) $$, 'Then the activation passes (its own check, under its locks)');

select is((select active from public.cms_languages where code = 'rb'), true, 'The language is live');

reset role;

select * from finish();

rollback;
