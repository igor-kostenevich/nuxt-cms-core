-- Publication of an item (020-1, 020-2): `npm run test:db`.
--
-- An item goes on the site whole, in every language, through one server path
-- (cms_item_publish), confirmed with its marker, gated by its translations,
-- recorded as one version. Self-contained: own users, languages, schema and
-- documents, one transaction, rolled back at the end. The documents of the
-- database the test runs on are left out of the language checks (in this
-- transaction only).
--
-- Concurrency (two sessions) is in cms_item_concurrency.test.sql.

begin;

create extension if not exists pgtap with schema extensions;

select plan(116);

-- Fixture, written as the migration owner -------------------------------------

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-000000020001', 'owner-020@example.test'),
  ('00000000-0000-4000-8000-000000020002', 'admin-020@example.test'),
  ('00000000-0000-4000-8000-000000020003', 'editor-020@example.test');

insert into public.cms_users (user_id, role, status)
values
  ('00000000-0000-4000-8000-000000020001', 'owner', 'active'),
  ('00000000-0000-4000-8000-000000020002', 'admin', 'active'),
  ('00000000-0000-4000-8000-000000020003', 'editor', 'active');

-- Only this test's documents count for a language (rolled back).
delete from public.cms_page_fields;
delete from public.cms_text_groups;
update public.cms_entries set archived_at = now() where archived_at is null;

-- A known language set: `xa` is the original, `xb` is live, `xc` is hidden.
delete from public.cms_site_settings_translations;
delete from public.cms_languages;

insert into public.cms_languages (code, name, native_name, is_default, active, sort_order)
values
  ('xa', 'Original', 'Original', true, true, 0),
  ('xb', 'Live', 'Live', false, true, 1),
  ('xc', 'Hidden', 'Hidden', false, false, 2);

insert into public.cms_schema (id, spec, hash, build_id, built_at)
values (
  1,
  '{
    "types": {
      "itype": {"route": true, "fields": {"title": {"type": "text"}, "summary": {"type": "text"}}},
      "inote": {"route": false, "fields": {"title": {"type": "text"}}}
    },
    "texts": ["ig.hello", "ig.bye"],
    "textDefaults": {"ig.hello": "Hello", "ig.bye": "Bye"}
  }',
  repeat('a', 64),
  'build-020',
  now()
)
on conflict (id) do update set spec = excluded.spec, hash = excluded.hash, build_id = excluded.build_id, built_at = excluded.built_at;

select set_config('cms_test.hash', repeat('a', 64), true);

-- A page whose translatable fields Edit Mode registered (C-123).
insert into public.cms_pages (id, key) values ('00000000-0000-4000-8000-0000000200a1', 'item-page');

insert into public.cms_page_fields (page_id, address, kind, default_text, position)
values
  ('00000000-0000-4000-8000-0000000200a1', 'hero.title', 'text', 'Welcome', 1),
  ('00000000-0000-4000-8000-0000000200a1', 'hero.lead', 'text', null, 2),
  ('00000000-0000-4000-8000-0000000200a1', 'cards.c1.title', 'text', null, 3),
  ('00000000-0000-4000-8000-0000000200a1', 'cards.c2.title', 'text', null, 4),
  ('00000000-0000-4000-8000-0000000200a1', 'cards.c3.title', 'text', null, 5);

-- On the site: the original, a complete `xb` but for the lead (an old gap), nothing in `xc`.
insert into public.cms_page_published (page_id, locale, content)
values
  ('00000000-0000-4000-8000-0000000200a1', 'xa',
   '{"hero": {"title": "Hi", "lead": "Lead"}, "cards": [{"id": "c1", "title": "One"}, {"id": "c2", "title": "Two"}]}'),
  ('00000000-0000-4000-8000-0000000200a1', 'xb',
   '{"hero.title": "Hi B", "cards.c1.title": "One B", "cards.c2.title": "Two B"}');

-- A group of site texts: only its defaults from code, never published.
insert into public.cms_text_groups (id, key) values ('00000000-0000-4000-8000-0000000200b1', 'ig');

-- Entries.
insert into public.cms_entries (id, type) values
  ('00000000-0000-4000-8000-0000000200c1', 'itype'),
  ('00000000-0000-4000-8000-0000000200c2', 'itype'),
  ('00000000-0000-4000-8000-0000000200c3', 'inote'),
  ('00000000-0000-4000-8000-0000000200c4', 'inote');

