-- History of an item (020-7): `npm run test:db`.
--
-- cms_item_versions reads the revisions of an item as versions (one row per
-- publication, every language of it) and legacy revisions (one language
-- each), newest first by a cursor (created_at, revision); cms_item_version_of
-- finds the row of one revision; cms_item_restore restores nothing and says
-- so when no language of a version is left. One transaction, rolled back.

begin;

create extension if not exists pgtap with schema extensions;

select plan(31);

-- Fixture, written as the migration owner -------------------------------------

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-000000027001', 'owner-0207@example.test'),
  ('00000000-0000-4000-8000-000000027002', 'editor-0207@example.test'),
  ('00000000-0000-4000-8000-000000027003', 'admin-0207@example.test'),
  ('00000000-0000-4000-8000-000000027004', 'outsider-0207@example.test'),
  ('00000000-0000-4000-8000-000000027005', 'former-0207@example.test');

insert into public.cms_users (user_id, role, status)
values
  ('00000000-0000-4000-8000-000000027001', 'owner', 'active'),
  ('00000000-0000-4000-8000-000000027002', 'editor', 'active'),
  ('00000000-0000-4000-8000-000000027003', 'admin', 'active'),
  ('00000000-0000-4000-8000-000000027005', 'editor', 'disabled');

delete from public.cms_site_settings_translations;
delete from public.cms_languages;

insert into public.cms_languages (code, name, native_name, is_default, active, sort_order)
values
  ('va', 'Original', 'Original', true, true, 0),
  ('vb', 'Live', 'Live', false, true, 1),
  ('vc', 'Hidden', 'Hidden', false, false, 2),
  ('vd', 'Gone', 'Gone', false, true, 3);

insert into public.cms_schema (id, spec, hash, build_id, built_at)
values (1, '{"types": {"vtype": {"route": false, "fields": {"title": {"type": "text"}}}}, "texts": []}', repeat('e', 64), 'build-0207', now())
on conflict (id) do update set spec = excluded.spec, hash = excluded.hash, build_id = excluded.build_id, built_at = excluded.built_at;

-- p1: legacy revisions (va, vb at the same time; va again), then versions V1..V3 (V2 and V3 at the same time).
insert into public.cms_pages (id, key) values
  ('00000000-0000-4000-8000-0000000270a1', 'hist-1'),
  ('00000000-0000-4000-8000-0000000270a2', 'hist-2');

