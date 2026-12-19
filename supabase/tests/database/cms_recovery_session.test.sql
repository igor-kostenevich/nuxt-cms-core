-- 023 fix X-1: a session made by a password recovery link (AMR `recovery`) has
-- no CMS privileges (cms_recovery_session). `npm run test:db`.
-- Self-contained: own users, one transaction, rolled back.

begin;

create extension if not exists pgtap with schema extensions;

select plan(10);

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-0000000232a1', 'owner-023r@example.test'),
  ('00000000-0000-4000-8000-0000000232f1', 'pending-023r@example.test');

insert into public.cms_users (user_id, role, status, display_name, approval_code)
values
  ('00000000-0000-4000-8000-0000000232a1', 'owner', 'active', 'Owner', null),
  ('00000000-0000-4000-8000-0000000232f1', 'editor', 'pending', 'Waiting', '123456');

create function pg_temp.as_session(user_id uuid, method text)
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

-- An ordinary sign-in of the owner: privileges as before.
select pg_temp.as_session('00000000-0000-4000-8000-0000000232a1', 'password');
select ok(not public.cms_recovery_session(), 'a password session is not a recovery session');
select ok(public.cms_can('users.manage'), 'the owner signed in with a password may manage users');
select is((select count(*)::int from public.cms_my_access()), 1, 'the owner reads their own access');

-- The same owner through a recovery link: nothing.
reset role;
select pg_temp.as_session('00000000-0000-4000-8000-0000000232a1', 'recovery');
select ok(public.cms_recovery_session(), 'a recovery session is recognised');
select ok(not public.cms_can('users.manage'), 'a recovery session of the owner has no CMS permission');
select ok(not public.cms_can('pages.edit'), 'not even pages.edit');
select is((select count(*)::int from public.cms_my_access()), 0, 'a recovery session reads no membership');
select throws_ok($$ select public.cms_my_name_set('Changed') $$, 'CMSST', null, 'a recovery session cannot change the name');
select throws_ok($$ select public.cms_page_lock_acquire('home') $$, '42501', null, 'a recovery session cannot take a content lock');

reset role;
select pg_temp.as_session('00000000-0000-4000-8000-0000000232f1', 'recovery');
select throws_ok($$ select public.cms_my_access_new_code() $$, 'CMSST', null, 'a recovery session gets no new approval code');

select * from finish();

rollback;
