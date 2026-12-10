-- Site texts as documents (010c-1, C-120): `npm run test:db`.
-- Draft / Publish, the working state with reset and fallback, rights,
-- Activity, Restore, hidden and deleted languages. The text from code
-- ("Contact us" for nav.contact) lives in cms.texts.ts, never here: a key
-- missing below means useCmsText shows the code. One transaction, rolled back.

begin;

create extension if not exists pgtap with schema extensions;

select plan(43);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000002401', 'editor-groups@example.test'),
  ('00000000-0000-4000-8000-000000002402', 'admin-groups@example.test'),
  ('00000000-0000-4000-8000-000000002403', 'owner-groups@example.test');
insert into public.cms_users (user_id, role, status) values
  ('00000000-0000-4000-8000-000000002401', 'editor', 'active'),
  ('00000000-0000-4000-8000-000000002402', 'admin', 'active'),
  ('00000000-0000-4000-8000-000000002403', 'owner', 'active');

delete from public.cms_text_groups;
delete from public.cms_schema;
delete from public.cms_activity;
delete from public.cms_page_locks where page_id is not null;

select is(
  (select string_agg(code, ',' order by sort_order) from public.cms_languages where active),
  'en,uk',
  'fixture: en is the original, uk a translation'
);

set local role service_role;
select public.cms_schema_sync(
  '{"types": {}, "texts": ["nav.contact", "nav.home", "nav.href", "footer.copyright", "forms.company.id", "forms.company.mediaId"],
    "textDefaults": {"nav.contact": "Contact us", "nav.home": "Home", "nav.href": "Link", "footer.copyright": "©",
                     "forms.company.id": "Company", "forms.company.mediaId": "Logo"}}',
  repeat('a', 64), 'pgtap', now()
);
reset role;

create function pg_temp.as_user(id text)
returns void
language sql
as $$
  select set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated')::text, true);
$$;

create function pg_temp.set(locale text, entries jsonb)
returns jsonb
language sql
as $$ select public.cms_texts_set('{"texts": "nav"}', locale, entries, null, repeat('a', 64)) $$;

-- Publish and Restore of an item go through cms_item_* (020-1; the
-- per-language functions are gone since 020-8), each with a fresh marker.
create function pg_temp.marker(target jsonb, hash text default repeat('a', 64))
returns text
language sql
as $$ select p.preview ->> 'marker' from public.cms_item_preview(jsonb_build_array(target), hash) p $$;

-- The group as a whole, every language with a draft.
create function pg_temp.publish()
returns table (status text, reason text)
language sql
as $$
  select r.status, r.reason
    from public.cms_item_publish(
      jsonb_build_array(jsonb_build_object('target', '{"texts": "nav"}'::jsonb, 'marker', pg_temp.marker('{"texts": "nav"}'),
                                           'versionId', gen_random_uuid())),
      repeat('a', 64), 'texts'
    ) r
$$;

create function pg_temp.public_text(locale text, key text)
returns text
language sql
as $$ select public.cms_site_texts_for(locale, 'en') ->> key $$;

create function pg_temp.working_text(locale text, key text)
returns text
language sql
as $$ select public.cms_site_texts_working(locale, 'en') ->> key $$;

grant execute on all functions in schema pg_temp to anon, authenticated;

-- Only the text from code -----------------------------------------------------------

set local role anon;

select is(pg_temp.public_text('en', 'nav.contact'), null, 'only code: nothing stored, the site shows the text from code');

-- A draft override ---------------------------------------------------------------------

reset role;
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002401');

select lives_ok(
  $$ select pg_temp.set('en', '{"nav.contact": "Book a consultation"}') $$,
  'an editor writes a site text into the draft'
);

select is(pg_temp.working_text('en', 'nav.contact'), 'Book a consultation', 'Edit Mode and Texts see the draft');

reset role;
set local role anon;

select is(pg_temp.public_text('en', 'nav.contact'), null, 'the public site does not see the draft');

select throws_ok(
  $$ select public.cms_site_texts_working('en', 'en') $$,
  '42501', null, 'anon cannot read the working state'
);

select throws_ok(
  $$ select count(*) from public.cms_page_draft $$,
  '42501', null, 'anon cannot read drafts at all'
);

reset role;
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002401');

select throws_ok(
  $$ select * from pg_temp.publish() $$,
  '42501', null, 'an editor cannot publish'
);

-- Publish ------------------------------------------------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-000000002402');

select results_eq(
  $$ select * from pg_temp.publish() $$,
  $$ values ('published'::text, null::text) $$,
  'an admin publishes the group'
);

reset role;
set local role anon;

select is(pg_temp.public_text('en', 'nav.contact'), 'Book a consultation', 'the published override wins over the code');

reset role;

