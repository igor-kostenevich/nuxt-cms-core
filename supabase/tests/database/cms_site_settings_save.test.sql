-- Settings as one page (024): cms_site_settings_save, the revision, closed
-- direct writes, social link checks, Activity. `npm run test:db`.
-- Self-contained: own users, one transaction, rolled back.

begin;

create extension if not exists pgtap with schema extensions;

select plan(52);

-- Fixture, written as the migration owner -------------------------------------

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-0000000240a1', 'owner-024-pgtap@example.test'),
  ('00000000-0000-4000-8000-0000000240b1', 'admin-024-pgtap@example.test'),
  ('00000000-0000-4000-8000-0000000240c1', 'editor-024-pgtap@example.test'),
  ('00000000-0000-4000-8000-0000000240d1', 'nobody-024-pgtap@example.test');

insert into public.cms_users (user_id, role, status)
values
  ('00000000-0000-4000-8000-0000000240a1', 'owner', 'active'),
  ('00000000-0000-4000-8000-0000000240b1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000240c1', 'editor', 'active');

delete from public.cms_site_settings_translations;
delete from public.cms_page_locks where page_id is not null;
delete from public.cms_languages;
insert into public.cms_languages (code, name, native_name, active, is_default, sort_order)
values
  ('en', 'English', 'English', true, true, 0),
  ('uk', 'Ukrainian', 'Українська', true, false, 1),
  ('de', 'German', 'Deutsch', false, false, 2);

insert into public.cms_media (id, display_name, storage_path, mime, size, deleted_at)
values
  ('00000000-0000-4000-8000-0000000240e1', 'logo-a.png', '00000000-0000-4000-8000-0000000240e1.png', 'image/png', 10, null),
  ('00000000-0000-4000-8000-0000000240e2', 'logo-b.png', '00000000-0000-4000-8000-0000000240e2.png', 'image/png', 10, null),
  ('00000000-0000-4000-8000-0000000240e3', 'gone.png', '00000000-0000-4000-8000-0000000240e3.png', 'image/png', 10, now()),
  ('00000000-0000-4000-8000-0000000240e4', 'favicon.png', '00000000-0000-4000-8000-0000000240e4.png', 'image/png', 10, null);

update public.cms_site_settings
  set site_name = 'Site 024', contact_email = null, contact_phone = null, address = null,
      logo_media_id = null, favicon_media_id = '00000000-0000-4000-8000-0000000240e4',
      instagram_url = null, facebook_url = null, youtube_url = null, tiktok_url = null, telegram_url = null,
      analytics_enabled = true, maintenance_mode = false
  where id = 1;

delete from public.cms_activity;

create function pg_temp.as_user(user_id text, method text default 'password')
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', json_build_object(
    'sub', user_id, 'role', 'authenticated',
    'amr', json_build_array(json_build_object('method', method, 'timestamp', 1797600000))
  )::text, true);
  execute 'set local role authenticated';
end;
$$;

-- Read as the owner of the table, whatever role the test is in.
create function pg_temp.settings()
returns public.cms_site_settings
language sql
security definer
as $$
  select * from public.cms_site_settings where id = 1;
$$;

create function pg_temp.revision()
returns bigint
language sql
security definer
as $$
  select revision from public.cms_site_settings where id = 1;
$$;

create function pg_temp.events()
returns integer
language sql
security definer
as $$
  select count(*)::integer from public.cms_activity where entity_type = 'settings';
$$;

-- Saves the stored values with `changes` applied (keys are column names, `logo`
-- for the logo), over the stored revision unless one is given.
create function pg_temp.save(changes jsonb default '{}', translations jsonb default '[]', rev bigint default null)
returns bigint
language plpgsql
as $$
declare
  s public.cms_site_settings := pg_temp.settings();
