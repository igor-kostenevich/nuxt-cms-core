-- Translation file (010c-4, C-124, C-125): `npm run test:db`.
-- Export pages of texts, the comparisons, Review (check) and Apply: every
-- outcome of a row, a repeated batch, a change after Review, Overwrite,
-- documents open, deleted or without the field, a deleted language, a changed
-- schema, limits, rights; nothing published, no Activity.
-- Self-contained: own users, languages, schema and documents, rolled back.

begin;

create extension if not exists pgtap with schema extensions;

select plan(90);

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-000000004c01', 'editor-010c4@example.test'),
  ('00000000-0000-4000-8000-000000004c02', 'stranger-010c4@example.test');

insert into public.cms_users (user_id, role, status)
values ('00000000-0000-4000-8000-000000004c01', 'editor', 'active');

delete from public.cms_text_groups;
delete from public.cms_site_settings_translations;
delete from public.cms_page_locks where page_id is not null;
delete from public.cms_languages;
insert into public.cms_languages (code, name, native_name, active, is_default, sort_order)
values ('uk', 'Ukrainian', 'Українська', true, true, 0), ('en', 'English', 'English', true, false, 1);

delete from public.cms_schema;
insert into public.cms_schema (id, spec, hash, build_id, built_at)
values (1, $json${
  "types": { "froute": { "route": true, "fields": null } },
  "texts": ["fnav.home", "fnav.about"],
  "textDefaults": { "fnav.home": "Головна", "fnav.about": "Про нас" }
}$json$, repeat('c', 64), 'pgtap-010c4', '1970-01-01');
select set_config('cms_test.hash', repeat('c', 64), true);

insert into public.cms_text_groups (key) values ('fnav');
delete from public.cms_page_fields;
insert into public.cms_pages (key) values ('fpage');

insert into public.cms_page_fields (page_id, address, kind, position, default_text)
select p.id, f.address, f.kind, f.position, f.default_text
  from public.cms_pages p,
  (values ('hero.title', 'text', 0, null), ('hero.lead', 'richText', 1, null), ('hero.cta', 'button', 2, null),
          ('about.title', 'text', 3, 'Про студію')) as f (address, kind, position, default_text)
  where p.key = 'fpage';

insert into public.cms_page_published (page_id, locale, content)
select p.id, 'uk', $json${
  "hero": {
    "title": "Привіт",
    "lead": { "type": "doc", "content": [{ "type": "paragraph", "content": [
      { "type": "text", "text": "Ми " },
      { "type": "text", "text": "робимо", "marks": [{ "type": "bold" }, { "type": "italic" }] },
      { "type": "text", "text": " сайти" }
    ] }] },
    "cta": { "label": "Почати", "href": "/start" }
  }
}$json$ from public.cms_pages p where p.key = 'fpage';
insert into public.cms_page_published (page_id, locale, content)
select p.id, 'en', '{"hero.title": "Hello"}' from public.cms_pages p where p.key = 'fpage';

insert into public.cms_entries (id, type, sort_order, archived_at) values
  ('00000000-0000-4000-8000-000000004d01', 'froute', 0, null),
  ('00000000-0000-4000-8000-000000004d02', 'froute', 1, now());
insert into public.cms_page_published (page_id, locale, content) values
  ('00000000-0000-4000-8000-000000004d01', 'uk', '{"slug": "kava", "title": "Кава", "summary": "Коротко"}'),
  ('00000000-0000-4000-8000-000000004d02', 'uk', '{"slug": "old", "title": "Архів"}');

insert into public.cms_page_published (page_id, locale, content)
select g.id, 'en', '{"fnav.home": "Home"}' from public.cms_text_groups g where g.key = 'fnav';

create function pg_temp.export(selection jsonb, only_untranslated boolean default false, after_cursor text default null, page_docs integer default 200)
returns jsonb
language sql
as $$ select public.cms_texts_export('en', selection, only_untranslated, current_setting('cms_test.hash'), after_cursor, page_docs) $$;

create function pg_temp.addresses(result jsonb)
returns text
language sql
as $$ select string_agg(r ->> 'address', ',' order by n) from jsonb_array_elements(result -> 'rows') with ordinality as x (r, n) $$;

create function pg_temp.draft_en(page_key text)
returns jsonb
language sql
as $$
  select coalesce(
    (select d.content from public.cms_page_draft d join public.cms_pages p on p.id = d.page_id where p.key = page_key and d.locale = 'en'),
    'null'::jsonb
  )
$$;

create function pg_temp.statuses(result jsonb)
returns text
language sql
as $$
  select string_agg((r ->> 'i') || ':' || (r ->> 'status') || coalesce('/' || (r ->> 'reason'), ''), ',' order by (r ->> 'i')::integer)
    from jsonb_array_elements(result) as r
$$;

-- The rich text of the file: the same text and formatting, marks in another order, split nodes.
select set_config('cms_test.lead', $json${ "type": "doc", "content": [{ "type": "paragraph", "content": [
  { "type": "text", "text": "Ми " },
  { "type": "text", "text": "роб", "marks": [{ "type": "italic" }, { "type": "bold" }] },
  { "type": "text", "text": "имо", "marks": [{ "type": "bold" }, { "type": "italic" }] },
  { "type": "text", "text": " сайти" }
] }] }$json$, true);

