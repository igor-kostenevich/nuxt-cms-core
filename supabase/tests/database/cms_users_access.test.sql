-- 015 Users & Access as PostgreSQL enforces it: `npm run test:db`.
-- Who may manage the team, the invitation lifecycle (create, renew, cancel,
-- finalize), the approval code, the last active owner and the visibility of
-- the team's Activity. Self-contained: own users, one transaction, rolled back.
-- Concurrent sessions: cms_users_access_concurrency.test.sql.

begin;

create extension if not exists pgtap with schema extensions;

select plan(57);

-- Fixture ------------------------------------------------------------------------------

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-0000000150a1', 'owner-015@example.test'),
  ('00000000-0000-4000-8000-0000000150a2', 'owner2-015@example.test'),
  ('00000000-0000-4000-8000-0000000150b1', 'admin-015@example.test'),
  ('00000000-0000-4000-8000-0000000150e1', 'editor-015@example.test'),
  ('00000000-0000-4000-8000-0000000150c1', 'customer-015@example.test');

insert into public.cms_users (user_id, role, status)
values
  ('00000000-0000-4000-8000-0000000150a1', 'owner', 'active'),
  ('00000000-0000-4000-8000-0000000150a2', 'owner', 'active'),
  ('00000000-0000-4000-8000-0000000150b1', 'admin', 'active'),
  ('00000000-0000-4000-8000-0000000150e1', 'editor', 'active');

create function pg_temp.as_user(user_id uuid)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', user_id, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end;
$$;

-- The server hashes the token itself (sha256, hex) before calling the database.
create function pg_temp.h(token text)
returns text
language sql
as $$ select encode(extensions.digest(token, 'sha256'), 'hex') $$;

create function pg_temp.as_owner()
returns void
language sql
as $$ select pg_temp.as_user('00000000-0000-4000-8000-0000000150a1') $$;

-- Who may manage ---------------------------------------------------------------------------

set local role anon;
select throws_ok($$ select * from public.cms_users_overview() $$, '42501', null, 'anon cannot list the team');

reset role;
select pg_temp.as_user('00000000-0000-4000-8000-0000000150b1');
select throws_ok($$ select * from public.cms_users_overview() $$, '42501', null, 'an admin cannot list the team');
select throws_ok($$ select * from public.cms_invitation_create('x-015@example.test', 'editor') $$, '42501', null, 'an admin cannot invite');
select is((select pending + invited from public.cms_users_waiting()), 0, 'the badge counts nothing without users.manage');

reset role;
select pg_temp.as_user('00000000-0000-4000-8000-0000000150e1');
select throws_ok($$ select public.cms_user_set_role('00000000-0000-4000-8000-0000000150b1', 'editor') $$, '42501', null, 'an editor cannot change a role');
select throws_ok($$ select * from public.cms_invitations $$, '42501', null, 'invitations are not readable by clients');
select throws_ok($$ select approval_code from public.cms_users $$, '42501', null, 'the approval code column is not readable by clients');
select throws_ok($$ select * from public.cms_invitation_inspect(repeat('0', 64)) $$, '42501', null, 'inspect is for the server only');
select throws_ok($$ select public.cms_member_status('00000000-0000-4000-8000-0000000150e1') $$, '42501', null, 'the membership check is for the server only');
select throws_ok($$ select public.cms_invitation_finalize(repeat('0', 64), '00000000-0000-4000-8000-0000000150e1', 'X') $$, '42501', null, 'finalize is for the server only');

-- Invite ------------------------------------------------------------------------------------

reset role;
select pg_temp.as_owner();

-- Whatever else the database holds, this run counts from here.
select set_config('cms_test.pending0', (select pending::text from public.cms_users_waiting()), true);
select set_config('cms_test.token', (select token from public.cms_invitation_create('  New-015@Example.TEST ', 'editor')), true);
select ok(length(current_setting('cms_test.token')) >= 43, 'an invitation returns its token once');
select is(
  (select status || ':' || email || ':' || role from public.cms_users_overview() where kind = 'invitation' and email = 'new-015@example.test'),
  'invited:new-015@example.test:editor',
  'the invitation is in the list, the email normalised'
);
select throws_ok($$ select * from public.cms_invitation_create('editor-015@example.test', 'admin') $$, 'CMSAM', null, 'a member is not invited again');
select throws_ok($$ select * from public.cms_invitation_create('new-015@example.test', 'boss') $$, '22023', null, 'an unknown role is refused');

-- Inviting the same email again replaces the link and the role.
select set_config('cms_test.old_token', current_setting('cms_test.token'), true);
select set_config('cms_test.token', (select token from public.cms_invitation_create('new-015@example.test', 'admin')), true);
select is((select count(*)::int from public.cms_users_overview() where kind = 'invitation' and email = 'new-015@example.test'), 1, 'one open invitation per email');

-- Acceptance (service role) -----------------------------------------------------------------

reset role;
set local role service_role;

