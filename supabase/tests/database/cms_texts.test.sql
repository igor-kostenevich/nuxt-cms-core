-- Field registry, site texts, translating outside Edit Mode (010b): `npm run test:db`.
-- Self-contained: own users and page, one transaction, rolled back at the end.

begin;

create extension if not exists pgtap with schema extensions;

-- The write of the Texts screen for a page, as the tests call it (the older
-- cms_page_set_texts is gone): cms_texts_set without `expected`, the time it saved.
create function public.cms_test_set_texts(page_key text, page_locale text, entries jsonb)
returns timestamptz
language sql
as $$
  select (public.cms_texts_set(jsonb_build_object('page', page_key), page_locale, entries, null, null) ->> 'updatedAt')::timestamptz
$$;

select plan(36);

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-000000002001', 'owner-010b@example.test'),
  ('00000000-0000-4000-8000-000000002002', 'admin-010b@example.test'),
  ('00000000-0000-4000-8000-000000002003', 'editor-010b@example.test');

insert into public.cms_users (user_id, role, status)
values
  ('00000000-0000-4000-8000-000000002001', 'owner', 'active'),
  ('00000000-0000-4000-8000-000000002002', 'admin', 'active'),
  ('00000000-0000-4000-8000-000000002003', 'editor', 'active');

-- A clean site: Ukrainian default, English active. Rolled back at the end.
delete from public.cms_text_groups;
delete from public.cms_site_settings_translations;
delete from public.cms_page_locks where page_id is not null;
delete from public.cms_languages;
insert into public.cms_languages (code, name, native_name, active, is_default, sort_order)
values ('uk', 'Ukrainian', 'Українська', true, true, 0), ('en', 'English', 'English', true, false, 1);

select ok(
  not has_function_privilege('authenticated', 'public.cms_page_promote_draft(uuid, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.cms_page_open_in_editor(uuid)', 'execute'),
  'clients cannot call the publishing helpers'
);

-- Field registry ------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000002003", "role": "authenticated"}', true);
select set_config('cms_test.token', public.cms_page_lock_acquire('texts-fixture')::text, true);

select lives_ok(
  $$
    select public.cms_fields_register('{"page": "texts-fixture"}', '/', 'pgtap', $json$[
      { "address": "hero.title", "kind": "text", "label": "Title", "defaultText": "Hello from code", "section": "Hero", "position": 0, "tag": "h1" },
      { "address": "hero.cta", "kind": "button", "defaultText": "Start" },
      { "address": "quote.text", "kind": "text", "defaultText": "A quote" }
    ]$json$::jsonb, 'infinity')
  $$,
  'an editor registers the fields of a page'
);

select results_eq(
  $$
    select f.address, f.default_text
      from public.cms_page_fields f join public.cms_pages p on p.id = f.page_id
      where p.key = 'texts-fixture' order by f.address
  $$,
  $$ values ('hero.cta', 'Start'), ('hero.title', 'Hello from code'), ('quote.text', 'A quote') $$,
  'the registry holds the fields with their texts from code'
);

select results_eq(
  $$
    select f.section, f.position, f.tag
      from public.cms_page_fields f join public.cms_pages p on p.id = f.page_id
      where p.key = 'texts-fixture' and f.address = 'hero.title'
  $$,
  $$ values ('Hero', 0, 'h1') $$,
  'the registry keeps where a field is: block, order, element'
);

select results_eq(
  $$ select edit_path from public.cms_pages where key = 'texts-fixture' $$,
  $$ values ('/') $$,
  'the page remembers where it was opened'
);

-- A second open: hero.cta and the quote are not on screen now (gone from the
-- code, or under a condition). The registry merges (010c-2): they stay,
-- unconfirmed.
select lives_ok(
  $$
    select public.cms_fields_register('{"page": "texts-fixture"}', '/', 'pgtap', $json$[
      { "address": "hero.title", "kind": "text", "defaultText": "Hello again" }
    ]$json$::jsonb, 'infinity')
  $$,
  'registering again'
);

