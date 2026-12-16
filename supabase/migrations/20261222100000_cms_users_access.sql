-- 015 Users & Access Management (MASTER_PLAN C-133…C-135, docs/implementation/015-users.md).
--
-- The owner manages access to the CMS without a developer and without SMTP:
--   invitation (one-time link, cms_invitations) → the person accepts it and
--   becomes a `pending` member → the owner opens access by typing the six-digit
--   code the person reads from their screen → `active` ⇄ `disabled`.
-- Supabase Auth stays the only authentication; the tokens here are only tickets
-- to a CMS membership. Only `active` members have privileges (cms_can, C-16).

-- Membership -------------------------------------------------------------------------

alter table public.cms_users drop constraint cms_users_status_check;

alter table public.cms_users
  add constraint cms_users_status_check check (status in ('pending', 'active', 'disabled')),
  add column display_name text
    constraint cms_users_display_name check (
      display_name is null
        or (char_length(display_name) between 1 and 80 and display_name = btrim(display_name)
          and display_name !~ '[[:cntrl:]]')
    ),
  -- Read only by the person themself (cms_my_access) and checked by the owner
  -- (cms_user_approve); never returned by a list, never written to Activity.
  add column approval_code text
    constraint cms_users_approval_code check (approval_code is null or approval_code ~ '^[0-9]{6}$'),
  add column approval_attempts smallint not null default 0
    constraint cms_users_approval_attempts check (approval_attempts between 0 and 5),
  add column approved_by uuid references auth.users (id) on delete set null,
  add column approved_at timestamptz,
  add constraint cms_users_pending_code check ((status = 'pending') = (approval_code is not null));

comment on column public.cms_users.status is
  'pending: accepted an invitation, waits for the owner (no privileges). active: CMS access. disabled: access suspended.';
comment on column public.cms_users.approval_code is
  'Six digits shown to a pending member; the owner types it to open access. Not a credential: it only binds the person to this membership.';

-- The code is not readable through the table (the select policy lets a user
-- read their own row): column grants keep it out of every client select.
revoke select on table public.cms_users from authenticated;
grant select (user_id, role, status, display_name, created_at, updated_at)
  on table public.cms_users to authenticated;

-- Invitations ------------------------------------------------------------------------

-- A separate table: before acceptance a new email has no auth.users id yet
-- (the key of cms_users). Accepted and cancelled invitations are deleted;
-- Activity keeps their history. Expired ones stay until renewed or cancelled.
create table public.cms_invitations (
  id uuid primary key default gen_random_uuid(),
  email text not null
    constraint cms_invitations_email check (
      email = lower(btrim(email)) and char_length(email) between 3 and 320 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'
    ),
  role text not null default 'editor'
    constraint cms_invitations_role check (role in ('owner', 'admin', 'editor')),
  -- sha256 of the token; the token itself is shown to the owner once.
  token_hash text not null
    constraint cms_invitations_token_hash check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  invited_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint cms_invitations_email_unique unique (email),
  constraint cms_invitations_token_unique unique (token_hash)
);

comment on table public.cms_invitations is
  'Open invitations to the CMS (015). Read and written only by the security definer functions below.';

alter table public.cms_invitations enable row level security;
revoke all on table public.cms_invitations from public, anon, authenticated, service_role;

-- The last owner ---------------------------------------------------------------------

-- At least one active owner always remains: the role or status change, the
-- removal of a membership and the cascade from a deleted auth user. The
-- advisory lock serialises concurrent transactions; the count runs in a fresh
-- snapshot after the lock, so it sees what the other transaction committed.
create function public.cms_users_keep_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role <> 'owner' or old.status <> 'active' then
    return null;
  end if;

  if tg_op = 'UPDATE' and new.role = 'owner' and new.status = 'active' then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtext('cms_users_active_owner'));

  if not exists (
    select 1 from public.cms_users u where u.role = 'owner' and u.status = 'active'
  ) then
    raise exception 'The site must keep at least one active owner'
      using errcode = 'CMSLO';
  end if;

  return null;
end;
$$;

revoke all on function public.cms_users_keep_owner() from public, anon, authenticated, service_role;

create trigger cms_users_keep_owner
  after update or delete on public.cms_users
  for each row execute function public.cms_users_keep_owner();

-- Helpers ----------------------------------------------------------------------------