begin
  return public.cms_site_settings_save(
    coalesce(rev, s.revision),
    case when changes ? 'site_name' then changes ->> 'site_name' else s.site_name end,
    case when changes ? 'contact_email' then changes ->> 'contact_email' else s.contact_email end,
    case when changes ? 'contact_phone' then changes ->> 'contact_phone' else s.contact_phone end,
    case when changes ? 'address' then changes ->> 'address' else s.address end,
    case when changes ? 'logo' then (changes ->> 'logo')::uuid else s.logo_media_id end,
    case when changes ? 'instagram_url' then changes ->> 'instagram_url' else s.instagram_url end,
    case when changes ? 'facebook_url' then changes ->> 'facebook_url' else s.facebook_url end,
    case when changes ? 'youtube_url' then changes ->> 'youtube_url' else s.youtube_url end,
    case when changes ? 'tiktok_url' then changes ->> 'tiktok_url' else s.tiktok_url end,
    case when changes ? 'telegram_url' then changes ->> 'telegram_url' else s.telegram_url end,
    translations
  );
end;
$$;

-- The SQLSTATE of saving one social link ('ok' when it saves).
create function pg_temp.social_state(network text, url text)
returns text
language plpgsql
as $$
begin
  perform pg_temp.save(jsonb_build_object(network || '_url', url));
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;

grant execute on function pg_temp.as_user(text, text) to authenticated;
grant execute on function pg_temp.settings() to authenticated;
grant execute on function pg_temp.revision() to authenticated;
grant execute on function pg_temp.events() to authenticated;
grant execute on function pg_temp.save(jsonb, jsonb, bigint) to authenticated;
grant execute on function pg_temp.social_state(text, text) to authenticated;

-- Privileges --------------------------------------------------------------------------

select ok(
  not has_column_privilege('authenticated', 'public.cms_site_settings', 'site_name', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.cms_site_settings', 'contact_email', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.cms_site_settings', 'contact_phone', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.cms_site_settings', 'address', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.cms_site_settings', 'logo_media_id', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.cms_site_settings', 'favicon_media_id', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.cms_site_settings', 'instagram_url', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.cms_site_settings', 'telegram_url', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.cms_site_settings', 'revision', 'UPDATE'),
  'no direct update of the form fields or the revision'
);
select ok(
  has_column_privilege('authenticated', 'public.cms_site_settings', 'analytics_enabled', 'UPDATE')
    and has_column_privilege('authenticated', 'public.cms_site_settings', 'maintenance_mode', 'UPDATE'),
  'the analytics switch and the maintenance flag stay direct writes'
);
select table_privs_are('public', 'cms_site_settings', 'authenticated', array['SELECT'],
  'no table-wide write on the settings');
select table_privs_are('public', 'cms_site_settings_translations', 'authenticated', array['SELECT'],
  'authenticated only reads the translations');