select results_eq(
  $$
    select f.address, f.default_text
      from public.cms_page_fields f join public.cms_pages p on p.id = f.page_id
      where p.key = 'texts-fixture' order by f.address
  $$,
  $$ values ('hero.cta', 'Start'), ('hero.title', 'Hello again'), ('quote.text', 'A quote') $$,
  'fields not seen now stay in the registry: it is merged, never pruned by a write'
);

select throws_ok(
  $$ select public.cms_fields_register('{"page": "texts-fixture"}', '/', 'pgtap', '[{ "address": "bad key", "kind": "text" }]', 'infinity') $$,
  '23514', null, 'a field address must be a field key'
);

reset role;
set local role anon;

select throws_ok(
  $$ select * from public.cms_page_fields $$,
  '42501', null, 'the registry is not public'
);

reset role;

-- Texts outside Edit Mode: one write for the original and translations (010d) ----

set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000002003", "role": "authenticated"}', true);

select public.cms_fields_register('{"page": "texts-fixture"}', '/', 'pgtap', $json$[
  { "address": "hero.title", "kind": "text", "defaultText": "Hello from code" },
  { "address": "hero.cta", "kind": "button", "defaultText": "Start" },
  { "address": "about.body", "kind": "richText" },
  { "address": "services.design.title", "kind": "text", "defaultText": "Design" },
  { "address": "services.build.title", "kind": "text", "defaultText": "Build" },
  { "address": "services.gone.title", "kind": "text", "defaultText": "Gone" }
]$json$::jsonb, 'infinity');

select throws_ok(
  $$ select public.cms_test_set_texts('texts-fixture', 'en', '{"hero.title": "Hello"}') $$,
  'CMSLK', null, 'a page open in Edit Mode is not written from the Texts screen'
);

select public.cms_page_lock_release('texts-fixture', current_setting('cms_test.token')::uuid);

select isnt(
  public.cms_test_set_texts('texts-fixture', 'en', '{"hero.title": "Hello", "hero.cta.label": "Start"}'),
  null,
  'an editor translates into the draft of the language'
);

select lives_ok(
  $$ select public.cms_test_set_texts('texts-fixture', 'en', '{"hero.cta.label": null}') $$,
  'a null value removes a translation'
);

select results_eq(
  $$
    select d.content
      from public.cms_page_draft d join public.cms_pages p on p.id = d.page_id
      where p.key = 'texts-fixture' and d.locale = 'en'
  $$,
  $$ values ('{"hero.title": "Hello"}'::jsonb) $$,
  'the translation draft holds the merged leaves'
);

select throws_ok(
  $$ select public.cms_test_set_texts('texts-fixture', 'en', '{"hero.cta.href": "/x"}') $$,
  '23514', null, 'an href is not a text: refused'
);

select throws_ok(
  $$ select public.cms_test_set_texts('texts-fixture', 'uk', '{"about.body": "plain"}') $$,
  '23514', null, 'rich text is not written from the Texts screen'
);

select throws_ok(
  $$ select public.cms_test_set_texts('texts-fixture', 'uk', '{"nope.title": "x"}') $$,
  '23514', null, 'an address the registry does not hold is refused'
);

select throws_ok(
  $$ select public.cms_test_set_texts('texts-fixture', 'uk', '{"hero.title": {"type": "doc"}}') $$,
  '23514', null, 'a text is a string'
);

-- The original: written into the tree of its draft.

select lives_ok(
  $$ select public.cms_test_set_texts('texts-fixture', 'uk', '{"hero.title": "Новий заголовок", "services.design.title": "Дизайн"}') $$,
  'an editor changes texts of the original'
);

select results_eq(
  $$
    select d.content
      from public.cms_page_draft d join public.cms_pages p on p.id = d.page_id
      where p.key = 'texts-fixture' and d.locale = 'uk'
  $$,
  $$ values ('{"hero": {"title": "Новий заголовок"}, "services": {"design": {"title": "Дизайн"}}}'::jsonb) $$,
  'the original is a tree; an item from code gets an override by its id'
);

select lives_ok(
  $$ select public.cms_test_set_texts('texts-fixture', 'uk', '{"hero.title": null}') $$,
  'null returns a text of the original to its text from code'
);

