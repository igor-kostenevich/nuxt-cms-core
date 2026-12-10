-- Reads of the Texts screen (010c-3): `npm run test:db`.
-- One definition of the texts of a document (cms_texts_units, the cases of
-- tests/fixtures/text-units.json), values and counters by the agreed
-- semantics, the entries list, one document, the search; rights.
-- Self-contained: own users, languages, schema and documents, rolled back.

begin;

create extension if not exists pgtap with schema extensions;

select plan(66);

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-000000004a01', 'editor-010c3@example.test'),
  ('00000000-0000-4000-8000-000000004a02', 'stranger-010c3@example.test');

insert into public.cms_users (user_id, role, status)
values ('00000000-0000-4000-8000-000000004a01', 'editor', 'active');

delete from public.cms_text_groups;
delete from public.cms_site_settings_translations;
delete from public.cms_page_locks where page_id is not null;
delete from public.cms_languages;
insert into public.cms_languages (code, name, native_name, active, is_default, sort_order)
values ('uk', 'Ukrainian', 'Українська', true, true, 0), ('en', 'English', 'English', true, false, 1);

delete from public.cms_schema;
insert into public.cms_schema (id, spec, hash, build_id, built_at)
values (1, $json${
  "types": {
    "sroute": { "route": true, "fields": null },
    "sform": { "route": false, "fields": {
      "title": { "type": "text" },
      "summary": { "type": "textarea", "maxLength": 100 },
      "body": { "type": "richText" },
      "kind": { "type": "select" },
      "apply": { "type": "link" }
    } }
  },
  "texts": ["snav.home", "snav.about", "snav.empty", "sfoot.copy"],
  "textDefaults": { "snav.home": "Home", "snav.about": "About us", "snav.empty": " ", "sfoot.copy": "All rights" }
}$json$, repeat('a', 64), 'pgtap-010c3', '1970-01-01');

select set_config('cms_test.hash', repeat('a', 64), true);

insert into public.cms_text_groups (key) values ('snav'), ('sfoot'), ('sgone');
-- Pages of the database (the seed, discovery) have no texts here: search and counters see the fixture only.
delete from public.cms_page_fields;
insert into public.cms_pages (key) values ('spage');

-- The page of the fixture: its registry, with forged and outdated rows.
insert into public.cms_page_fields (page_id, address, kind, position, default_text)
select p.id, f.address, f.kind, f.position, f.default_text
  from public.cms_pages p,
  (values
    ('hero.title', 'text', 0, null),
    ('hero.subtitle', 'text', 1, 'We build _everything_'),
    ('hero.cta', 'button', 2, null),
    ('hero.cta.href', 'text', 3, null),
    ('hero.image', 'image', 4, null),
    ('blog.posts.mode', 'text', 5, null),
    ('services.items.a1.title', 'text', 6, null),
    ('services.items.gone.title', 'text', 7, null),
    ('about.body', 'richText', 8, null),
    ('about.lead', 'richText', 9, null),
    ('hero.title.x', 'text', 10, null)
  ) as f (address, kind, position, default_text)
  where p.key = 'spage';

insert into public.cms_page_published (page_id, locale, content)
select p.id, 'uk', $json${
  "hero": {
    "title": "Hi",
    "cta": { "label": "Go", "href": "/a" },
    "image": { "mediaId": "00000000-0000-4000-8000-000000000001", "alt": "Studio", "decorative": false, "focal": null }
  },
  "blog": { "posts": { "mode": "automatic", "limit": 3 } },
  "services": { "items": [{ "id": "a1", "title": "One" }] },
  "about": { "body": { "type": "doc", "content": [{ "type": "paragraph", "content": [
    { "type": "text", "text": "Mak" }, { "type": "text", "text": "ers", "marks": [{ "type": "bold" }] }, { "type": "text", "text": " 100%" }
  ] }] } }
}$json$
  from public.cms_pages p where p.key = 'spage';

