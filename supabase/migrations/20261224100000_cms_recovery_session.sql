-- 023 fix (X-1, docs/implementation/023-account.md): a recovery session is not a CMS session.
--
-- A session made by a password recovery link (AMR `recovery`) exists to set a
-- new password. GoTrue lets it change the password without the current one,
-- and its AMR survives refresh and `updateUser` (023 spike S-1в). The CMS
-- signs it out after the new password is saved, but an abandoned link, a
-- failed sign-out or a direct call to the API would leave it working. So the
-- database itself grants such a session no CMS privilege:
--   * cms_can() — the one permission check of RLS, Storage policies and RPCs
--     (C-16) — answers false;
--   * the self-service functions outside cms_can (own access, own name) refuse.
-- Nothing changes for the auth of the site (`auth.siteAccounts`): only CMS
-- privileges are refused; the person signs in with the new password.

create function public.cms_recovery_session()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(auth.jwt() -> 'amr', '[]'::jsonb) @> '[{"method": "recovery"}]'::jsonb;
$$;

comment on function public.cms_recovery_session() is
  'The JWT of the request belongs to a session made by a password recovery link (AMR recovery): no CMS privileges (023).';

revoke all on function public.cms_recovery_session() from public, anon;
grant execute on function public.cms_recovery_session() to authenticated, service_role;

create or replace function public.cms_can(requested text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select case requested
        when 'settings.update' then role in ('owner', 'admin')
        when 'users.manage' then role = 'owner'
        when 'languages.manage' then role = 'owner'
        when 'pages.edit' then role in ('owner', 'admin', 'editor')
        when 'pages.publish' then role in ('owner', 'admin')
        when 'pages.unlock' then role in ('owner', 'admin')
        when 'media.upload' then role in ('owner', 'admin', 'editor')
        when 'media.edit' then role in ('owner', 'admin', 'editor')
        when 'media.delete' then role in ('owner', 'admin')
        when 'forms.view' then role in ('owner', 'admin')
        when 'forms.manage' then role in ('owner', 'admin')
        when 'activity.view' then role in ('owner', 'admin')
        when 'analytics.view' then role in ('owner', 'admin')
        when 'analytics.manage' then role = 'owner'
        else false
      end
      from public.cms_users
      where user_id = auth.uid()
        and status = 'active'
        and not public.cms_recovery_session()
    ),
    false
  );
$$;

-- Own access: a recovery session reads no membership (the CMS treats it as signed out).
create or replace function public.cms_my_access()
returns table (status text, role text, display_name text, approval_code text)
language sql
stable
security definer
set search_path = ''
as $$
  select m.status, m.role, m.display_name, case when m.status = 'pending' then m.approval_code end
  from public.cms_users m
  where m.user_id = auth.uid()
    and not public.cms_recovery_session();
$$;

create or replace function public.cms_my_access_new_code()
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
    where u.user_id = auth.uid() and u.status = 'pending'
      and not public.cms_recovery_session();

  if not found then
    raise exception 'No access request waits' using errcode = 'CMSST';
  end if;

  return fresh;
end;
$$;

create or replace function public.cms_my_name_set(new_name text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_row public.cms_users;
  trimmed text := btrim(new_name);
begin
  if public.cms_recovery_session() then
    raise exception 'Sign in with your password first' using errcode = 'CMSST';
  end if;

  select * into member_row
    from public.cms_users u
    where u.user_id = auth.uid()
    for update;

  if not found or member_row.status <> 'active' then
    raise exception 'Only an active member changes their name' using errcode = 'CMSST';
  end if;

  if trimmed is null or trimmed = '' then
    raise exception 'A name is required' using errcode = '22023';
  end if;

  if member_row.display_name is distinct from trimmed then
    update public.cms_users u set display_name = trimmed where u.user_id = auth.uid();
  end if;

  return trimmed;
end;
$$;

-- The own row through the table (select policy cms_users_select_own) stays
-- readable: it holds no secret (the approval code column is not granted) and
-- grants nothing by itself.
