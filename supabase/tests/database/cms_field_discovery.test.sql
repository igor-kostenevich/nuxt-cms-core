-- Field discovery (010c-2, MASTER_PLAN C-123): `npm run test:db`.
-- Self-contained: own users, pages and entries, one transaction, rolled back.
-- Covers the scan lease, the merge of the registry, the registry of types with
-- a route, rights, and that a scan never touches content.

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

select plan(62);

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-000000003a01', 'editor-010c2@example.test'),
  ('00000000-0000-4000-8000-000000003a02', 'stranger-010c2@example.test');

insert into public.cms_users (user_id, role, status)
values ('00000000-0000-4000-8000-000000003a01', 'editor', 'active');

delete from public.cms_text_groups;
delete from public.cms_site_settings_translations;
delete from public.cms_page_locks where page_id is not null;
delete from public.cms_languages;
insert into public.cms_languages (code, name, native_name, active, is_default, sort_order)
values ('uk', 'Ukrainian', 'Українська', true, true, 0), ('en', 'English', 'English', true, false, 1);

-- Entries of a type with a route: one on the site, one taken off, one draft only.
insert into public.cms_entries (id, type, archived_at) values
  ('00000000-0000-4000-8000-000000003b01', 'dpost', null),
  ('00000000-0000-4000-8000-000000003b02', 'dpost', now()),
  ('00000000-0000-4000-8000-000000003b03', 'dpost', null),
  ('00000000-0000-4000-8000-000000003b04', 'dgone', now()),
  ('00000000-0000-4000-8000-000000003b05', 'ddraft', null);
insert into public.cms_page_published (page_id, locale, content, published_at) values
  ('00000000-0000-4000-8000-000000003b01', 'uk', '{"title": "On site", "slug": "on-site"}', now() - interval '2 days'),
  ('00000000-0000-4000-8000-000000003b02', 'uk', '{"title": "Off", "slug": "off"}', now() - interval '1 day'),
  ('00000000-0000-4000-8000-000000003b04', 'uk', '{"title": "Gone", "slug": "gone"}', now());
insert into public.cms_page_draft (page_id, locale, content) values
  ('00000000-0000-4000-8000-000000003b01', 'uk', '{"title": "On site", "slug": "renamed"}'),
  ('00000000-0000-4000-8000-000000003b03', 'uk', '{"title": "Draft only"}'),
  ('00000000-0000-4000-8000-000000003b05', 'uk', '{"title": "Draft", "slug": "BAD slug"}');

-- The schema knows the type with a route (C-121); a text write checks it.
delete from public.cms_schema;
insert into public.cms_schema (id, spec, hash, build_id, built_at)
  values (1, '{"types": {"dpost": {"route": true, "fields": null}}, "texts": []}', repeat('e', 64), 'pgtap-disc', '1970-01-01');

select set_config('cms_test.build', 'build-a', true);

create function pg_temp.claim(target text, force boolean default false, previous uuid default null)
returns jsonb
language sql
as $$ select public.cms_fields_discover_claim(target::jsonb, current_setting('cms_test.build'), 'infinity', force, previous) $$;

create function pg_temp.status(target_key text)
returns text
language sql
as $$ select d.status from public.cms_fields_discovery(current_setting('cms_test.build')) d where d.key = target_key $$;

create function pg_temp.content_rows()
returns bigint
language sql
security definer
as $$
  select (select count(*) from public.cms_page_draft) + (select count(*) from public.cms_page_published)
    + (select count(*) from public.cms_page_revisions) + (select count(*) from public.cms_activity)
    + (select count(*) from public.cms_page_locks)
$$;

select set_config('cms_test.content', pg_temp.content_rows()::text, true);

-- Rights ---------------------------------------------------------------------------

set local role anon;

select throws_ok(
  $$ select pg_temp.claim('{"page": "disc-home"}') $$,
  '42501', null, 'anon cannot start a scan'
);

select throws_ok(
  $$ select * from public.cms_entry_type_fields $$,
  '42501', null, 'the registry of types is not public'
);

reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000003a02", "role": "authenticated"}', true);

