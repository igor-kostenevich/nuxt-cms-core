-- One write, publish and discard of texts for pages, groups and entries
-- (010c-1, C-119, C-122): `npm run test:db`. The whitelist of entries comes
-- from the schema (a type with fields) or from the stored original (a type
-- with a route); Publish and Discard from the Texts screen (cms_item_*, the
-- item as a whole since 020-1) take items that changed texts only, and
-- entries only while they are on the site.
-- One transaction, rolled back at the end.

begin;

create extension if not exists pgtap with schema extensions;

select plan(48);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000002501', 'editor-texts-write@example.test'),
  ('00000000-0000-4000-8000-000000002502', 'admin-texts-write@example.test');
insert into public.cms_users (user_id, role, status) values
  ('00000000-0000-4000-8000-000000002501', 'editor', 'active'),
  ('00000000-0000-4000-8000-000000002502', 'admin', 'active');

delete from public.cms_schema;
delete from public.cms_page_locks where page_id is not null;

set local role service_role;
select public.cms_schema_sync($json${
  "types": {
    "vacancy": { "route": false, "fields": {
      "title": { "type": "text", "maxLength": 120, "required": true },
      "summary": { "type": "textarea", "maxLength": 20 },
      "intro": { "type": "text", "required": true },
      "description": { "type": "richText", "maxLength": 50 },
      "employment": { "type": "select" },
      "logo": { "type": "image" },
      "apply": { "type": "link" }
    } },
    "post": { "route": true, "fields": null }
  },
  "texts": []
}$json$, repeat('a', 64), 'pgtap', now());
reset role;

-- Fixtures: a vacancy on the site, a vacancy never published, a vacancy taken
-- off the site, two posts with addresses (en is the original, uk a translation).
insert into public.cms_entries (id, type) values
  ('00000000-0000-4000-8000-0000000025a1', 'vacancy'),
  ('00000000-0000-4000-8000-0000000025a2', 'vacancy'),
  ('00000000-0000-4000-8000-0000000025a3', 'vacancy'),
  ('00000000-0000-4000-8000-0000000025b1', 'post'),
  ('00000000-0000-4000-8000-0000000025b2', 'post');

update public.cms_entries set archived_at = now() where id = '00000000-0000-4000-8000-0000000025a3';

insert into public.cms_page_published (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000025a1', 'en', $json${
     "title": "Designer", "summary": "Short", "intro": "Join us", "employment": "full",
     "logo": { "mediaId": "00000000-0000-4000-8000-000000000001" },
     "apply": { "label": "Apply", "href": "/apply" },
     "description": { "type": "doc", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "About" }] }] }
   }$json$),
  ('00000000-0000-4000-8000-0000000025a3', 'en', '{"title": "Old", "intro": "x"}'),
  ('00000000-0000-4000-8000-0000000025b1', 'en', $json${
     "title": "Post A", "slug": "a",
     "hero": { "lead": "Lead", "cta": { "label": "Read", "href": "/read" } },
     "body": { "type": "doc", "content": [] },
     "picks": { "mode": "automatic", "limit": 3 }
   }$json$),
  ('00000000-0000-4000-8000-0000000025b1', 'uk', '{"title": "Пост А", "slug": "b-slug"}'),
  ('00000000-0000-4000-8000-0000000025b2', 'en', '{"title": "Post B", "slug": "b-slug"}');

insert into public.cms_entry_slugs (entry_id, locale, type, slug) values
  ('00000000-0000-4000-8000-0000000025b1', 'en', 'post', 'a'),
  ('00000000-0000-4000-8000-0000000025b1', 'uk', 'post', 'b-slug'),
  ('00000000-0000-4000-8000-0000000025b2', 'en', 'post', 'b-slug');

insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-0000000025a2', 'en', '{"title": "Draft only", "intro": "Hi"}');

create function pg_temp.as_user(id text)
returns void
language sql
as $$ select set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated')::text, true) $$;

create function pg_temp.vacancy(id text)
returns jsonb
language sql
as $$ select jsonb_build_object('entry', id, 'type', 'vacancy') $$;

create function pg_temp.post(id text)
returns jsonb
language sql
as $$ select jsonb_build_object('entry', id, 'type', 'post') $$;