select results_eq(
  $$ select action, entity_type, entity_label, locale::text from public.cms_activity order by created_at $$,
  $$ values ('publish'::text, 'texts'::text, 'nav'::text, 'en'::text) $$,
  'one Activity event per publication, labelled with the group'
);

select is(
  (select count(*)::int from public.cms_page_revisions r join public.cms_text_groups g on g.id = r.page_id where g.key = 'nav'),
  1,
  'the publication is a revision'
);

-- Reset: the draft wins as a whole ---------------------------------------------------------

set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002401');

select lives_ok(
  $$ select pg_temp.set('en', '{"nav.contact": null}') $$,
  'reset of the only override'
);

reset role;

select is(
  (select d.content from public.cms_page_draft d join public.cms_text_groups g on g.id = d.page_id where g.key = 'nav' and d.locale = 'en'),
  '{}'::jsonb,
  'the draft is an empty document, not deleted'
);

set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002401');

select is(pg_temp.working_text('en', 'nav.contact'), null, 'the working state shows the reset: back to the code, not the published override');

reset role;
set local role anon;

select is(pg_temp.public_text('en', 'nav.contact'), 'Book a consultation', 'the public site keeps the published override until Publish');

reset role;
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002402');

select results_eq($$ select status from pg_temp.publish() $$, $$ values ('published'::text) $$, 'the reset is published');

reset role;
set local role anon;

select is(pg_temp.public_text('en', 'nav.contact'), null, 'after Publish the site shows the code again');

-- Translations and fallback ---------------------------------------------------------------

reset role;
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002401');
select pg_temp.set('en', '{"nav.contact": "Book a consultation"}');
select pg_temp.as_user('00000000-0000-4000-8000-000000002402');
select pg_temp.publish();

reset role;
set local role anon;

select is(pg_temp.public_text('uk', 'nav.contact'), 'Book a consultation', 'no translation: the original language shows');

reset role;
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002401');

select lives_ok($$ select pg_temp.set('uk', '{"nav.contact": "Записатися"}') $$, 'an editor translates into the draft');
select is(pg_temp.working_text('uk', 'nav.contact'), 'Записатися', 'the working state shows the translation');

reset role;
set local role anon;
select is(pg_temp.public_text('uk', 'nav.contact'), 'Book a consultation', 'the site keeps the fallback until Publish');

reset role;
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002402');
select pg_temp.publish();

reset role;
set local role anon;
select is(pg_temp.public_text('uk', 'nav.contact'), 'Записатися', 'the published translation');

reset role;
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002401');
select pg_temp.set('uk', '{"nav.contact": null}');

select is(pg_temp.working_text('uk', 'nav.contact'), 'Book a consultation', 'a translation removed in the draft falls back to the original at once');

-- A hidden language: editors see it, the site does not.
reset role;
update public.cms_languages set active = false where code = 'uk';
set local role anon;

select is(pg_temp.public_text('uk', 'nav.contact'), 'Book a consultation', 'a hidden language is not served: the original shows');

reset role;
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002401');
select pg_temp.set('uk', '{"nav.contact": "Записатися знову"}');

select is(pg_temp.working_text('uk', 'nav.contact'), 'Записатися знову', 'the working state of a hidden language is visible to editors');

reset role;
update public.cms_languages set active = true where code = 'uk';

-- What may be written -------------------------------------------------------------------

set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002401');

select throws_ok($$ select pg_temp.set('en', '{"nav.unknown": "x"}') $$, '23514', null, 'a key that is not declared is refused');
select throws_ok($$ select pg_temp.set('en', '{"footer.copyright": "x"}') $$, '23514', null, 'a key of another group is refused');
select throws_ok($$ select pg_temp.set('en', format('{"nav.home": "%s"}', repeat('x', 2001))::jsonb) $$, '23514', null, 'a text is up to 2000 characters');
select throws_ok($$ select pg_temp.set('en', '{"nav.home": {"type": "doc"}}') $$, '23514', null, 'a site text is a string');

-- A key is a label whatever its name: `id`, `href`, `mediaId` are only words here.
select lives_ok(
  $$ select public.cms_texts_set('{"texts": "forms"}', 'uk', '{"forms.company.id": "Код компанії", "forms.company.mediaId": "Логотип"}', null, repeat('a', 64)) $$,
  'a site text whose key ends in id or mediaId is translated'
);

select lives_ok(
  $$ select public.cms_texts_set('{"texts": "forms"}', 'en', '{"forms.company.id": "Company ID"}', null, repeat('a', 64)) $$,
  'and written in the original'
);

select lives_ok($$ select pg_temp.set('uk', '{"nav.href": "Посилання"}') $$, 'a key ending in href too');

select is(
  pg_temp.working_text('uk', 'forms.company.id'),
  'Код компанії',
  'the translation is in the working state'
);