-- Translation: a published one, and a draft that replaces it as a whole.
insert into public.cms_page_published (page_id, locale, content)
select p.id, 'en', '{"hero.title": "Hi EN", "hero.cta.label": "Go EN", "services.items.a1.title": "One EN"}'
  from public.cms_pages p where p.key = 'spage';
insert into public.cms_page_draft (page_id, locale, content)
select p.id, 'en', '{"hero.title": "Hi EN", "hero.cta.label": "  ", "hero.cta.href": "/en"}'
  from public.cms_pages p where p.key = 'spage';

-- Entries: with a route (the fixture), without a title, archived, a new draft; with fields.
insert into public.cms_entries (id, type, sort_order, archived_at) values
  ('00000000-0000-4000-8000-000000004b01', 'sroute', 0, null),
  ('00000000-0000-4000-8000-000000004b02', 'sroute', 1, null),
  ('00000000-0000-4000-8000-000000004b03', 'sroute', 2, now()),
  ('00000000-0000-4000-8000-000000004b04', 'sroute', 3, null),
  ('00000000-0000-4000-8000-000000004b05', 'sform', 0, null);
insert into public.cms_page_published (page_id, locale, content) values
  ('00000000-0000-4000-8000-000000004b01', 'uk', $json${
    "slug": "kava", "title": "Kava", "summary": "Short", "count": 3,
    "related": { "mode": "automatic", "limit": 3 },
    "cta": { "label": "Read", "href": "/x" },
    "body": { "type": "doc", "content": [] },
    "image": { "mediaId": "00000000-0000-4000-8000-000000000001", "alt": "Cup", "decorative": false, "focal": null },
    "sections": [{ "id": "s1", "title": "Brief", "facts": [{ "id": "f1", "text": "Three cafes" }] }]
  }$json$),
  ('00000000-0000-4000-8000-000000004b01', 'en', '{"title": "Coffee", "sections.s1.title": "Brief EN"}'),
  ('00000000-0000-4000-8000-000000004b02', 'uk', '{"slug": "x", "summary": "S"}'),
  ('00000000-0000-4000-8000-000000004b03', 'uk', '{"slug": "old", "title": "Archived 100% cafes"}'),
  ('00000000-0000-4000-8000-000000004b05', 'uk', '{"title": "Designer", "summary": "Kava lover", "kind": "full", "apply": {"label": "Apply", "href": "/a"}}');
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-000000004b04', 'uk', '{"title": "Fresh draft", "lead": "New cafes"}');

-- Groups: overrides of the original and a translation.
insert into public.cms_page_published (page_id, locale, content)
select g.id, 'uk', '{"snav.about": "About the studio"}' from public.cms_text_groups g where g.key = 'snav';
insert into public.cms_page_published (page_id, locale, content)
select g.id, 'en', '{"snav.home": "Home EN", "snav.empty": "Nothing"}' from public.cms_text_groups g where g.key = 'snav';

create function pg_temp.units(doc_kind text, doc_id uuid, doc_type text)
returns text
language sql
as $$
  select string_agg(u.address, ',' order by u.address)
    from public.cms_texts_units(doc_kind, doc_id, doc_type, (select spec from public.cms_schema),
      coalesce(public.cms_texts_working(doc_id, 'uk'), '{}'::jsonb)) as u
$$;

-- One definition of the texts (tests/fixtures/text-units.json) ----------------------