create function pg_temp.set(target jsonb, locale text, entries jsonb)
returns jsonb
language sql
as $$ select public.cms_texts_set(target, locale, entries, null, repeat('a', 64)) $$;

create function pg_temp.marker(target jsonb)
returns text
language sql
as $$ select p.preview ->> 'marker' from public.cms_item_preview(jsonb_build_array(target), repeat('a', 64)) p $$;

-- From the Texts screen: the reason of a refusal, or the status.
create function pg_temp.publish(target jsonb)
returns text
language sql
as $$
  select coalesce(r.reason, r.status)
    from public.cms_item_publish(
      jsonb_build_array(jsonb_build_object('target', target, 'marker', pg_temp.marker(target), 'versionId', gen_random_uuid())),
      repeat('a', 64), 'texts') r
$$;

create function pg_temp.discard(target jsonb)
returns text
language plpgsql
as $$
begin
  return public.cms_item_discard(target, pg_temp.marker(target), repeat('a', 64), null, 'texts') ->> 'status';
exception when others then
  return case sqlstate
    when 'CMSOC' then 'other_changes'
    when 'CMSID' then 'entry_initial_draft'
    when 'CMSOF' then 'entry_off_site'
    when 'CMSND' then 'no_draft'
    else sqlstate end;
end;
$$;

create function pg_temp.draft(id text, locale text)
returns jsonb
language sql
as $$ select d.content from public.cms_page_draft d where d.page_id = id::uuid and d.locale = draft.locale $$;

grant execute on all functions in schema pg_temp to authenticated;
grant select on public.cms_page_draft to authenticated;

set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002501');

-- A type with fields: the schema decides ----------------------------------------------

select lives_ok(
  $$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'en', '{"title": "Senior designer", "summary": "Shorter", "apply.label": "Apply now"}') $$,
  'texts of the original are written: a text, a textarea, the label of a link'
);

select is(
  pg_temp.draft('00000000-0000-4000-8000-0000000025a1', 'en') #>> '{apply,href}',
  '/apply',
  'the href of the link stays as it was'
);

select throws_ok($$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'en', '{"employment": "part"}') $$, '23514', null, 'a select is not a text');
select throws_ok($$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'en', '{"slug": "x"}') $$, '23514', null, 'the slug is not a text');
select throws_ok($$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'en', '{"apply.href": "/x"}') $$, '23514', null, 'the href of a link is not a text');
select throws_ok($$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'en', '{"logo.alt": "x"}') $$, '23514', null, 'an image field gets no text from here');
select throws_ok($$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'en', '{"undeclared": "x"}') $$, '23514', null, 'a field the schema does not declare');
select throws_ok($$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'en', '{"summary": "This one is far too long"}') $$, '23514', null, 'maxLength of the field');
select throws_ok($$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'en', '{"intro": ""}') $$, '23514', null, 'a required field of the original stays filled');
select throws_ok($$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'en', '{"title": null}') $$, '23514', null, 'the title is required');

select lives_ok(
  $$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'en',
       '{"description": {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "New", "marks": [{"type": "link", "attrs": {"href": "https://example.com"}}]}]}]}}') $$,
  'a rich text field takes a valid document'
);

select throws_ok(
  $$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'en',
       '{"description": {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "x", "marks": [{"type": "link", "attrs": {"href": "javascript:alert(1)"}}]}]}]}}') $$,
  '23514', null, 'a rich text with an unsafe link is refused'
);

select throws_ok(
  $$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'en',
       format('{"description": {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "%s"}]}]}}', repeat('x', 51))::jsonb) $$,
  '23514', null, 'maxLength of a rich text field counts its text'
);

select throws_ok($$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'en', '{"summary": {"type": "doc"}}') $$, '23514', null, 'a textarea takes a string');

-- A translation: texts only, empty is no translation.
select lives_ok(
  $$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'uk', '{"title": "Дизайнер", "intro": "Приєднуйтесь", "apply.label": "Відгукнутися"}') $$,
  'a translation of the texts'
);

select lives_ok(
  $$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'uk', '{"intro": null}') $$,
  'a translation of a required field may be removed: the original shows'
);

