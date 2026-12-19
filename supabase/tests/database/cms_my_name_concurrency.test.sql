-- 023 «My account» under concurrent sessions: `npm run test:db`.
--
-- The owner suspends a member while the member changes their name. The row is
-- locked by both, so they are serialised: a name change after the suspension
-- is refused (a suspended member has no privileges), never written on a stale
-- status. Real sessions over dblink (see cms_texts_concurrency.test.sql); own
-- fixtures `…0231xx`, removed at the start and at the end.

begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;

select plan(4);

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
    delete from public.cms_activity where created_at >= %L
      and entity_id like '00000000-0000-4000-8000-0000000231%%';
    set local session_replication_role = replica;
    delete from public.cms_users where user_id::text like '00000000-0000-4000-8000-0000000231%%';
    set local session_replication_role = origin;
    delete from auth.users where id::text like '00000000-0000-4000-8000-0000000231%%';
  $sql$, current_setting('cms_test.started'))
$$;

select dblink_exec('cms_setup', pg_temp.cleanup());

select dblink_exec('cms_setup', $sql$
  insert into auth.users (id, email) values
    ('00000000-0000-4000-8000-0000000231a1', 'owner-023cc@example.test'),
    ('00000000-0000-4000-8000-0000000231e1', 'editor-023cc@example.test');
  insert into public.cms_users (user_id, role, status, display_name) values
    ('00000000-0000-4000-8000-0000000231a1', 'owner', 'active', 'Owner'),
    ('00000000-0000-4000-8000-0000000231e1', 'editor', 'active', 'Before');
$sql$);

create function pg_temp.open_session(name text, user_id text)
returns void
language plpgsql
as $$
begin
  perform dblink_connect(name, current_setting('cms_test.conn'));
  perform dblink_exec(name, 'set role authenticated');
  perform dblink_exec(name, format(
    'set request.jwt.claims = %L',
    json_build_object('sub', user_id, 'role', 'authenticated')::text
  ));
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

select pg_temp.open_session('cms_owner', '00000000-0000-4000-8000-0000000231a1');
select pg_temp.open_session('cms_member', '00000000-0000-4000-8000-0000000231e1');

-- The suspension commits first: the name change waits for the row and is refused.
select set_config('cms_test.outcome', pg_temp.race(
  'cms_owner', $q$ select public.cms_user_set_status('00000000-0000-4000-8000-0000000231e1', 'disabled')::text $q$,
  'cms_member', $q$ select public.cms_my_name_set('After') $q$
), true);

select ok(current_setting('cms_test.outcome') ~ 'active member', 'a name change after a concurrent suspension is refused');
select is(
  (select r from dblink('cms_setup', $sql$
     select status || '/' || display_name from public.cms_users where user_id = '00000000-0000-4000-8000-0000000231e1'
   $sql$) as t (r text)),
  'disabled/Before',
  'suspended, and the name was not written'
);

-- The name change commits first: the suspension still happens.
select dblink_exec('cms_setup', $sql$
  update public.cms_users set status = 'active' where user_id = '00000000-0000-4000-8000-0000000231e1';
$sql$);

select set_config('cms_test.outcome', pg_temp.race(
  'cms_member', $q$ select public.cms_my_name_set('First') $q$,
  'cms_owner', $q$ select public.cms_user_set_status('00000000-0000-4000-8000-0000000231e1', 'disabled')::text $q$
), true);

select is(
  (select r from dblink('cms_setup', $sql$
     select status || '/' || display_name from public.cms_users where user_id = '00000000-0000-4000-8000-0000000231e1'
   $sql$) as t (r text)),
  'disabled/First',
  'the name written first, then the suspension'
);

select dblink_exec('cms_setup', pg_temp.cleanup());

select is(
  (select n from dblink('cms_setup', $sql$
     select count(*)::int from public.cms_users where user_id::text like '00000000-0000-4000-8000-0000000231%'
   $sql$) as t (n int)),
  0,
  'the run leaves no user behind'
);

select dblink_disconnect('cms_owner');
select dblink_disconnect('cms_member');
select dblink_disconnect('cms_setup');

select * from finish();

rollback;
