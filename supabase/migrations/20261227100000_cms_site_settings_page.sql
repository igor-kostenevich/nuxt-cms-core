-- CMS Core migration: Settings as one page (024, C-130, C-135, C-139).
--
-- One form saves the name, contacts, address, social links, logo and the
-- translations of the name and the address together, through one function:
-- all or nothing, and never over a state the form did not load (a revision
-- the database keeps). Direct writes of these columns are closed. The
-- owner's analytics switch (013) and the maintenance flag (025) stay direct
-- writes of their own columns and do not change the revision: they are not
-- fields of the form.

-- Columns -------------------------------------------------------------------------
-- A closed, fixed list of attributes of the single record (C-09): columns, not
-- a table or JSON. One address per network, https from the network's own
-- domains only. The address after the host must start with a meaningful
-- character: not empty, not another slash, not only a query or a fragment.
-- The client normalizes what was typed (app/admin/social-links.ts holds the
-- same patterns; tests/social-links.test.ts runs both on one set of cases).

alter table public.cms_site_settings
  add column revision bigint not null default 0,
  add column address text,
  add column instagram_url text,
  add column facebook_url text,
  add column youtube_url text,
  add column tiktok_url text,
  add column telegram_url text,
  add constraint cms_site_settings_address_length
    check (char_length(address) <= 1000),
  add constraint cms_site_settings_instagram_url_format
    check (instagram_url is null or (char_length(instagram_url) <= 500
      and instagram_url ~ '^https://(instagram\.com|www\.instagram\.com)/[A-Za-z0-9._~%!$&()*+,;=:@-][A-Za-z0-9._~%!$&()*+,;=:@/?#-]*$')),
  add constraint cms_site_settings_facebook_url_format
    check (facebook_url is null or (char_length(facebook_url) <= 500
      and facebook_url ~ '^https://(facebook\.com|www\.facebook\.com|m\.facebook\.com|fb\.com)/[A-Za-z0-9._~%!$&()*+,;=:@-][A-Za-z0-9._~%!$&()*+,;=:@/?#-]*$')),
  add constraint cms_site_settings_youtube_url_format
    check (youtube_url is null or (char_length(youtube_url) <= 500
      and youtube_url ~ '^https://(youtube\.com|www\.youtube\.com|m\.youtube\.com|youtu\.be)/[A-Za-z0-9._~%!$&()*+,;=:@-][A-Za-z0-9._~%!$&()*+,;=:@/?#-]*$')),
  add constraint cms_site_settings_tiktok_url_format
    check (tiktok_url is null or (char_length(tiktok_url) <= 500
      and tiktok_url ~ '^https://(tiktok\.com|www\.tiktok\.com)/[A-Za-z0-9._~%!$&()*+,;=:@-][A-Za-z0-9._~%!$&()*+,;=:@/?#-]*$')),
  add constraint cms_site_settings_telegram_url_format
    check (telegram_url is null or (char_length(telegram_url) <= 500
      and telegram_url ~ '^https://(t\.me|telegram\.me)/[A-Za-z0-9._~%!$&()*+,;=:@-][A-Za-z0-9._~%!$&()*+,;=:@/?#-]*$'));

comment on column public.cms_site_settings.revision is
  'Grows with every change of a field of the Settings form (or its translations); the form saves only over the revision it loaded.';
comment on column public.cms_site_settings.address is
  'The postal address, as one multi-line text in the default language.';

-- The address in another language, as the site name (an empty value shows the default).
alter table public.cms_site_settings_translations
  add column address text not null default '',
  add constraint cms_site_settings_translations_address_length
    check (char_length(address) <= 1000);