select is(
  (select count(*)::int from public.cms_invitation_inspect(pg_temp.h(current_setting('cms_test.old_token')))),
  0,
  'the replaced link no longer opens the invitation'
);
select is(
  (select email || ':' || role || ':' || expired::text || ':' || account_exists::text
     from public.cms_invitation_inspect(pg_temp.h(current_setting('cms_test.token')))),
  'new-015@example.test:admin:false:false',
  'inspect shows the email, the role and that no account exists yet'
);

reset role;
insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000150d1', 'new-015@example.test');
set local role service_role;

select throws_ok(
  format($$ select public.cms_invitation_finalize(%L, '00000000-0000-4000-8000-0000000150d1', 'X') $$,
    pg_temp.h(current_setting('cms_test.old_token'))),
  'CMSIN', null, 'the replaced token cannot finalize'
);
select throws_ok(
  format($$ select public.cms_invitation_finalize(%L, '00000000-0000-4000-8000-0000000150c1', 'X') $$,
    pg_temp.h(current_setting('cms_test.token'))),
  'CMSIN', null, 'an account with another email cannot take the invitation'
);
select throws_ok(
  format($$ select public.cms_invitation_finalize(%L, '00000000-0000-4000-8000-0000000150d1', '  ') $$,
    pg_temp.h(current_setting('cms_test.token'))),
  '22023', null, 'a name is required'
);
select is(
  public.cms_invitation_finalize(pg_temp.h(current_setting('cms_test.token')), '00000000-0000-4000-8000-0000000150d1', '  Olena  '),
  'pending',
  'accepting makes a pending membership'
);
select is(
  public.cms_invitation_finalize(pg_temp.h(current_setting('cms_test.token')), '00000000-0000-4000-8000-0000000150d1', 'Olena'),
  'pending',
  'a repeat after success is idempotent'
);

reset role;
select is(
  (select status || ':' || role || ':' || display_name from public.cms_users where user_id = '00000000-0000-4000-8000-0000000150d1'),
  'pending:admin:Olena',
  'the membership waits with the invited role and the trimmed name'
);
select is((select count(*)::int from public.cms_invitations where email = 'new-015@example.test'), 0, 'the invitation is used up');
select is(
  (select actor_id::text || ':' || action from public.cms_activity where entity_type = 'user' and action = 'join' and entity_id = '00000000-0000-4000-8000-0000000150d1'),
  '00000000-0000-4000-8000-0000000150d1:join',
  'Activity records the person joining as the actor'
);
select ok(
  not exists (select 1 from public.cms_activity a where a.entity_type = 'user' and a.details::text ~ '[0-9]{6}'),
  'no event carries the approval code'
);

-- Pending member ----------------------------------------------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-0000000150d1');
select ok(not public.cms_can('pages.edit'), 'a pending member has no privileges');
select ok((select approval_code ~ '^[0-9]{6}$' from public.cms_my_access()), 'the person sees their own code');
select set_config('cms_test.code', (select approval_code from public.cms_my_access()), true);
select set_config('cms_test.code', public.cms_my_access_new_code(), true);
select is((select approval_code from public.cms_my_access()), current_setting('cms_test.code'), 'a new code replaces the old one');

reset role;
select pg_temp.as_owner();
select ok(
  not exists (select 1 from public.cms_users_overview() o where to_jsonb(o)::text ~ current_setting('cms_test.code')),
  'the list never shows the code'
);
select is((select pending from public.cms_users_waiting()), current_setting('cms_test.pending0')::int + 1, 'the owner sees one more person waiting');
select throws_ok($$ select public.cms_user_set_status('00000000-0000-4000-8000-0000000150d1', 'active') $$, 'CMSST', null, 'a pending member is not activated without the code');

select is(public.cms_user_approve('00000000-0000-4000-8000-0000000150d1', 'editor', '000000x'), 'invalid_code', 'a wrong code is refused');
select is(public.cms_user_approve('00000000-0000-4000-8000-0000000150d1', 'editor', '000000x'), 'invalid_code', 'second wrong code');
select is(public.cms_user_approve('00000000-0000-4000-8000-0000000150d1', 'editor', '000000x'), 'invalid_code', 'third wrong code');
select is(public.cms_user_approve('00000000-0000-4000-8000-0000000150d1', 'editor', '000000x'), 'invalid_code', 'fourth wrong code');
select is(public.cms_user_approve('00000000-0000-4000-8000-0000000150d1', 'editor', '000000x'), 'code_changed', 'the fifth changes the code');
select is(
  public.cms_user_approve('00000000-0000-4000-8000-0000000150d1', 'editor', current_setting('cms_test.code')),
  'invalid_code',
  'the old code no longer works after the change'
);

reset role;
select set_config('cms_test.code', (select approval_code from public.cms_users where user_id = '00000000-0000-4000-8000-0000000150d1'), true);
select pg_temp.as_owner();
select is(
  public.cms_user_approve('00000000-0000-4000-8000-0000000150d1', 'editor', current_setting('cms_test.code')),
  'approved',
  'the right code opens access with the chosen role'
);