select is(
  pg_temp.draft('00000000-0000-4000-8000-0000000025a1', 'uk'),
  '{"title": "Дизайнер", "apply.label": "Відгукнутися"}'::jsonb,
  'the translation is flat'
);

-- A type with a route: the stored original decides -------------------------------------

select lives_ok(
  $$ select pg_temp.set(pg_temp.post('00000000-0000-4000-8000-0000000025b1'), 'en', '{"title": "Post A!", "hero.lead": "New lead", "hero.cta.label": "Go"}') $$,
  'texts the original stores are written'
);

select throws_ok($$ select pg_temp.set(pg_temp.post('00000000-0000-4000-8000-0000000025b1'), 'en', '{"slug": "c"}') $$, '23514', null, 'never the slug');
select throws_ok($$ select pg_temp.set(pg_temp.post('00000000-0000-4000-8000-0000000025b1'), 'en', '{"picks.mode": "manual"}') $$, '23514', null, 'not the mode of an entry selection');
select throws_ok($$ select pg_temp.set(pg_temp.post('00000000-0000-4000-8000-0000000025b1'), 'en', '{"hero.cta.href": "/x"}') $$, '23514', null, 'not an href');
select throws_ok($$ select pg_temp.set(pg_temp.post('00000000-0000-4000-8000-0000000025b1'), 'en', '{"hero.new": "x"}') $$, '23514', null, 'not an address the original does not store');
select throws_ok($$ select pg_temp.set(pg_temp.post('00000000-0000-4000-8000-0000000025b1'), 'en', '{"body": "plain"}') $$, '23514', null, 'a rich text stays a document');

-- Editors and locks ------------------------------------------------------------------------

select results_eq(
  $$ select public.cms_texts_set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'en', '{"summary": "Mine"}', '{"summary": "Short"}', repeat('a', 64)) -> 'conflicts' $$,
  $$ values ('["summary"]'::jsonb) $$,
  'expected values: a text changed since it was read is a conflict, nothing is written'
);

select is(pg_temp.draft('00000000-0000-4000-8000-0000000025a1', 'en') ->> 'summary', 'Shorter', 'the newer value stays');

select lives_ok(
  $$ select public.cms_texts_set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'en', '{"summary": "Mine"}', '{"summary": "Shorter"}', repeat('a', 64)) $$,
  'with the value it read, the write goes through'
);

select set_config('cms_test.token', public.cms_entry_lock_acquire('vacancy', '00000000-0000-4000-8000-0000000025a2')::text, true);

select throws_ok(
  $$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a2'), 'en', '{"intro": "x"}') $$,
  'CMSLK', null, 'an entry open in its editor is not written from the Texts screen'
);

select public.cms_entry_lock_release('vacancy', '00000000-0000-4000-8000-0000000025a2', current_setting('cms_test.token')::uuid);

select throws_ok(
  $$ select public.cms_texts_set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'en', '{"summary": "x"}', null, null) $$,
  'CMSSC', null, 'an entry is written with the schema hash only'
);

select throws_ok(
  $$ select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a9'), 'en', '{"title": "x"}') $$,
  'P0002', null, 'an unknown entry'
);

-- Publish -------------------------------------------------------------------------------