select results_eq(
  $$
    select d.content
      from public.cms_page_draft d join public.cms_pages p on p.id = d.page_id
      where p.key = 'texts-fixture' and d.locale = 'uk'
  $$,
  $$ values ('{"services": {"design": {"title": "Дизайн"}}}'::jsonb) $$,
  'the leaf and the objects it leaves empty are gone'
);

-- A list the original stored (as Edit Mode does on its first change).
reset role;
update public.cms_page_draft d
  set content = '{"services": [{"id": "design", "title": "Дизайн", "href": "/d"}, {"id": "build", "title": "Build", "href": "/b"}]}'
  from public.cms_pages p
  where p.id = d.page_id and p.key = 'texts-fixture' and d.locale = 'uk';
set local role authenticated;

select lives_ok(
  $$ select public.cms_test_set_texts('texts-fixture', 'uk', '{"services.build.title": "Розробка"}') $$,
  'a text of a stored item is written'
);

select results_eq(
  $$
    select d.content
      from public.cms_page_draft d join public.cms_pages p on p.id = d.page_id
      where p.key = 'texts-fixture' and d.locale = 'uk'
  $$,
  $$ values ('{"services": [{"id": "design", "title": "Дизайн", "href": "/d"}, {"id": "build", "title": "Розробка", "href": "/b"}]}'::jsonb) $$,
  'the item with that id changes; the list stays a list, nothing is added beside it'
);

select throws_ok(
  $$ select public.cms_test_set_texts('texts-fixture', 'uk', '{"services.build.title": null}') $$,
  '23514', null, 'a stored item has no text from code to return to'
);

select throws_ok(
  $$ select public.cms_test_set_texts('texts-fixture', 'uk', '{"services.gone.title": "x"}') $$,
  '23514', null, 'an item that is no longer in the list is refused (stale address)'
);

reset role;
set local role anon;

select throws_ok(
  $$ select public.cms_test_set_texts('texts-fixture', 'en', '{"hero.title": "x"}') $$,
  '42501', null, 'anon cannot write texts'
);

reset role;
set local role authenticated;

-- Publishing chosen pages ---------------------------------------------------------

-- 010c-1: cms_language_publish is replaced by cms_texts_publish. The schema
-- row a write relies on, and the old result shape for the checks below.
reset role;
insert into public.cms_schema (id, spec, hash, build_id, built_at)
  values (1, '{"types": {}, "texts": []}', repeat('a', 64), 'pgtap', now())
  on conflict (id) do update set spec = excluded.spec, hash = excluded.hash;

create function pg_temp.publish(page_locale text, pages jsonb)
returns table (published integer, skipped integer, skipped_keys text[])
language sql
as $f$
  select count(*) filter (where r.status = 'published')::integer,
         count(*) filter (where r.status = 'skipped')::integer,
         coalesce(array_agg(r.target ->> 'page') filter (where r.status = 'skipped'), '{}')
    from public.cms_texts_publish(
      page_locale,
      (select coalesce(jsonb_agg(jsonb_build_object('target', jsonb_build_object('page', p ->> 'key'), 'draftUpdatedAt', p -> 'draftUpdatedAt')), '[]')
         from jsonb_array_elements(pages) p),
      (select s.hash from public.cms_schema s)
    ) r
$f$;

grant execute on function pg_temp.publish(text, jsonb) to authenticated;
set local role authenticated;

select ok(
  not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and (p.proname = 'cms_page_translate'
          or (p.proname = 'cms_language_publish' and p.pronargs = 1))
  ),
  'the old write and the publish of a whole language are gone'
);

-- A second page with a translation draft.
reset role;
insert into public.cms_pages (key) values ('texts-fixture-2');
insert into public.cms_page_draft (page_id, locale, content)
  select id, 'en', '{"hero.title": "Second"}' from public.cms_pages where key = 'texts-fixture-2';
set local role authenticated;