select throws_ok(
  $$ select pg_temp.claim('{"page": "disc-home"}') $$,
  '42501', null, 'a signed-in user without pages.edit cannot start a scan'
);

select throws_ok(
  $$ select public.cms_fields_discover_save('{"page": "disc-home"}', gen_random_uuid(), 'build-a', '/', '[]', 'infinity') $$,
  '42501', null, 'nor save one'
);

select throws_ok(
  $$ select * from public.cms_fields_discovery('build-a') $$,
  '42501', null, 'nor read the discovery state'
);

select throws_ok(
  $$ select * from public.cms_field_scans $$,
  '42501', null, 'the scan state (with its token) is not readable directly'
);

reset role;

select ok(
  not has_function_privilege('authenticated', 'public.cms_fields_lock(jsonb, boolean)', 'execute')
    and not has_function_privilege('authenticated', 'public.cms_fields_merge(text, text, uuid, jsonb, uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.cms_fields_page_marker(uuid)', 'execute'),
  'clients cannot call the discovery helpers'
);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000003a01", "role": "authenticated"}', true);

-- A declared page never opened ----------------------------------------------------------

select set_config('cms_test.token', pg_temp.claim('{"page": "disc-home"}') ->> 'token', true);

select ok(current_setting('cms_test.token') <> '', 'a page never opened gets its row and a scan lease');
select is(pg_temp.status('disc-home'), 'scanning', 'it is scanning');

select is(
  pg_temp.claim('{"page": "disc-home"}') ->> 'status', 'busy',
  'a second scan of the same page is busy while the lease runs'
);

select is(
  (pg_temp.claim('{"page": "disc-home"}', false, current_setting('cms_test.token')::uuid) ->> 'status'), 'claimed',
  'the holder renews its own lease for a retry'
);

select is(
  public.cms_fields_discover_save('{"page": "disc-home"}', current_setting('cms_test.token')::uuid, 'build-a', '/', '[]', 'infinity'),
  'stale_scan',
  'the renewed lease invalidates the old token'
);

select set_config('cms_test.token', pg_temp.claim('{"page": "disc-home"}', true) ->> 'token', true);

select is(
  pg_temp.claim('{"page": "disc-home"}') ->> 'status', 'busy',
  'force does not take a running lease from another scan'
);

reset role;
-- The lease is renewable by its token only; read it back for the test.
select set_config('cms_test.token', (select s.scan_token::text from public.cms_field_scans s where s.scope = 'page' and s.key = 'disc-home'), true);
set local role authenticated;

select is(
  public.cms_fields_discover_save('{"page": "disc-home"}', current_setting('cms_test.token')::uuid, 'build-a', '/home', $json$[
    { "address": "hero.title", "kind": "text", "label": "Title", "defaultText": "Hello", "position": 0 },
    { "address": "hero.cta", "kind": "button", "defaultText": "Go", "position": 1 },
    { "address": "promo.text", "kind": "text", "defaultText": "Promo", "position": 2 }
  ]$json$, 'infinity'),
  'saved',
  'the current token saves the fields'
);

select is(pg_temp.status('disc-home'), 'fresh', 'the page is current for this build');
select is((pg_temp.claim('{"page": "disc-home"}') ->> 'status'), 'fresh', 'a fresh page is not scanned again');
select is((select edit_path from public.cms_pages where key = 'disc-home'), '/home', 'the scan records where the page is');

select is(
  public.cms_fields_discover_save('{"page": "disc-home"}', current_setting('cms_test.token')::uuid, 'build-a', '/', '[]', 'infinity'),
  'stale_scan',
  'a token that already saved cannot save again'
);

-- A new build makes it stale; a merge keeps fields not seen --------------------------

select set_config('cms_test.build', 'build-b', true);
select is(pg_temp.status('disc-home'), 'stale', 'another build: stale');

select set_config('cms_test.token', pg_temp.claim('{"page": "disc-home"}') ->> 'token', true);

