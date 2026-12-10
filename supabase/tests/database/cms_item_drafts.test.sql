-- Items with unpublished changes (020-3): `npm run test:db`.
--
-- cms_item_drafts lists one row per document with a draft in any language,
-- with the languages of its drafts and whether the item is on the site.
-- Self-contained: own users, languages and documents; the drafts of the
-- database the test runs on are removed in this transaction only (rolled back).

begin;

create extension if not exists pgtap with schema extensions;

select plan(16);

-- Fixture, written as the migration owner -------------------------------------

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-000000021001', 'admin-0203@example.test'),
  ('00000000-0000-4000-8000-000000021002', 'editor-0203@example.test'),
  ('00000000-0000-4000-8000-000000021003', 'outsider-0203@example.test');

insert into public.cms_users (user_id, role, status)
values
  ('00000000-0000-4000-8000-000000021001', 'admin', 'active'),
  ('00000000-0000-4000-8000-000000021002', 'editor', 'active');

-- Only this test's drafts are listed (rolled back).
delete from public.cms_page_draft;
delete from public.cms_site_settings_translations;
delete from public.cms_languages;

insert into public.cms_languages (code, name, native_name, is_default, active, sort_order)
values
  ('ya', 'Original', 'Original', true, true, 0),
  ('yb', 'Live', 'Live', false, true, 1),
  ('yc', 'Hidden', 'Hidden', false, false, 2);

insert into public.cms_pages (id, key) values ('00000000-0000-4000-8000-0000000210a1', 'drafts-page');
insert into public.cms_text_groups (id, key) values ('00000000-0000-4000-8000-0000000210b1', 'drafts-group');
insert into public.cms_entries (id, type) values
  ('00000000-0000-4000-8000-0000000210c1', 'dtype'),
  ('00000000-0000-4000-8000-0000000210c2', 'dtype'),
  ('00000000-0000-4000-8000-0000000210c3', 'dtype'),
  ('00000000-0000-4000-8000-0000000210c4', 'dtype');

-- A page with drafts in three languages (one hidden): one row.
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000210a1', 'yb', '{"hero.title": "B"}'),
  ('00000000-0000-4000-8000-0000000210a1', 'ya', '{"hero.title": "A"}'),
  ('00000000-0000-4000-8000-0000000210a1', 'yc', '{"hero.title": "C"}');

-- A group of site texts with a translation draft only.
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000210b1', 'yb', '{"drafts-group.hello": "Hallo"}');

-- c1: on the site, a translation draft.
insert into public.cms_page_published (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000210c1', 'ya', '{"title": "Live"}');
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000210c1', 'yb', '{"title": "Live B"}');

-- c2: never published, a draft of the original.
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000210c2', 'ya', '{"title": "New"}');

-- c3: taken off the site, with a draft.
insert into public.cms_page_published (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000210c3', 'ya', '{"title": "Off"}');
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000210c3', 'ya', '{"title": "Off again"}');
update public.cms_entries set archived_at = now() where id = '00000000-0000-4000-8000-0000000210c3';

-- c4: on the site, no draft: not listed.
insert into public.cms_page_published (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000210c4', 'ya', '{"title": "Quiet"}');

create function pg_temp.as_user(user_id text)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', user_id, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end;
$$;

-- An editor reads the list (Texts shows the status to everyone who edits) --------

select pg_temp.as_user('00000000-0000-4000-8000-000000021002');

select is(
  (select count(*)::integer from public.cms_item_drafts()),
  5,
  'One row per item with a draft in any language (c4 without a draft is not listed)'
);

select is(
  (select total_count from public.cms_item_drafts() limit 1),
  5::bigint,
  'total_count counts items, not drafts'
);

select is(
  (select locales from public.cms_item_drafts() where target = '{"page": "drafts-page"}'),
  array['ya', 'yb', 'yc'],
  'The languages of a page''s drafts, hidden too, in order'
);

select is(
  (select row(kind, live)::text from public.cms_item_drafts() where target = '{"page": "drafts-page"}'),
  row('page', true)::text,
  'A page is always on the site'
);

select is(
  (select row(kind, live, locales)::text from public.cms_item_drafts() where target = '{"texts": "drafts-group"}'),
  row('texts', true, array['yb'])::text,
  'Site texts: on the site, the language of the draft'
);

select is(
  (select row(entry_type, live, locales)::text from public.cms_item_drafts()
    where target ->> 'entry' = '00000000-0000-4000-8000-0000000210c1'),
  row('dtype', true, array['yb'])::text,
  'A published entry with a translation draft is on the site'
);

select is(
  (select live from public.cms_item_drafts() where target ->> 'entry' = '00000000-0000-4000-8000-0000000210c2'),
  false,
  'An entry never published is not on the site'
);

select is(
  (select live from public.cms_item_drafts() where target ->> 'entry' = '00000000-0000-4000-8000-0000000210c3'),
  false,
  'An entry taken off the site is not on the site'
);

select is(
  (select target from public.cms_item_drafts() where target ->> 'entry' = '00000000-0000-4000-8000-0000000210c2'),
  '{"entry": "00000000-0000-4000-8000-0000000210c2", "type": "dtype"}'::jsonb,
  'An entry is addressed by id and type, as cms_item_preview takes it'
);

select is(
  (select draft_updated_at::timestamptz from public.cms_item_drafts() where target = '{"page": "drafts-page"}'),
  (select max(updated_at) from public.cms_page_draft where page_id = '00000000-0000-4000-8000-0000000210a1'),
  'The time of the latest draft of the item'
);

select is(
  (select array_agg(kind order by n) from (select kind, row_number() over () as n from public.cms_item_drafts()) as x),
  array['page', 'texts', 'entry', 'entry', 'entry'],
  'Pages first, then site texts, then entries'
);

-- Pages: read one by one, every item once
select is(
  (select count(distinct d.target)::integer from generate_series(0, 9) as o, lateral public.cms_item_drafts(1, o) as d),
  5,
  'Read page by page, every item comes once'
);

select is(
  (select count(*)::integer from public.cms_item_drafts(2, 4)),
  1,
  'The last page holds the rest'
);

-- The admin reads the same list
reset role;
select pg_temp.as_user('00000000-0000-4000-8000-000000021001');

select is(
  (select count(*)::integer from public.cms_item_drafts()),
  5,
  'An admin reads the same list'
);

-- Without a role in the CMS, or anonymous: refused
reset role;
select pg_temp.as_user('00000000-0000-4000-8000-000000021003');

select throws_ok(
  $$ select * from public.cms_item_drafts() $$,
  '42501',
  null,
  'A signed-in user without a role in the CMS is refused'
);

reset role;
set local role anon;

select throws_ok(
  $$ select * from public.cms_item_drafts() $$,
  '42501',
  null,
  'Anonymous: no access'
);

reset role;

select * from finish();

rollback;