select ok(
  not has_column_privilege('authenticated', 'public.cms_site_settings_translations', 'site_name', 'INSERT')
    and not has_column_privilege('authenticated', 'public.cms_site_settings_translations', 'site_name', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.cms_site_settings_translations', 'address', 'UPDATE'),
  'no direct insert or update of translations'
);
select policies_are('public', 'cms_site_settings_translations',
  array['cms_site_settings_translations_select_anon', 'cms_site_settings_translations_select_cms'],
  'the translations have read policies only');
select ok(
  has_function_privilege('authenticated', 'public.cms_site_settings_save(bigint, text, text, text, text, uuid, text, text, text, text, text, jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.cms_site_settings_save(bigint, text, text, text, text, uuid, text, text, text, text, text, jsonb)', 'execute')
    and not has_function_privilege('service_role', 'public.cms_site_settings_save(bigint, text, text, text, text, uuid, text, text, text, text, text, jsonb)', 'execute'),
  'only authenticated executes the save'
);
select ok(
  not has_function_privilege('authenticated', 'public.cms_site_settings_bump_revision()', 'execute')
    and not has_function_privilege('authenticated', 'public.cms_site_settings_translations_bump_revision()', 'execute'),
  'the revision triggers are not callable'
);

-- Who saves ---------------------------------------------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-0000000240c1');
select throws_ok($$ select pg_temp.save('{"site_name": "By editor"}') $$, '42501', null, 'an editor cannot save settings');
select throws_ok(
  $$ update public.cms_site_settings set site_name = 'Direct' where id = 1 $$,
  '42501', null, 'a direct update of the name is refused'
);
reset role;

select pg_temp.as_user('00000000-0000-4000-8000-0000000240d1');
select throws_ok($$ select pg_temp.save('{"site_name": "By nobody"}') $$, '42501', null, 'a user without a CMS role cannot save');
reset role;

select pg_temp.as_user('00000000-0000-4000-8000-0000000240a1', 'recovery');
select throws_ok($$ select pg_temp.save('{"site_name": "By recovery"}') $$, '42501', null, 'a recovery session cannot save');
reset role;

set local role anon;
select throws_ok(
  $$ select public.cms_site_settings_save(0, 'x', null, null, null, null, null, null, null, null, null, '[]') $$,
  '42501', null, 'anon cannot call the save'
);
reset role;

select is((pg_temp.settings()).site_name, 'Site 024', 'nothing was written by the refused calls');

select pg_temp.as_user('00000000-0000-4000-8000-0000000240b1');
select set_config('cms_test.rev', pg_temp.revision()::text, true);
select is(
  pg_temp.save('{"contact_phone": "+380 44 123 45 67", "address": "Main street 1\nKyiv"}'),
  current_setting('cms_test.rev')::bigint + 1,
  'an admin saves; the revision grows by one and is returned'
);
select results_eq(
  $$ select (s).contact_phone, (s).address from (select pg_temp.settings() s) x $$,
  $$ values ('+380 44 123 45 67'::text, E'Main street 1\nKyiv'::text) $$,
  'the values are stored as sent'
);
select is((pg_temp.settings()).favicon_media_id, '00000000-0000-4000-8000-0000000240e4'::uuid, 'the favicon is not touched');
reset role;

select pg_temp.as_user('00000000-0000-4000-8000-0000000240a1');
select lives_ok($$ select pg_temp.save('{"contact_email": "hello@example.test"}') $$, 'the owner saves');

-- Revision ----------------------------------------------------------------------------

select set_config('cms_test.rev', pg_temp.revision()::text, true);
select set_config('cms_test.events', pg_temp.events()::text, true);
select is(pg_temp.save(), current_setting('cms_test.rev')::bigint, 'a save without changes keeps the revision');
select is(pg_temp.events(), current_setting('cms_test.events')::integer, 'and writes no event');
select is(pg_temp.save('{"contact_email": ""}'), current_setting('cms_test.rev')::bigint + 1, 'clearing a field is a change');
select is((pg_temp.settings()).contact_email, null, 'an empty string is stored as null');

select throws_ok(
  $$ select pg_temp.save('{"site_name": "Stale"}', '[]', 0) $$,
  'CMSCH', null, 'a stale revision is refused'
);
select throws_ok(
  $$ select public.cms_site_settings_save(null, 'x', null, null, null, null, null, null, null, null, null, '[]') $$,
  '22023', null, 'a null revision is refused'
);
select throws_ok(
  $$ select pg_temp.save('{"site_name": "Negative"}', '[]', -1) $$,
  '22023', null, 'a negative revision is refused'
);
select throws_ok($$ select pg_temp.save('{"site_name": "   "}') $$, '22023', null, 'an empty name is refused');

-- The switch and the flag are not fields of the form.
select pg_temp.save('{"instagram_url": "https://instagram.com/site024"}');
select set_config('cms_test.rev', pg_temp.revision()::text, true);
update public.cms_site_settings set analytics_enabled = false where id = 1;
update public.cms_site_settings set maintenance_mode = true where id = 1;
select results_eq(
  $$ select (s).analytics_enabled, (s).maintenance_mode, (s).revision from (select pg_temp.settings() s) x $$,
  $$ values (false, true, current_setting('cms_test.rev')::bigint) $$,
  'the owner switches analytics with social links set; neither it nor maintenance moves the revision'
);
reset role;

select pg_temp.as_user('00000000-0000-4000-8000-0000000240b1');
select throws_ok(
  $$ update public.cms_site_settings set analytics_enabled = true where id = 1 $$,
  '42501', null, 'analytics stays the owner''s'
);
reset role;

-- Translations ------------------------------------------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-0000000240b1');
select set_config('cms_test.rev', pg_temp.revision()::text, true);
select is(
  pg_temp.save('{}', '[{"locale": "uk", "site_name": "Сайт", "address": "Київ"}, {"locale": "de", "site_name": "", "address": "Kiew"}]'),
  current_setting('cms_test.rev')::bigint + 2,
  'two translations move the revision, a hidden language included'
);
reset role;
select results_eq(
  $$ select locale::text, site_name, address from public.cms_site_settings_translations order by 1 $$,
  $$ values ('de'::text, ''::text, 'Kiew'::text), ('uk', 'Сайт', 'Київ') $$,
  'both translations are stored'
);

select pg_temp.as_user('00000000-0000-4000-8000-0000000240b1');
select set_config('cms_test.rev', pg_temp.revision()::text, true);
select is(
  pg_temp.save('{}', '[{"locale": "uk", "site_name": "Сайт", "address": "Київ"}]'),
  current_setting('cms_test.rev')::bigint,
  'saving the same translation again keeps the revision'
);
select is(
  pg_temp.save('{}', '[{"locale": "uk", "site_name": "", "address": ""}, {"locale": "de", "site_name": "", "address": ""}]'),
  current_setting('cms_test.rev')::bigint + 2,
  'clearing translations is a change'
);
select is(
  pg_temp.save('{}', '[{"locale": "uk", "site_name": "", "address": ""}]'),
  current_setting('cms_test.rev')::bigint + 2,
  'an empty translation of an empty language changes nothing'
);

select throws_ok(
  $$ select pg_temp.save('{}', '[{"locale": "en", "site_name": "Default", "address": ""}]') $$,
  '22023', null, 'the default language has no translation'
);
select throws_ok(
  $$ select pg_temp.save('{}', '[{"locale": "uk", "site_name": "a", "address": ""}, {"locale": "uk", "site_name": "b", "address": ""}]') $$,
  '22023', null, 'a language sent twice is refused'
);
select throws_ok(
  $$ select pg_temp.save('{}', '{"locale": "uk"}') $$,
  '22023', null, 'translations must be an array'
);
select throws_ok(
  $$ select pg_temp.save('{}', '[{"locale": "uk", "site_name": 1, "address": ""}]') $$,
  '22023', null, 'a translation has string values'
);

select set_config('cms_test.rev', pg_temp.revision()::text, true);
select throws_ok(
  $$ select pg_temp.save('{"contact_phone": "+1 555"}', '[{"locale": "fr", "site_name": "Site", "address": ""}]') $$,
  'CMSCH', null, 'a language that no longer exists is a change of the settings'
);
select throws_ok(
  $$ select pg_temp.save('{"contact_phone": "+1 555"}', jsonb_build_array(jsonb_build_object('locale', 'uk', 'site_name', 'Сайт', 'address', repeat('a', 1001)))) $$,
  '23514', null, 'a translation the table refuses fails the save'
);
select results_eq(
  $$ select (s).contact_phone, (s).revision from (select pg_temp.settings() s) x $$,
  $$ values ('+380 44 123 45 67'::text, current_setting('cms_test.rev')::bigint) $$,
  'nothing of a failed save is kept'
);
reset role;

-- Logo --------------------------------------------------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-0000000240b1');
select throws_ok(
  $$ select pg_temp.save('{"logo": "00000000-0000-4000-8000-0000000240e3"}') $$,
  'P0002', null, 'a deleted file cannot become the logo'
);
select throws_ok(
  $$ select pg_temp.save('{"logo": "00000000-0000-4000-8000-0000000240ff"}') $$,
  'P0002', null, 'a missing file cannot become the logo'
);
select lives_ok(
  $$ select pg_temp.save('{"logo": "00000000-0000-4000-8000-0000000240e1"}') $$,
  'a live file becomes the logo'
);
reset role;
update public.cms_media set deleted_at = now() where id = '00000000-0000-4000-8000-0000000240e1';
select pg_temp.as_user('00000000-0000-4000-8000-0000000240b1');
select lives_ok(
  $$ select pg_temp.save('{"contact_phone": "+380 44 000 00 00"}') $$,
  'a stored logo deleted meanwhile does not block the other fields'
);
select lives_ok(
  $$ select pg_temp.save('{"logo": null}') $$,
  'the logo can be removed'
);
reset role;

-- Social links ------------------------------------------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-0000000240b1');
select results_eq(
  $$ select n, u, pg_temp.social_state(n, u) from (values
       ('instagram', 'https://instagram.com/ranok'),
       ('instagram', 'https://www.instagram.com/ranok/'),
       ('facebook', 'https://www.facebook.com/profile.php?id=100'),
       ('facebook', 'https://m.facebook.com/ranok'),
       ('facebook', 'https://fb.com/ranok'),
       ('youtube', 'https://www.youtube.com/@ranok'),
       ('youtube', 'https://youtu.be/dQw4w9WgXcQ'),
       ('youtube', 'https://m.youtube.com/watch?v=abc#t=1'),
       ('tiktok', 'https://www.tiktok.com/@ranok'),
       ('telegram', 'https://t.me/ranok'),
       ('telegram', 'https://telegram.me/+invite')
     ) as v (n, u) $$,
  $$ select n, u, 'ok' from (values
       ('instagram', 'https://instagram.com/ranok'),
       ('instagram', 'https://www.instagram.com/ranok/'),
       ('facebook', 'https://www.facebook.com/profile.php?id=100'),
       ('facebook', 'https://m.facebook.com/ranok'),
       ('facebook', 'https://fb.com/ranok'),
       ('youtube', 'https://www.youtube.com/@ranok'),
       ('youtube', 'https://youtu.be/dQw4w9WgXcQ'),
       ('youtube', 'https://m.youtube.com/watch?v=abc#t=1'),
       ('tiktok', 'https://www.tiktok.com/@ranok'),
       ('telegram', 'https://t.me/ranok'),
       ('telegram', 'https://telegram.me/+invite')
     ) as v (n, u) $$,
  'links of the networks'' own domains save'
);
select results_eq(
  $$ select u, pg_temp.social_state('instagram', u) from (values
       ('http://instagram.com/ranok'),
       ('https://instagram.com.evil.com/ranok'),
       ('https://instagram.com@evil.com/ranok'),
       ('https://evil.com/instagram.com/ranok'),
       ('https://instagram.com:443/ranok'),
       ('https://instagram.com/ran ok'),
       ('https://instagram.com/'),
       ('https://instagram.com'),
       ('https://instagram.com//evil.com'),
       ('https://instagram.com/?next=evil'),
       ('https://instagram.com/#ranok'),
       ('https://INSTAGRAM.com/ranok'),
       ('https://facebook.com/ranok'),
       ('javascript:alert(1)'),
       ('https://instagram.com/"onmouseover'),
       ('https://instagram.com/' || repeat('a', 500))
     ) as v (u) $$,
  $$ select u, '23514' from (values
       ('http://instagram.com/ranok'),
       ('https://instagram.com.evil.com/ranok'),
       ('https://instagram.com@evil.com/ranok'),
       ('https://evil.com/instagram.com/ranok'),
       ('https://instagram.com:443/ranok'),
       ('https://instagram.com/ran ok'),
       ('https://instagram.com/'),
       ('https://instagram.com'),
       ('https://instagram.com//evil.com'),
       ('https://instagram.com/?next=evil'),
       ('https://instagram.com/#ranok'),
       ('https://INSTAGRAM.com/ranok'),
       ('https://facebook.com/ranok'),
       ('javascript:alert(1)'),
       ('https://instagram.com/"onmouseover'),
       ('https://instagram.com/' || repeat('a', 500))
     ) as v (u) $$,
  'anything else is refused by the table'
);
select is(
  pg_temp.social_state('instagram', ''),
  'ok',
  'an empty link removes it'
);
select is((pg_temp.settings()).instagram_url, null, 'and is stored as null');
select throws_ok(
  $$ select pg_temp.save(jsonb_build_object('address', repeat('a', 1001))) $$,
  '23514', null, 'an address over 1000 characters is refused'
);
reset role;

-- Activity ----------------------------------------------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-0000000240b1');
select set_config('cms_test.events', pg_temp.events()::text, true);
select pg_temp.save('{"telegram_url": "https://t.me/site024", "address": "Lviv"}');
reset role;
select results_eq(
  $$ select c ->> 'field', c ? 'to'
       from (select details from public.cms_activity where entity_type = 'settings' order by created_at desc, id desc limit 1) e,
            jsonb_array_elements(e.details -> 'changes') c
       order by 1 $$,
  $$ values ('address', false), ('telegram', false) $$,
  'a save logs the changed fields, without values'
);
select is(
  (select count(*)::integer from public.cms_activity where entity_type = 'settings'),
  current_setting('cms_test.events')::integer + 1,
  'one event per save of the record'
);

select * from finish();

rollback;