select is(
  public.cms_fields_discover_save('{"page": "disc-home"}', current_setting('cms_test.token')::uuid, 'build-b', null, $json$[
    { "address": "hero.title", "kind": "text", "label": "Title", "defaultText": "Hello again", "position": 0 }
  ]$json$, 'infinity'),
  'saved',
  'a scan that sees fewer fields saves'
);

select results_eq(
  $$ select f.address from public.cms_page_fields f join public.cms_pages p on p.id = f.page_id where p.key = 'disc-home' order by f.address $$,
  $$ values ('hero.cta'), ('hero.title'), ('promo.text') $$,
  'fields not seen stay in the registry'
);

select results_eq(
  $$ select d.unconfirmed, d.fields from public.cms_fields_discovery('build-b') d where d.key = 'disc-home' $$,
  $$ values (2, 3) $$,
  'two of them are unconfirmed'
);

select is((select edit_path from public.cms_pages where key = 'disc-home'), '/home', 'no path: the known one stays');

-- Pruning: registry rows only, and the Texts screen refuses the pruned field after.

select lives_ok(
  $$ select public.cms_test_set_texts('disc-home', 'uk', '{"hero.cta.label": "Start"}') $$,
  'before pruning, the unconfirmed button label is writable from the Texts screen'
);

reset role;
select set_config('cms_test.content', pg_temp.content_rows()::text, true);
set local role authenticated;

select is(public.cms_fields_prune('{"page": "disc-home"}'), 2, 'pruning removes the unconfirmed fields');

select results_eq(
  $$ select f.address from public.cms_page_fields f join public.cms_pages p on p.id = f.page_id where p.key = 'disc-home' $$,
  $$ values ('hero.title') $$,
  'only the confirmed field is left'
);