-- The shape of a group stays strict: what is not its key, or not a string, is refused.
reset role;

select throws_ok(
  $$ select public.cms_page_write_draft((select id from public.cms_text_groups where key = 'nav'), 'uk', '{"footer.copyright": "x"}') $$,
  '22023', null, 'a group holds only its own keys'
);

select throws_ok(
  $$ select public.cms_page_write_draft((select id from public.cms_text_groups where key = 'nav'), 'uk', '{"nav.home": {"type": "doc"}}') $$,
  '22023', null, 'a site text is a string'
);

set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002401');

-- Expected values: a change made elsewhere is not overwritten.
select results_eq(
  $$ select public.cms_texts_set('{"texts": "nav"}', 'en', '{"nav.contact": "Mine"}', '{"nav.contact": "Something else"}', repeat('a', 64)) -> 'conflicts' $$,
  $$ values ('["nav.contact"]'::jsonb) $$,
  'a value that changed since the screen read it is a conflict'
);

select is(pg_temp.working_text('en', 'nav.contact'), 'Book a consultation', 'and nothing is written');

-- Restore --------------------------------------------------------------------------------

-- Restore puts a version back as a whole: a publish right since 020-1.
select throws_ok(
  $$
    select public.cms_item_restore('{"texts": "nav"}',
      (select r.id from public.cms_page_revisions r join public.cms_text_groups g on g.id = r.page_id
        where g.key = 'nav' and r.locale = 'en' order by r.created_at limit 1),
      pg_temp.marker('{"texts": "nav"}'), true, repeat('a', 64), null)
  $$,
  '42501', null, 'an editor cannot restore'
);

select pg_temp.as_user('00000000-0000-4000-8000-000000002402');

select lives_ok(
  $$
    select public.cms_item_restore('{"texts": "nav"}',
      (select r.id from public.cms_page_revisions r join public.cms_text_groups g on g.id = r.page_id
        where g.key = 'nav' and r.locale = 'en' order by r.created_at limit 1),
      pg_temp.marker('{"texts": "nav"}'), true, repeat('a', 64), null)
  $$,
  'an admin restores a revision of the group into its draft'
);

reset role;

select is(
  (select count(*)::int from public.cms_activity where action = 'restore' and entity_type = 'texts'),
  1,
  'Restore is an Activity event'
);

-- Without a synced schema (no secret key on the server) ---------------------------------

reset role;
insert into public.cms_pages (key) values ('no-schema-page');
insert into public.cms_page_fields (page_id, address, kind) select id, 'hero.title', 'text' from public.cms_pages where key = 'no-schema-page';
insert into public.cms_page_draft (page_id, locale, content) select id, 'en', '{"hero": {"title": "Hi"}}' from public.cms_pages where key = 'no-schema-page';
-- Translated too: an active language left untranslated stops a publish (020-2).
insert into public.cms_page_draft (page_id, locale, content) select id, 'uk', '{"hero.title": "Привіт"}' from public.cms_pages where key = 'no-schema-page';
insert into public.cms_page_draft (page_id, locale, content) select id, 'en', '{"nav.contact": "Draft"}' from public.cms_text_groups where key = 'nav'
  on conflict (page_id, locale) do update set content = excluded.content;
set local role service_role;
select public.cms_schema_sync('{"types": {}, "texts": ["nav.contact"]}', repeat('b', 64), 'pgtap-later', now() + interval '1 day');
reset role;
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002402');

select results_eq(
  $$
    select r.target ->> coalesce(r.target ->> 'page', 'texts'), r.status, r.reason
      from public.cms_item_publish(jsonb_build_array(
        jsonb_build_object('target', '{"page": "no-schema-page"}'::jsonb, 'marker', pg_temp.marker('{"page": "no-schema-page"}', null),
                           'versionId', gen_random_uuid()),
        jsonb_build_object('target', '{"texts": "nav"}'::jsonb, 'marker', pg_temp.marker('{"texts": "nav"}', null),
                           'versionId', gen_random_uuid())
      ), repeat('a', 64), 'texts') r
      -- The order of the answer is not its contract (it follows the document ids).
      order by 1 nulls first
  $$,
  $$ values (null::text, 'published'::text, null::text), ('nav', 'skipped', 'schema') $$,
  'with another schema hash pages still publish; site texts are refused with "schema"'
);

reset role;

-- Deleting a language deletes its site texts ------------------------------------------------

set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-000000002403');
select public.cms_language_delete('uk');

reset role;

select is(
  (select count(*)::int from public.cms_page_draft d join public.cms_text_groups g on g.id = d.page_id where d.locale = 'uk')
    + (select count(*)::int from public.cms_page_published p join public.cms_text_groups g on g.id = p.page_id where p.locale = 'uk'),
  0,
  'drafts and publications of the deleted language are gone'
);

select * from finish();

rollback;