select is(
  pg_temp.units('page', (select id from public.cms_pages where key = 'spage'), null),
  'about.body,about.lead,hero.cta.label,hero.image.alt,hero.subtitle,hero.title,services.items.a1.title',
  'a page: registry leaves the stored values allow, through items that still exist (fixture: page)'
);
select is(
  pg_temp.units('entry', '00000000-0000-4000-8000-000000004b01', 'sroute'),
  'body,cta.label,image.alt,sections.s1.facts.f1.text,sections.s1.title,summary,title',
  'an entry with a route: the title and the stored texts, never slug or non-text values (fixture: routeEntry)'
);
select is(
  pg_temp.units('entry', '00000000-0000-4000-8000-000000004b02', 'sroute'),
  'summary,title',
  'the title is a text even when not stored (fixture: routeEntryWithoutTitle)'
);
select is(
  pg_temp.units('entry', '00000000-0000-4000-8000-000000004b05', 'sform'),
  'apply.label,body,summary,title',
  'an entry with fields: text, textarea, rich text, the label of a link; no select'
);
select is(
  pg_temp.units('texts', (select id from public.cms_text_groups where key = 'snav'), null),
  'snav.about,snav.empty,snav.home',
  'a group: its keys in the schema'
);
select is(
  (select string_agg(u.address || '=' || coalesce(u.max_length::text, '-'), ',' order by u.address)
    from public.cms_texts_units('entry', '00000000-0000-4000-8000-000000004b05', 'sform', (select spec from public.cms_schema), '{}') as u),
  'apply.label=2000,body=-,summary=100,title=2000',
  'limits come from the write rule (cms_texts_leaf)'
);

-- Values and counters -------------------------------------------------------------

select is(
  (select string_agg(v.address || ':' || v.counted || '/' || v.translated, ',' order by v.address)
    from public.cms_texts_values('page', (select id from public.cms_pages where key = 'spage'), null,
      (select spec from public.cms_schema), 'en') as v),
  'about.body:true/false,about.lead:false/false,hero.cta.label:true/false,hero.image.alt:true/false,'
    || 'hero.subtitle:true/false,hero.title:true/true,services.items.a1.title:true/false',
  'a draft translation replaces the published one as a whole; blank is not translated; text from code counts; empty rich text does not'
);
select is(
  (select v.original_text from public.cms_texts_values('page', (select id from public.cms_pages where key = 'spage'), null,
    (select spec from public.cms_schema), 'uk') as v where v.address = 'hero.subtitle'),
  'We build _everything_',
  'the original of a text not stored is its text from code'
);
select is(
  (select string_agg(v.address || ':' || v.counted || '/' || v.translated, ',' order by v.address)
    from public.cms_texts_values('texts', (select id from public.cms_text_groups where key = 'snav'), null,
      (select spec from public.cms_schema), 'en') as v),
  'snav.about:true/false,snav.empty:false/false,snav.home:true/true',
  'site texts: defaults from the schema; a translation of a blank default is not counted'
);
select is(
  (select v.translation from public.cms_texts_values('page', (select id from public.cms_pages where key = 'spage'), null,
    (select spec from public.cms_schema), 'uk') as v where v.address = 'hero.title'),
  null,
  'in the original language there is no translation'
);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000004a01", "role": "authenticated"}', true);

select results_eq(
  $$ select kind, key, total, translated from public.cms_texts_progress('en', current_setting('cms_test.hash'))
       where key in ('spage', 'snav', 'sfoot', 'sroute', 'sform') order by kind, key $$,
  $$ values ('page', 'spage', 6, 1), ('texts', 'sfoot', 1, 0), ('texts', 'snav', 2, 1), ('type', 'sform', 3, 0), ('type', 'sroute', 9, 2) $$,
  'counters by page, group and type: the archive is left out, a new draft entry counts'
);
select is(
  (select count(*)::integer from public.cms_texts_progress('en', current_setting('cms_test.hash')) where key = 'sgone'),
  0,
  'a group the schema no longer declares is not counted'
);
select results_eq(
  $$ select key from public.cms_texts_progress('en', current_setting('cms_test.hash'), array['sform']) where kind = 'type' $$,
  $$ values ('sform') $$,
  'one type can be counted alone (lazy counters)'
);
select is(
  (select count(*)::integer from public.cms_texts_progress('en', current_setting('cms_test.hash'), array[]::text[]) where kind = 'type'),
  0,
  'no type at all'
);
select results_eq(
  $$ select kind, key from public.cms_texts_progress('en', null) order by key $$,
  $$ select 'page'::text, p.key from public.cms_pages p order by p.key $$,
  'without the current schema only pages are counted'
);