reset role;
select is(pg_temp.content_rows()::text, current_setting('cms_test.content'), 'pruning does not touch content');
select is(
  (select d.content #>> '{hero,cta,label}' from public.cms_page_draft d join public.cms_pages p on p.id = d.page_id where p.key = 'disc-home'),
  'Start',
  'the text written before pruning stays in the draft'
);
set local role authenticated;

select throws_ok(
  $$ select public.cms_test_set_texts('disc-home', 'uk', '{"hero.cta.label": "Again"}') $$,
  '23514', null, 'a pruned field is no longer written from the Texts screen'
);

-- The page changes during a scan: merged, but still stale -----------------------------

select set_config('cms_test.token', pg_temp.claim('{"page": "disc-home"}', true) ->> 'token', true);

reset role;
update public.cms_page_draft d set updated_at = d.updated_at + interval '1 second'
  from public.cms_pages p where p.id = d.page_id and p.key = 'disc-home' and d.locale = 'uk';
set local role authenticated;

select is(
  public.cms_fields_discover_save('{"page": "disc-home"}', current_setting('cms_test.token')::uuid, 'build-b', null, $json$[
    { "address": "hero.title", "kind": "text" }, { "address": "news.title", "kind": "text" }
  ]$json$, 'infinity'),
  'changed',
  'the page changed during the scan: saved as changed'
);
select is(pg_temp.status('disc-home'), 'stale', 'and it stays stale, to be scanned again');
select ok(
  exists (select 1 from public.cms_page_fields f join public.cms_pages p on p.id = f.page_id where p.key = 'disc-home' and f.address = 'news.title'),
  'its fields are merged all the same'
);

-- Edit Mode writes during a scan: the live render wins -----------------------------

select set_config('cms_test.token', pg_temp.claim('{"page": "disc-home"}') ->> 'token', true);
select lives_ok(
  $$ select public.cms_fields_register('{"page": "disc-home"}', '/home', 'build-b', '[{ "address": "hero.title", "kind": "text", "label": "From Edit Mode" }]', 'infinity') $$,
  'Edit Mode registers while the scan runs'
);
select is(
  public.cms_fields_discover_save('{"page": "disc-home"}', current_setting('cms_test.token')::uuid, 'build-b', null, '[{ "address": "hero.title", "kind": "text", "label": "From the scan" }]', 'infinity'),
  'superseded',
  'the scan is superseded'
);
select is(
  (select f.label from public.cms_page_fields f join public.cms_pages p on p.id = f.page_id where p.key = 'disc-home' and f.address = 'hero.title'),
  'From Edit Mode',
  'and writes nothing'
);

-- An expired lease cannot save; a failure is recorded by the lease only -------------

select set_config('cms_test.token', pg_temp.claim('{"page": "disc-home"}', true) ->> 'token', true);
reset role;
update public.cms_field_scans set scan_until = now() - interval '1 second' where scope = 'page' and key = 'disc-home';
set local role authenticated;

select is(
  public.cms_fields_discover_save('{"page": "disc-home"}', current_setting('cms_test.token')::uuid, 'build-b', null, '[]', 'infinity'),
  'stale_scan',
  'an expired lease cannot save'
);
select is(
  public.cms_fields_discover_fail('{"page": "disc-home"}', current_setting('cms_test.token')::uuid, 'timeout'),
  false,
  'nor record a failure'
);

select set_config('cms_test.token', pg_temp.claim('{"page": "disc-home"}') ->> 'token', true);
select ok(public.cms_fields_discover_fail('{"page": "disc-home"}', current_setting('cms_test.token')::uuid, 'timeout'), 'the current lease records a failure');
select is(pg_temp.status('disc-home'), 'failed', 'the page shows the failure');
select is(
  pg_temp.claim('{"page": "disc-home"}') ->> 'status', 'claimed',
  'a failed page is scanned again'
);

-- Types with a route ------------------------------------------------------------------

select results_eq(
  $$ select pg_temp.claim('{"type": "dpost"}') -> 'entry' $$,
  $$ values ('{"id": "00000000-0000-4000-8000-000000003b01", "slug": "renamed"}'::jsonb) $$,
  'a type scans its entry on the site, last published, at the address of its draft'
);

select set_config('cms_test.token', pg_temp.claim('{"type": "dgone"}') ->> 'token', true);
select is(
  (select pg_temp.claim('{"type": "dgone"}', false, current_setting('cms_test.token')::uuid) -> 'entry' ->> 'id'),
  '00000000-0000-4000-8000-000000003b04',
  'a type whose entries are all taken off still scans one'
);
select is(
  pg_temp.claim('{"type": "ddraft"}') -> 'entry',
  '{"id": "00000000-0000-4000-8000-000000003b05"}'::jsonb,
  'an unpublished entry is scanned too; an invalid draft address is left out'
);
select is(pg_temp.claim('{"type": "dempty"}') ->> 'status', 'empty', 'a type without entries: nothing to scan, not an error');

reset role;
select set_config('cms_test.token', (select s.scan_token::text from public.cms_field_scans s where s.scope = 'type' and s.key = 'dpost'), true);
select set_config('cms_test.content', pg_temp.content_rows()::text, true);
set local role authenticated;

select is(
  public.cms_fields_discover_save('{"type": "dpost"}', current_setting('cms_test.token')::uuid, 'build-b', null, $json$[
    { "address": "title", "kind": "text", "label": "Title" },
    { "address": "sections.*.title", "kind": "text", "label": "Block title" },
    { "address": "sections.*.cards.*.text", "kind": "text" }
  ]$json$, 'infinity'),
  'saved',
  'a type saves its patterns'
);
select is(pg_temp.status('dpost'), 'fresh', 'the type is current for the build');

select lives_ok(
  $$ select public.cms_fields_register('{"type": "dpost"}', null, 'build-b', '[{ "address": "sections.*.note", "kind": "text", "label": "Note" }]', 'infinity') $$,
  'Edit Mode of another entry adds what it sees'
);
select results_eq(
  $$ select pattern from public.cms_entry_type_fields where type = 'dpost' order by pattern $$,
  $$ values ('sections.*.cards.*.text'), ('sections.*.note'), ('sections.*.title'), ('title') $$,
  'patterns are merged across entries'
);

select throws_ok(
  $$ select public.cms_fields_register('{"type": "dpost"}', null, 'build-b', '[{ "address": "sections.x*.title", "kind": "text" }]', 'infinity') $$,
  '23514', null, 'a star stands for a whole segment only'
);

select throws_ok(
  $$ select public.cms_fields_prune('{"type": "dpost"}') $$,
  '22023', null, 'types are not pruned: one entry never shows all fields of a type'
);

reset role;
select is(pg_temp.content_rows()::text, current_setting('cms_test.content'), 'discovery writes no content, draft, revision, activity or lock');
set local role authenticated;

-- The registry of a type opens no leaf: a text write still follows the stored entry.
select lives_ok(
  $$ select public.cms_texts_set('{"entry": "00000000-0000-4000-8000-000000003b03", "type": "dpost"}', 'uk', '{"title": "Draft only!"}', null, repeat('e', 64)) $$,
  'a stored text of the entry is written from the Texts screen'
);

select throws_ok(
  $$ select public.cms_texts_set('{"entry": "00000000-0000-4000-8000-000000003b03", "type": "dpost"}', 'uk', '{"sections.x1.note": "Hi"}', null, repeat('e', 64)) $$,
  '23514', null, 'a pattern of the type does not make an address writable'
);

-- The metadata of a type keeps no text of the scanned entry (default text, block name).
select lives_ok(
  $$ select public.cms_fields_register('{"type": "dpost"}', null, 'build-b', $json$[
    { "address": "lead", "kind": "text", "label": "Lead", "defaultText": "Kava of the scanned entry", "section": "Kava" }
  ]$json$, 'infinity') $$,
  'a pattern with a text from code is accepted'
);
select is(
  (select to_jsonb(t) - 'seen_at' from public.cms_entry_type_fields t where t.type = 'dpost' and t.pattern = 'lead'),
  '{"type": "dpost", "pattern": "lead", "kind": "text", "label": "Lead", "position": null, "tag": null}'::jsonb,
  'only what the code declares is kept: no text or block name of the entry'
);

-- A tab of an older deployment than the synced schema writes nothing (C-121 order).
reset role;
update public.cms_schema set build_id = 'build-new', built_at = '2026-06-01' where id = 1;
select set_config('cms_test.registry', (select jsonb_agg(to_jsonb(f) order by f.address)::text from public.cms_page_fields f
  where f.page_id = (select id from public.cms_pages where key = 'disc-home')), true);
set local role authenticated;

select is(
  public.cms_fields_register('{"page": "disc-home"}', '/home', 'build-old', '[{ "address": "hero.title", "kind": "text", "label": "Old" }]', '2026-05-01'),
  'stale_build',
  'Edit Mode of an older build does not write the registry'
);
select is(
  public.cms_fields_register('{"page": "disc-home"}', '/home', 'build-old', '[{ "address": "hero.title", "kind": "text", "label": "Old" }]', null),
  'stale_build',
  'a write without a build marker counts as older'
);
select is(
  public.cms_fields_discover_claim('{"page": "disc-home"}', 'build-old', '2026-05-01', true) ->> 'status',
  'stale_build',
  'an admin of an older build does not scan'
);
select is(
  public.cms_fields_discover_save('{"page": "disc-home"}', gen_random_uuid(), 'build-old', null, '[{ "address": "hero.title", "kind": "text" }]', '2026-05-01'),
  'stale_build',
  'a scan of an older build does not save'
);

reset role;
select is(
  (select jsonb_agg(to_jsonb(f) order by f.address)::text from public.cms_page_fields f
    where f.page_id = (select id from public.cms_pages where key = 'disc-home')),
  current_setting('cms_test.registry'),
  'the registry of the newer build is untouched'
);
set local role authenticated;

select is(
  public.cms_fields_register('{"page": "disc-home"}', '/home', 'build-new', '[{ "address": "hero.title", "kind": "text", "label": "New" }]', '2026-06-01'),
  'saved',
  'the synced build writes'
);
select is(
  public.cms_fields_register('{"page": "disc-home"}', '/home', 'build-next', '[{ "address": "hero.title", "kind": "text", "label": "Next" }]', '2026-07-01'),
  'saved',
  'a newer build writes before its sync ran'
);

select * from finish();

rollback;
