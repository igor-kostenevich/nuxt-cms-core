-- CMS Forms while the site is closed (025, C-140): `npm run test:db`.
-- One transaction, rolled back at the end.

begin;

create extension if not exists pgtap with schema extensions;

select plan(14);

insert into auth.users (id, email)
values
  ('00000000-0000-4000-8000-000000025001', 'owner-025t@example.test'),
  ('00000000-0000-4000-8000-000000025002', 'admin-025t@example.test'),
  ('00000000-0000-4000-8000-000000025003', 'editor-025t@example.test');

insert into public.cms_users (user_id, role, status)
values
  ('00000000-0000-4000-8000-000000025001', 'owner', 'active'),
  ('00000000-0000-4000-8000-000000025002', 'admin', 'active'),
  ('00000000-0000-4000-8000-000000025003', 'editor', 'active');

delete from public.cms_form_submissions where form_key = 'mnt025';
delete from public.cms_forms where key = 'mnt025';
delete from public.cms_form_rate_limits where bucket like '%mnt025%' or bucket like '%test-025%';
update public.cms_site_settings set maintenance_mode = false where id = 1;

create function pg_temp.as_user(user_id text)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', user_id, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end;
$$;

create function pg_temp.submit(token text, body jsonb default '{"name": "A"}')
returns table (status text, submission_id uuid)
language sql
as $$
  select r.status, r.submission_id
    from public.cms_form_submit('mnt025', body, token::uuid, 'search', 'test-025', '/contact', 'en') r;
$$;

create function pg_temp.counters()
returns bigint
language sql
as $$
  select coalesce(sum(r.count), 0)::bigint from public.cms_form_rate_limits r
    where r.bucket like '%mnt025%' or r.bucket like 'client:test-025';
$$;

-- A submission stored while the site is open: retried later under maintenance.
select results_eq(
  $$ select status from pg_temp.submit('00000000-0000-4000-8000-0000000250a1') $$,
  $$ values ('ok'::text) $$,
  'the site is open: a submission is stored'
);
select set_config('cms_test.counters', pg_temp.counters()::text, true);

-- Owner and admin close the site; an editor cannot --------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-000000025003');
select is_empty(
  $$ update public.cms_site_settings set maintenance_mode = true where id = 1 returning id $$,
  'an editor cannot close the site'
);
reset role;
select is((select maintenance_mode from public.cms_site_settings where id = 1), false, 'the refusal changed nothing');

select pg_temp.as_user('00000000-0000-4000-8000-000000025002');
select results_eq(
  $$ update public.cms_site_settings set maintenance_mode = true where id = 1 returning maintenance_mode $$,
  $$ values (true) $$,
  'an admin closes the site'
);
reset role;

-- MNT-RPC-01: a new submission under maintenance ----------------------------------------

select results_eq(
  $$ select status, submission_id from pg_temp.submit('00000000-0000-4000-8000-0000000250b1') $$,
  $$ values ('maintenance'::text, null::uuid) $$,
  'MNT-RPC-01: exactly one row, maintenance, no id'
);
select is_empty(
  $$ select 1 from public.cms_form_submissions where client_token = '00000000-0000-4000-8000-0000000250b1' $$,
  'MNT-RPC-01: nothing is stored'
);
select is(pg_temp.counters(), current_setting('cms_test.counters')::bigint, 'MNT-RPC-01: no limit is counted');

select results_eq(
  $$ select status from pg_temp.submit('00000000-0000-4000-8000-0000000250b1') union all
     select status from pg_temp.submit('00000000-0000-4000-8000-0000000250b2') $$,
  $$ values ('maintenance'::text), ('maintenance'::text) $$,
  'repeated calls answer the same'
);
select is(pg_temp.counters(), current_setting('cms_test.counters')::bigint, 'repeated calls have no side effects');

-- MNT-RPC-03: a retry of the stored submission ------------------------------------------

select results_eq(
  $$ select status from pg_temp.submit('00000000-0000-4000-8000-0000000250a1') $$,
  $$ values ('duplicate'::text) $$,
  'MNT-RPC-03: a retry of a stored submission is still a duplicate (the sender gets ok)'
);
select results_eq(
  $$ select status from pg_temp.submit('00000000-0000-4000-8000-0000000250a1', '{"name": "B"}') $$,
  $$ values ('token_reused'::text) $$,
  'the token check keeps its answer under maintenance'
);

-- MNT-RPC-02: the site reopens ----------------------------------------------------------

select pg_temp.as_user('00000000-0000-4000-8000-000000025001');
update public.cms_site_settings set maintenance_mode = false where id = 1;
reset role;

select results_eq(
  $$ select status from pg_temp.submit('00000000-0000-4000-8000-0000000250b1') $$,
  $$ values ('ok'::text) $$,
  'MNT-RPC-02: right after reopening the same sending is stored'
);
select isnt_empty(
  $$ select 1 from public.cms_form_submissions where client_token = '00000000-0000-4000-8000-0000000250b1' $$,
  'MNT-RPC-02: the row exists'
);

select ok(
  not has_function_privilege('anon', 'public.cms_form_submit(text, jsonb, uuid, text, text, text, text, integer, integer, integer, integer)', 'execute')
    and not has_function_privilege('authenticated', 'public.cms_form_submit(text, jsonb, uuid, text, text, text, text, integer, integer, integer, integer)', 'execute')
    and has_function_privilege('service_role', 'public.cms_form_submit(text, jsonb, uuid, text, text, text, text, integer, integer, integer, integer)', 'execute'),
  'privileges of the replaced function are unchanged'
);

select * from finish();
rollback;