-- c1: live, translated.
insert into public.cms_page_published (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000200c1', 'xa', '{"title": "Post", "slug": "post", "summary": "Sum"}'),
  ('00000000-0000-4000-8000-0000000200c1', 'xb', '{"title": "Post B", "summary": "Sum B"}');
insert into public.cms_entry_slugs (entry_id, locale, type, slug) values ('00000000-0000-4000-8000-0000000200c1', 'xa', 'itype', 'post');

-- c2: new, only a draft of the original.
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000200c2', 'xa', '{"title": "New", "slug": "new", "summary": "New sum"}');

-- c3: a translation is published, the original is not.
insert into public.cms_page_published (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000200c3', 'xb', '{"title": "Only B"}');

-- c4: taken off the site; its published translation is incomplete.
insert into public.cms_page_published (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000200c4', 'xa', '{"title": "Note"}');
update public.cms_entries set archived_at = now() where id = '00000000-0000-4000-8000-0000000200c4';

create function pg_temp.as_user(user_id text)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', user_id, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end;
$$;

-- The marker the confirmation would carry (through the preview, as a client reads it).
create function pg_temp.marker(target jsonb)
returns text
language sql
as $$
  select p.preview ->> 'marker' from public.cms_item_preview(jsonb_build_array(target), current_setting('cms_test.hash')) p
$$;

create function pg_temp.preview(target jsonb)
returns jsonb
language sql
as $$
  select p.preview from public.cms_item_preview(jsonb_build_array(target), current_setting('cms_test.hash')) p
$$;

-- Publishes one item with a fresh marker; `status:reason`.
create function pg_temp.publish(target jsonb, version uuid, source text default 'editor', lock_token uuid default null)
returns text
language sql
as $$
  select r.status || ':' || coalesce(r.reason, '')
    from public.cms_item_publish(
      jsonb_build_array(jsonb_build_object('target', target, 'marker', pg_temp.marker(target), 'versionId', version, 'lockToken', lock_token)),
      current_setting('cms_test.hash'),
      source
    ) r
$$;

create function pg_temp.publish_details(target jsonb, version uuid)
returns jsonb
language sql
as $$
  select r.details
    from public.cms_item_publish(
      jsonb_build_array(jsonb_build_object('target', target, 'marker', pg_temp.marker(target), 'versionId', version)),
      current_setting('cms_test.hash')
    ) r
$$;

-- Read as the owner of the tables, whatever role the test is in.
create function pg_temp.draft_locales(document uuid)
returns text
language sql
security definer
as $$
  select coalesce(string_agg(d.locale::text, ',' order by d.locale::text), '') from public.cms_page_draft d where d.page_id = document
$$;

create function pg_temp.published(document uuid, target_locale text)
returns jsonb
language sql
security definer
as $$
  select pub.content from public.cms_page_published pub where pub.page_id = document and pub.locale = target_locale
$$;

create function pg_temp.write_draft(document uuid, target_locale text, content jsonb)
returns void
language sql
security definer
as $$
  insert into public.cms_page_draft (page_id, locale, content) values (document, target_locale, content)
    on conflict (page_id, locale) do update set content = excluded.content
$$;

create function pg_temp.versions(document uuid)
returns integer
language sql
security definer
as $$
  select count(distinct r.version_id)::integer from public.cms_page_revisions r where r.page_id = document and r.version_id is not null
$$;

grant execute on function pg_temp.draft_locales(uuid) to authenticated;
grant execute on function pg_temp.published(uuid, text) to authenticated;
grant execute on function pg_temp.write_draft(uuid, text, jsonb) to authenticated;
grant execute on function pg_temp.versions(uuid) to authenticated;

-- 1. One server path -----------------------------------------------------------

-- The per-language paths of 010 / 014 are gone since 020-8 (cms_legacy_removed.test.sql).
select ok(
  not has_function_privilege('authenticated', 'public.cms_item_marker(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.cms_item_write_locale(uuid, text, timestamptz)', 'execute')
    and not has_function_privilege('authenticated', 'public.cms_item_publish_one(text, uuid, text, jsonb, text, uuid, uuid, boolean, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.cms_item_hold(text, uuid, uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.cms_item_gaps(text, uuid, text, jsonb, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.cms_item_new_gaps(text, uuid, text, jsonb)', 'execute')
    and not has_function_privilege('authenticated', 'public.cms_texts_state(uuid, text, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.cms_entry_slugs_free(uuid)', 'execute'),
  'the steps of a publication are internal'
);
select ok(
  has_function_privilege('authenticated', 'public.cms_item_publish(jsonb, text, text)', 'execute')
    and has_function_privilege('authenticated', 'public.cms_item_preview(jsonb, text)', 'execute')
    and has_function_privilege('authenticated', 'public.cms_item_discard(jsonb, text, text, uuid, text)', 'execute')
    and has_function_privilege('authenticated', 'public.cms_item_restore(jsonb, uuid, text, boolean, text, uuid)', 'execute')
    and has_function_privilege('authenticated', 'public.cms_item_unarchive(jsonb, text, text)', 'execute')
    and not has_function_privilege('anon', 'public.cms_item_publish(jsonb, text, text)', 'execute')
    and not has_function_privilege('anon', 'public.cms_item_preview(jsonb, text)', 'execute'),
  'the item RPCs are for signed-in CMS users only'
);

-- 2. Permissions -----------------------------------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-000000020003');

select is(
  pg_temp.preview('{"page": "item-page"}') ->> 'kind', 'page',
  'an editor reads the preview'
);
select throws_ok(
  $$ select * from public.cms_item_publish(jsonb_build_array(jsonb_build_object('target', '{"page": "item-page"}'::jsonb, 'marker', 'x', 'versionId', gen_random_uuid())), repeat('a', 64)) $$,
  '42501', null, 'an editor does not publish'
);
select throws_ok(
  $$ select public.cms_item_discard('{"page": "item-page"}', 'x', repeat('a', 64)) $$,
  '42501', null, 'an editor does not discard'
);
select throws_ok(
  $$ select public.cms_item_restore('{"page": "item-page"}', gen_random_uuid(), 'x', true, repeat('a', 64)) $$,
  '42501', null, 'an editor does not restore'
);
select throws_ok(
  $$ select public.cms_item_unarchive('{"entry": "00000000-0000-4000-8000-0000000200c4", "type": "inote"}', null, repeat('a', 64)) $$,
  '42501', null, 'an editor does not put an entry back'
);
select lives_ok(
  $$ select public.cms_texts_set('{"page": "item-page"}', 'xb', '{"hero.lead": "Lead B"}', null, repeat('a', 64)) $$,
  'an editor still writes drafts'
);

reset role;
delete from public.cms_page_draft where page_id = '00000000-0000-4000-8000-0000000200a1';

select pg_temp.as_user('00000000-0000-4000-8000-000000020002');

-- 3. The marker and the arguments ------------------------------------------------

select is(
  (select p.preview ->> 'blocked' from public.cms_item_preview('[{"page": "item-page"}]', repeat('a', 64)) p),
  'no_draft',
  'a page without drafts has nothing to publish'
);
select is(
  pg_temp.publish('{"page": "item-page"}', gen_random_uuid()),
  'skipped:no_draft',
  'and Publish says so'
);
select throws_ok(
  $$ select * from public.cms_item_publish('[{"target": {"page": "item-page"}, "marker": "m"}]', repeat('a', 64)) $$,
  '22023', null, 'an item without a version id is refused'
);
select throws_ok(
  $$ select * from public.cms_item_publish(
       (select jsonb_agg(jsonb_build_object('target', '{"page": "item-page"}'::jsonb, 'marker', 'm', 'versionId', gen_random_uuid())) from generate_series(1, 21)),
       repeat('a', 64)) $$,
  '22023', null, 'at most 20 items at once'
);
select is(
  (select r.reason from public.cms_item_publish('[{"target": {"page": "no-such-page"}, "marker": "m", "versionId": "00000000-0000-4000-8000-0000000200ff"}]', repeat('a', 64)) r),
  'not_found',
  'an unknown item is skipped'
);

select pg_temp.write_draft('00000000-0000-4000-8000-0000000200a1', 'xa',
  '{"hero": {"title": "Hi!", "lead": "Lead"}, "cards": [{"id": "c1", "title": "One"}, {"id": "c2", "title": "Two"}]}');
select set_config('cms_test.marker', pg_temp.marker('{"page": "item-page"}'), true);
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200a1', 'xb', '{"hero.title": "Hi B!", "cards.c1.title": "One B", "cards.c2.title": "Two B"}');

select is(
  (select r.reason from public.cms_item_publish(
     jsonb_build_array(jsonb_build_object('target', '{"page": "item-page"}'::jsonb, 'marker', current_setting('cms_test.marker'), 'versionId', gen_random_uuid())),
     repeat('a', 64)) r),
  'changed',
  'a draft written after the confirmation (another language) refuses the publication'
);
select is(pg_temp.draft_locales('00000000-0000-4000-8000-0000000200a1'), 'xa,xb', 'and nothing was published');

-- 4. The gate on a live item (020-2 §8) --------------------------------------------

select is(
  pg_temp.preview('{"page": "item-page"}') -> 'missing',
  '[{"count": 1, "locale": "xb", "addresses": ["hero.lead"]}]'::jsonb,
  'the preview says what stays untranslated after the publication (an old gap of xb)'
);
select is(pg_temp.preview('{"page": "item-page"}') -> 'gaps', '[]'::jsonb, 'and that it adds no gap');

select set_config('cms_test.v1', gen_random_uuid()::text, true);
select is(
  pg_temp.publish('{"page": "item-page"}', current_setting('cms_test.v1')::uuid),
  'published:',
  'a typo fixed in the original and in xb goes, with the old gap of xb (not more of them)'
);
select is(pg_temp.draft_locales('00000000-0000-4000-8000-0000000200a1'), '', 'both drafts went on the site');
select is(pg_temp.published('00000000-0000-4000-8000-0000000200a1', 'xb') ->> 'hero.title', 'Hi B!', 'with the translation');
select is(
  (select count(*)::integer from public.cms_page_revisions r where r.version_id = current_setting('cms_test.v1')::uuid),
  2,
  'one version: a snapshot of every language on the site (xa, xb)'
);
select is(
  (select count(*)::integer from public.cms_activity a
    where a.action = 'publish' and a.entity_id = '00000000-0000-4000-8000-0000000200a1'
      and a.details ->> 'versionId' = current_setting('cms_test.v1')),
  1,
  'one Activity event for the item'
);
select is(
  (select a.details -> 'locales' from public.cms_activity a
    where a.action = 'publish' and a.details ->> 'versionId' = current_setting('cms_test.v1')),
  '["xa", "xb"]'::jsonb,
  'naming the languages that changed'
);

-- Idempotency.
select is(
  (select r.status from public.cms_item_publish(
     jsonb_build_array(jsonb_build_object('target', '{"page": "item-page"}'::jsonb,
       'marker', (select r.version_marker from public.cms_page_revisions r where r.version_id = current_setting('cms_test.v1')::uuid limit 1),
       'versionId', current_setting('cms_test.v1'))),
     repeat('a', 64)) r),
  'already_published',
  'the same version sent again is recognised'
);

reset role;
select set_config('cms_test.v1marker',
  (select r.version_marker from public.cms_page_revisions r where r.version_id = current_setting('cms_test.v1')::uuid limit 1), true);
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');

select is(
  (select r.reason from public.cms_item_publish(
     jsonb_build_array(jsonb_build_object('target', '{"page": "item-page"}'::jsonb, 'marker', 'another', 'versionId', current_setting('cms_test.v1'))),
     repeat('a', 64)) r),
  'version_conflict',
  'the same version with another confirmation is a conflict, not a success'
);
select is(
  (select r.reason from public.cms_item_publish(
     jsonb_build_array(jsonb_build_object('target', '{"texts": "ig"}'::jsonb, 'marker', current_setting('cms_test.v1marker'), 'versionId', current_setting('cms_test.v1'))),
     repeat('a', 64)) r),
  'invalid_version',
  'a version of another item is refused'
);
select is(pg_temp.versions('00000000-0000-4000-8000-0000000200a1'), 1, 'and none of them wrote a version');

-- Fill one gap, open another (same language): a new address, refused.
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200a1', 'xb',
  '{"hero.title": "Hi B!", "hero.lead": "Lead B", "cards.c1.title": "One B"}');
select is(
  pg_temp.publish('{"page": "item-page"}', gen_random_uuid()),
  'skipped:incomplete',
  'filling one gap while clearing another translation is refused'
);
select is(
  (select r.details -> 'gaps' from public.cms_item_publish(
     jsonb_build_array(jsonb_build_object('target', '{"page": "item-page"}'::jsonb, 'marker', pg_temp.marker('{"page": "item-page"}'), 'versionId', gen_random_uuid())),
     repeat('a', 64)) r),
  '[{"count": 1, "locale": "xb", "addresses": ["cards.c2.title"]}]'::jsonb,
  'naming the new gap'
);
select is(pg_temp.preview('{"page": "item-page"}') ->> 'blocked', 'incomplete', 'the preview says so first');

select pg_temp.write_draft('00000000-0000-4000-8000-0000000200a1', 'xb',
  '{"hero.title": "Hi B!", "hero.lead": "Lead B", "cards.c1.title": "One B", "cards.c2.title": "Two B"}');
select is(pg_temp.publish('{"page": "item-page"}', gen_random_uuid()), 'published:', 'filling the old gap alone goes');

-- Reordered items with stable ids: no new gap.
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200a1', 'xa',
  '{"hero": {"title": "Hi!", "lead": "Lead"}, "cards": [{"id": "c2", "title": "Two"}, {"id": "c1", "title": "One"}]}');
select is(pg_temp.publish('{"page": "item-page"}', gen_random_uuid()), 'published:', 'reordering items goes');

-- A new item only in the draft: its texts are new addresses.
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200a1', 'xa',
  '{"hero": {"title": "Hi!", "lead": "Lead"}, "cards": [{"id": "c2", "title": "Two"}, {"id": "c1", "title": "One"}, {"id": "c3", "title": "Three"}]}');
