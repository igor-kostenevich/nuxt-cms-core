-- 015 Users & Access under concurrent sessions: `npm run test:db`.
--
-- Real sessions over dblink (see cms_texts_concurrency.test.sql for why TCP and
-- a password). Their rows commit, so the run uses only its own fixtures: users
-- `…0151xx` (three owners and an invited person), invitations
-- `*-015cc@example.test` and their events, removed at the start and at the end.
-- The site's own users are never changed (C-5).
--
--   1. Two owners demote each other at the same time (X-2): the changes of the
--      team are serialised, the second sees it is no longer an owner and is
--      refused — never both on stale rights.
--   2. Accepting an invitation while the owner cancels it: a cancelled
--      invitation never becomes a membership.
--   3. Accepting while the owner invites the same email again (C-3): whichever
--      commits first wins; never a membership and an open invitation at once.
-- The last-owner trigger itself is checked in cms_users_access.test.sql (in a
-- transaction rolled back): under concurrency it would need the site's own
-- owners suspended, which this file does not do.

begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;

select plan(9);

select set_config(
  'cms_test.conn',
  format(
    'host=%s port=%s dbname=%s user=postgres password=postgres',
    coalesce(host(inet_server_addr()), 'db'),
    coalesce(inet_server_port(), 5432),
    current_database()
  ),
  true
);

select dblink_connect('cms_setup', current_setting('cms_test.conn'));

select set_config('cms_test.started', clock_timestamp()::text, true);

create function pg_temp.cleanup()
returns text
language sql
as $$
  select format($sql$
    delete from public.cms_invitations where email like '%%-015cc@example.test';
    delete from public.cms_activity where created_at >= %L
      and (entity_id like '00000000-0000-4000-8000-0000000151%%' or entity_label like '%%-015cc@example.test');
    -- This run's owners go without the last-owner trigger: on a database with
    -- no active owner of its own the trigger would refuse to remove them.
    set local session_replication_role = replica;
    delete from public.cms_users where user_id::text like '00000000-0000-4000-8000-0000000151%%';
    set local session_replication_role = origin;
    delete from auth.users where id::text like '00000000-0000-4000-8000-0000000151%%';
  $sql$, current_setting('cms_test.started'))
$$;

select dblink_exec('cms_setup', pg_temp.cleanup());

select dblink_exec('cms_setup', $sql$
  insert into auth.users (id, email) values
    ('00000000-0000-4000-8000-0000000151a1', 'owner1-015cc@example.test'),
    ('00000000-0000-4000-8000-0000000151a2', 'owner2-015cc@example.test'),
    ('00000000-0000-4000-8000-0000000151a3', 'owner3-015cc@example.test');
  insert into public.cms_users (user_id, role, status) values
    ('00000000-0000-4000-8000-0000000151a1', 'owner', 'active'),
    ('00000000-0000-4000-8000-0000000151a2', 'owner', 'active'),
    ('00000000-0000-4000-8000-0000000151a3', 'owner', 'active');
$sql$);

create function pg_temp.open_session(name text, user_id text)
returns void
language plpgsql
as $$
begin
  perform dblink_connect(name, current_setting('cms_test.conn'));
  if user_id is null then
    perform dblink_exec(name, 'set role service_role');
  else
    perform dblink_exec(name, 'set role authenticated');
    perform dblink_exec(name, format(
      'set request.jwt.claims = %L',
      json_build_object('sub', user_id, 'role', 'authenticated')::text
    ));
  end if;
end;
$$;

-- A's statement in an open transaction, then B's; B's outcome (or error) after A commits.
create function pg_temp.race(a_name text, a_sql text, b_name text, b_sql text)
returns text
language plpgsql
as $$
declare
  outcome text;
begin
  perform dblink_exec(a_name, 'begin');
  perform * from dblink(a_name, a_sql) as t (r text);
  perform dblink_send_query(b_name, b_sql);
  perform pg_sleep(0.3);
  perform dblink_exec(a_name, 'commit');

  select t.r into outcome from dblink_get_result(b_name, false) as t (r text);
  outcome := coalesce(nullif(dblink_error_message(b_name), 'OK'), coalesce(outcome, 'OK'));
  perform * from dblink_get_result(b_name, false) as t (r text);
  return outcome;
end;
$$;

select pg_temp.open_session('cms_a', '00000000-0000-4000-8000-0000000151a1');
select pg_temp.open_session('cms_b', '00000000-0000-4000-8000-0000000151a2');
select pg_temp.open_session('cms_srv', null);

-- 1. Crossed demotion (X-2) ---------------------------------------------------------------

select set_config('cms_test.outcome', pg_temp.race(
  'cms_a', $q$ select public.cms_user_set_role('00000000-0000-4000-8000-0000000151a2', 'editor')::text $q$,
  'cms_b', $q$ select public.cms_user_set_role('00000000-0000-4000-8000-0000000151a1', 'editor')::text $q$
), true);