-- The entries of a type -------------------------------------------------------------

select results_eq(
  $$ select id::text, status, total, translated, total_count::integer
       from public.cms_texts_entries('sroute', 'en', current_setting('cms_test.hash')) $$,
  $$ values ('00000000-0000-4000-8000-000000004b01', 'published', 6, 2, 3),
            ('00000000-0000-4000-8000-000000004b02', 'published', 1, 0, 3),
            ('00000000-0000-4000-8000-000000004b04', 'draft', 2, 0, 3) $$,
  'entries in the order of the list, with counters; a new draft is listed, the archive is not'
);
select results_eq(
  $$ select id::text from public.cms_texts_entries('sroute', 'en', current_setting('cms_test.hash'), null, null, 'manual', 2, 2) $$,
  $$ values ('00000000-0000-4000-8000-000000004b03'), ('00000000-0000-4000-8000-000000004b04') $$,
  'a stable page of the list, the archive with the rest when asked'
);
select results_eq(
  $$ select id::text from public.cms_texts_entries('sroute', 'en', current_setting('cms_test.hash'), 'fresh') $$,
  $$ values ('00000000-0000-4000-8000-000000004b04') $$,
  'searched by title, as the entries list'
);
select throws_ok(
  $$ select * from public.cms_texts_entries('sroute', 'en', repeat('0', 64)) $$,
  'CMSSC', null, 'entries need the current schema'
);
select throws_ok(
  $$ select * from public.cms_texts_entries('nope', 'en', current_setting('cms_test.hash')) $$,
  'P0002', null, 'an unknown type'
);

-- One document ----------------------------------------------------------------------

select is(
  (select jsonb_agg(u -> 'address' order by u ->> 'address') from jsonb_array_elements(
    public.cms_texts_document('{"page": "spage"}', 'en', null) -> 'units') as u),
  '["about.body", "about.lead", "hero.cta.label", "hero.image.alt", "hero.subtitle", "hero.title", "services.items.a1.title"]'::jsonb,
  'a page is read without a synced schema; its texts are the units'
);
select is(
  (select u from jsonb_array_elements(public.cms_texts_document('{"page": "spage"}', 'en', null) -> 'units') as u
    where u ->> 'address' = 'hero.cta.label'),
  '{"address": "hero.cta.label", "leaf": "text", "maxLength": 2000, "required": false, "codeText": null,
    "returnable": false, "original": "Go", "translation": "  ", "counted": true, "translated": false, "items": null}'::jsonb,
  'a unit carries the stored values a write expects'
);
select is(
  (select u -> 'items' from jsonb_array_elements(public.cms_texts_document(
    '{"entry": "00000000-0000-4000-8000-000000004b01", "type": "sroute"}', 'en', current_setting('cms_test.hash')) -> 'units') as u
    where u ->> 'address' = 'sections.s1.facts.f1.text'),
  '[1, 1]'::jsonb,
  'a text in collections knows the positions of its items (page order)'
);
select is(
  public.cms_texts_document('{"entry": "00000000-0000-4000-8000-000000004b01", "type": "sroute"}', 'en', current_setting('cms_test.hash')) ->> 'title',
  'Kava',
  'an entry has its title from the original'
);
select throws_ok(
  $$ select public.cms_texts_document('{"entry": "00000000-0000-4000-8000-000000004b01", "type": "sroute"}', 'en', null) $$,
  'CMSSC', null, 'an entry needs the current schema'
);
select is(
  public.cms_texts_document('{"page": "spage"}', 'en', null) -> 'openInEditor',
  'false'::jsonb,
  'not open in an editor'
);