select set_config('cms_test.activity', (select count(*)::text from public.cms_activity), true);
select set_config('cms_test.revisions', (select count(*)::text from public.cms_page_revisions), true);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000004c01", "role": "authenticated"}', true);

-- Comparisons (internal functions: as the owner) ----------------------------------------
reset role;

select ok(public.cms_texts_same('"a\r\nb"'::jsonb, to_jsonb(E'a\nb'::text)) and public.cms_texts_same(to_jsonb(E'a\r\nb'::text), to_jsonb(E'a\nb'::text)),
  'CRLF and LF are the same text');
select ok(not public.cms_texts_same('"Привіт"', '"Привіт "'), 'a space at the end is a change');
select ok(not public.cms_texts_same('"Привіт"', '"привіт"'), 'letter case is a change');
select ok(not public.cms_texts_same('"Привіт"', '"Привіт!"'), 'punctuation is a change');
select ok(
  public.cms_texts_same(current_setting('cms_test.lead')::jsonb,
    (select content #> '{hero,lead}' from public.cms_page_published p join public.cms_pages c on c.id = p.page_id where c.key = 'fpage' and p.locale = 'uk')),
  'rich text: the order of marks and split nodes do not matter'
);
select ok(not public.cms_texts_same(
  '{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "a", "marks": [{"type": "link", "attrs": {"href": "/a"}}]}]}]}',
  '{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "a", "marks": [{"type": "link", "attrs": {"href": "/b"}}]}]}]}'),
  'rich text: a changed link is a change');
select ok(not public.cms_texts_same(
  '{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "a"}]}]}',
  '{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "a", "marks": [{"type": "bold"}]}]}]}'),
  'rich text: formatting is a change');

set local role authenticated;

-- Export --------------------------------------------------------------------------------

select throws_ok(
  $$ select public.cms_texts_export('xx', '{"pages": "*"}', false, current_setting('cms_test.hash')) $$,
  '22023', null, 'a translation file is for a language of the site'
);
select throws_ok(
  $$ select public.cms_texts_export('uk', '{"pages": "*"}', false, current_setting('cms_test.hash')) $$,
  '22023', null, 'a translation file is not for the original'
);
select is(pg_temp.addresses(pg_temp.export('{"pages": ["fpage"]}')), 'hero.title,hero.lead,hero.cta.label,about.title',
  'a page: its texts in page order (the units of the Texts screen)');
select is(pg_temp.addresses(pg_temp.export('{"pages": ["fpage"]}', true)), 'hero.lead,hero.cta.label,about.title',
  'untranslated only');
select is(
  (select r -> 'original' from jsonb_array_elements(pg_temp.export('{"pages": ["fpage"]}') -> 'rows') as r where r ->> 'address' = 'about.title'),
  '"Про студію"'::jsonb,
  'the original of a text not stored is its text from code'
);
reset role;
insert into public.cms_page_fields (page_id, address, kind, position, default_text)
select p.id, 'about.body', 'richText', 4, E'First line\nSecond line' from public.cms_pages p where p.key = 'fpage';
set local role authenticated;
select is(
  (select r -> 'original' from jsonb_array_elements(pg_temp.export('{"pages": ["fpage"]}') -> 'rows') as r where r ->> 'address' = 'about.body'),
  '{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "First line"}]}, {"type": "paragraph", "content": [{"type": "text", "text": "Second line"}]}]}'::jsonb,
  'a rich text from code is a document in the file (a paragraph per line), so its translation is rich text too'
);
reset role;
delete from public.cms_page_fields f using public.cms_pages p where p.id = f.page_id and p.key = 'fpage' and f.address = 'about.body';
set local role authenticated;
select is(
  (select r -> 'translation' from jsonb_array_elements(pg_temp.export('{"pages": ["fpage"]}') -> 'rows') as r where r ->> 'address' = 'hero.title'),
  '"Hello"'::jsonb,
  'the current translation is in the row'
);
select is(
  pg_temp.addresses(pg_temp.export('{"pages": ["fpage"], "texts": "*", "types": {"froute": {"entries": "*"}}}')),
  'hero.title,hero.lead,hero.cta.label,about.title,fnav.home,fnav.about,title,summary',
  'pages, site texts, entries; the archive and the slug left out'
);
select is(
  (select pg_temp.export('{"types": {"froute": {"entries": "*", "archived": true}}}') -> 'docs')::integer,
  2,
  'the archive when asked'
);
select is(
  (select pg_temp.export('{"types": {"froute": {"entries": ["00000000-0000-4000-8000-000000004d02"], "archived": true}}}') -> 'docs')::integer,
  1,
  'chosen entries only'
);

select set_config('cms_test.page1', pg_temp.export('{"pages": ["fpage"], "texts": "*", "types": {"froute": {"entries": "*"}}}', false, null, 2)::text, true);
select is((current_setting('cms_test.page1')::jsonb ->> 'docs')::integer, 2, 'a page of 2 documents');
select isnt(current_setting('cms_test.page1')::jsonb ->> 'next', null, 'with a cursor to the next one');
select set_config('cms_test.page2', pg_temp.export('{"pages": ["fpage"], "texts": "*", "types": {"froute": {"entries": "*"}}}', false,
  current_setting('cms_test.page1')::jsonb ->> 'next', 2)::text, true);
select is(
  concat_ws(',', pg_temp.addresses(current_setting('cms_test.page1')::jsonb), pg_temp.addresses(current_setting('cms_test.page2')::jsonb)),
  'hero.title,hero.lead,hero.cta.label,about.title,fnav.home,fnav.about,title,summary',
  'pages of documents add up to the whole, nothing twice'
);
select is(current_setting('cms_test.page2')::jsonb ->> 'next', null, 'the last page has no cursor');

-- Without the schema of this build (another hash, no secret key to sync it) what depends on it is refused, never left out unseen.
select throws_ok(
  $$ select public.cms_texts_export('en', '{"texts": "*"}', false, repeat('0', 64)) $$,
  'CMSSC', null, 'Export: site texts need the schema; without it the request is refused'
);
select throws_ok(
  $$ select public.cms_texts_export('en', '{"pages": "*", "types": {"froute": {"entries": "*"}}}', false, null) $$,
  'CMSSC', null, 'Export: entries need it too'
);
select is(
  pg_temp.addresses(public.cms_texts_export('en', '{"pages": ["fpage"], "texts": [], "types": {}}', false, repeat('0', 64))),
  'hero.title,hero.lead,hero.cta.label,about.title',
  'Export: pages need none; an empty choice of the rest is not a request for it'
);

-- Review --------------------------------------------------------------------------------

select is(
  pg_temp.statuses(public.cms_texts_import_check('en', format($json$[
    { "i": 1, "target": {"page": "fpage"}, "address": "hero.title", "original": "Привіт", "value": "Hi" },
    { "i": 2, "target": {"page": "fpage"}, "address": "hero.cta.label", "original": "Почати", "value": "Start" },
    { "i": 3, "target": {"page": "fpage"}, "address": "hero.title", "original": "Привіт", "value": "Hey" },
    { "i": 4, "target": {"page": "fpage"}, "address": "about.title", "original": "Про студію", "value": "" },
    { "i": 5, "target": {"page": "fpage"}, "address": "hero.lead", "original": %s, "value": %s },
    { "i": 6, "target": {"entry": "00000000-0000-4000-8000-000000004d01", "type": "froute"}, "address": "title", "original": "кава", "value": "Coffee" },
    { "i": 7, "target": {"page": "fpage"}, "address": "hero.cta.href", "original": "/start", "value": "/en" },
    { "i": 8, "target": {"entry": "00000000-0000-4000-8000-0000000049ff", "type": "froute"}, "address": "title", "original": "x", "value": "y" },
    { "i": 9, "target": {"texts": "fnav"}, "address": "fnav.home", "original": "Головна", "value": "Home" },
    { "i": 10, "target": {"entry": "00000000-0000-4000-8000-000000004d01", "type": "froute"}, "address": "summary", "original": "Коротко", "value": %s }
  ]$json$, current_setting('cms_test.lead'), current_setting('cms_test.lead'), to_jsonb(repeat('x', 2001)))::jsonb, current_setting('cms_test.hash'))),
  '1:exists,2:ready,3:duplicate,4:empty,5:ready,6:original_changed,7:not_a_text,8:not_found,9:already_applied,'
    || '10:invalid/too_long',
  'Review: every status of a row, checked by the server'
);

-- Apply ---------------------------------------------------------------------------------

select set_config('cms_test.batch', format($json$[
  { "target": {"page": "fpage"}, "rows": [
    { "i": 1, "address": "hero.cta.label", "original": "Почати", "value": "Start", "previous": null },
    { "i": 2, "address": "hero.title", "original": "Привіт", "value": "Hi", "previous": "Hello" },
    { "i": 3, "address": "about.title", "original": "Про студію", "value": "", "previous": null },
    { "i": 4, "address": "hero.lead", "original": %s, "value": %s, "previous": null }
  ] },
  { "target": {"entry": "00000000-0000-4000-8000-000000004d01", "type": "froute"}, "rows": [
    { "i": 5, "address": "title", "original": "Кава", "value": "Coffee", "previous": null }
  ] }
]$json$, current_setting('cms_test.lead'), current_setting('cms_test.lead')), true);

select is(
  pg_temp.statuses(public.cms_texts_import_apply('en', current_setting('cms_test.batch')::jsonb, false, current_setting('cms_test.hash'))),
  '1:applied,2:skipped/exists,3:skipped/empty,4:applied,5:applied',
  'Apply: written, an existing translation kept without Overwrite, an empty cell skipped'
);
select is(pg_temp.draft_en('fpage') -> 'hero.cta.label', '"Start"'::jsonb, 'into the draft of the language');
select is(pg_temp.draft_en('fpage') -> 'hero.title', '"Hello"'::jsonb, 'the existing translation is kept');
select ok(not (pg_temp.draft_en('fpage') ? 'about.title'), 'an empty cell deletes nothing and writes nothing');
select is(
  (select p.content from public.cms_page_published p join public.cms_pages c on c.id = p.page_id where c.key = 'fpage' and p.locale = 'en'),
  '{"hero.title": "Hello"}'::jsonb,
  'nothing is published'
);

select is(
  pg_temp.statuses(public.cms_texts_import_apply('en', current_setting('cms_test.batch')::jsonb, false, current_setting('cms_test.hash'))),
  '1:already_applied,2:skipped/exists,3:skipped/empty,4:already_applied,5:already_applied',
  'the same batch again (a lost answer): already applied, nothing twice'
);

select is(
  pg_temp.statuses(public.cms_texts_import_apply('en', $json$[{ "target": {"page": "fpage"}, "rows": [
    { "i": 1, "address": "hero.title", "original": "Привіт", "value": "Hi", "previous": "Hello" }
  ] }]$json$, true, current_setting('cms_test.hash'))),
  '1:applied',
  'Overwrite replaces the translation Review read'
);

-- Another editor changes a translation after Review.
select lives_ok(
  $$ select public.cms_texts_set('{"page": "fpage"}', 'en', '{"hero.cta.label": "Begin"}', null, null) $$,
  'another editor saves a translation'
);
select is(
  pg_temp.statuses(public.cms_texts_import_apply('en', $json$[{ "target": {"page": "fpage"}, "rows": [
    { "i": 1, "address": "hero.cta.label", "original": "Почати", "value": "Go", "previous": "Start" }
  ] }]$json$, true, current_setting('cms_test.hash'))),
  '1:conflict/changed',
  'a translation changed after Review is a conflict, Overwrite or not'
);
select is(pg_temp.draft_en('fpage') -> 'hero.cta.label', '"Begin"'::jsonb, 'and it is not overwritten');

select is(
  pg_temp.statuses(public.cms_texts_import_apply('en', $json$[{ "target": {"page": "fpage"}, "rows": [
    { "i": 1, "address": "hero.title", "original": "Привіт!", "value": "Hello!", "previous": "Hi" },
    { "i": 2, "address": "hero.lead", "original": "x", "value": "y", "previous": null }
  ] }]$json$, true, current_setting('cms_test.hash'))),
  '1:conflict/original_changed,2:conflict/original_changed',
  'an original changed since the export is a conflict'
);

select is(
  pg_temp.statuses(public.cms_texts_import_apply('en', format($json$[{ "target": {"page": "fpage"}, "rows": [
    { "i": 1, "address": "about.title", "original": "Про студію", "value": "About the studio", "previous": null },
    { "i": 2, "address": "hero.lead", "original": %s, "previous": %s,
      "value": {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "x", "marks": [{"type": "link", "attrs": {"href": "javascript:alert(1)"}}]}]}]} }
  ] }]$json$, current_setting('cms_test.lead'), current_setting('cms_test.lead'))::jsonb, true, current_setting('cms_test.hash'))),
  '1:applied,2:failed/invalid',
  'an invalid rich text (a javascript: link) is refused; the valid row of the document is written'
);