select is(pg_temp.publish('{"page": "item-page"}', gen_random_uuid()), 'skipped:incomplete', 'a new item without translations is refused');

-- Hidden languages never block: the same item with its translation in xb goes.
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200a1', 'xb',
  '{"hero.title": "Hi B!", "hero.lead": "Lead B", "cards.c1.title": "One B", "cards.c2.title": "Two B", "cards.c3.title": "Three B"}');
select is(pg_temp.publish('{"page": "item-page"}', gen_random_uuid()), 'published:', 'with xb translated it goes (xc is hidden)');

-- An item with untranslated texts is removed: the gaps go with it.
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200a1', 'xb',
  '{"hero.title": "Hi B!", "hero.lead": "Lead B", "cards.c1.title": "One B", "cards.c2.title": "Two B"}');
select is(pg_temp.publish('{"page": "item-page"}', gen_random_uuid()), 'skipped:incomplete', 'clearing a translation is refused');
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200a1', 'xa',
  '{"hero": {"title": "Hi!", "lead": "Lead"}, "cards": [{"id": "c2", "title": "Two"}, {"id": "c1", "title": "One"}]}');
select is(pg_temp.publish('{"page": "item-page"}', gen_random_uuid()), 'published:', 'removing the item and its translation together goes');

-- An empty original becomes a text: it now counts.
reset role;
insert into public.cms_page_fields (page_id, address, kind, default_text, position)
  values ('00000000-0000-4000-8000-0000000200a1', 'hero.note', 'text', null, 6);
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200a1', 'xa',
  '{"hero": {"title": "Hi!", "lead": "Lead", "note": "Note"}, "cards": [{"id": "c2", "title": "Two"}, {"id": "c1", "title": "One"}]}');