insert into public.cms_page_published (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000270a1', 'va', '{"title": "Now"}'),
  ('00000000-0000-4000-8000-0000000270a2', 'va', '{"title": "Now"}');

insert into public.cms_page_revisions (id, page_id, locale, content, created_at, created_by, version_id) values
  ('00000000-0000-4000-8000-0000000271a1', '00000000-0000-4000-8000-0000000270a1', 'va', '{"title": "L1"}', '2026-01-01T10:00:00Z', '00000000-0000-4000-8000-000000027001', null),
  ('00000000-0000-4000-8000-0000000271a2', '00000000-0000-4000-8000-0000000270a1', 'vb', '{"title": "L1 b"}', '2026-01-01T10:00:00Z', '00000000-0000-4000-8000-000000027001', null),
  ('00000000-0000-4000-8000-0000000271a3', '00000000-0000-4000-8000-0000000270a1', 'va', '{"title": "L2"}', '2026-01-02T10:00:00Z', '00000000-0000-4000-8000-000000027001', null),
  -- V1: va, vb — by the owner, from a CSV import.
  ('00000000-0000-4000-8000-0000000271b1', '00000000-0000-4000-8000-0000000270a1', 'va', '{"title": "V1"}', '2026-02-01T10:00:00Z', '00000000-0000-4000-8000-000000027001', '00000000-0000-4000-8000-00000027f001'),
  ('00000000-0000-4000-8000-0000000271b2', '00000000-0000-4000-8000-0000000270a1', 'vb', '{"title": "V1 b"}', '2026-02-01T10:00:00Z', '00000000-0000-4000-8000-000000027001', '00000000-0000-4000-8000-00000027f001'),
  -- V2: va, vb, vc (hidden) — by a former member, from Texts.
  ('00000000-0000-4000-8000-0000000271c1', '00000000-0000-4000-8000-0000000270a1', 'va', '{"title": "V2"}', '2026-03-01T10:00:00Z', '00000000-0000-4000-8000-000000027005', '00000000-0000-4000-8000-00000027f002'),
  ('00000000-0000-4000-8000-0000000271c2', '00000000-0000-4000-8000-0000000270a1', 'vb', '{"title": "V2 b"}', '2026-03-01T10:00:00Z', '00000000-0000-4000-8000-000000027005', '00000000-0000-4000-8000-00000027f002'),
  ('00000000-0000-4000-8000-0000000271c3', '00000000-0000-4000-8000-0000000270a1', 'vc', '{"title": "V2 c"}', '2026-03-01T10:00:00Z', '00000000-0000-4000-8000-000000027005', '00000000-0000-4000-8000-00000027f002'),
  -- V3: va only, the same time as V2 — its Activity event was deleted.
  ('00000000-0000-4000-8000-0000000271d1', '00000000-0000-4000-8000-0000000270a1', 'va', '{"title": "V3"}', '2026-03-01T10:00:00Z', '00000000-0000-4000-8000-000000027001', '00000000-0000-4000-8000-00000027f003'),
  -- V4: only `vd`, a language deleted below.
  ('00000000-0000-4000-8000-0000000271e1', '00000000-0000-4000-8000-0000000270a1', 'vd', '{"title": "V4 d"}', '2025-12-01T10:00:00Z', '00000000-0000-4000-8000-000000027001', '00000000-0000-4000-8000-00000027f004');

-- p2: legacy only, two languages.
insert into public.cms_page_revisions (id, page_id, locale, content, created_at, version_id) values
  ('00000000-0000-4000-8000-0000000272a1', '00000000-0000-4000-8000-0000000270a2', 'va', '{"title": "Old"}', '2026-01-01T10:00:00Z', null),
  ('00000000-0000-4000-8000-0000000272a2', '00000000-0000-4000-8000-0000000270a2', 'vb', '{"title": "Old b"}', '2026-01-01T10:00:00Z', null),
  ('00000000-0000-4000-8000-0000000272a3', '00000000-0000-4000-8000-0000000270a2', 'va', '{"title": "Newer"}', '2026-01-05T10:00:00Z', null);

-- An entry taken off the site, with one version.
insert into public.cms_entries (id, type, archived_at) values ('00000000-0000-4000-8000-0000000270c1', 'vtype', now());
insert into public.cms_page_published (page_id, locale, content) values ('00000000-0000-4000-8000-0000000270c1', 'va', '{"title": "Entry"}');
insert into public.cms_page_revisions (id, page_id, locale, content, created_at, version_id) values
  ('00000000-0000-4000-8000-0000000273a1', '00000000-0000-4000-8000-0000000270c1', 'va', '{"title": "Entry"}', '2026-04-01T10:00:00Z', '00000000-0000-4000-8000-00000027f0c1');

-- Activity of the versions: the exact version id, never the time.
insert into public.cms_activity (action, entity_type, entity_id, entity_label, details, created_at) values
  ('publish', 'page', '00000000-0000-4000-8000-0000000270a1', 'hist-1', '{"versionId": "00000000-0000-4000-8000-00000027f001", "source": "csv"}', '2026-02-01T10:00:00Z'),
  ('publish', 'page', '00000000-0000-4000-8000-0000000270a1', 'hist-1', '{"versionId": "00000000-0000-4000-8000-00000027f002", "source": "texts"}', '2026-03-01T10:00:00Z'),
  -- An event at V3's time, of another version: not V3's.
  ('publish', 'page', '00000000-0000-4000-8000-0000000270a1', 'hist-1', '{"versionId": "00000000-0000-4000-8000-00000027ffff", "source": "editor"}', '2026-03-01T10:00:00Z');

create function pg_temp.as_user(user_id text)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', user_id, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end;
$$;

-- Every row, a page of one at a time by the cursor.
create function pg_temp.all_by_cursor(page_key text)
returns table (revision uuid)
language plpgsql
as $$
declare
  last_at timestamptz;
  last_revision uuid;
  row record;
  got integer;
begin
  loop
    got := 0;

    for row in select * from public.cms_item_versions(jsonb_build_object('page', page_key), 1, last_at, last_revision) loop
      got := got + 1;
      last_at := row.created_at;
      last_revision := row.revision;
      revision := row.revision;
      return next;
    end loop;

    exit when got = 0;
  end loop;
end;
$$;

select pg_temp.as_user('00000000-0000-4000-8000-000000027002');

-- Versions and legacy rows -----------------------------------------------------------------

select is((select count(*) from public.cms_item_versions('{"page": "hist-1"}')), 7::bigint, 'One row per version (4) and per legacy revision (3)');
select is((select total_count from public.cms_item_versions('{"page": "hist-1"}') limit 1), 7::bigint, 'total_count: every row');
select is(
  (select locales from public.cms_item_versions('{"page": "hist-1"}') where version_id = '00000000-0000-4000-8000-00000027f002'),
  array['va', 'vb', 'vc'],
  'A version: every language of the publication, a hidden one too'
);
select is(
  (select revision from public.cms_item_versions('{"page": "hist-1"}') where version_id = '00000000-0000-4000-8000-00000027f002'),
  '00000000-0000-4000-8000-0000000271c1'::uuid,
  'Restore names the revision of the original'
);
select is(
  (select count(*) from public.cms_item_versions('{"page": "hist-1"}') where legacy),
  3::bigint,
  'A legacy revision is a row of its own'
);
select is(
  (select array_agg(locales[1] order by created_at, locales[1]) from public.cms_item_versions('{"page": "hist-1"}') where legacy),
  array['va', 'vb', 'va'],
  'A legacy row has its one language'
);

-- Order and cursor (equal times) ----------------------------------------------------------

select is(
  (select array_agg(revision) from public.cms_item_versions('{"page": "hist-1"}')),
  array[
    '00000000-0000-4000-8000-0000000271d1', '00000000-0000-4000-8000-0000000271c1', '00000000-0000-4000-8000-0000000271b1',
    '00000000-0000-4000-8000-0000000271a3', '00000000-0000-4000-8000-0000000271a2', '00000000-0000-4000-8000-0000000271a1',
    '00000000-0000-4000-8000-0000000271e1'
  ]::uuid[],
  'Newest first; equal times by revision'
);
select is((select count(*) from pg_temp.all_by_cursor('hist-1')), 7::bigint, 'Page by page with the cursor: every row');
select is((select count(distinct revision) from pg_temp.all_by_cursor('hist-1')), 7::bigint, 'and none twice (equal times included)');
select is(
  (select count(*) from public.cms_item_versions('{"page": "hist-1"}', 2, '2026-03-01T10:00:00Z', '00000000-0000-4000-8000-0000000271c1')),
  2::bigint,
  'After a cursor: the rows older than it'
);

-- Current -----------------------------------------------------------------------------------

select is(
  (select array_agg(revision) from public.cms_item_versions('{"page": "hist-1"}') where current),
  array['00000000-0000-4000-8000-0000000271d1']::uuid[],
  'A page: the newest version is on the site now, and only it'
);
select is(
  (select array_agg(revision order by revision) from public.cms_item_versions('{"page": "hist-2"}') where current),
  array['00000000-0000-4000-8000-0000000272a2', '00000000-0000-4000-8000-0000000272a3']::uuid[],
  'Legacy only: the newest revision of each language'
);
select is(
  (select count(*) from public.cms_item_versions('{"entry": "00000000-0000-4000-8000-0000000270c1", "type": "vtype"}') where current),
  0::bigint,
  'An entry taken off the site: nothing is on the site now (its last publication is not "current")'
);

-- Author and source -------------------------------------------------------------------------

select is(
  (select author from public.cms_item_versions('{"page": "hist-1"}') where version_id = '00000000-0000-4000-8000-00000027f001'),
  'owner-0207@example.test',
  'Who published: a member of the CMS'
);
select is(
  (select author from public.cms_item_versions('{"page": "hist-1"}') where version_id = '00000000-0000-4000-8000-00000027f002'),
  null,
  'A former member is not named'
);
select is(
  (select source from public.cms_item_versions('{"page": "hist-1"}') where version_id = '00000000-0000-4000-8000-00000027f001'),
  'csv',
  'The source from the event of exactly this version: CSV'
);
select is(
  (select source from public.cms_item_versions('{"page": "hist-1"}') where version_id = '00000000-0000-4000-8000-00000027f002'),
  'texts',
  'Texts'
);
select is(
  (select source from public.cms_item_versions('{"page": "hist-1"}') where version_id = '00000000-0000-4000-8000-00000027f003'),
  null,
  'Its event deleted: no source (an event at the same time of another version is not taken)'
);
select is(
  (select source from public.cms_item_versions('{"page": "hist-1"}') where legacy limit 1),
  null,
  'A legacy row has no source'
);

-- The row of one revision (a link from Activity) ---------------------------------------------

select is(
  (select version_id from public.cms_item_version_of('{"page": "hist-1"}', '00000000-0000-4000-8000-0000000271c3')),
  '00000000-0000-4000-8000-00000027f002'::uuid,
  'A revision of a version (any language): that version'
);
select is(
  (select revision from public.cms_item_version_of('{"page": "hist-1"}', '00000000-0000-4000-8000-0000000271a2')),
  '00000000-0000-4000-8000-0000000271a2'::uuid,
  'A legacy revision: itself'
);
select is(
  (select count(*) from public.cms_item_version_of('{"page": "hist-2"}', '00000000-0000-4000-8000-0000000271c3')),
  0::bigint,
  'A revision of another item: nothing'
);

-- Rights ------------------------------------------------------------------------------------

reset role;
select pg_temp.as_user('00000000-0000-4000-8000-000000027003');
select is((select count(*) from public.cms_item_versions('{"page": "hist-1"}')), 7::bigint, 'An admin reads it');

reset role;
select pg_temp.as_user('00000000-0000-4000-8000-000000027004');
select throws_ok($$ select * from public.cms_item_versions('{"page": "hist-1"}') $$, '42501', null, 'Signed in without a role in the CMS: refused');
select throws_ok($$ select * from public.cms_item_version_of('{"page": "hist-1"}', '00000000-0000-4000-8000-0000000271a1') $$, '42501', null, 'the same for the row of a revision');

reset role;
set local role anon;
select throws_ok($$ select * from public.cms_item_versions('{"page": "hist-1"}') $$, '42501', null, 'Anonymous: no access');

reset role;
select ok(
  not has_function_privilege('service_role', 'public.cms_item_versions(jsonb, integer, timestamptz, uuid)', 'execute')
  and not has_function_privilege('service_role', 'public.cms_item_version_of(jsonb, uuid)', 'execute')
  and not has_function_privilege('anon', 'public.cms_item_version_of(jsonb, uuid)', 'execute'),
  'service_role and anon: no EXECUTE (as the other item RPCs)'
);

-- Restore: a hidden language is restored; a deleted one is skipped; nothing left → no success ----

select set_config('cms_test.marker', public.cms_item_marker('00000000-0000-4000-8000-0000000270a1'), true);
select pg_temp.as_user('00000000-0000-4000-8000-000000027001');
select is(
  (public.cms_item_restore('{"page": "hist-1"}', '00000000-0000-4000-8000-0000000271c1', current_setting('cms_test.marker'), false, repeat('e', 64))) -> 'locales',
  '["va", "vb", "vc"]'::jsonb,
  'A version restores every language it holds that is in the CMS, the hidden one too'
);

reset role;
-- `vd` deleted from the CMS (its revisions left behind, as a language removed outside cms_language_delete).
delete from public.cms_languages where code = 'vd';
select set_config('cms_test.marker', public.cms_item_marker('00000000-0000-4000-8000-0000000270a1'), true);
select set_config('cms_test.events', (select count(*)::text from public.cms_activity where action = 'restore' and entity_id = '00000000-0000-4000-8000-0000000270a1'), true);

select pg_temp.as_user('00000000-0000-4000-8000-000000027001');
select throws_ok(
  $$ select public.cms_item_restore('{"page": "hist-1"}', '00000000-0000-4000-8000-0000000271e1', current_setting('cms_test.marker'), true, repeat('e', 64)) $$,
  'P0002',
  null,
  'A version none of whose languages is left: refused, not a success'
);

reset role;
select is(
  (select count(*)::text from public.cms_activity where action = 'restore' and entity_id = '00000000-0000-4000-8000-0000000270a1'),
  current_setting('cms_test.events'),
  'and no Restore event is written for it'
);
select is(
  (select count(*) from public.cms_page_draft where page_id = '00000000-0000-4000-8000-0000000270a1' and locale = 'vd'),
  0::bigint,
  'nothing is written'
);

select * from finish();

rollback;