select ok(
  current_setting('cms_test.outcome') ~ 'users.manage',
  'the second demotion is refused: its caller is no longer an owner'
);
select is(
  (select r from dblink('cms_setup', $sql$
     select string_agg(user_id::text || '=' || role, ',' order by user_id) from public.cms_users
     where user_id::text like '00000000-0000-4000-8000-0000000151a%'
   $sql$) as t (r text)),
  '00000000-0000-4000-8000-0000000151a1=owner,00000000-0000-4000-8000-0000000151a2=editor,00000000-0000-4000-8000-0000000151a3=owner',
  'only the first demotion happened'
);

-- 2. Accept against cancel ----------------------------------------------------------------

select dblink_exec('cms_setup', $sql$
  insert into public.cms_invitations (id, email, role, token_hash, expires_at)
    values ('00000000-0000-4000-8000-0000000151f1', 'new-015cc@example.test', 'editor',
            encode(extensions.digest('cc-token', 'sha256'), 'hex'), now() + interval '1 day');
  insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000151d1', 'new-015cc@example.test');
$sql$);

select set_config('cms_test.outcome', pg_temp.race(
  'cms_a', $q$ select public.cms_invitation_cancel('00000000-0000-4000-8000-0000000151f1')::text $q$,
  'cms_srv', format($q$ select public.cms_invitation_finalize(%L, '00000000-0000-4000-8000-0000000151d1', 'New') $q$,
    encode(extensions.digest('cc-token', 'sha256'), 'hex'))
), true);

select ok(current_setting('cms_test.outcome') ~ 'no longer valid', 'an acceptance after the cancel is refused');
select is(
  (select n from dblink('cms_setup', $sql$
     select count(*)::int from public.cms_users where user_id = '00000000-0000-4000-8000-0000000151d1'
   $sql$) as t (n int)),
  0,
  'the cancelled invitation made no membership'
);

-- 3a. Accept first, invite the same email again (C-3) ---------------------------------------

select dblink_exec('cms_setup', $sql$
  insert into public.cms_invitations (email, role, token_hash, expires_at)
    values ('new-015cc@example.test', 'editor', encode(extensions.digest('cc-token-2', 'sha256'), 'hex'), now() + interval '1 day');
$sql$);

select set_config('cms_test.outcome', pg_temp.race(
  'cms_srv', format($q$ select public.cms_invitation_finalize(%L, '00000000-0000-4000-8000-0000000151d1', 'New') $q$,
    encode(extensions.digest('cc-token-2', 'sha256'), 'hex')),
  'cms_a', $q$ select token from public.cms_invitation_create('new-015cc@example.test', 'admin') $q$
), true);

select ok(current_setting('cms_test.outcome') ~ 'already has access', 'inviting again after the acceptance is refused');
select is(
  (select r from dblink('cms_setup', $sql$
     select (select count(*) from public.cms_users where user_id = '00000000-0000-4000-8000-0000000151d1')::text
       || ':' || (select count(*) from public.cms_invitations where email = 'new-015cc@example.test')::text
   $sql$) as t (r text)),
  '1:0',
  'a membership and no open invitation'
);

-- 3b. Invite again first, then the old link is accepted ------------------------------------------

select dblink_exec('cms_setup', $sql$
  delete from public.cms_users where user_id = '00000000-0000-4000-8000-0000000151d1';
  insert into public.cms_invitations (email, role, token_hash, expires_at)
    values ('new-015cc@example.test', 'editor', encode(extensions.digest('cc-token-3', 'sha256'), 'hex'), now() + interval '1 day');
$sql$);

select set_config('cms_test.outcome', pg_temp.race(
  'cms_a', $q$ select token from public.cms_invitation_create('new-015cc@example.test', 'admin') $q$,
  'cms_srv', format($q$ select public.cms_invitation_finalize(%L, '00000000-0000-4000-8000-0000000151d1', 'New') $q$,
    encode(extensions.digest('cc-token-3', 'sha256'), 'hex'))
), true);

select ok(current_setting('cms_test.outcome') ~ 'no longer valid', 'the link replaced meanwhile cannot be accepted');
select is(
  (select r from dblink('cms_setup', $sql$
     select (select count(*) from public.cms_users where user_id = '00000000-0000-4000-8000-0000000151d1')::text
       || ':' || (select count(*) from public.cms_invitations where email = 'new-015cc@example.test')::text
   $sql$) as t (r text)),
  '0:1',
  'no membership, one open invitation with the new link'
);

-- The run leaves nothing behind.
select dblink_exec('cms_setup', pg_temp.cleanup());

select is(
  (select n from dblink('cms_setup', $sql$
     select (select count(*) from public.cms_users where user_id::text like '00000000-0000-4000-8000-0000000151%')
          + (select count(*) from public.cms_invitations where email like '%-015cc@example.test')
   $sql$) as t (n int)),
  0,
  'the run leaves no user or invitation behind'
);

select dblink_disconnect('cms_a');
select dblink_disconnect('cms_b');
select dblink_disconnect('cms_srv');
select dblink_disconnect('cms_setup');

select * from finish();

rollback;