select throws_ok(
  $$ select pg_temp.publish(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1')) $$,
  '42501', null, 'an editor cannot publish'
);

select pg_temp.as_user('00000000-0000-4000-8000-000000002502');

select is(pg_temp.publish(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1')), 'published',
  'an entry on the site: its texts go together, the original and the first translation');

reset role;

select is(
  (select pub.content ->> 'title' from public.cms_page_published pub where pub.page_id = '00000000-0000-4000-8000-0000000025a1' and pub.locale = 'uk'),
  'Дизайнер',
  'the translation is on the site'
);

set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002502');

select is(
  (select pub.content ->> 'title' from public.cms_page_published pub where pub.page_id = '00000000-0000-4000-8000-0000000025a1' and pub.locale = 'en'),
  'Senior designer',
  'and the texts of the original are on the site'
);
select is(pg_temp.publish(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a2')), 'entry_off_site', 'the first publication of an entry stays in its editor');

-- An entry taken off the site: its texts are edited, not published from here.
select pg_temp.as_user('00000000-0000-4000-8000-000000002501');
select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a3'), 'en', '{"title": "Older"}');
select pg_temp.as_user('00000000-0000-4000-8000-000000002502');

select is(pg_temp.publish(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a3')), 'entry_off_site', 'returning an entry to the site stays in its editor');

reset role;

select ok(
  (select archived_at is not null from public.cms_entries where id = '00000000-0000-4000-8000-0000000025a3'),
  'the entry is still off the site'
);

-- Other changes are not published from here.
update public.cms_page_draft
  set content = content || '{"employment": "part"}'
  where page_id = '00000000-0000-4000-8000-0000000025a1' and locale = 'en';
insert into public.cms_page_draft (page_id, locale, content)
  values ('00000000-0000-4000-8000-0000000025a1', 'en', (select content || '{"title": "Lead designer", "employment": "part"}' from public.cms_page_published where page_id = '00000000-0000-4000-8000-0000000025a1' and locale = 'en'))
  on conflict (page_id, locale) do update set content = excluded.content;
insert into public.cms_page_draft (page_id, locale, content)
  values ('00000000-0000-4000-8000-0000000025b1', 'uk', '{"title": "Пост А нове", "slug": "a-uk"}');
insert into public.cms_page_draft (page_id, locale, content)
  values ('00000000-0000-4000-8000-0000000025b2', 'uk', '{"title": "Пост Б"}');

set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002502');

select is(pg_temp.publish(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1')), 'other_changes', 'a select changed in the editor: not published from the Texts screen');
select is(pg_temp.discard(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1')), 'other_changes', 'and not discarded from it either');
select is(pg_temp.publish(pg_temp.post('00000000-0000-4000-8000-0000000025b1')), 'other_changes', 'an own slug of a translation is another change');
select is(pg_temp.publish(pg_temp.post('00000000-0000-4000-8000-0000000025b2')), 'slug_conflict', 'a translation whose address is taken is skipped');

reset role;

select is(
  (select count(*)::int from public.cms_page_published where page_id = '00000000-0000-4000-8000-0000000025b2' and locale = 'uk'),
  0,
  'the skipped translation is not published'
);

-- Discard ------------------------------------------------------------------------------

set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002501');

-- Discard puts the whole item back to the site: a publish right since 020-1.
select is(pg_temp.discard(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a2')), '42501', 'an editor cannot discard');

select pg_temp.as_user('00000000-0000-4000-8000-000000002502');

select is(pg_temp.discard(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a2')), 'entry_initial_draft', 'an entry never published keeps its draft: it may be all it has');
select is(pg_temp.discard(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a3')), 'discarded',
  'an entry taken off the site goes back to its last publication (it has one: 020-1)');

select pg_temp.as_user('00000000-0000-4000-8000-000000002501');
select pg_temp.set(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1'), 'uk', '{"title": "Дизайнерка"}');
select pg_temp.as_user('00000000-0000-4000-8000-000000002502');

select is(pg_temp.discard(pg_temp.vacancy('00000000-0000-4000-8000-0000000025a1')), 'other_changes',
  'a translation is not discarded alone: the item goes back whole, and its original has other changes');
select is(pg_temp.draft('00000000-0000-4000-8000-0000000025a1', 'uk') ->> 'title', 'Дизайнерка', 'the translation keeps its draft');

reset role;

select is(
  (select content ->> 'title' from public.cms_page_draft where page_id = '00000000-0000-4000-8000-0000000025a2' and locale = 'en'),
  'Draft only',
  'the initial draft is intact'
);

-- The list for the dialog -----------------------------------------------------------------

-- One row per item with its draft languages, and whether it is on the site: an
-- entry that is not stays in its editor (why an item cannot go now is the
-- answer of cms_item_preview, checked above through Publish).
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002501');

select results_eq(
  $$ select label, live, locales from public.cms_item_drafts() where kind = 'entry' and target ->> 'entry' like '00000000-0000-4000-8000-0000000025%' order by label $$,
  $$ values
    ('Draft only'::text, false, array['en']),
    ('Lead designer', true, array['en', 'uk']),
    ('Post A!', true, array['en', 'uk']),
    ('Post B', true, array['uk']) $$,
  'the editor''s list: every item with a draft, its languages, on the site or not'
);

reset role;

select * from finish();

rollback;