reset role;
insert into public.cms_page_locks (page_id, user_id)
select p.id, '00000000-0000-4000-8000-000000004a01' from public.cms_pages p where p.key = 'spage';
set local role authenticated;

select is(
  public.cms_texts_document('{"page": "spage"}', 'en', null) - 'units' - 'draftUpdatedAt',
  '{"kind": "page", "key": "spage", "entryType": null, "title": null, "archived": null,
    "openInEditor": true, "openBy": "editor-010c3@example.test"}'::jsonb,
  'open in an editor: read only, with who has it'
);
select isnt(public.cms_texts_document('{"page": "spage"}', 'en', null) ->> 'draftUpdatedAt', null, 'the draft of the language is dated');

reset role;
delete from public.cms_page_locks;
set local role authenticated;

-- Search ----------------------------------------------------------------------------

select results_eq(
  $$ select kind, title, address from public.cms_texts_search('en', 'makers', current_setting('cms_test.hash')) $$,
  $$ values ('page'::text, 'spage'::text, 'about.body'::text) $$,
  'rich text is searched as it reads: words split by marks are found'
);
select results_eq(
  $$ select address from public.cms_texts_search('en', '100%', current_setting('cms_test.hash')) $$,
  $$ values ('about.body'::text) $$,
  '`%` matches itself; the archive is left out'
);
select results_eq(
  $$ select address from public.cms_texts_search('en', '100%', current_setting('cms_test.hash'), true) $$,
  $$ values ('about.body'::text), ('title'::text) $$,
  'the archive when asked'
);
select results_eq(
  $$ select address from public.cms_texts_search('en', '_everything_', current_setting('cms_test.hash')) $$,
  $$ values ('hero.subtitle'::text) $$,
  '`_` matches itself; a text from code is searched'
);
select is(
  (select count(*)::integer from public.cms_texts_search('en', 'xeverythingx', current_setting('cms_test.hash'))),
  0,
  '`_` is not a wildcard'
);
select results_eq(
  $$ select kind, address, translation_text from public.cms_texts_search('en', 'brief en', current_setting('cms_test.hash')) $$,
  $$ values ('entry'::text, 'sections.s1.title'::text, 'Brief EN'::text) $$,
  'the translation is searched, case-insensitively'
);
select results_eq(
  $$ select kind, address from public.cms_texts_search('en', 'about us', current_setting('cms_test.hash')) $$,
  $$ select 'x'::text, 'y'::text where false $$,
  'an overridden default of site texts is not searched'
);
select results_eq(
  $$ select kind, address from public.cms_texts_search('en', 'all rights', current_setting('cms_test.hash')) $$,
  $$ values ('texts'::text, 'sfoot.copy'::text) $$,
  'a default of site texts is searched'
);
select results_eq(
  $$ select address from public.cms_texts_search('en', 'cafes', current_setting('cms_test.hash')) $$,
  $$ values ('lead'::text), ('sections.s1.facts.f1.text'::text) $$,
  'entries of every state but the archive; a stable order (page, group, entry; then title)'
);
select results_eq(
  $$ select address, total_count::integer from public.cms_texts_search('en', 'cafes', current_setting('cms_test.hash'), false, 1, 1) $$,
  $$ values ('sections.s1.facts.f1.text'::text, 2) $$,
  'a page of results with the total'
);
select is(
  (select count(*)::integer from public.cms_texts_search('en', 'h', current_setting('cms_test.hash'))),
  0,
  'from 2 characters'
);
select results_eq(
  $$ select kind from public.cms_texts_search('en', 'kava', null) $$,
  $$ select 'x'::text where false $$,
  'without the current schema: pages only (no entry matches)'
);
select throws_ok(
  $$ select * from public.cms_texts_search('en', repeat('a', 201), null) $$,
  '23514', null, 'a search has a limit'
);
select results_eq(
  $$ select address from public.cms_texts_search('en', '"go', current_setting('cms_test.hash')) $$,
  $$ select 'x'::text where false $$,
  'a quote is searched without the JSON shortcut'
);