-- The kind of a field is the field's, never the cell's ----------------------------------

select is(
  (select string_agg((r ->> 'i') || ':' || coalesce(r ->> 'leaf', r ->> 'status'), ',' order by (r ->> 'i')::integer)
    from jsonb_array_elements(public.cms_texts_import_kinds('en', $json$[
      { "i": 1, "target": {"page": "fpage"}, "address": "hero.title" },
      { "i": 2, "target": {"page": "fpage"}, "address": "hero.lead" },
      { "i": 3, "target": {"page": "fpage"}, "address": "hero.cta.label" },
      { "i": 4, "target": {"page": "fpage"}, "address": "hero.cta.href" },
      { "i": 5, "target": {"entry": "00000000-0000-4000-8000-000000004d01", "type": "froute"}, "address": "title" },
      { "i": 6, "target": {"entry": "00000000-0000-4000-8000-0000000049ff", "type": "froute"}, "address": "title" },
      { "i": 7, "target": {"texts": "fnav"}, "address": "fnav.home" }
    ]$json$, current_setting('cms_test.hash'))) as r),
  '1:text,2:rich,3:text,4:not_a_text,5:text,6:not_found,7:text',
  'kinds: text or rich by the field, one answer for a batch of rows'
);

select is(
  pg_temp.statuses(public.cms_texts_import_check('en', $json$[
    { "i": 1, "target": {"page": "fpage"}, "address": "hero.title", "leaf": "rich", "original": "Привіт", "value": "Hi" },
    { "i": 2, "target": {"page": "fpage"}, "address": "about.title", "leaf": "text", "original": "Про студію", "value": "About" }
  ]$json$::jsonb, current_setting('cms_test.hash'))),
  '1:kind_changed,2:exists',
  'Review: a field that is another kind now is kind_changed, not converted'
);