select is(pg_temp.publish('{"page": "item-page"}', gen_random_uuid()), 'skipped:incomplete', 'an empty original that gets a text is refused');

-- A field from code that a deployment added is missing on the site already: no new gap.
reset role;
delete from public.cms_page_draft where page_id = '00000000-0000-4000-8000-0000000200a1';
delete from public.cms_page_fields where page_id = '00000000-0000-4000-8000-0000000200a1' and address = 'hero.note';
insert into public.cms_page_fields (page_id, address, kind, default_text, position)
  values ('00000000-0000-4000-8000-0000000200a1', 'hero.badge', 'text', 'New from code', 7);
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200a1', 'xb',
  '{"hero.title": "Hi B!!", "hero.lead": "Lead B", "cards.c1.title": "One B", "cards.c2.title": "Two B"}');
select is(pg_temp.publish('{"page": "item-page"}', gen_random_uuid()), 'published:', 'a new field from code does not block a live item');

-- A group of site texts never published in the CMS (defaults only) is live:
-- a partial translation goes.
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200b1', 'xb', '{"ig.hello": "Hallo"}');
select is(pg_temp.publish('{"texts": "ig"}', gen_random_uuid()), 'published:', 'site texts with defaults only take a partial translation');

-- Items of a list from code (positional ids `default-N`, 008): the first edit
-- stores them with the same ids, so no address changes and no gap appears.
reset role;
insert into public.cms_pages (id, key) values ('00000000-0000-4000-8000-0000000200a2', 'item-dn');
insert into public.cms_page_fields (page_id, address, kind, default_text, position) values
  ('00000000-0000-4000-8000-0000000200a2', 'svc.default-0.title', 'text', 'One', 1),
  ('00000000-0000-4000-8000-0000000200a2', 'svc.default-1.title', 'text', 'Two', 2),
  ('00000000-0000-4000-8000-0000000200a2', 'svc.n7.title', 'text', null, 3);
