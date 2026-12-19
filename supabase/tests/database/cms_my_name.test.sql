-- 023 «My account»: a member changes their own name (cms_my_name_set, C-137).
-- `npm run test:db`. Self-contained: own users, one transaction, rolled back.
-- Concurrent suspension: cms_my_name_concurrency.test.sql.

begin;

create extension if not exists pgtap with schema extensions;

select plan(50);

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-0000000230a1', 'owner-023t@example.test'),
  ('00000000-0000-4000-8000-0000000230e1', 'editor-023t@example.test'),
  ('00000000-0000-4000-8000-0000000230e2', 'other-023t@example.test'),
  ('00000000-0000-4000-8000-0000000230f1', 'pending-023t@example.test'),
  ('00000000-0000-4000-8000-0000000230d2', 'disabled-023t@example.test'),
  ('00000000-0000-4000-8000-0000000230c1', 'customer-023t@example.test');

insert into public.cms_users (user_id, role, status, display_name, approval_code)
values
  ('00000000-0000-4000-8000-0000000230a1', 'owner', 'active', 'Owner', null),
  ('00000000-0000-4000-8000-0000000230e1', 'editor', 'active', null, null),
  ('00000000-0000-4000-8000-0000000230e2', 'editor', 'active', 'Other', null),
  ('00000000-0000-4000-8000-0000000230f1', 'editor', 'pending', 'Waiting', '123456'),
  ('00000000-0000-4000-8000-0000000230d2', 'editor', 'disabled', 'Paused', null);

create function pg_temp.as_user(user_id uuid)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', user_id, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end;
$$;

create function pg_temp.member(user_id uuid)
returns text
language sql
security definer
as $$ select role || '/' || status || '/' || coalesce(display_name, '∅') from public.cms_users where cms_users.user_id = member.user_id $$;

-- Who may call -------------------------------------------------------------------------------

set local role anon;
select throws_ok($$ select public.cms_my_name_set('Anon') $$, '42501', null, 'anon cannot set a name');

reset role;
select pg_temp.as_user('00000000-0000-4000-8000-0000000230c1');
select throws_ok($$ select public.cms_my_name_set('Customer') $$, 'CMSST', null, 'an account without a membership cannot set a name');

reset role;
select pg_temp.as_user('00000000-0000-4000-8000-0000000230f1');
select throws_ok($$ select public.cms_my_name_set('New') $$, 'CMSST', null, 'a waiting member cannot set a name');
select throws_ok($$ select public.cms_my_name_set('Waiting') $$, 'CMSST', null, 'a waiting member is refused even when the name would not change');

reset role;
select pg_temp.as_user('00000000-0000-4000-8000-0000000230d2');
select throws_ok($$ select public.cms_my_name_set('New') $$, 'CMSST', null, 'a suspended member cannot set a name');
select throws_ok($$ select public.cms_my_name_set('Paused') $$, 'CMSST', null, 'a suspended member is refused even when the name would not change');

-- The own row, the name only ----------------------------------------------------------------------

reset role;
select pg_temp.as_user('00000000-0000-4000-8000-0000000230e1');
select is(public.cms_my_name_set('  Olena Kovalenko  '), 'Olena Kovalenko', 'the name is saved trimmed and returned');

reset role;
select is(pg_temp.member('00000000-0000-4000-8000-0000000230e1'), 'editor/active/Olena Kovalenko', 'only the name changed: role and status stay');
select is(pg_temp.member('00000000-0000-4000-8000-0000000230e2'), 'editor/active/Other', 'another member is untouched');

select pg_temp.as_user('00000000-0000-4000-8000-0000000230e1');
select is(public.cms_my_name_set('Olena Kovalenko'), 'Olena Kovalenko', 'the same name again succeeds');
select throws_ok($$ update public.cms_users set display_name = 'Direct' where user_id = auth.uid() $$, '42501', null, 'the table is not writable directly');

-- Values --------------------------------------------------------------------------------------------

select throws_ok($$ select public.cms_my_name_set(null) $$, '22023', null, 'null is refused');
select throws_ok($$ select public.cms_my_name_set('') $$, '22023', null, 'an empty name is refused');
select throws_ok($$ select public.cms_my_name_set('    ') $$, '22023', null, 'spaces only are refused');
select is(public.cms_my_name_set(repeat('я', 80)), repeat('я', 80), '80 characters (Cyrillic) are accepted');
select throws_ok(format($$ select public.cms_my_name_set(%L) $$, repeat('a', 81)), '23514', null, '81 characters are refused');
select is(public.cms_my_name_set('Олена 🌿'), 'Олена 🌿', 'Cyrillic and emoji are accepted');
select throws_ok($$ select public.cms_my_name_set(E'Tab\there') $$, '23514', null, 'a tab inside is refused');
select throws_ok($$ select public.cms_my_name_set(E'Line\nbreak') $$, '23514', null, 'a line break is refused');
select throws_ok($$ select public.cms_my_name_set(E'\tLead') $$, '23514', null, 'a leading tab is not trimmed: refused as a control character');
select throws_ok($$ select public.cms_my_name_set(E'Bell\u0085') $$, '23514', null, 'a C1 control character is refused');

