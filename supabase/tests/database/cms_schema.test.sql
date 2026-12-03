-- The server's copy of the declarations (010c-1, C-121): `npm run test:db`.
-- Who writes it, which build wins, what a sync creates and what a write
-- relies on. One transaction, rolled back at the end.

begin;

create extension if not exists pgtap with schema extensions;

select plan(25);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000002301', 'editor-schema@example.test'),
  ('00000000-0000-4000-8000-000000002302', 'owner-schema@example.test');
insert into public.cms_users (user_id, role, status) values
  ('00000000-0000-4000-8000-000000002301', 'editor', 'active'),
  ('00000000-0000-4000-8000-000000002302', 'owner', 'active');

delete from public.cms_schema;
delete from public.cms_text_groups;
delete from public.cms_activity;

create function pg_temp.spec(texts text[])
returns jsonb
language sql
as $$ select jsonb_build_object('types', '{}'::jsonb, 'texts', to_jsonb(texts)) $$;

-- Clients do not write ---------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000002302", "role": "authenticated"}', true);

select throws_ok(
  $$ select public.cms_schema_sync(pg_temp.spec('{nav.home}'), repeat('a', 64), 'b1', now()) $$,
  '42501', null, 'even an owner cannot sync the schema from the client'
);

select throws_ok(
  $$ insert into public.cms_schema (id, spec, hash, build_id, built_at) values (1, '{"types": {}, "texts": []}', repeat('a', 64), 'b1', now()) $$,
  '42501', null, 'no client writes the table'
);

reset role;
set local role anon;

select throws_ok(
  $$ select public.cms_schema_sync(pg_temp.spec('{nav.home}'), repeat('a', 64), 'b1', now()) $$,
  '42501', null, 'anon cannot sync'
);

-- A clean database: the first sync -------------------------------------------------

reset role;
set local role service_role;

select is(
  public.cms_schema_sync(pg_temp.spec('{nav.home,nav.about,footer.copyright}'), repeat('a', 64), 'A', '2026-12-01 12:00+00'),
  'created',
  'the first sync creates the schema'
);

reset role;

select results_eq(
  $$ select key from public.cms_text_groups order by key $$,
  $$ values ('footer'), ('nav') $$,
  'a sync creates a document for every group of site texts'
);

select is(
  (select count(*)::int from public.cms_documents d join public.cms_text_groups g on g.id = d.id where d.kind = 'texts'),
  2,
  'the documents are of kind texts'
);

select is(
  (select count(*)::int from public.cms_page_draft d join public.cms_text_groups g on g.id = d.page_id)
    + (select count(*)::int from public.cms_page_published p join public.cms_text_groups g on g.id = p.page_id)
    + (select count(*)::int from public.cms_page_revisions r join public.cms_text_groups g on g.id = r.page_id)
    + (select count(*)::int from public.cms_activity),
  0,
  'registering a group creates no draft, no publication, no revision and no event'
);

set local role service_role;

select is(
  public.cms_schema_sync(pg_temp.spec('{nav.home,nav.about,footer.copyright}'), repeat('a', 64), 'A', '2026-12-01 12:00+00'),
  'same',
  'the same build again: nothing changes'
);

reset role;

select is((select count(*)::int from public.cms_text_groups), 2, 'a repeated sync adds no group');

-- Which build wins (A 12:00 abc, C 14:00 abc, B 13:00 xyz) -------------------------

set local role service_role;

select is(
  public.cms_schema_sync(pg_temp.spec('{nav.home,nav.about,footer.copyright}'), repeat('a', 64), 'C', '2026-12-01 14:00+00'),
  'marker',
  'a newer build with the same schema moves the marker'
);

select is(
  public.cms_schema_sync(pg_temp.spec('{nav.home,blog.title}'), repeat('b', 64), 'B', '2026-12-01 13:00+00'),
  'stale_build',
  'a build between them that syncs late cannot roll the schema back'
);

reset role;

select results_eq(
  $$ select hash, build_id, built_at from public.cms_schema $$,
  $$ values (repeat('a', 64), 'C', '2026-12-01 14:00+00'::timestamptz) $$,
  'the newest build and its schema stay'
);

select is((select count(*)::int from public.cms_text_groups where key = 'blog'), 0, 'a refused sync creates no group');

-- The same time, another build: the build id decides, whatever the schema.
set local role service_role;

select is(
  public.cms_schema_sync(pg_temp.spec('{nav.home}'), repeat('d', 64), 'D', '2026-12-01 14:00+00'),
  'updated',
  'the same time and a greater build id wins, with its own schema'
);

select is(
  public.cms_schema_sync(pg_temp.spec('{nav.home,nav.about,footer.copyright}'), repeat('a', 64), 'C', '2026-12-01 14:00+00'),
  'stale_build',
  'the same time and a smaller build id loses, even with another schema'
);

reset role;

select results_eq(
  $$ select hash, build_id from public.cms_schema $$,
  $$ values (repeat('d', 64), 'D') $$,
  'the tie is broken by the build id'
);

select results_eq(
  $$ select key from public.cms_text_groups order by key $$,
  $$ values ('footer'), ('nav') $$,
  'a group that left the schema keeps its document'
);

-- A new group after a deployment.
set local role service_role;

select is(
  public.cms_schema_sync(pg_temp.spec('{nav.home,forms.contact.title}'), repeat('e', 64), 'E', '2026-12-02 09:00+00'),
  'updated',
  'a newer build with a new group'
);

reset role;

select is((select count(*)::int from public.cms_text_groups where key = 'forms'), 1, 'the new group gets its document');

-- Invalid input ---------------------------------------------------------------------

set local role service_role;

select throws_ok(
  $$ select public.cms_schema_sync('{"types": {}, "texts": ["bad key"]}', repeat('f', 64), 'F', '2026-12-03 09:00+00') $$,
  '22023', null, 'a key of site texts must be a dotted key'
);

select throws_ok(
  $$ select public.cms_schema_sync('{"texts": []}', repeat('f', 64), 'F', '2026-12-03 09:00+00') $$,
  '22023', null, 'a spec has types and texts'
);

select throws_ok(
  $$ select public.cms_schema_sync(pg_temp.spec('{nav.home}'), 'not a hash', 'F', '2026-12-03 09:00+00') $$,
  '22023', null, 'a hash is a sha-256 hex'
);

reset role;

-- What a write relies on ------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000002301", "role": "authenticated"}', true);

select is(
  (select hash from public.cms_schema),
  repeat('e', 64),
  'an editor reads the schema (the admin compares its hash)'
);

select throws_ok(
  $$ select public.cms_texts_set('{"texts": "nav"}', 'en', '{"nav.home": "Home"}', null, repeat('a', 64)) $$,
  'CMSSC', null, 'a write with the hash of another build is refused: schema_changed'
);

reset role;
set local role anon;

select throws_ok(
  $$ select * from public.cms_schema $$,
  '42501', null, 'the schema is not public'
);

reset role;

select * from finish();

rollback;