-- Memo of the counters (cms_texts_counts) ------------------------------------------

select is(
  (select total || '/' || translated from public.cms_texts_progress('en', current_setting('cms_test.hash')) where key = 'spage'),
  '6/1',
  'counters of a page'
);
reset role;
select set_config('cms_test.memo', (select count(*)::text from public.cms_texts_counts), true);
set local role authenticated;
select is(
  (select total || '/' || translated from public.cms_texts_progress('en', current_setting('cms_test.hash')) where key = 'spage'),
  '6/1',
  'the same counters from the memo'
);
reset role;
select is((select count(*)::text from public.cms_texts_counts), current_setting('cms_test.memo'), 'a current memo adds no row');
set local role authenticated;

-- A translation saved through the Texts screen: the counters follow at once.
-- (The fixture's forged `hero.cta.href` would fail the draft check of a write.)
reset role;
update public.cms_page_draft d set content = d.content - 'hero.cta.href'
  from public.cms_pages p where p.id = d.page_id and p.key = 'spage' and d.locale = 'en';
set local role authenticated;
select lives_ok(
  $$ select public.cms_texts_set('{"page": "spage"}', 'en', '{"hero.subtitle": "We build everything"}', null, null) $$,
  'a translation is saved'
);
select is(
  (select total || '/' || translated from public.cms_texts_progress('en', current_setting('cms_test.hash')) where key = 'spage'),
  '6/2',
  'a save changes the counters'
);
reset role;
select is(
  (select count(*)::integer from public.cms_texts_counts c join public.cms_pages p on p.id = c.document where p.key = 'spage' and c.locale = 'en'),
  1,
  'one row per document and language, replaced in place: no history'
);
-- Back to the version counted before (the draft as it was): the memo of that version is not served for another.
update public.cms_page_draft d set content = '{"hero.title": "Hi EN", "hero.cta.label": "  ", "hero.cta.href": "/en"}'
  from public.cms_pages p where p.id = d.page_id and p.key = 'spage' and d.locale = 'en';
set local role authenticated;
select is(
  (select total || '/' || translated from public.cms_texts_progress('en', current_setting('cms_test.hash')) where key = 'spage'),
  '6/1',
  'a return to an earlier version counts that version'
);

reset role;
delete from public.cms_languages where code = 'en';
select is((select count(*)::integer from public.cms_texts_counts where locale = 'en'), 0, 'a deleted language takes its counters');
delete from public.cms_pages where key = 'spage';
select is(
  (select count(*)::integer from public.cms_texts_counts c left join public.cms_documents d on d.id = c.document where d.id is null),
  0,
  'a deleted document takes its counters'
);

-- The lookups made faster keep their answers ------------------------------------------

select is(
  public.cms_content_get('{"a": [[{"id": "x", "t": "y"}]]}', 'a.x.t'),
  null,
  'an item inside a nested array is not looked into (as before: no lax unwrapping)'
);
select is(
  public.cms_content_get('{"a": [{"id": 1, "t": "n"}, {"id": "x", "t": "y"}, {"id": "x", "t": "z"}]}', 'a.x.t'),
  '"y"'::jsonb,
  'an item by its string id, the first one; a number id is not a match'
);
set local role authenticated;

-- Rights ----------------------------------------------------------------------------

select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000004a02", "role": "authenticated"}', true);

select throws_ok($$ select * from public.cms_texts_progress('en', null) $$, '42501', null, 'progress: pages.edit');
select throws_ok($$ select * from public.cms_texts_entries('sroute', 'en', current_setting('cms_test.hash')) $$, '42501', null, 'entries: pages.edit');
select throws_ok($$ select public.cms_texts_document('{"page": "spage"}', 'en', null) $$, '42501', null, 'document: pages.edit');
select throws_ok($$ select * from public.cms_texts_search('en', 'kava', null) $$, '42501', null, 'search: pages.edit');

reset role;
set local role anon;

select throws_ok($$ select * from public.cms_texts_progress('en', null) $$, '42501', null, 'anon cannot count');
select throws_ok($$ select * from public.cms_texts_search('en', 'kava', null) $$, '42501', null, 'anon cannot search');

reset role;

-- The API runs a `stable` function in a read-only transaction, where the
-- schema row cannot be held FOR SHARE: the RPCs of the screen are volatile.
select is(
  (select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('cms_texts_progress', 'cms_texts_entries', 'cms_texts_document', 'cms_texts_search')
      and p.provolatile <> 'v'),
  0,
  'the RPCs of the screen can be called through the API (not stable)'
);

select ok(
  not has_function_privilege('authenticated', 'public.cms_texts_units(text, uuid, text, jsonb, jsonb)', 'execute')
    and not has_function_privilege('authenticated', 'public.cms_texts_values(text, uuid, text, jsonb, text, text)', 'execute'),
  'the definition of texts is internal'
);


select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000004a01", "role": "authenticated"}', true);
-- A type of many entries is counted in slices (a cold read of thousands would not last one request).
select is(
  (select row(sum(s.total)::integer, sum(s.translated)::integer)::text from (
    with recursive slices as (
      select p.docs, p.total, p.translated, p.last_id from public.cms_texts_progress_entries('en', current_setting('cms_test.hash'), 'sform', null, 1) p
      union all
      select p.docs, p.total, p.translated, p.last_id from slices x
        cross join lateral public.cms_texts_progress_entries('en', current_setting('cms_test.hash'), 'sform', x.last_id, 1) p
        where x.last_id is not null
    ) select * from slices
  ) s),
  (select row(p.total, p.translated)::text from public.cms_texts_progress('en', current_setting('cms_test.hash'), array['sform']) p where p.kind = 'type'),
  'slices of one entry add up to the counters of the type'
);
select is(
  (select p.docs from public.cms_texts_progress_entries('en', current_setting('cms_test.hash'), 'sform', null, 1000) p),
  (select count(*)::integer from public.cms_entries e where e.type = 'sform' and e.archived_at is null),
  'a slice counts the entries outside the archive'
);
select is(
  (select row(p.docs, p.total, p.last_id)::text from public.cms_texts_progress_entries('en', current_setting('cms_test.hash'), 'nope', null, 10) p),
  '(0,0,)',
  'a type the schema does not have has nothing to count'
);

-- A stored text can go back to its text from code, except inside a collection the original stores (R-1).
reset role;
insert into public.cms_pages (key) values ('rpage');
insert into public.cms_page_fields (page_id, address, kind, position, default_text)
select p.id, f.address, 'text', f.position, f.default_text from public.cms_pages p,
  (values ('hero.title', 0, 'Code title'), ('items.a.title', 1, 'Code item')) as f (address, position, default_text)
  where p.key = 'rpage';
insert into public.cms_page_published (page_id, locale, content)
select p.id, public.cms_default_locale(null), '{"hero": {"title": "Stored"}, "items": [{"id": "a", "title": "Stored item"}]}'
  from public.cms_pages p where p.key = 'rpage';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000004a01", "role": "authenticated"}', true);
select is(
  (select u -> 'returnable' from jsonb_array_elements(public.cms_texts_document('{"page": "rpage"}', public.cms_default_locale(null), null) -> 'units') u where u ->> 'address' = 'hero.title'),
  'true'::jsonb,
  'a stored text with a text from code can return to it'
);
select is(
  (select u -> 'returnable' from jsonb_array_elements(public.cms_texts_document('{"page": "rpage"}', public.cms_default_locale(null), null) -> 'units') u where u ->> 'address' = 'items.a.title'),
  'false'::jsonb,
  'an item of a collection the original stores has no text from code to return to'
);

select * from finish();

rollback;