-- Activity written on behalf of a user who is not the caller of the session:
-- acceptance runs under the service role, where auth.uid() is null.
create function public.cms_activity_log_as(
  event_actor uuid,
  event_action text,
  event_entity_type text,
  event_entity_id text,
  event_entity_label text,
  event_details jsonb default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.cms_activity (actor_id, actor_email, action, entity_type, entity_id, entity_label, details)
  values (
    event_actor,
    (select left(u.email, 320) from auth.users u where u.id = event_actor),
    event_action,
    event_entity_type,
    left(event_entity_id, 200),
    left(event_entity_label, 200),
    event_details
  );
end;
$$;

revoke all on function public.cms_activity_log_as(uuid, text, text, text, text, jsonb)
  from public, anon, authenticated, service_role;

-- Six digits without modulo bias: values above the largest multiple of 10^6
-- that fits in 32 bits are drawn again.
create function public.cms_approval_code()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  drawn bigint;
begin
  loop
    drawn := ('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint;
    if drawn < 4294000000 then
      return lpad((drawn % 1000000)::text, 6, '0');
    end if;
  end loop;
end;
$$;

revoke all on function public.cms_approval_code() from public, anon, authenticated, service_role;

-- 32 random bytes, base64url; only its sha256 is stored.
create function public.cms_invitation_token()
returns text
language sql
volatile
set search_path = ''
as $$
  select rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
$$;

create function public.cms_invitation_hash(token text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(extensions.digest(token, 'sha256'), 'hex');
$$;

revoke all on function public.cms_invitation_token() from public, anon, authenticated, service_role;
revoke all on function public.cms_invitation_hash(text) from public, anon, authenticated, service_role;

create function public.cms_invitation_ttl()
returns interval
language sql
immutable
set search_path = ''
as $$
  select interval '7 days';
$$;

revoke all on function public.cms_invitation_ttl() from public, anon, authenticated, service_role;

-- Every change of the team (and the acceptance of an invitation) runs under
-- one transaction lock, then checks the caller's permission: the check reads
-- the caller's row in a fresh snapshot after any concurrent change committed.
-- Two owners demoting each other at once: the second sees it is no longer an
-- owner and is refused (015, X-2). An invitation renewed and accepted at once
-- serialise too (C-3).
create function public.cms_users_manage_lock()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtext('cms_users_manage'));
  perform public.cms_require_permission('users.manage');
end;
$$;

revoke all on function public.cms_users_manage_lock() from public, anon, authenticated, service_role;

-- New links per owner: 30 an hour, for a new invitation and a renewed one alike.
create function public.cms_invitation_rate_check()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (
    select count(*) from public.cms_activity a
    where a.actor_id = auth.uid()
      and a.entity_type = 'user'
      and a.action in ('invite', 'invite_renew')
      and a.created_at > now() - interval '1 hour'
  ) >= 30 then
    raise exception 'Too many invitations in an hour' using errcode = 'CMSRL';
  end if;
end;
$$;

revoke all on function public.cms_invitation_rate_check() from public, anon, authenticated, service_role;

-- The target of a management action: under the manage lock, not the caller,
-- its row locked.
create function public.cms_user_target(target uuid)
returns public.cms_users
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_row public.cms_users;
begin
  perform public.cms_users_manage_lock();

  if target = auth.uid() then
    raise exception 'Your own access is not changed here'
      using errcode = 'CMSSE';
  end if;

  select * into target_row from public.cms_users u where u.user_id = target for update;

  if target_row.user_id is null then
    raise exception 'CMS user not found'
      using errcode = 'P0002';
  end if;

  return target_row;
end;
$$;

revoke all on function public.cms_user_target(uuid) from public, anon, authenticated, service_role;

create function public.cms_user_email(target uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select u.email from auth.users u where u.id = target;
$$;

revoke all on function public.cms_user_email(uuid) from public, anon, authenticated, service_role;

-- Owner: the team --------------------------------------------------------------------

-- Members and open invitations in one list. Never the approval code.
create function public.cms_users_overview()
returns table (
  kind text,
  id text,
  email text,
  display_name text,
  role text,
  status text,
  is_self boolean,
  expires_at timestamptz,
  created_at timestamptz,
  last_sign_in_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.cms_require_permission('users.manage');

  return query
    select
      'member'::text,
      m.user_id::text,
      a.email::text,
      m.display_name,
      m.role,
      m.status,
      m.user_id = auth.uid(),
      null::timestamptz,
      m.created_at,
      a.last_sign_in_at
    from public.cms_users m
    join auth.users a on a.id = m.user_id
    union all
    select
      'invitation'::text,
      i.id::text,
      i.email,
      null::text,
      i.role,
      case when i.expires_at <= now() then 'expired' else 'invited' end,
      false,
      i.expires_at,
      i.created_at,
      null::timestamptz
    from public.cms_invitations i;
end;
$$;

revoke all on function public.cms_users_overview() from public, anon, authenticated;
grant execute on function public.cms_users_overview() to authenticated;

-- For the badge on «Користувачі»: members who wait for the owner, and open
-- invitations (while any is open, the admin looks again now and then).
create function public.cms_users_waiting()
returns table (pending integer, invited integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.cms_can('users.manage') then
    return query select 0, 0;
    return;
  end if;

  return query select
    (select count(*)::integer from public.cms_users u where u.status = 'pending'),
    (select count(*)::integer from public.cms_invitations i where i.expires_at > now());
end;
$$;

revoke all on function public.cms_users_waiting() from public, anon, authenticated;
grant execute on function public.cms_users_waiting() to authenticated;

-- Invite: a new link for the email. Inviting the same email again replaces the
-- link (the old one stops working) and the role. The token is returned once.
create function public.cms_invitation_create(invite_email text, invite_role text default 'editor')
returns table (id uuid, token text, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized text := lower(btrim(invite_email));
  fresh text := public.cms_invitation_token();
  saved public.cms_invitations;
  renewed boolean;
begin
  perform public.cms_users_manage_lock();

  if invite_role is null or invite_role not in ('owner', 'admin', 'editor') then
    raise exception 'Unknown role' using errcode = '22023';
  end if;

  perform public.cms_invitation_rate_check();

  if exists (
    select 1 from public.cms_users m
    join auth.users a on a.id = m.user_id
    where lower(a.email) = normalized
  ) then
    raise exception 'This person already has access or waits for it' using errcode = 'CMSAM';
  end if;

  renewed := exists (select 1 from public.cms_invitations i where i.email = normalized);

  insert into public.cms_invitations as i (email, role, token_hash, expires_at, invited_by)
  values (normalized, invite_role, public.cms_invitation_hash(fresh), now() + public.cms_invitation_ttl(), auth.uid())
  on conflict on constraint cms_invitations_email_unique do update
    set role = excluded.role,
        token_hash = excluded.token_hash,
        expires_at = excluded.expires_at,
        invited_by = excluded.invited_by,
        created_at = now()
  returning * into saved;

  perform public.cms_activity_log(
    case when renewed then 'invite_renew' else 'invite' end,
    'user', saved.id::text, saved.email, null, null,
    jsonb_build_object('role', saved.role)
  );

  return query select saved.id, fresh, saved.expires_at;
end;
$$;

revoke all on function public.cms_invitation_create(text, text) from public, anon, authenticated;
grant execute on function public.cms_invitation_create(text, text) to authenticated;

-- A new link for an open invitation (also an expired one): the old link stops working.
create function public.cms_invitation_renew(invitation uuid)
returns table (id uuid, token text, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  fresh text := public.cms_invitation_token();
  saved public.cms_invitations;
begin
  perform public.cms_users_manage_lock();
  perform public.cms_invitation_rate_check();

  update public.cms_invitations i
    set token_hash = public.cms_invitation_hash(fresh),
        expires_at = now() + public.cms_invitation_ttl(),
        invited_by = auth.uid()
    where i.id = invitation
    returning * into saved;

  if saved.id is null then
    raise exception 'Invitation not found' using errcode = 'P0002';
  end if;

  perform public.cms_activity_log('invite_renew', 'user', saved.id::text, saved.email, null, null,
    jsonb_build_object('role', saved.role));

  return query select saved.id, fresh, saved.expires_at;
end;
$$;

revoke all on function public.cms_invitation_renew(uuid) from public, anon, authenticated;
grant execute on function public.cms_invitation_renew(uuid) to authenticated;

create function public.cms_invitation_cancel(invitation uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed public.cms_invitations;
begin
  perform public.cms_users_manage_lock();

  delete from public.cms_invitations i where i.id = invitation returning * into removed;

  if removed.id is null then
    raise exception 'Invitation not found' using errcode = 'P0002';
  end if;

  perform public.cms_activity_log('invite_cancel', 'user', removed.id::text, removed.email);
end;
$$;

revoke all on function public.cms_invitation_cancel(uuid) from public, anon, authenticated;
grant execute on function public.cms_invitation_cancel(uuid) to authenticated;

-- Open access for a pending member. The code is what the person reads from
-- their screen. A wrong code counts; after five the code changes (the person
-- sees the new one) and the owner asks again. Returns
-- 'approved' | 'invalid_code' | 'code_changed' — a result, not an exception,
-- so that the attempt is counted.
create function public.cms_user_approve(target uuid, approve_role text, code text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_row public.cms_users := public.cms_user_target(target);
begin
  if approve_role is null or approve_role not in ('owner', 'admin', 'editor') then
    raise exception 'Unknown role' using errcode = '22023';
  end if;

  if member_row.status <> 'pending' then
    raise exception 'This member does not wait for access' using errcode = 'CMSST';
  end if;

  if code is not null and btrim(code) = member_row.approval_code then
    update public.cms_users u
      set status = 'active', role = approve_role, approval_code = null, approval_attempts = 0,
          approved_by = auth.uid(), approved_at = now()
      where u.user_id = target;

    perform public.cms_activity_log('approve', 'user', target::text, public.cms_user_email(target), null, null,
      jsonb_build_object('role', approve_role));
    return 'approved';
  end if;

  if member_row.approval_attempts + 1 >= 5 then
    update public.cms_users u
      set approval_code = public.cms_approval_code(), approval_attempts = 0
      where u.user_id = target;
    return 'code_changed';
  end if;

  update public.cms_users u set approval_attempts = member_row.approval_attempts + 1 where u.user_id = target;
  return 'invalid_code';
end;
$$;

revoke all on function public.cms_user_approve(uuid, text, text) from public, anon, authenticated;
grant execute on function public.cms_user_approve(uuid, text, text) to authenticated;

-- Refuse a pending request: the membership is removed, the auth account stays.
create function public.cms_user_reject(target uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_row public.cms_users := public.cms_user_target(target);
begin
  if member_row.status <> 'pending' then
    raise exception 'This member does not wait for access' using errcode = 'CMSST';
  end if;

  delete from public.cms_users u where u.user_id = target;
  perform public.cms_activity_log('reject', 'user', target::text, public.cms_user_email(target));
end;
$$;

revoke all on function public.cms_user_reject(uuid) from public, anon, authenticated;
grant execute on function public.cms_user_reject(uuid) to authenticated;

create function public.cms_user_set_role(target uuid, next_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_row public.cms_users := public.cms_user_target(target);
begin
  if next_role is null or next_role not in ('owner', 'admin', 'editor') then
    raise exception 'Unknown role' using errcode = '22023';
  end if;

  if member_row.status = 'pending' then
    raise exception 'Open access first' using errcode = 'CMSST';
  end if;

  if member_row.role = next_role then
    return;
  end if;

  update public.cms_users u set role = next_role where u.user_id = target;
  perform public.cms_activity_log('role', 'user', target::text, public.cms_user_email(target), null, null,
    jsonb_build_object('from', member_row.role, 'to', next_role));
end;
$$;

revoke all on function public.cms_user_set_role(uuid, text) from public, anon, authenticated;
grant execute on function public.cms_user_set_role(uuid, text) to authenticated;

-- Suspend or restore access. Not an auth ban: the person keeps their account.
create function public.cms_user_set_status(target uuid, next_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_row public.cms_users := public.cms_user_target(target);
begin
  if next_status is null or next_status not in ('active', 'disabled') then
    raise exception 'Unknown status' using errcode = '22023';
  end if;

  if member_row.status = 'pending' then
    raise exception 'Open access first' using errcode = 'CMSST';
  end if;

  if member_row.status = next_status then
    return;
  end if;

  update public.cms_users u set status = next_status where u.user_id = target;
  perform public.cms_activity_log(
    case when next_status = 'disabled' then 'disable' else 'enable' end,
    'user', target::text, public.cms_user_email(target)
  );
end;
$$;

revoke all on function public.cms_user_set_status(uuid, text) from public, anon, authenticated;
grant execute on function public.cms_user_set_status(uuid, text) to authenticated;

-- Remove CMS access. The auth account (and its use on the site) stays.
create function public.cms_user_remove(target uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_row public.cms_users := public.cms_user_target(target);
begin
  delete from public.cms_users u where u.user_id = target;
  perform public.cms_activity_log('remove', 'user', target::text, public.cms_user_email(target), null, null,
    jsonb_build_object('role', member_row.role));
end;
$$;

revoke all on function public.cms_user_remove(uuid) from public, anon, authenticated;
grant execute on function public.cms_user_remove(uuid) to authenticated;

-- The person: own access -------------------------------------------------------------

-- Status of the caller's membership; the approval code only while pending.
create function public.cms_my_access()
returns table (status text, role text, display_name text, approval_code text)
language sql
stable
security definer
set search_path = ''
as $$
  select m.status, m.role, m.display_name, case when m.status = 'pending' then m.approval_code end
  from public.cms_users m
  where m.user_id = auth.uid();
$$;

revoke all on function public.cms_my_access() from public, anon, authenticated;
grant execute on function public.cms_my_access() to authenticated;

-- A new code for a pending member; the old one stops working at once.
create function public.cms_my_access_new_code()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  fresh text := public.cms_approval_code();
begin
  update public.cms_users u
    set approval_code = fresh, approval_attempts = 0
    where u.user_id = auth.uid() and u.status = 'pending';

  if not found then
    raise exception 'No access request waits' using errcode = 'CMSST';
  end if;

  return fresh;
end;
$$;

revoke all on function public.cms_my_access_new_code() from public, anon, authenticated;
grant execute on function public.cms_my_access_new_code() to authenticated;

-- Acceptance (server routes, service role) -------------------------------------------

-- What the invitation page shows. Reads only.
create function public.cms_invitation_inspect(token_hash text)
returns table (email text, role text, expires_at timestamptz, expired boolean, account_exists boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select
    i.email,
    i.role,
    i.expires_at,
    i.expires_at <= now(),
    exists (select 1 from auth.users a where lower(a.email) = i.email)
  from public.cms_invitations i
  where i.token_hash = cms_invitation_inspect.token_hash;
$$;

revoke all on function public.cms_invitation_inspect(text) from public, anon, authenticated;
grant execute on function public.cms_invitation_inspect(text) to service_role;

-- Turn the invitation into a pending membership in one transaction. Checked
-- again here, after any auth call the server made: the invitation still has
-- this token (not renewed or cancelled), is not expired, belongs to this
-- account's email. Idempotent for a repeat by the same account.
-- Returns 'pending' | 'already_member'.
create function public.cms_invitation_finalize(token_hash text, member uuid, member_name text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  invitation public.cms_invitations;
  account_email text;
  existing public.cms_users;
  name text := nullif(btrim(member_name), '');
begin
  -- The same lock as the owner's changes (not their permission check: the
  -- server calls this for the person). A renewal or a cancellation committed
  -- before wins; one after finds the membership.
  perform pg_advisory_xact_lock(hashtext('cms_users_manage'));

  select * into invitation
  from public.cms_invitations i
  where i.token_hash = cms_invitation_finalize.token_hash
  for update;

  select lower(a.email) into account_email from auth.users a where a.id = member;

  select * into existing from public.cms_users m where m.user_id = member;

  if invitation.id is null then
    -- A repeat after success: the invitation is gone, the membership is there.
    if existing.user_id is not null and existing.status = 'pending' then
      return 'pending';
    end if;
    raise exception 'The invitation is no longer valid' using errcode = 'CMSIN';
  end if;

  if invitation.expires_at <= now() then
    raise exception 'The invitation has expired' using errcode = 'CMSIN';
  end if;

  if account_email is null or account_email <> invitation.email then
    raise exception 'The invitation is for another email' using errcode = 'CMSIN';
  end if;

  if existing.user_id is not null then
    delete from public.cms_invitations i where i.id = invitation.id;
    return case when existing.status = 'pending' then 'pending' else 'already_member' end;
  end if;

  if name is null or char_length(name) > 80 then
    raise exception 'A name is required' using errcode = '22023';
  end if;

  insert into public.cms_users (user_id, role, status, display_name, approval_code)
  values (member, invitation.role, 'pending', name, public.cms_approval_code());

  delete from public.cms_invitations i where i.id = invitation.id;

  perform public.cms_activity_log_as(member, 'join', 'user', member::text, invitation.email,
    jsonb_build_object('role', invitation.role));

  return 'pending';
end;
$$;

revoke all on function public.cms_invitation_finalize(text, uuid, text) from public, anon, authenticated;
grant execute on function public.cms_invitation_finalize(text, uuid, text) to service_role;

-- Whether an account has a membership: the server asks it before it deletes an
-- account it created for a failed acceptance (C-2). Null: no membership.
create function public.cms_member_status(member uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select m.status from public.cms_users m where m.user_id = member;
$$;

revoke all on function public.cms_member_status(uuid) from public, anon, authenticated;
grant execute on function public.cms_member_status(uuid) to service_role;

-- Activity ---------------------------------------------------------------------------

-- Events about the team are the owner's (C-133): an admin sees the rest of the log.
drop policy "cms_activity_select" on public.cms_activity;

create policy "cms_activity_select"
  on public.cms_activity
  for select
  to authenticated
  using (
    public.cms_can('activity.view')
    and (entity_type <> 'user' or public.cms_can('users.manage'))
  );