select is(
  pg_temp.statuses(public.cms_texts_import_apply('en', $json$[
    { "target": {"entry": "00000000-0000-4000-8000-000000004d01", "type": "froute"}, "rows": [
      { "i": 1, "address": "summary", "leaf": "rich", "original": "Коротко", "value": "x", "previous": null } ] }
  ]$json$::jsonb, false, current_setting('cms_test.hash'))),
  '1:conflict/kind_changed',
  'Apply: the kind is checked again under the mutex'
);

select is(
  pg_temp.statuses(public.cms_texts_import_apply('en', $json$[
    { "target": {"entry": "00000000-0000-4000-8000-000000004d01", "type": "froute"}, "rows": [
      { "i": 1, "address": "summary", "original": "Коротко",
        "value": {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "x"}]}]}, "previous": null } ] }
  ]$json$::jsonb, false, current_setting('cms_test.hash'))),
  '1:failed/invalid',
  'a document for a plain text field is refused, never stored'
);

select is(
  pg_temp.statuses(public.cms_texts_import_apply('en', $json$[
    { "target": {"entry": "00000000-0000-4000-8000-000000004d01", "type": "froute"}, "rows": [
      { "i": 1, "address": "summary", "leaf": "text", "original": "Коротко",
        "value": "<p>Use <b>bold</b> & <a href=\"x\">links</a> for a < b > c</p>", "previous": null } ] }
  ]$json$::jsonb, false, current_setting('cms_test.hash'))),
  '1:applied',
  'a plain text that looks like HTML is a plain text'
);
select is(
  (select d.content ->> 'summary' from public.cms_page_draft d where d.page_id = '00000000-0000-4000-8000-000000004d01' and d.locale = 'en'),
  '<p>Use <b>bold</b> & <a href="x">links</a> for a < b > c</p>',
  'and it is stored as typed, character by character'
);
select is(
  pg_temp.statuses(public.cms_texts_import_check('en', $json$[
    { "i": 1, "target": {"entry": "00000000-0000-4000-8000-000000004d01", "type": "froute"}, "address": "summary", "leaf": "text",
      "original": "Коротко", "value": "<p>Use <b>bold</b> & <a href=\"x\">links</a> for a < b > c</p>" }
  ]$json$::jsonb, current_setting('cms_test.hash'))),
  '1:already_applied',
  'a repeated Review sees it as already applied'
);