-- Revision ------------------------------------------------------------------------
-- Any change of a field of the form, by whatever path, moves the revision on,
-- so a form opened before it cannot write over it. A write that sets the
-- revision itself (the translations trigger below) is not counted twice.
-- Not counted: analytics_enabled and maintenance_mode (separate actions) and
-- favicon_media_id (not in the form; the developer's).

create function public.cms_site_settings_bump_revision()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.revision is not distinct from old.revision
    and (
      new.site_name is distinct from old.site_name
      or new.contact_email is distinct from old.contact_email
      or new.contact_phone is distinct from old.contact_phone
      or new.address is distinct from old.address
      or new.logo_media_id is distinct from old.logo_media_id
      or new.instagram_url is distinct from old.instagram_url
      or new.facebook_url is distinct from old.facebook_url
      or new.youtube_url is distinct from old.youtube_url
      or new.tiktok_url is distinct from old.tiktok_url
      or new.telegram_url is distinct from old.telegram_url
    ) then
    new.revision := old.revision + 1;
  end if;

  return new;
end;
$$;

revoke all on function public.cms_site_settings_bump_revision() from public, anon, authenticated, service_role;

create trigger cms_site_settings_bump_revision
  before update on public.cms_site_settings
  for each row
  execute function public.cms_site_settings_bump_revision();

-- A translation that really changed moves the revision of the record. A new
-- row counts from empty values (an empty translation is no translation). No
-- DELETE trigger: deleting a language removes its row and must not make every
-- open Settings form stale; a form that still sends that language is refused
-- by the save function instead.
create function public.cms_site_settings_translations_bump_revision()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_site_name text := case when tg_op = 'UPDATE' then old.site_name else '' end;
  old_address text := case when tg_op = 'UPDATE' then old.address else '' end;
begin
  if new.site_name is distinct from old_site_name or new.address is distinct from old_address then
    update public.cms_site_settings s set revision = s.revision + 1 where s.id = 1;
  end if;

  return null;
end;
$$;

revoke all on function public.cms_site_settings_translations_bump_revision() from public, anon, authenticated, service_role;

create trigger cms_site_settings_translations_bump_revision
  after insert or update on public.cms_site_settings_translations
  for each row
  execute function public.cms_site_settings_translations_bump_revision();

-- Direct writes ---------------------------------------------------------------------
-- The table and its translations had column grants only (no table UPDATE), so
-- revoking the columns closes them. The new columns and revision get no
-- grants. Left: analytics_enabled (owner only, cms_site_settings_guard_analytics)
-- and maintenance_mode (025). Public reads do not change.

revoke update (site_name, contact_email, contact_phone, logo_media_id, favicon_media_id)
  on table public.cms_site_settings
  from authenticated;

revoke insert, update on table public.cms_site_settings_translations from authenticated;

drop policy "cms_site_settings_translations_insert_cms" on public.cms_site_settings_translations;
drop policy "cms_site_settings_translations_update_cms" on public.cms_site_settings_translations;

-- Save ------------------------------------------------------------------------------
-- The whole form in one transaction. The client sends values already
-- normalized (trimmed, social links as https URLs); the function checks and
-- stores them as given, an empty string as null. Order of locks as everywhere
-- in Core: languages first (cms_language_delete takes them before anything
-- else), then the settings row.
--
-- Errors: 42501 no permission; 22023 malformed input (a revision, the
-- translations, an empty name, the default language as a translation);
-- CMSCH the settings changed since the form loaded them, or a language of a
-- translation is gone; P0002 a newly chosen logo is missing or deleted;
-- 23514 a value the table refuses (a social link, a long address).

create function public.cms_site_settings_save(
  expected_revision bigint,
  new_site_name text,
  new_contact_email text,
  new_contact_phone text,
  new_address text,
  new_logo_media_id uuid,
  new_instagram_url text,
  new_facebook_url text,
  new_youtube_url text,
  new_tiktok_url text,
  new_telegram_url text,
  new_translations jsonb
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  item jsonb;
  locales text[] := '{}';
  current_revision bigint;
  current_logo uuid;
  saved bigint;
begin
  perform public.cms_require_permission('settings.update');

  if expected_revision is null or expected_revision < 0 then
    raise exception 'The revision must be a number from 0'
      using errcode = '22023';
  end if;

  if new_translations is null or jsonb_typeof(new_translations) <> 'array' then
    raise exception 'The translations must be an array'
      using errcode = '22023';
  end if;

  for item in select value from jsonb_array_elements(new_translations) loop
    if jsonb_typeof(item) <> 'object'
      or jsonb_typeof(item -> 'locale') is distinct from 'string'
      or jsonb_typeof(item -> 'site_name') is distinct from 'string'
      or jsonb_typeof(item -> 'address') is distinct from 'string' then
      raise exception 'A translation is { locale, site_name, address }'
        using errcode = '22023';
    end if;

    if (item ->> 'locale') = any (locales) then
      raise exception 'The language "%" is sent twice', item ->> 'locale'
        using errcode = '22023';
    end if;

    locales := locales || (item ->> 'locale');
  end loop;

  -- The languages of the translations stay while the save runs: a language
  -- being deleted waits, a deleted one is not brought back.
  perform 1
    from public.cms_languages l
    where l.code = any (locales)
    order by l.code
    for key share;

  if exists (select 1 from public.cms_languages l where l.code = any (locales) and l.is_default) then
    raise exception 'The default language has no translation'
      using errcode = '22023';
  end if;

  if (select count(*) from public.cms_languages l where l.code = any (locales)) <> cardinality(locales) then
    raise exception 'A language of the translations no longer exists'
      using errcode = 'CMSCH';
  end if;

  select s.revision, s.logo_media_id
    into current_revision, current_logo
    from public.cms_site_settings s
    where s.id = 1
    for update;

  if current_revision is distinct from expected_revision then
    raise exception 'The settings changed since they were loaded'
      using errcode = 'CMSCH';
  end if;

  if new_site_name is null or btrim(new_site_name) = '' then
    raise exception 'The site name is required'
      using errcode = '22023';
  end if;

  -- Only a newly chosen logo must be usable; one already stored that was
  -- deleted meanwhile does not block saving the other fields.
  if new_logo_media_id is not null and new_logo_media_id is distinct from current_logo then
    perform 1
      from public.cms_media m
      where m.id = new_logo_media_id
        and m.deleted_at is null
      for share;

    if not found then
      raise exception 'The chosen logo is not available'
        using errcode = 'P0002';
    end if;
  end if;

  update public.cms_site_settings s
    set site_name = new_site_name,
        contact_email = nullif(new_contact_email, ''),
        contact_phone = nullif(new_contact_phone, ''),
        address = nullif(new_address, ''),
        logo_media_id = new_logo_media_id,
        instagram_url = nullif(new_instagram_url, ''),
        facebook_url = nullif(new_facebook_url, ''),
        youtube_url = nullif(new_youtube_url, ''),
        tiktok_url = nullif(new_tiktok_url, ''),
        telegram_url = nullif(new_telegram_url, '')
    where s.id = 1;

  -- Only the languages sent, only what differs. An empty translation is not
  -- created; clearing the default value does not delete translations.
  insert into public.cms_site_settings_translations as t (locale, site_name, address)
    select x.locale, x.site_name, x.address
      from jsonb_to_recordset(new_translations) as x (locale text, site_name text, address text)
      where x.site_name <> ''
        or x.address <> ''
        or exists (select 1 from public.cms_site_settings_translations e where e.locale = x.locale)
  on conflict (locale) do update
    set site_name = excluded.site_name,
        address = excluded.address
    where (t.site_name, t.address) is distinct from (excluded.site_name, excluded.address);

  select s.revision into saved from public.cms_site_settings s where s.id = 1;

  return saved;
end;
$$;

comment on function public.cms_site_settings_save(bigint, text, text, text, text, uuid, text, text, text, text, text, jsonb) is
  'Saves the Settings form (024) over the revision it loaded; returns the new revision.';

revoke all on function public.cms_site_settings_save(bigint, text, text, text, text, uuid, text, text, text, text, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.cms_site_settings_save(bigint, text, text, text, text, uuid, text, text, text, text, text, jsonb)
  to authenticated;

-- Activity ---------------------------------------------------------------------------
-- As 013, plus the address and the social links: only which fields changed,
-- never their values (contacts are personal data of the business). A write
-- that changes only the revision logs nothing.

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

  if new.address is distinct from old.address then
    changes := changes || jsonb_build_array(jsonb_build_object('field', 'address'));
  end if;

  if new.logo_media_id is distinct from old.logo_media_id then
    changes := changes || jsonb_build_array(jsonb_build_object('field', 'logo'));
  end if;

  if new.favicon_media_id is distinct from old.favicon_media_id then
    changes := changes || jsonb_build_array(jsonb_build_object('field', 'favicon'));
  end if;

  if new.instagram_url is distinct from old.instagram_url then
    changes := changes || jsonb_build_array(jsonb_build_object('field', 'instagram'));
  end if;

  if new.facebook_url is distinct from old.facebook_url then
    changes := changes || jsonb_build_array(jsonb_build_object('field', 'facebook'));
  end if;

  if new.youtube_url is distinct from old.youtube_url then
    changes := changes || jsonb_build_array(jsonb_build_object('field', 'youtube'));
  end if;

  if new.tiktok_url is distinct from old.tiktok_url then
    changes := changes || jsonb_build_array(jsonb_build_object('field', 'tiktok'));
  end if;

  if new.telegram_url is distinct from old.telegram_url then
    changes := changes || jsonb_build_array(jsonb_build_object('field', 'telegram'));
  end if;

  if jsonb_array_length(changes) > 0 then
    perform public.cms_activity_log(
      'update', 'settings', null, null, null, null, jsonb_build_object('changes', changes)
    );
  end if;

  return null;
end;
$$;

-- A translation: the name and / or the address, as they changed. A new row
-- counts from empty values, as the revision does.
create or replace function public.cms_site_settings_translations_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_site_name text := case when tg_op = 'UPDATE' then old.site_name else '' end;
  old_address text := case when tg_op = 'UPDATE' then old.address else '' end;
  changes jsonb := '[]'::jsonb;
begin
  if new.site_name is distinct from old_site_name then
    changes := changes || jsonb_build_array(jsonb_build_object('field', 'site_name'));
  end if;

  if new.address is distinct from old_address then
    changes := changes || jsonb_build_array(jsonb_build_object('field', 'address'));
  end if;

  if jsonb_array_length(changes) > 0 then
    perform public.cms_activity_log(
      'update', 'settings', null, null, new.locale, null, jsonb_build_object('changes', changes)
    );
  end if;

  return null;
end;
$$;
