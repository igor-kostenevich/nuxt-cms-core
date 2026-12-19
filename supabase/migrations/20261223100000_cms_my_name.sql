-- 023 Account & Authentication UX (MASTER_PLAN C-137, docs/implementation/023-account.md).
--
-- A member changes their own name on «My account». The one exception to «one's
-- own row is not changed» (C-133): role and status stay with the owner, the
-- name is the person's. Only an active member: a waiting or suspended one has
-- no privileges, also when the name would not change. The row is locked first,
-- so a concurrent suspension by the owner and this change are serialised.
-- No Activity: events keep the actor id and an email snapshot, not the name.

create function public.cms_my_name_set(new_name text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_row public.cms_users;
  trimmed text := btrim(new_name);
begin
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
    -- Length and control characters: the cms_users_display_name check (015).
    update public.cms_users u set display_name = trimmed where u.user_id = auth.uid();
  end if;

  return trimmed;
end;
$$;

revoke all on function public.cms_my_name_set(text) from public, anon, authenticated;
grant execute on function public.cms_my_name_set(text) to authenticated;