reset role;
select pg_temp.as_user('00000000-0000-4000-8000-0000000150d1');
select ok(public.cms_can('pages.edit') and not public.cms_can('pages.publish'), 'the new member has the editor rights');
select is((select approval_code from public.cms_my_access()), null, 'an active member has no code');

-- Managing members --------------------------------------------------------------------------

reset role;
select pg_temp.as_owner();
select throws_ok($$ select public.cms_user_set_role('00000000-0000-4000-8000-0000000150a1', 'editor') $$, 'CMSSE', null, 'the owner cannot change their own role');
select throws_ok($$ select public.cms_user_remove('00000000-0000-4000-8000-0000000150a1') $$, 'CMSSE', null, 'nor remove their own access');

select lives_ok($$ select public.cms_user_set_status('00000000-0000-4000-8000-0000000150e1', 'disabled') $$, 'the owner suspends an editor');
reset role;
select pg_temp.as_user('00000000-0000-4000-8000-0000000150e1');
select ok(not public.cms_can('pages.edit'), 'a suspended member loses the rights at once');

reset role;
select pg_temp.as_owner();
select lives_ok($$ select public.cms_user_remove('00000000-0000-4000-8000-0000000150e1') $$, 'the owner removes access');
reset role;
select is((select count(*)::int from auth.users where id = '00000000-0000-4000-8000-0000000150e1'), 1, 'removing access keeps the auth account');

-- Cancelled and expired invitations ---------------------------------------------------------

select pg_temp.as_owner();
select set_config('cms_test.token', (select token from public.cms_invitation_create('late-015@example.test', 'editor')), true);
select public.cms_invitation_cancel((select id::uuid from public.cms_users_overview() where kind = 'invitation' and email = 'late-015@example.test'));
reset role;
insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000150d2', 'late-015@example.test');
set local role service_role;
select throws_ok(
  format($$ select public.cms_invitation_finalize(%L, '00000000-0000-4000-8000-0000000150d2', 'Late') $$,
    pg_temp.h(current_setting('cms_test.token'))),
  'CMSIN', null, 'a cancelled invitation cannot be accepted'
);

reset role;
select pg_temp.as_owner();
select set_config('cms_test.token', (select token from public.cms_invitation_create('late-015@example.test', 'editor')), true);
reset role;
update public.cms_invitations set expires_at = now() - interval '1 minute' where email = 'late-015@example.test';
set local role service_role;
select throws_ok(
  format($$ select public.cms_invitation_finalize(%L, '00000000-0000-4000-8000-0000000150d2', 'Late') $$,
    pg_temp.h(current_setting('cms_test.token'))),
  'CMSIN', null, 'an expired invitation cannot be accepted'
);
reset role;
select pg_temp.as_owner();
select is(
  (select status from public.cms_users_overview() where kind = 'invitation' and email = 'late-015@example.test'),
  'expired',
  'the list shows the invitation as expired'
);

-- The last active owner ----------------------------------------------------------------------

reset role;
-- Only this run's two owners stay active (rolled back at the end).
update public.cms_users set status = 'disabled'
  where role = 'owner' and user_id not in ('00000000-0000-4000-8000-0000000150a1', '00000000-0000-4000-8000-0000000150a2');

select pg_temp.as_owner();
select lives_ok($$ select public.cms_user_set_role('00000000-0000-4000-8000-0000000150a2', 'admin') $$, 'a second owner can be demoted');

reset role;
select throws_ok(
  $$ update public.cms_users set status = 'disabled' where user_id = '00000000-0000-4000-8000-0000000150a1' $$,
  'CMSLO', null, 'the last active owner cannot be suspended, not even directly'
);
select throws_ok(
  $$ delete from auth.users where id = '00000000-0000-4000-8000-0000000150a1' $$,
  'CMSLO', null, 'nor lose access through the cascade from a deleted account'
);

-- Activity of the team is the owner's -------------------------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-0000000150b1');
select is((select count(*)::int from public.cms_activity where entity_type = 'user'), 0, 'an admin does not see events about the team');
reset role;
select pg_temp.as_owner();
select ok((select count(*) from public.cms_activity where entity_type = 'user') > 0, 'the owner sees them');

-- Rate limit ---------------------------------------------------------------------------------

reset role;
insert into public.cms_activity (actor_id, action, entity_type, entity_id, entity_label)
  select '00000000-0000-4000-8000-0000000150a1', 'invite', 'user', gen_random_uuid()::text, 'x' from generate_series(1, 30);
select pg_temp.as_owner();
select throws_ok($$ select * from public.cms_invitation_create('many-015@example.test', 'editor') $$, 'CMSRL', null, 'invitations are rate limited');
select throws_ok(
  format($$ select * from public.cms_invitation_renew(%L) $$, (select id from public.cms_users_overview() where kind = 'invitation' and email = 'late-015@example.test')),
  'CMSRL', null, 'a new link for an invitation counts against the same limit'
);

select * from finish();

rollback;