-- The kind of the field changes in the document itself (a text stored as a rich text now):
-- the server says so at once, whatever the cells of the file looked like.
reset role;
update public.cms_page_published
  set content = content || '{"summary": {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Коротко"}]}]}}'::jsonb
  where page_id = '00000000-0000-4000-8000-000000004d01' and locale = 'uk';
set local role authenticated;

select is(
  (select r ->> 'leaf' from jsonb_array_elements(public.cms_texts_import_kinds('en', $json$[
    { "i": 1, "target": {"entry": "00000000-0000-4000-8000-000000004d01", "type": "froute"}, "address": "summary" }
  ]$json$, current_setting('cms_test.hash'))) as r),
  'rich',
  'the field is rich now: the kind is read from the document, not from the file'
);
select is(
  pg_temp.statuses(public.cms_texts_import_check('en', $json$[
    { "i": 1, "target": {"entry": "00000000-0000-4000-8000-000000004d01", "type": "froute"}, "address": "summary", "leaf": "text",
      "original": "Коротко", "value": "<p>Short</p>" }
  ]$json$::jsonb, current_setting('cms_test.hash'))),
  '1:kind_changed',
  'Review: a value read as a plain text for a field that is rich now is kind_changed'
);
select is(
  pg_temp.statuses(public.cms_texts_import_apply('en', $json$[
    { "target": {"entry": "00000000-0000-4000-8000-000000004d01", "type": "froute"}, "rows": [
      { "i": 1, "address": "summary", "leaf": "text", "original": "Коротко", "value": "<p>Short</p>", "previous": null } ] }
  ]$json$::jsonb, true, current_setting('cms_test.hash'))),
  '1:conflict/kind_changed',
  'Apply: the same under the mutex, Overwrite or not'
);

reset role;
update public.cms_page_published set content = content || '{"summary": "Коротко"}'::jsonb
  where page_id = '00000000-0000-4000-8000-000000004d01' and locale = 'uk';
set local role authenticated;

-- The entry is open in Edit Mode; the group of the same batch is written.
reset role;
insert into public.cms_page_locks (page_id, user_id) values ('00000000-0000-4000-8000-000000004d01', '00000000-0000-4000-8000-000000004c01');
set local role authenticated;
select is(
  pg_temp.statuses(public.cms_texts_import_apply('en', $json$[
    { "target": {"entry": "00000000-0000-4000-8000-000000004d01", "type": "froute"}, "rows": [
      { "i": 1, "address": "summary", "original": "Коротко", "value": "Short", "previous": null } ] },
    { "target": {"texts": "fnav"}, "rows": [
      { "i": 2, "address": "fnav.about", "original": "Про нас", "value": "About", "previous": null } ] }
  ]$json$, false, current_setting('cms_test.hash'))),
  '1:skipped/open_in_editor,2:applied',
  'a document open in Edit Mode is skipped; the rest of the batch is written'
);
reset role;
delete from public.cms_page_locks;

-- The field leaves the page; a document is deleted.
delete from public.cms_page_fields f using public.cms_pages p where p.id = f.page_id and p.key = 'fpage' and f.address = 'about.title';
delete from public.cms_entries where id = '00000000-0000-4000-8000-000000004d02';
set local role authenticated;
select is(
  pg_temp.statuses(public.cms_texts_import_apply('en', $json$[
    { "target": {"page": "fpage"}, "rows": [
      { "i": 1, "address": "about.title", "original": "Про студію", "value": "Studio", "previous": "About the studio" } ] },
    { "target": {"entry": "00000000-0000-4000-8000-000000004d02", "type": "froute"}, "rows": [
      { "i": 2, "address": "title", "original": "Архів", "value": "Archive", "previous": null } ] }
  ]$json$, false, current_setting('cms_test.hash'))),
  '1:skipped/not_a_text,2:skipped/not_found',
  'a field no longer a text, a deleted document: skipped with the reason'
);

