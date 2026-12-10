-- Text colour in rich text (C-49, additive): `npm run test:db`.
-- The mark `textStyle` with `color: #RRGGBB` and nothing else; compared by
-- structure; kept through the CSV import, Publish and Restore.
-- Self-contained: own user, languages and page, rolled back.

begin;

create extension if not exists pgtap with schema extensions;

select plan(11);

create function pg_temp.doc(variadic marks jsonb[] default array[]::jsonb[]) returns jsonb language sql as $$
  select jsonb_build_object('type', 'doc', 'content', jsonb_build_array(jsonb_build_object('type', 'paragraph', 'content',
    jsonb_build_array(jsonb_build_object('type', 'text', 'text', 'x', 'marks', to_jsonb(marks))))))
$$;
create function pg_temp.color(value text) returns jsonb language sql as $$
  select jsonb_build_object('type', 'textStyle', 'attrs', jsonb_build_object('color', value))
$$;

select ok(public.cms_rich_text_valid(pg_temp.doc(pg_temp.color('#FF5733'), '{"type": "bold"}', '{"type": "italic"}',
  '{"type": "link", "attrs": {"href": "/about"}}')), 'a colour with bold, italic and a link');
select ok(public.cms_rich_text_valid(pg_temp.doc(pg_temp.color('#00aa11'))), 'digits of either case');
select ok(
  not exists (select 1 from unnest(array['red', '#fff', '#FF5733FF', '#FF573G', 'rgb(1,2,3)', 'var(--x)',
    '#FF5733; background: url(x)', E'#FF5733\n', '']) as v where public.cms_rich_text_valid(pg_temp.doc(pg_temp.color(v)))),
  'nothing but #RRGGBB'
);
select ok(not public.cms_rich_text_valid(pg_temp.doc('{"type": "textStyle"}'))
  and not public.cms_rich_text_valid(pg_temp.doc('{"type": "textStyle", "attrs": {"color": 123456}}'))
  and not public.cms_rich_text_valid(pg_temp.doc('{"type": "textStyle", "attrs": {"color": "#FF5733", "fontSize": "9px"}}'))
  and not public.cms_rich_text_valid(pg_temp.doc('{"type": "textStyle", "attrs": {"color": "#FF5733"}, "style": "x"}')),
  'no other attribute or property');
select ok(public.cms_texts_same(pg_temp.doc(pg_temp.color('#ABCDEF'), '{"type": "bold"}'), pg_temp.doc('{"type": "bold"}', pg_temp.color('#abcdef'))),
  'the same colour: the order of marks and the case of the digits are not a change');
select ok(not public.cms_texts_same(pg_temp.doc(pg_temp.color('#ABCDEF')), pg_temp.doc(pg_temp.color('#ABCDE0')))
  and not public.cms_texts_same(pg_temp.doc(pg_temp.color('#ABCDEF')), pg_temp.doc()), 'another colour or none is a change');

-- Import, Publish, Restore ----------------------------------------------------------

insert into auth.users (id, email) values ('00000000-0000-4000-8000-00000000c001', 'owner-color@example.test');
insert into public.cms_users (user_id, role, status) values ('00000000-0000-4000-8000-00000000c001', 'owner', 'active');
delete from public.cms_text_groups;
delete from public.cms_site_settings_translations;
delete from public.cms_page_locks where page_id is not null;
delete from public.cms_languages;
insert into public.cms_languages (code, name, native_name, active, is_default, sort_order)
  values ('uk', 'Ukrainian', 'Українська', true, true, 0), ('en', 'English', 'English', true, false, 1);
insert into public.cms_pages (key) values ('colorpage');
insert into public.cms_page_fields (page_id, address, kind, position)
  select id, 'body', 'richText', 0 from public.cms_pages where key = 'colorpage';
insert into public.cms_page_published (page_id, locale, content)
  select id, 'uk', jsonb_build_object('body', pg_temp.doc(pg_temp.color('#112233'))) from public.cms_pages where key = 'colorpage';

select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-00000000c001", "role": "authenticated"}', true);
set local role authenticated;

select is(
  (select r -> 'original' from jsonb_array_elements(public.cms_texts_export('en', '{"pages": ["colorpage"]}', false, null, null, 10) -> 'rows') r),
  pg_temp.doc(pg_temp.color('#112233')), 'Export carries the colour of the original'
);

create function pg_temp.import(value jsonb, previous jsonb) returns text language sql as $$
  select public.cms_texts_import_apply('en', jsonb_build_array(jsonb_build_object('target', '{"page": "colorpage"}'::jsonb, 'rows',
    jsonb_build_array(jsonb_build_object('i', 1, 'address', 'body', 'original', pg_temp.doc(pg_temp.color('#112233')),
      'value', value, 'previous', previous)))), true, null) -> 0 ->> 'status'
$$;
-- Publish and Restore of the page as a whole (cms_item_*, 020-1), with a fresh marker.
create function pg_temp.marker() returns text language sql as $$
  select p.preview ->> 'marker' from public.cms_item_preview('[{"page": "colorpage"}]', null) p
$$;
create function pg_temp.publish() returns text language sql as $$
  select coalesce(r.reason, r.status) from public.cms_item_publish(
    jsonb_build_array(jsonb_build_object('target', '{"page": "colorpage"}'::jsonb, 'marker', pg_temp.marker(), 'versionId', gen_random_uuid())),
    null, 'texts') r
$$;

select is(pg_temp.import(pg_temp.doc(pg_temp.color('#FF5733'), '{"type": "bold"}'), null), 'applied', 'Import writes a coloured translation into the draft');
select is(pg_temp.publish(), 'published', 'and it publishes');
select is(pg_temp.import(pg_temp.doc(pg_temp.color('#000000')), pg_temp.doc(pg_temp.color('#FF5733'), '{"type": "bold"}')), 'applied', 'another colour is another translation');
select pg_temp.publish();

select public.cms_item_restore('{"page": "colorpage"}', (
    select r.id from public.cms_page_revisions r join public.cms_pages p on p.id = r.page_id
      where p.key = 'colorpage' and r.locale = 'en'
        and r.content -> 'body' = pg_temp.doc(pg_temp.color('#FF5733'), '{"type": "bold"}') limit 1
  ), pg_temp.marker(), true, null, null);
reset role;
select is(
  (select d.content -> 'body' from public.cms_page_draft d join public.cms_pages p on p.id = d.page_id where p.key = 'colorpage' and d.locale = 'en'),
  pg_temp.doc(pg_temp.color('#FF5733'), '{"type": "bold"}'), 'Restore brings the colour of that publication back'
);

select * from finish();

rollback;
