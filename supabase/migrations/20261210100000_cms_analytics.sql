-- Analytics (013, C-113…C-118).
-- The reports come from GA4 (server route, server-only credentials); the
-- database keeps only the owner's switch for collecting statistics on the site
-- and the two permissions. No analytics data is stored here.

-- Owner's decision whether the public site loads the tracking tag. Public:
-- the site reads it with the rest of the settings row. Turning it off keeps
-- the history in GA4 and the reports in the admin.
alter table public.cms_site_settings
  add column analytics_enabled boolean not null default true;

grant update (analytics_enabled)
  on table public.cms_site_settings
  to authenticated;

-- Permission -------------------------------------------------------------------------
-- analytics.view: the Analytics screen (owner, admin).
-- analytics.manage: the switch above (owner only).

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
    ),
    false
  );
$$;

-- Owner-only column ------------------------------------------------------------------
-- RLS is per row (C-06): everyone with settings.update may update the row, so
-- the column is guarded here. Writes without a signed-in user (migrations,
-- the server's secret key) are not CMS users and are not checked.

create function public.cms_site_settings_guard_analytics()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.analytics_enabled is distinct from old.analytics_enabled
    and auth.uid() is not null
    and not public.cms_can('analytics.manage') then
    raise exception 'Only the owner may switch analytics collection'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function public.cms_site_settings_guard_analytics() from public, anon, authenticated, service_role;

create trigger cms_site_settings_guard_analytics
  before update on public.cms_site_settings
  for each row
  execute function public.cms_site_settings_guard_analytics();

-- Activity ---------------------------------------------------------------------------
-- Same logger as 012, plus the analytics switch (with its values: not personal).

create or replace function public.cms_site_settings_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  changes jsonb := '[]'::jsonb;
begin
  if new.maintenance_mode is distinct from old.maintenance_mode then
    changes := changes || jsonb_build_array(jsonb_build_object(
      'field', 'maintenance_mode', 'from', old.maintenance_mode, 'to', new.maintenance_mode
    ));
  end if;

  if new.analytics_enabled is distinct from old.analytics_enabled then
    changes := changes || jsonb_build_array(jsonb_build_object(
      'field', 'analytics_enabled', 'from', old.analytics_enabled, 'to', new.analytics_enabled
    ));
  end if;

  if new.site_name is distinct from old.site_name then
    changes := changes || jsonb_build_array(jsonb_build_object('field', 'site_name'));
  end if;

  if new.contact_email is distinct from old.contact_email then
    changes := changes || jsonb_build_array(jsonb_build_object('field', 'contact_email'));
  end if;

  if new.contact_phone is distinct from old.contact_phone then
    changes := changes || jsonb_build_array(jsonb_build_object('field', 'contact_phone'));
  end if;

  if new.logo_media_id is distinct from old.logo_media_id then
    changes := changes || jsonb_build_array(jsonb_build_object('field', 'logo'));
  end if;

  if new.favicon_media_id is distinct from old.favicon_media_id then
    changes := changes || jsonb_build_array(jsonb_build_object('field', 'favicon'));
  end if;

  if jsonb_array_length(changes) > 0 then
    perform public.cms_activity_log(
      'update', 'settings', null, null, null, null, jsonb_build_object('changes', changes)
    );
  end if;

  return null;
end;
$$;