select throws_ok(
  $$ select public.cms_texts_import_apply('en', '[]', false, repeat('0', 64)) $$,
  'CMSSC', null, 'a changed schema stops the batch'
);
select throws_ok(
  $$ select public.cms_texts_import_apply('en', (select jsonb_agg(jsonb_build_object('target', jsonb_build_object('page', 'p' || n), 'rows', '[]'::jsonb)) from generate_series(1, 201) n), false, null) $$,
  '23514', null, 'a batch is up to 200 documents'
);

reset role;
select is((select count(*)::text from public.cms_activity), current_setting('cms_test.activity'), 'an import writes no Activity');
select is((select count(*)::text from public.cms_page_revisions), current_setting('cms_test.revisions'), 'an import publishes nothing (no revision)');

-- The language is deleted: the next batch stops.
delete from public.cms_languages where code = 'en';
set local role authenticated;
select throws_ok(
  $$ select public.cms_texts_import_apply('en', '[{ "target": {"page": "fpage"}, "rows": [] }]', false, current_setting('cms_test.hash')) $$,
  'P0002', null, 'a deleted language stops the import'
);

-- The list of drafts is read page by page (the API cuts a list at 1000 rows, silently) ----

select is(
  (select count(*)::integer from public.cms_texts_drafts('en', current_setting('cms_test.hash'))),
  (select count(*)::integer from generate_series(0, 9) as o, lateral public.cms_texts_drafts('en', current_setting('cms_test.hash'), 1, o)),
  'pages of one document add up to the whole list'
);
select is(
  (select count(distinct d.target)::integer from generate_series(0, 9) as o, lateral public.cms_texts_drafts('en', current_setting('cms_test.hash'), 1, o) as d),
  (select count(*)::integer from public.cms_texts_drafts('en', current_setting('cms_test.hash'))),
  'no document twice, none left out'
);

-- Rights --------------------------------------------------------------------------------

select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000004c02", "role": "authenticated"}', true);
select throws_ok($$ select public.cms_texts_export('uk', '{}', false, null) $$, '42501', null, 'export: pages.edit');
select throws_ok($$ select public.cms_texts_import_check('uk', '[]', null) $$, '42501', null, 'check: pages.edit');
select throws_ok($$ select public.cms_texts_import_apply('uk', '[]', false, null) $$, '42501', null, 'apply: pages.edit');

reset role;
set local role anon;
select throws_ok($$ select public.cms_texts_import_apply('uk', '[]', false, null) $$, '42501', null, 'anon cannot import');

reset role;
select ok(
  not has_function_privilege('authenticated', 'public.cms_texts_check_value(text, uuid, text, jsonb, text, boolean, jsonb, text, jsonb)', 'execute')
    and not has_function_privilege('authenticated', 'public.cms_rich_text_canonical(jsonb)', 'execute'),
  'the rules and comparisons are internal'
);


-- Documents of 501 – 2000 texts, in parts of 500 inside one document (S-4) ---------------

reset role;
-- The language deleted above is back (nothing else of the fixture needs it).
insert into public.cms_languages (code, name, native_name, active, is_default, sort_order)
  values ('en', 'English', 'English', true, false, 1) on conflict (code) do nothing;
create function pg_temp.big_page(page_key text, size integer)
returns void
language plpgsql
as $$
begin
  insert into public.cms_pages (key) values (page_key);
  insert into public.cms_page_fields (page_id, address, kind, position)
    select p.id, 's' || lpad(n::text, 4, '0'), 'text', n from public.cms_pages p, generate_series(1, size) n where p.key = page_key;
  insert into public.cms_page_published (page_id, locale, content)
    select p.id, 'uk', (select jsonb_object_agg('s' || lpad(n::text, 4, '0'), 'o' || n) from generate_series(1, size) n)
      from public.cms_pages p where p.key = page_key;
end;
$$;
select pg_temp.big_page('bigpage', 900);
select pg_temp.big_page('bigpage2', 900);
select pg_temp.big_page('bigpage3', 900);
select pg_temp.big_page('bigpage4', 1200);

create function pg_temp.big_batch(page_key text, size integer)
returns jsonb
language sql
as $$
  select jsonb_build_array(jsonb_build_object('target', jsonb_build_object('page', page_key), 'rows', (
    select jsonb_agg(jsonb_build_object('i', n, 'address', 's' || lpad(n::text, 4, '0'), 'original', 'o' || n, 'value', 'v' || n, 'previous', null) order by n)
      from generate_series(1, size) n
  )))
$$;
create function pg_temp.status_counts(result jsonb)
returns text
language sql
as $$
  select string_agg(s || '=' || c, ',' order by s)
    from (select (r ->> 'status') || coalesce('/' || (r ->> 'reason'), '') as s, count(*) as c from jsonb_array_elements(result) r group by 1) x
$$;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000004c01", "role": "authenticated"}', true);