-- Invisible or direction-changing names (cms_users_display_name_guard, 023 X-3).
select throws_ok($$ select public.cms_my_name_set(E'Bob\u202Eevil') $$, '23514', null, 'a bidi override is refused');
select throws_ok($$ select public.cms_my_name_set(E'\u2068Bob\u2069') $$, '23514', null, 'bidi isolates are refused');
select throws_ok($$ select public.cms_my_name_set(E'\u200B') $$, '23514', null, 'a zero-width-only name is refused');
select throws_ok($$ select public.cms_my_name_set(E'\u00A0\u00A0') $$, '23514', null, 'a name of no-break spaces only is refused');
select throws_ok($$ select public.cms_my_name_set(E'\u00A0Bob') $$, '23514', null, 'a no-break space at the edge is refused');
select throws_ok($$ select public.cms_my_name_set(E'\uFEFFBob') $$, '23514', null, 'a BOM is refused');

-- Names that show as nothing (cms_display_name_ok, 023 X-7).
select throws_ok($$ select public.cms_my_name_set(E'\u3164') $$, '23514', null, 'a Hangul filler alone is refused');
select throws_ok($$ select public.cms_my_name_set(E'\u115F\u1160') $$, '23514', null, 'Hangul choseong / jungseong fillers alone are refused');
select throws_ok($$ select public.cms_my_name_set(E'\uFFA0') $$, '23514', null, 'a halfwidth Hangul filler alone is refused');
select throws_ok($$ select public.cms_my_name_set(E'\u2800') $$, '23514', null, 'a Braille blank alone is refused');
select throws_ok($$ select public.cms_my_name_set(E'\uFE0F') $$, '23514', null, 'a variation selector alone is refused');
select throws_ok($$ select public.cms_my_name_set(E'\U000E0041') $$, '23514', null, 'a tag character alone is refused');
select throws_ok($$ select public.cms_my_name_set(E'Bob\u3164') $$, '23514', null, 'a filler at the end is refused');
select throws_ok($$ select public.cms_my_name_set(E'\uFE0FBob') $$, '23514', null, 'a variation selector at the start is refused');
select is(public.cms_my_name_set(E'Ann \u2764\uFE0F'), E'Ann \u2764\uFE0F', 'an emoji ending with a variation selector is accepted');
-- One meaningful visible character; Default_Ignorable_Code_Point as a whole (023 X-8).
select throws_ok($$ select public.cms_my_name_set(E'\u061C') $$, '23514', null, 'an Arabic letter mark alone is refused');
select throws_ok($$ select public.cms_my_name_set(E'\u061CBob') $$, '23514', null, 'an Arabic letter mark at the start is refused');
select throws_ok($$ select public.cms_my_name_set(E'a\uFFF9b') $$, '23514', null, 'an interlinear annotation control is refused anywhere');
select throws_ok($$ select public.cms_my_name_set(E'\U00013430') $$, '23514', null, 'a hieroglyph format control alone is refused');
select is(
  public.cms_my_name_set(E'\u0639\u0644\u064A\u061C\u0645\u062D\u0645\u062F'),
  E'\u0639\u0644\u064A\u061C\u0645\u062D\u0645\u062F',
  'an Arabic letter mark inside an Arabic name is accepted'
);
select is(
  public.cms_my_name_set(E'Dana \U0001F3F4\U000E0067\U000E0062\U000E0073\U000E0063\U000E0074\U000E007F'),
  E'Dana \U0001F3F4\U000E0067\U000E0062\U000E0073\U000E0063\U000E0074\U000E007F',
  'a subdivision flag (tag sequence) at the end is accepted'
);
select is(public.cms_my_name_set(E'\u0410\u043D\u043D\u0430\u0301'), E'\u0410\u043D\u043D\u0430\u0301', 'a combining accent is accepted');
select is(public.cms_my_name_set(E'👨\u200D👩\u200D👧'), E'👨\u200D👩\u200D👧', 'an emoji sequence with joiners is accepted');
select is(public.cms_my_name_set(E'می\u200Cخواهم'), E'می\u200Cخواهم', 'a joiner inside a Persian name is accepted');
select is(public.cms_my_name_set('Олена 🌿'), 'Олена 🌿', 'an ordinary name again');

reset role;
select is(pg_temp.member('00000000-0000-4000-8000-0000000230e1'), 'editor/active/Олена 🌿', 'a refused value left the last saved name');

-- An older name that breaks the new rule does not block the owner's changes of that member.
set local session_replication_role = replica;
update public.cms_users set display_name = E'Old\u202Ename' where user_id = '00000000-0000-4000-8000-0000000230e2';
set local session_replication_role = origin;
update public.cms_users set role = 'admin' where user_id = '00000000-0000-4000-8000-0000000230e2';
select is(pg_temp.member('00000000-0000-4000-8000-0000000230e2'), E'admin/active/Old\u202Ename', 'a role change of a member with an older name still works');

-- The owner's name and the last-owner trigger ----------------------------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-0000000230a1');
select is(public.cms_my_name_set('Site owner'), 'Site owner', 'the owner changes their name (the last-owner trigger lets it pass)');

reset role;
select is(
  (select count(*)::int from public.cms_activity where entity_id like '00000000-0000-4000-8000-0000000230%'),
  0,
  'a name change writes no Activity'
);

select * from finish();

rollback;