-- Version markers as the API returns them (JSON text, with microseconds).
create function pg_temp.marker(page_key text, page_locale text)
returns text
language sql
as $$
  select to_json(d.updated_at) #>> '{}'
    from public.cms_page_draft d join public.cms_pages p on p.id = d.page_id
    where p.key = page_key and d.locale = page_locale
$$;

select throws_ok(
  format($$ select * from pg_temp.publish('en', '[{"key": "texts-fixture", "draftUpdatedAt": %s}]') $$,
    to_json(pg_temp.marker('texts-fixture', 'en'))),
  '42501', null, 'an editor cannot publish'
);

select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000002002", "role": "authenticated"}', true);

select results_eq(
  format($$ select published, skipped, skipped_keys from pg_temp.publish('en', '[{"key": "texts-fixture", "draftUpdatedAt": "2020-01-01T00:00:00+00:00"}]') $$),
  $$ values (0, 1, array['texts-fixture']) $$,
  'a draft that changed since the screen read it is skipped'
);

select results_eq(
  format($$ select published, skipped from pg_temp.publish('en', '[{"key": "texts-fixture", "draftUpdatedAt": %s}]') $$,
    to_json(pg_temp.marker('texts-fixture', 'en'))),
  $$ values (1, 0) $$,
  'the chosen page is published with the marker as the API returns it (microseconds kept)'
);

select results_eq(
  $$
    select p.key, d.locale::text
      from public.cms_page_draft d join public.cms_pages p on p.id = d.page_id
      where p.key like 'texts-fixture%' and d.locale = 'en'
  $$,
  $$ values ('texts-fixture-2', 'en') $$,
  'a page that was not chosen keeps its draft'
);

select results_eq(
  $$
    select pub.content, r.content = pub.content
      from public.cms_page_published pub
      join public.cms_pages p on p.id = pub.page_id
      join public.cms_page_revisions r on r.page_id = pub.page_id and r.locale = pub.locale
      where p.key = 'texts-fixture' and pub.locale = 'en'
  $$,
  $$ values ('{"hero.title": "Hello"}'::jsonb, true) $$,
  'published with a revision of the published translation'
);

select set_config('cms_test.token2', public.cms_page_lock_acquire('texts-fixture-2')::text, true);

select results_eq(
  format($$ select published, skipped from pg_temp.publish('en', '[{"key": "texts-fixture-2", "draftUpdatedAt": %s}]') $$,
    to_json(pg_temp.marker('texts-fixture-2', 'en'))),
  $$ values (0, 1) $$,
  'a page open in Edit Mode is skipped'
);

select public.cms_page_lock_release('texts-fixture-2', current_setting('cms_test.token2')::uuid);

-- The original changed structure too (the list stored as Edit Mode does):
-- since 010c (C-119) the Texts screen does not publish it; Edit Mode does.
select results_eq(
  format($$ select r.status, r.reason from public.cms_texts_publish('uk', %L, (select s.hash from public.cms_schema s)) r $$,
    jsonb_build_array(jsonb_build_object('target', jsonb_build_object('page', 'texts-fixture'), 'draftUpdatedAt', pg_temp.marker('texts-fixture', 'uk')))),
  $$ values ('skipped', 'other_changes') $$,
  'a draft of the original with other changes is not published from the Texts screen'
);

select set_config('cms_test.token3', public.cms_page_lock_acquire('texts-fixture')::text, true);

select lives_ok(
  $$ select public.cms_page_publish('texts-fixture', 'uk', current_setting('cms_test.token3')::uuid) $$,
  'Edit Mode publishes the original'
);

select public.cms_page_lock_release('texts-fixture', current_setting('cms_test.token3')::uuid);

reset role;
set local role anon;

select results_eq(
  $$
    select base -> 'services' -> 1 ->> 'title', translation ->> 'hero.title', translation ? 'services.build.title'
      from public.cms_page_get_localized('texts-fixture', 'en', 'xx')
  $$,
  $$ values ('Розробка', 'Hello', false) $$,
  'the public read of the translation gets the new original where it has no text of its own'
);

reset role;
set local role authenticated;

-- Site texts: supabase/tests/database/cms_text_groups.test.sql (010c-1).

select * from finish();

rollback;