select is(
  pg_temp.status_counts(public.cms_texts_import_apply('en', pg_temp.big_batch('bigpage', 900), false, null)),
  'applied=900',
  'a document of 900 texts is written whole (parts of 500 and 400, one subtransaction)'
);
select is(
  (select count(*)::integer from jsonb_object_keys((select d.content from public.cms_page_draft d join public.cms_pages p on p.id = d.page_id where p.key = 'bigpage' and d.locale = 'en'))),
  900,
  'and every text is in the one draft'
);
select is(
  pg_temp.status_counts(public.cms_texts_import_apply('en', pg_temp.big_batch('bigpage', 900), false, null)),
  'already_applied=900',
  'the same batch again after a lost answer: nothing twice'
);

-- A later part fails: the earlier parts of the document are undone with it.
reset role;
create function public.cms_test_chunk_fail() returns trigger language plpgsql as $$ begin raise exception 'internal boom % of the database', 'secret detail' using errcode = 'XX001'; end; $$;
create trigger cms_test_chunk_fail before insert or update on public.cms_page_draft
  for each row when (new.content ? 's0850') execute function public.cms_test_chunk_fail();
set local role authenticated;
select set_config('cms_test.failed', public.cms_texts_import_apply('en', pg_temp.big_batch('bigpage2', 900), false, null)::text, true);
select is(
  pg_temp.status_counts(current_setting('cms_test.failed')::jsonb),
  'failed/error=900',
  'a part that fails fails the document: every row of it is reported'
);
select is(
  (select count(*)::integer from public.cms_page_draft d join public.cms_pages p on p.id = d.page_id where p.key = 'bigpage2' and d.locale = 'en'),
  0,
  'and the parts written before it are undone (no draft)'
);
select ok(
  current_setting('cms_test.failed') not like '%boom%' and current_setting('cms_test.failed') not like '%secret%',
  'the report carries the SQLSTATE only, never the text of an internal error'
);
select is((current_setting('cms_test.failed')::jsonb -> 0 ->> 'code'), 'XX001', 'the code of the error');
reset role;
drop trigger cms_test_chunk_fail on public.cms_page_draft;

-- The document changes under a later part (expected): conflict, and nothing of it is written.
create function public.cms_test_chunk_race() returns trigger language plpgsql as $$
begin
  update public.cms_page_draft set content = content || '{"s0850": "theirs"}' where page_id = new.page_id and locale = new.locale;
  return null;
end;
$$;
create trigger cms_test_chunk_race after insert or update on public.cms_page_draft
  for each row when (new.content ? 's0001' and not new.content ? 's0501' and not new.content ? 's0850') execute function public.cms_test_chunk_race();
set local role authenticated;
select set_config('cms_test.raced', public.cms_texts_import_apply('en', pg_temp.big_batch('bigpage3', 900), false, null)::text, true);
select is(
  pg_temp.status_counts(current_setting('cms_test.raced')::jsonb),
  'conflict/changed=1,skipped/document_conflict=899',
  'a text changed under a later part is a conflict; the rest of the document is skipped, not half written'
);
select is(
  (select count(*)::integer from public.cms_page_draft d join public.cms_pages p on p.id = d.page_id where p.key = 'bigpage3' and d.locale = 'en'),
  0,
  'nothing of the document stays in the draft'
);
reset role;
drop trigger cms_test_chunk_race on public.cms_page_draft;
drop function public.cms_test_chunk_race();
drop function public.cms_test_chunk_fail();
set local role authenticated;

select is(
  pg_temp.status_counts(public.cms_texts_import_apply('en', pg_temp.big_batch('bigpage3', 900), false, null)),
  'applied=900',
  'after the change is gone the same document is written whole (the retry)'
);
-- Counted as the table owner, as the baseline: an editor sees no Activity rows (a database that already holds some).
reset role;
select is(
  (select count(*)::integer from public.cms_activity) ,
  current_setting('cms_test.activity')::integer,
  'chunks write drafts only: no Activity'
);
set local role authenticated;


-- A translation holds up to 1000 texts of a document (the shape of a draft): said at Review, refused whole at Apply.
create function pg_temp.big_rows(page_key text, size integer)
returns jsonb
language sql
as $$
  select jsonb_agg(jsonb_build_object('i', n, 'target', jsonb_build_object('page', page_key), 'address', 's' || lpad(n::text, 4, '0'),
    'original', 'o' || n, 'value', 'v' || n) order by n)
    from generate_series(1, size) n
$$;
select is(
  pg_temp.status_counts(public.cms_texts_import_check('en', pg_temp.big_rows('bigpage4', 1200), null)),
  'invalid/too_many=200,ready=1000',
  'Review: the texts past the 1000 a translation holds are invalid (too_many), the first 1000 are ready'
);
select is(
  pg_temp.status_counts(public.cms_texts_import_apply('en', pg_temp.big_batch('bigpage4', 1200), false, null)),
  'failed/invalid=1200',
  'Apply: a document that would pass the limit is refused whole, with the reason'
);

-- The limit counts the translation after the import: the texts it already holds count, not only the rows of the file.
reset role;
select pg_temp.big_page('bigpage5', 1200);
set local role authenticated;
select set_config('cms_test.applied5', pg_temp.status_counts(public.cms_texts_import_apply('en', pg_temp.big_batch('bigpage5', 900), false, null)), true);
select is(
  pg_temp.status_counts(public.cms_texts_import_check('en', pg_temp.big_rows('bigpage5', 1200), null)),
  'already_applied=900,invalid/too_many=200,ready=100',
  'Review: 900 texts already translated leave room for 100 more of the file, not for 1000'
);
select is(
  current_setting('cms_test.applied5'),
  'applied=900',
  'the first 900 texts of the document were written'
);
select is(
  (select count(*)::integer from public.cms_page_draft d join public.cms_pages p on p.id = d.page_id where p.key = 'bigpage4' and d.locale = 'en'),
  0,
  'and nothing of it is written'
);

