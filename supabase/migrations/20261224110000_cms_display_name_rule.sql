-- 023 fix (X-3, docs/implementation/023-account.md): a name cannot be invisible or spoof another.
--
-- The check of 015 (cms_users_display_name: 1-80 characters, trimmed of
-- spaces, no control characters) lets through, in this database's locale,
-- bidi embedding / override / isolate characters (U+202A-U+202E,
-- U+2066-U+2069: an override makes a name read backwards), line and
-- paragraph separators, the BOM, other Unicode spaces at the edges, and names
-- made only of invisible characters. Since 023 every member sets their own
-- name, and the owner's confirmations show it, so these are refused too.
-- Joiners inside a name (ZWJ in emoji, ZWNJ in Persian), marks and emoji stay
-- allowed. The characters are written as \uXXXX escapes of the regular
-- expressions, never literally.
--
-- A trigger, not a new check: a check is re-tested on every update of the
-- row, and an older name that breaks the new rule would then block the
-- owner's role or status change of that member. The trigger tests the name
-- only when it is written. app/auth/display-name.ts applies the same rule.

create function public.cms_display_name_ok(value text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select value is null or (
    value !~ '[\u202A-\u202E\u2066-\u2069\u2028\u2029\uFEFF]'
    and value !~ '^[[:space:]\u00A0\u1680\u2000-\u200F\u202F\u205F-\u206F\u3000]'
    and value !~ '[[:space:]\u00A0\u1680\u2000-\u200F\u202F\u205F-\u206F\u3000]$'
    and value ~ '[^[:space:]\u00A0\u1680\u2000-\u200F\u2028-\u202F\u205F-\u206F\u3000\uFEFF]'
  );
$$;

revoke all on function public.cms_display_name_ok(text) from public, anon;
grant execute on function public.cms_display_name_ok(text) to authenticated, service_role;

create function public.cms_users_display_name_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (tg_op = 'INSERT' or new.display_name is distinct from old.display_name)
    and not public.cms_display_name_ok(new.display_name) then
    raise exception 'The name has invisible or direction-changing characters'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

revoke all on function public.cms_users_display_name_guard() from public, anon, authenticated, service_role;

create trigger cms_users_display_name_guard
  before insert or update of display_name on public.cms_users
  for each row execute function public.cms_users_display_name_guard();
