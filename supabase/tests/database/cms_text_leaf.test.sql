-- A text of the Texts screen never lands on a non-text value of a primitive,
-- whatever the field registry says (010c-1, C-122): `npm run test:db`.
-- The registry is written by the client, so a forged entry must not open a
-- property of an entry selection (`mode`, C-107), a link, a button or an
-- image. One transaction, rolled back at the end.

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

select plan(12);

insert into auth.users (id, email)
values ('00000000-0000-4000-8000-000000002201', 'editor-text-leaf@example.test');

insert into public.cms_users (user_id, role, status)
values ('00000000-0000-4000-8000-000000002201', 'editor', 'active');

-- Languages as the seed has them: en (original), uk.
select is(
  (select string_agg(code, ',' order by sort_order) from public.cms_languages),
  'en,uk',
  'fixture: en is the original, uk a translation'
);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000002201", "role": "authenticated"}', true);
select set_config('cms_test.token', public.cms_page_lock_acquire('text-leaf-fixture')::text, true);

-- Real fields plus forged ones over properties that are strings but not texts.
select public.cms_fields_register('{"page": "text-leaf-fixture"}', '/', 'pgtap', $json$[
  { "address": "hero.title", "kind": "text" },
  { "address": "blog", "kind": "text" },
  { "address": "blog.mode", "kind": "text" },
  { "address": "picks.mode", "kind": "text" },
  { "address": "hero.cta.label.x", "kind": "text" },
  { "address": "hero.cta.target", "kind": "text" },
  { "address": "hero.image.src", "kind": "text" },
  { "address": "services.items.a.title", "kind": "text" }
]$json$::jsonb, 'infinity');

select public.cms_page_lock_release('text-leaf-fixture', current_setting('cms_test.token')::uuid);

reset role;
insert into public.cms_page_draft (page_id, locale, content)
select p.id, 'en', $json${
  "hero": {
    "title": "Hello",
    "cta": { "label": "Start", "href": "/start" },
    "image": { "mediaId": "00000000-0000-4000-8000-000000000001", "alt": "Studio" }
  },
  "services": { "items": [{ "id": "a", "title": "One", "href": "/one" }] },
  "blog": { "mode": "automatic", "limit": 3 },
  "picks": { "mode": "manual", "ids": ["00000000-0000-4000-8000-000000000002"] }
}$json$::jsonb
  from public.cms_pages p where p.key = 'text-leaf-fixture';
set local role authenticated;

select lives_ok(
  $$ select public.cms_test_set_texts('text-leaf-fixture', 'en', '{"hero.title": "Hi"}') $$,
  'a real text is written'
);

-- A collection item that happens to carry an href (copied from code) is not a link value.
select lives_ok(
  $$ select public.cms_test_set_texts('text-leaf-fixture', 'uk', '{"services.items.a.title": "Один"}') $$,
  'a text of an item with an href is written'
);

-- The selection of entries: its mode is a string, not a text.
select throws_ok(
  $$ select public.cms_test_set_texts('text-leaf-fixture', 'en', '{"blog.mode": "manual"}') $$,
  '23514', null,
  'the mode of an automatic selection is not a text (original)'
);

select throws_ok(
  $$ select public.cms_test_set_texts('text-leaf-fixture', 'uk', '{"blog.mode": "manual"}') $$,
  '23514', null,
  'the mode of an automatic selection is not a text (translation)'
);

select throws_ok(
  $$ select public.cms_test_set_texts('text-leaf-fixture', 'en', '{"picks.mode": "automatic"}') $$,
  '23514', null,
  'the mode of a manual selection is not a text'
);

-- Other string properties of primitive values.
select throws_ok(
  $$ select public.cms_test_set_texts('text-leaf-fixture', 'en', '{"hero.cta.target": "_self"}') $$,
  '23514', null,
  'a link target is not a text'
);

select throws_ok(
  $$ select public.cms_test_set_texts('text-leaf-fixture', 'en', '{"hero.image.src": "y"}') $$,
  '23514', null,
  'an image property other than alt is not a text'
);

select throws_ok(
  $$ select public.cms_test_set_texts('text-leaf-fixture', 'en', '{"hero.cta.label.x": "y"}') $$,
  '23514', null,
  'nothing below a label'
);

-- Nothing changed under the refused entries.
reset role;

select is(
  (select d.content #>> '{blog,mode}' from public.cms_page_draft d
     join public.cms_pages p on p.id = d.page_id
    where p.key = 'text-leaf-fixture' and d.locale = 'en'),
  'automatic',
  'the selection mode stays as it was'
);

select ok(
  (select not ((d.content #> '{hero,cta}') ? 'target') from public.cms_page_draft d
     join public.cms_pages p on p.id = d.page_id
    where p.key = 'text-leaf-fixture' and d.locale = 'en'),
  'no target is added to the link'
);

select ok(
  not exists (
    select 1 from public.cms_page_draft d
      join public.cms_pages p on p.id = d.page_id
     where p.key = 'text-leaf-fixture' and d.locale = 'uk' and d.content ? 'blog.mode'
  ),
  'no translation of the selection mode is stored'
);

select * from finish();

rollback;