insert into public.cms_page_published (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000200a2', 'xa', '{"title": "T"}'),
  ('00000000-0000-4000-8000-0000000200a2', 'xb', '{"svc.default-0.title": "Eins", "svc.default-1.title": "Zwei"}');
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');

select pg_temp.write_draft('00000000-0000-4000-8000-0000000200a2', 'xa',
  '{"title": "T", "svc": [{"id": "default-0", "title": "One!"}, {"id": "default-1", "title": "Two"}]}');
select is(
  pg_temp.preview('{"page": "item-dn"}') -> 'gaps',
  '[]'::jsonb,
  'the first edit of a list from code keeps its addresses (default-N): no new gap'
);
select is(pg_temp.publish('{"page": "item-dn"}', gen_random_uuid()), 'published:', 'and it is published');

select pg_temp.write_draft('00000000-0000-4000-8000-0000000200a2', 'xa',
  '{"title": "T", "svc": [{"id": "default-1", "title": "Two"}, {"id": "default-0", "title": "One!"}, {"id": "n7", "title": "Seven"}]}');
select is(
  pg_temp.preview('{"page": "item-dn"}') -> 'gaps',
  '[{"count": 1, "locale": "xb", "addresses": ["svc.n7.title"]}]'::jsonb,
  'reordered default items are no gap; a new item with a stable id is'
);
reset role;
-- Not part of the language checks below.
delete from public.cms_pages where id = '00000000-0000-4000-8000-0000000200a2';
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');

-- 5. Texts: only texts ---------------------------------------------------------------

select pg_temp.write_draft('00000000-0000-4000-8000-0000000200c1', 'xb', '{"title": "Post B2", "summary": "Sum B", "slug": "post-b"}');
select is(
  pg_temp.publish('{"entry": "00000000-0000-4000-8000-0000000200c1", "type": "itype"}', gen_random_uuid(), 'texts'),
  'skipped:other_changes',
  'Texts refuses an item with a change other than texts in any language'
);
select is(
  (select r.details from public.cms_item_publish(
     jsonb_build_array(jsonb_build_object('target', '{"entry": "00000000-0000-4000-8000-0000000200c1", "type": "itype"}'::jsonb,
       'marker', pg_temp.marker('{"entry": "00000000-0000-4000-8000-0000000200c1", "type": "itype"}'), 'versionId', gen_random_uuid())),
     repeat('a', 64), 'texts') r),
  '{"locales": ["xb"]}'::jsonb,
  'naming the language'
);
select is(
  pg_temp.publish('{"entry": "00000000-0000-4000-8000-0000000200c2", "type": "itype"}', gen_random_uuid(), 'texts'),
  'skipped:entry_off_site',
  'Texts does not publish an entry that is not on the site'
);

-- Open in an editor: Texts waits; Edit Mode proves its lock.
reset role;
insert into public.cms_page_locks (page_id, user_id) values ('00000000-0000-4000-8000-0000000200c1', '00000000-0000-4000-8000-000000020002');
select set_config('cms_test.lock', (select l.token::text from public.cms_page_locks l where l.page_id = '00000000-0000-4000-8000-0000000200c1'), true);
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');

select pg_temp.write_draft('00000000-0000-4000-8000-0000000200c1', 'xb', '{"title": "Post B2", "summary": "Sum B"}');
select is(
  pg_temp.publish('{"entry": "00000000-0000-4000-8000-0000000200c1", "type": "itype"}', gen_random_uuid(), 'texts'),
  'skipped:open_in_editor',
  'Texts does not publish an item open in an editor'
);
select is(
  pg_temp.publish('{"entry": "00000000-0000-4000-8000-0000000200c1", "type": "itype"}', gen_random_uuid(), 'editor', gen_random_uuid()),
  'skipped:lock_lost',
  'an editor session without the lock is refused'
);
select is(
  pg_temp.publish('{"entry": "00000000-0000-4000-8000-0000000200c1", "type": "itype"}', gen_random_uuid(), 'editor', current_setting('cms_test.lock')::uuid),
  'published:',
  'the session that holds the lock publishes'
);

reset role;
delete from public.cms_page_locks where page_id = '00000000-0000-4000-8000-0000000200c1';
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');

-- 6. Entries: first publication, visibility, back on the site ---------------------------

select is(
  pg_temp.publish('{"entry": "00000000-0000-4000-8000-0000000200c2", "type": "itype"}', gen_random_uuid()),
  'skipped:incomplete',
  'the first publication of an entry needs every active language'
);
select is(
  pg_temp.preview('{"entry": "00000000-0000-4000-8000-0000000200c2", "type": "itype"}') -> 'gaps',
  '[{"count": 2, "locale": "xb", "addresses": ["summary", "title"]}]'::jsonb,
  'the preview names what is missing'
);
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200c2', 'xb', '{"title": "New B", "summary": "New sum B"}');
select is(
  pg_temp.publish('{"entry": "00000000-0000-4000-8000-0000000200c2", "type": "itype"}', gen_random_uuid()),
  'published:',
  'translated, it goes (xc is hidden)'
);
select is(
  (select first_published_at is not null from public.cms_entries where id = '00000000-0000-4000-8000-0000000200c2'),
  true,
  'and is first published now'
);
select is(
  (select count(*)::integer from public.cms_entry_slugs where entry_id = '00000000-0000-4000-8000-0000000200c2' and locale = 'xa'),
  1,
  'with the address of its original'
);

-- A route needs the address of the original.
reset role;
insert into public.cms_entries (id, type) values ('00000000-0000-4000-8000-0000000200c5', 'itype');
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000200c5', 'xa', '{"title": "No slug"}'),
  ('00000000-0000-4000-8000-0000000200c5', 'xb', '{"title": "No slug B"}');
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');
select is(
  pg_temp.publish('{"entry": "00000000-0000-4000-8000-0000000200c5", "type": "itype"}', gen_random_uuid()),
  'skipped:slug_required',
  'an entry of a type with a route needs an address'
);
select is(pg_temp.draft_locales('00000000-0000-4000-8000-0000000200c5'), 'xa,xb', 'and nothing of it was published (one transaction)');

-- A translation alone never shows an entry.
reset role;
set local role anon;
select is(
  (select array_agg(e.id::text order by e.id) from public.cms_entries e where e.id::text like '00000000-0000-4000-8000-0000000200c%'),
  array['00000000-0000-4000-8000-0000000200c1', '00000000-0000-4000-8000-0000000200c2'],
  'anon sees the entries published in their original only'
);
reset role;
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');

-- Back on the site: by what is published, confirmed with a marker.
select throws_ok(
  $$ select public.cms_item_unarchive('{"entry": "00000000-0000-4000-8000-0000000200c4", "type": "inote"}', null, repeat('a', 64)) $$,
  'CMSCH', null, 'Unarchive needs the marker of the state it confirms'
);
select throws_ok(
  format($$ select public.cms_item_unarchive('{"entry": "00000000-0000-4000-8000-0000000200c4", "type": "inote"}', %L, repeat('a', 64)) $$, pg_temp.marker('{"entry": "00000000-0000-4000-8000-0000000200c4", "type": "inote"}')),
  'CMSIG', null, 'an entry is not put back with a language untranslated on the site'
);
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200c4', 'xb', '{"title": "Note B"}');
select throws_ok(
  format($$ select public.cms_item_unarchive('{"entry": "00000000-0000-4000-8000-0000000200c4", "type": "inote"}', %L, repeat('a', 64)) $$, pg_temp.marker('{"entry": "00000000-0000-4000-8000-0000000200c4", "type": "inote"}')),
  'CMSIG', null, 'a translation only in a draft does not count: drafts stay drafts'
);
select is(
  pg_temp.publish('{"entry": "00000000-0000-4000-8000-0000000200c4", "type": "inote"}', gen_random_uuid()),
  'published:',
  'Publish of the entry taken off the site publishes the translation and puts it back'
);
select is(
  (select archived_at is null from public.cms_entries where id = '00000000-0000-4000-8000-0000000200c4'),
  true,
  'it is back'
);
select is(
  (select a.details ->> 'unarchived' from public.cms_activity a
    where a.action = 'publish' and a.entity_id = '00000000-0000-4000-8000-0000000200c4'),
  'true',
  'the publication says it put the entry back'
);

-- Undo of Archive: it confirms the state Archive left.
select set_config('cms_test.undo', public.cms_entry_archive('inote', '00000000-0000-4000-8000-0000000200c4'), true);
select is(
  current_setting('cms_test.undo'),
  pg_temp.marker('{"entry": "00000000-0000-4000-8000-0000000200c4", "type": "inote"}'),
  'Archive returns the marker of the state it left'
);
select throws_ok(
  $$ select public.cms_entry_archive('inote', '00000000-0000-4000-8000-0000000200c4', 'stale') $$,
  'CMSCH', null, 'a marker given to Archive is checked'
);

-- Another admin acts meanwhile (a new draft): the old Undo is refused.
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200c4', 'xa', '{"title": "Note 2"}');
select throws_ok(
  format($$ select public.cms_item_unarchive('{"entry": "00000000-0000-4000-8000-0000000200c4", "type": "inote"}', %L, repeat('a', 64)) $$, current_setting('cms_test.undo')),
  'CMSCH', null, 'an old Undo after another change is refused'
);
select is(
  (select archived_at is not null from public.cms_entries where id = '00000000-0000-4000-8000-0000000200c4'),
  true,
  'and the entry stays off the site'
);
select is(
  public.cms_item_unarchive('{"entry": "00000000-0000-4000-8000-0000000200c4", "type": "inote"}', pg_temp.marker('{"entry": "00000000-0000-4000-8000-0000000200c4", "type": "inote"}'), repeat('a', 64)) ->> 'status',
  'unarchived',
  'confirmed with what is there now, it goes back as it was published'
);
select is(
  pg_temp.published('00000000-0000-4000-8000-0000000200c4', 'xa') ->> 'title',
  'Note',
  'its draft is not published'
);
select is(pg_temp.draft_locales('00000000-0000-4000-8000-0000000200c4'), 'xa', 'and stays a draft');
select is(
  public.cms_item_unarchive('{"entry": "00000000-0000-4000-8000-0000000200c4", "type": "inote"}', pg_temp.marker('{"entry": "00000000-0000-4000-8000-0000000200c4", "type": "inote"}'), repeat('a', 64)) ->> 'status',
  'unchanged',
  'putting back an entry on the site changes nothing'
);
reset role;
delete from public.cms_page_draft where page_id = '00000000-0000-4000-8000-0000000200c4';
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');

-- 7. Atomicity ------------------------------------------------------------------------

-- The address of xb is taken by c1's original: the second language fails,
-- the first does not stay published.
reset role;
insert into public.cms_page_published (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000200c5', 'xa', '{"title": "Taken", "slug": "taken"}');
insert into public.cms_entry_slugs (entry_id, locale, type, slug) values ('00000000-0000-4000-8000-0000000200c5', 'xa', 'itype', 'taken');
delete from public.cms_page_draft where page_id = '00000000-0000-4000-8000-0000000200c5';
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200c5', 'xa', '{"title": "Taken 2", "slug": "taken"}');
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200c5', 'xb', '{"title": "Taken B", "slug": "post"}');
select is(
  pg_temp.publish('{"entry": "00000000-0000-4000-8000-0000000200c5", "type": "itype"}', gen_random_uuid()),
  'skipped:slug_conflict',
  'an address taken in one language refuses the item'
);
select is(
  pg_temp.published('00000000-0000-4000-8000-0000000200c5', 'xa') ->> 'title',
  'Taken',
  'and the other language did not go on the site'
);
select is(pg_temp.draft_locales('00000000-0000-4000-8000-0000000200c5'), 'xa,xb', 'both drafts are kept');

-- A batch: one item refused, the other published.
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200b1', 'xb', '{"ig.hello": "Hallo!"}');
select is(
  (select string_agg(r.status || ':' || coalesce(r.reason, ''), ',' order by r.status)
     from public.cms_item_publish(
       jsonb_build_array(
         jsonb_build_object('target', '{"entry": "00000000-0000-4000-8000-0000000200c5", "type": "itype"}'::jsonb,
           'marker', pg_temp.marker('{"entry": "00000000-0000-4000-8000-0000000200c5", "type": "itype"}'), 'versionId', gen_random_uuid()),
         jsonb_build_object('target', '{"texts": "ig"}'::jsonb, 'marker', pg_temp.marker('{"texts": "ig"}'), 'versionId', gen_random_uuid())
       ),
       repeat('a', 64)) r),
  'published:,skipped:slug_conflict',
  'in a batch each item is atomic: one is refused, the other goes'
);

-- Addresses: the static pages next to the route, and every language --------------

reset role;
update public.cms_schema
  -- In another case than the address: compared in lower case on both sides.
  set spec = jsonb_set(spec, '{types,itype,reserved}', '["Archive"]')
  where id = 1;
insert into public.cms_entries (id, type) values
  ('00000000-0000-4000-8000-0000000200c7', 'itype'),
  ('00000000-0000-4000-8000-0000000200c8', 'itype');
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000200c7', 'xa', '{"title": "Archive", "slug": "archive", "summary": "S"}'),
  ('00000000-0000-4000-8000-0000000200c7', 'xb', '{"title": "Archive B", "summary": "S B"}'),
  ('00000000-0000-4000-8000-0000000200c8', 'xa', '{"title": "Own", "slug": "own", "summary": "S"}'),
  ('00000000-0000-4000-8000-0000000200c8', 'xb', '{"title": "Own B", "summary": "S B"}'),
  ('00000000-0000-4000-8000-0000000200c8', 'xc', '{"title": "Own C", "slug": "post"}');
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');

select is(
  pg_temp.publish('{"entry": "00000000-0000-4000-8000-0000000200c7", "type": "itype"}', gen_random_uuid()),
  'skipped:slug_conflict',
  'an entry does not take the address of a static page of its route (the server checks it)'
);
select is(
  pg_temp.draft_locales('00000000-0000-4000-8000-0000000200c7'),
  'xa,xb',
  'and nothing of it was published'
);
select is(
  pg_temp.publish('{"entry": "00000000-0000-4000-8000-0000000200c8", "type": "itype"}', gen_random_uuid()),
  'skipped:slug_conflict',
  'an own address of a hidden language may not be another entry''s (it would collide once the language is shown)'
);

-- A translation published without its original is not on the site, in the table either.
reset role;
set local role anon;
select is_empty(
  $$ select 1 from public.cms_page_published where page_id = '00000000-0000-4000-8000-0000000200c3' $$,
  'anon does not read the published translation of an entry whose original is not published'
);
reset role;
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');

-- 8. Discard ---------------------------------------------------------------------------

select is(
  public.cms_item_discard('{"entry": "00000000-0000-4000-8000-0000000200c5", "type": "itype"}',
    pg_temp.marker('{"entry": "00000000-0000-4000-8000-0000000200c5", "type": "itype"}'), repeat('a', 64)) -> 'locales',
  '["xa", "xb"]'::jsonb,
  'Discard drops the drafts of every language'
);
select is(pg_temp.draft_locales('00000000-0000-4000-8000-0000000200c5'), '', 'none is left');

reset role;
insert into public.cms_entries (id, type) values ('00000000-0000-4000-8000-0000000200c6', 'inote');
insert into public.cms_page_draft (page_id, locale, content) values ('00000000-0000-4000-8000-0000000200c6', 'xa', '{"title": "Fresh"}');
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');
select throws_ok(
  format($$ select public.cms_item_discard('{"entry": "00000000-0000-4000-8000-0000000200c6", "type": "inote"}', %L, repeat('a', 64)) $$,
    pg_temp.marker('{"entry": "00000000-0000-4000-8000-0000000200c6", "type": "inote"}')),
  'CMSID', null, 'an entry never published has no Discard (it is deleted instead)'
);
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200a1', 'xb', '{"hero.title": "Discard me"}');
select throws_ok(
  $$ select public.cms_item_discard('{"page": "item-page"}', 'stale', repeat('a', 64)) $$,
  'CMSCH', null, 'Discard checks the marker'
);
select throws_ok(
  $$ select public.cms_item_discard('{"page": "item-page"}', null, repeat('a', 64)) $$,
  'CMSCH', null, 'Discard needs a marker (null is not one)'
);
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200a1', 'xa',
  '{"hero": {"title": "Hi!", "lead": "Lead"}, "cards": [{"id": "c2", "title": "Two"}, {"id": "c1", "title": "One"}], "extra": 1}');
select throws_ok(
  format($$ select public.cms_item_discard('{"page": "item-page"}', %L, repeat('a', 64), null, 'texts') $$, pg_temp.marker('{"page": "item-page"}')),
  'CMSOC', null, 'Discard from Texts refuses a draft with changes other than texts'
);

-- 9. Restore --------------------------------------------------------------------------

select set_config('cms_test.restore_version', (
  select r.version_id::text from public.cms_page_revisions r
    where r.page_id = '00000000-0000-4000-8000-0000000200a1' and r.version_id = current_setting('cms_test.v1')::uuid limit 1
), true);
select set_config('cms_test.restore_revision', (
  select r.id::text from public.cms_page_revisions r
    where r.version_id = current_setting('cms_test.v1')::uuid and r.locale = 'xa'
), true);

select throws_ok(
  format($$ select public.cms_item_restore('{"page": "item-page"}', %L, %L, false, repeat('a', 64)) $$,
    current_setting('cms_test.restore_revision'), pg_temp.marker('{"page": "item-page"}')),
  'CMSCF', null, 'Restore does not replace drafts unless confirmed'
);
select is(
  public.cms_item_restore('{"page": "item-page"}', current_setting('cms_test.restore_revision')::uuid,
    pg_temp.marker('{"page": "item-page"}'), true, repeat('a', 64)) -> 'locales',
  '["xa", "xb"]'::jsonb,
  'Restore of a version writes the drafts of every language it holds'
);
select is(
  (select d.content ->> 'hero.title' from public.cms_page_draft d where d.page_id = '00000000-0000-4000-8000-0000000200a1' and d.locale = 'xb'),
  'Hi B!',
  'with the content of that version'
);
select is(pg_temp.published('00000000-0000-4000-8000-0000000200a1', 'xb') ->> 'hero.title', 'Hi B!!', 'and nothing goes on the site');

-- A language added after the version keeps its own state.
reset role;
insert into public.cms_languages (code, name, native_name, is_default, active, sort_order) values ('xd', 'Later', 'Later', false, false, 3);
insert into public.cms_page_draft (page_id, locale, content) values ('00000000-0000-4000-8000-0000000200a1', 'xd', '{"hero.title": "Later"}');
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');
select is(
  public.cms_item_restore('{"page": "item-page"}', current_setting('cms_test.restore_revision')::uuid,
    pg_temp.marker('{"page": "item-page"}'), true, repeat('a', 64)) -> 'locales',
  '["xa", "xb"]'::jsonb,
  'a language added since is not in the version'
);
select is(
  (select d.content ->> 'hero.title' from public.cms_page_draft d where d.page_id = '00000000-0000-4000-8000-0000000200a1' and d.locale = 'xd'),
  'Later',
  'and keeps its draft'
);

-- A revision from before 020: its language only.
reset role;
insert into public.cms_page_revisions (id, page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000200e1', '00000000-0000-4000-8000-0000000200a1', 'xb', '{"hero.title": "Legacy B"}');
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');
select is(
  public.cms_item_restore('{"page": "item-page"}', '00000000-0000-4000-8000-0000000200e1',
    pg_temp.marker('{"page": "item-page"}'), true, repeat('a', 64)),
  jsonb_build_object('status', 'restored', 'restoredAt', now(), 'locales', '["xb"]'::jsonb, 'legacy', true),
  'a legacy revision restores its own language'
);
select is(
  (select a.action || ':' || a.revision_id from public.cms_activity a
    where a.entity_id = '00000000-0000-4000-8000-0000000200a1' and a.action = 'restore' order by a.created_at desc limit 1),
  'restore:00000000-0000-4000-8000-0000000200e1',
  'Restore writes an event'
);
select throws_ok(
  format($$ select public.cms_item_restore('{"page": "item-page"}', %L, %L, true, repeat('a', 64)) $$,
    '00000000-0000-4000-8000-0000000200ee', pg_temp.marker('{"page": "item-page"}')),
  'P0002', null, 'a revision of nothing is not found'
);

-- 10. Languages -----------------------------------------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-000000020001');

select lives_ok($$ select public.cms_language_add('xe', 'New', 'New') $$, 'a language is added');
select is((select active from public.cms_languages where code = 'xe'), false, 'hidden: it goes live by its own action');
select throws_ok(
  $$ select public.cms_language_add('xf', 'Default', 'Default', true) $$,
  '23514', null, 'a second language is never added as the default (and active)'
);

-- xc is hidden and lacks translations of everything on the site.
select throws_ok(
  $$ select public.cms_language_set_active('xc', true) $$,
  'CMSIG', null, 'a language does not go live incomplete'
);
select is((select active from public.cms_languages where code = 'xc'), false, 'it stays hidden');

-- Translations in drafts do not count; published ones do.
reset role;
delete from public.cms_languages where code in ('xd', 'xe');
delete from public.cms_page_draft d where d.page_id::text like '00000000-0000-4000-8000-0000000200%';
update public.cms_entries set archived_at = now() where id in ('00000000-0000-4000-8000-0000000200c2', '00000000-0000-4000-8000-0000000200c5');
insert into public.cms_page_published (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000200a1', 'xc',
   '{"hero.title": "C", "hero.lead": "C", "hero.badge": "C", "cards.c1.title": "C", "cards.c2.title": "C"}'),
  ('00000000-0000-4000-8000-0000000200b1', 'xc', '{"ig.hello": "C"}'),
  ('00000000-0000-4000-8000-0000000200c1', 'xc', '{"title": "C", "summary": "C"}');
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000200c4', 'xc', '{"title": "C"}');
select pg_temp.as_user('00000000-0000-4000-8000-000000020001');

select throws_ok(
  $$ select public.cms_language_set_active('xc', true) $$,
  'CMSIG', null, 'one text missing on the site (a default of the group, an entry only in a draft) still blocks'
);

reset role;
update public.cms_page_published set content = '{"ig.hello": "C", "ig.bye": "C"}' where page_id = '00000000-0000-4000-8000-0000000200b1' and locale = 'xc';
insert into public.cms_page_published (page_id, locale, content) values ('00000000-0000-4000-8000-0000000200c4', 'xc', '{"title": "C"}');
select pg_temp.as_user('00000000-0000-4000-8000-000000020001');

select lives_ok($$ select public.cms_language_set_active('xc', true) $$, 'complete on the site, it goes live');
select is((select pg_temp.draft_locales('00000000-0000-4000-8000-0000000200c4')), 'xc', 'activation publishes no draft');
select lives_ok($$ select public.cms_language_set_active('xc', false) $$, 'hiding needs no check');

select pg_temp.as_user('00000000-0000-4000-8000-000000020002');
select throws_ok($$ select public.cms_language_set_active('xc', true) $$, '42501', null, 'an admin does not manage languages');

-- 11. The memo of the counters keeps the two bases apart -----------------------------

reset role;
select is(
  (select count(distinct basis)::integer from public.cms_texts_counts where locale = 'xc' and basis = 'published'),
  1,
  'the activation remembered published counters'
);
select is(
  (select c.total from public.cms_texts_counted('page', '00000000-0000-4000-8000-0000000200a1', null, null, null, 'xc', 'working') c),
  5,
  'the working counters of the same document and language are their own row'
);
select is(
  (select count(*)::integer from public.cms_texts_counts where document = '00000000-0000-4000-8000-0000000200a1' and locale = 'xc'),
  2,
  'one row per basis'
);

-- 12. Preview ---------------------------------------------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-000000020002');
select pg_temp.write_draft('00000000-0000-4000-8000-0000000200a1', 'xb', '{"hero.title": "Preview B"}');

select ok(
  (select count(*) = 1 from jsonb_array_elements(pg_temp.preview('{"page": "item-page"}') -> 'locales') l
     where l ->> 'locale' = 'xb' and l ->> 'draftBy' is null and l ->> 'draftUpdatedAt' is not null),
  'the preview lists the drafts of every language'
);
select is(
  (select jsonb_agg(p.preview ->> 'kind' order by p.preview ->> 'kind') from public.cms_item_preview(
     '[{"page": "item-page"}, {"texts": "ig"}, {"entry": "00000000-0000-4000-8000-0000000200c1", "type": "itype"}]', repeat('a', 64)) p),
  '["entry", "page", "texts"]'::jsonb,
  'a preview of several items'
);
select is(
  (select p.preview ->> 'blocked' from public.cms_item_preview('[{"texts": "ig"}]', 'stale') p),
  'schema',
  'site texts need the schema of this build'
);

-- What a Discard question shows: how much each draft changes, and whose it is.
reset role;
delete from public.cms_page_draft where page_id = '00000000-0000-4000-8000-0000000200a1';
insert into public.cms_page_draft (page_id, locale, content)
  select pub.page_id, 'xa', jsonb_set(pub.content, '{hero,title}', '"Someone else"')
    from public.cms_page_published pub
    where pub.page_id = '00000000-0000-4000-8000-0000000200a1' and pub.locale = 'xa';
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');
select lives_ok(
  $$ select public.cms_texts_set('{"page": "item-page"}', 'xb', '{"hero.lead": "Lead B2"}', null, null) $$,
  'the admin writes one text of xb'
);
select is(
  (select jsonb_agg(jsonb_build_object('locale', l ->> 'locale', 'changes', l -> 'changes', 'mine', l -> 'draftMine') order by l ->> 'locale')
     from jsonb_array_elements(pg_temp.preview('{"page": "item-page"}') -> 'locales') l
     where l ->> 'draftUpdatedAt' is not null),
  '[{"mine": false, "locale": "xa", "changes": 1}, {"mine": true, "locale": "xb", "changes": 1}]'::jsonb,
  'the preview counts the changes of each draft and says whose it is'
);

-- Who holds the lock is named only while a member of the CMS.
reset role;
insert into auth.users (id, email) values ('00000000-0000-4000-8000-000000020009', 'former-020@example.test');
insert into public.cms_page_locks (page_id, user_id) values ('00000000-0000-4000-8000-0000000200a1', '00000000-0000-4000-8000-000000020009');
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');
select is(
  pg_temp.preview('{"page": "item-page"}') ->> 'openBy',
  null,
  'a lock of someone who is not a member of the CMS does not show their email'
);
select is(pg_temp.preview('{"page": "item-page"}') ->> 'openInEditor', 'true', 'the item is still open in an editor');
reset role;
delete from public.cms_page_locks where page_id = '00000000-0000-4000-8000-0000000200a1';
select pg_temp.as_user('00000000-0000-4000-8000-000000020002');

reset role;
select is(
  pg_temp.marker('{"page": "item-page"}'),
  public.cms_item_marker('00000000-0000-4000-8000-0000000200a1'),
  'the preview carries the marker the server checks'
);
update public.cms_languages set name = 'Renamed' where code = 'xb';
select is(
  pg_temp.marker('{"page": "item-page"}'),
  public.cms_item_marker('00000000-0000-4000-8000-0000000200a1'),
  'a name of a language is not part of the marker'
);
select set_config('cms_test.before_lang', public.cms_item_marker('00000000-0000-4000-8000-0000000200a1'), true);
update public.cms_languages set active = true where code = 'xc';
select isnt(
  public.cms_item_marker('00000000-0000-4000-8000-0000000200a1'),
  current_setting('cms_test.before_lang'),
  'a language shown or hidden changes the marker'
);

select * from finish();
rollback;