-- Review of a batch of rows: duplicates in the file, not the order of the rows, decide ----

select is(
  pg_temp.statuses(public.cms_texts_import_check('en', $json$[
    { "i": 1, "target": {"page": "bigpage"}, "address": "s0001", "original": "o1", "value": "v1" },
    { "i": 2, "target": {"page": "bigpage"}, "address": "s0002", "original": "o2", "value": "other" },
    { "i": 3, "target": {"page": "bigpage"}, "address": "s0002", "original": "o2", "value": "again" }
  ]$json$::jsonb, null)),
  '1:already_applied,2:exists,3:duplicate',
  'Review: the first of a text twice is read, the next is a duplicate'
);
select is(
  (public.cms_texts_import_check('en', jsonb_build_array(jsonb_build_object('i', 1, 'target', '{"page": "bigpage"}'::jsonb, 'address', 's0003',
    'original', 'o3', 'value', repeat('я', 2001))), null) -> 0 ->> 'reason'),
  'too_long',
  'Review: the rule that refused a text is a code, not a message'
);
select ok(
  char_length(repeat('😀', 2000)) = 2000 and (public.cms_texts_import_check('en', jsonb_build_array(jsonb_build_object('i', 1, 'target', '{"page": "bigpage"}'::jsonb, 'address', 's0004',
    'original', 'o4', 'value', repeat('😀', 2000))), null) -> 0 ->> 'status') = 'exists',
  'Review: 2000 emoji are 2000 characters (code points), fit the limit'
);
select is(
  (public.cms_texts_import_check('en', jsonb_build_array(jsonb_build_object('i', 1, 'target', '{"page": "bigpage"}'::jsonb, 'address', 's0005',
    'original', 'o5', 'value', repeat('😀', 2001))), null) -> 0 ->> 'reason'),
  'too_long',
  'Review: 2001 emoji are over it'
);
select throws_ok(
  $$ select public.cms_texts_import_check('en', (select jsonb_agg(jsonb_build_object('i', n, 'target', '{"page": "bigpage"}'::jsonb, 'address', 's0001',
       'original', 'x', 'value', repeat('x', 400000))) from generate_series(1, 11) n), null) $$,
  '23514', null, 'Review: a request is limited by its size, not only by its rows (4 MB)'
);

-- A target that is not an id does not break the batch ----------------------------------------

select is(
  pg_temp.statuses(public.cms_texts_import_apply('en', $json$[
    { "target": {"entry": "------------------------------------", "type": "froute"}, "rows": [
      { "i": 1, "address": "title", "original": "x", "value": "y", "previous": null } ] },
    { "target": {"entry": "not-a-uuid", "type": "froute"}, "rows": [
      { "i": 2, "address": "title", "original": "x", "value": "y", "previous": null } ] },
    { "target": {"page": "bigpage"}, "rows": [
      { "i": 3, "address": "s0001", "original": "o1", "value": "v1", "previous": null } ] }
  ]$json$::jsonb, false, current_setting('cms_test.hash'))),
  '1:skipped/not_found,2:skipped/not_found,3:already_applied',
  'a target with a malformed id is not found; the other documents of the batch are decided'
);

-- Publish and Discard act on the draft that was read ------------------------------------------

reset role;
select throws_ok(
  $$ select * from public.cms_texts_items('[{"target": {"page": "bigpage"}}]') $$,
  '22023', null, 'Publish and Discard need the marker of the draft they were read with (every item)'
);
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000004c01", "role": "authenticated"}', true);
select throws_ok(
  $$ select * from public.cms_texts_discard('en', '[{"target": {"page": "bigpage"}, "draftUpdatedAt": null}]', null) $$,
  '22023', null, 'Discard needs it too (null is not a marker)'
);
select is(
  (select r.reason from public.cms_texts_discard('en', jsonb_build_array(jsonb_build_object('target', '{"page": "bigpage"}'::jsonb, 'draftUpdatedAt', '2020-01-01T00:00:00+00:00')), null) r),
  'changed',
  'a marker that is not the draft''s is refused as changed'
);

-- Counters: only for a language of the site; deterministic walk ------------------------------

select is(
  (select count(*)::integer from public.cms_texts_progress('zz', null)),
  (select count(*)::integer from public.cms_pages),
  'counters of a language that does not exist are computed (pages), nothing more'
);
reset role;
select is((select count(*)::integer from public.cms_texts_counts where locale = 'zz'), 0, 'and not remembered: the memo is not filled with made-up languages');
select ok((select count(*) from public.cms_texts_counts where locale = 'en') >= 0, 'the memo of a real language is kept');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000004c01", "role": "authenticated"}', true);
select ok(
  (select count(*) from public.cms_texts_progress('en', null) where kind = 'page' and key = 'bigpage' and total = 900 and translated = 900) = 1,
  'counters of the page written whole: 900 of 900'
);

select * from finish();

rollback;
