-- CMS Core migration: field discovery (010c-2, MASTER_PLAN C-123).
--
-- The Texts screen and CSV need the fields of every declared page and of every
-- type with a route, without someone opening each in Edit Mode first. The
-- admin renders the page (or one entry of a type) in a hidden iframe in a
-- discovery mode of Edit Mode: no Content Lock, no draft, no revision, no
-- Activity. The same code of Edit Mode registers the fields; this migration
-- keeps what it found.
--
-- A scan is leased (cms_fields_discover_claim): one scan of a target at a time,
-- a token valid for 60 s. Only the current token may save; a stale tab gets
-- `stale_scan`. Edit Mode is the live render: a registry it wrote after the
-- scan started wins (`superseded`).
--
-- The registry is merged, never deleted by a scan or by Edit Mode: a field not
-- seen this time may sit under a condition. Each field keeps the scan that last
-- saw it (`seen_scan`); fields not seen by the last scan are unconfirmed, and
-- only an explicit action removes them (cms_fields_prune), rows of the
-- registry only, never content.
--
-- Types with a route keep their own registry of patterns: an address with the
-- segment of a collection item replaced by `*` (`sections.*.title`), built from
-- the item scopes of the Engine. It is metadata for the screen only: what a
-- text write may change in an entry is still decided by the stored entry and
-- the structural rule (C-122), never by this registry.
--
-- Lock order: the page row (the page mutex, as every page write takes it),
-- then the scan row.

-- State of discovery ----------------------------------------------------------------

create table public.cms_field_scans (
  scope text not null check (scope in ('page', 'type')),
  key text not null,
  -- The lease of the scan in progress.
  scan_token uuid,
  scan_until timestamptz,
  scan_started_at timestamptz,
  -- Content marker of the page when the scan started (pages only).
  scan_marker timestamptz,
  -- The last registry write that saw every field it holds (a scan or Edit
  -- Mode): its fields are confirmed, the others are not.
  confirmed_scan uuid,
  -- When the registry was last written, by a scan or by Edit Mode.
  written_at timestamptz,
  -- The build and the content marker the registry is current for; set by a
  -- scan whose page did not change meanwhile.
  fields_build text,
  fields_marker timestamptz,
  scanned_at timestamptz,
  -- Why the last scan failed; cleared by the next save.
  error text check (error in ('timeout', 'load', 'unbound', 'blocked', 'save')),
  primary key (scope, key),
  constraint cms_field_scans_key check (char_length(key) <= 100),
  constraint cms_field_scans_build check (char_length(fields_build) <= 100)
);

comment on table public.cms_field_scans is
  'Field discovery of pages and types with a route: the scan lease and whether the registry is current (010c-2).';

-- Read and written through the functions below only: the token is a secret of
-- the scan that holds it.
alter table public.cms_field_scans enable row level security;
revoke all on table public.cms_field_scans from anon, authenticated;

alter table public.cms_page_fields
  add column seen_scan uuid;

comment on column public.cms_page_fields.seen_scan is
  'The registry write that last saw the field; confirmed when it is the confirmed_scan of the page.';

-- Registry of types with a route ---------------------------------------------------

create table public.cms_entry_type_fields (
  type text not null check (type ~ '^[a-z][a-z0-9-]{0,39}$'),
  -- Field address; `*` stands for the id of a collection item.
  pattern text not null,
  kind text not null,
  label text,
  position integer,
  tag text,
  seen_at timestamptz not null default now(),
  primary key (type, pattern),
  constraint cms_entry_type_fields_pattern
    check (char_length(pattern) <= 200 and pattern ~ '^(\*|[A-Za-z0-9_-]+)(\.(\*|[A-Za-z0-9_-]+))*$'),
  constraint cms_entry_type_fields_kind
    check (kind in ('text', 'richText', 'link', 'button', 'image')),
  constraint cms_entry_type_fields_label_length check (char_length(label) <= 2000),
  constraint cms_entry_type_fields_tag check (tag ~ '^[a-z][a-z0-9]{0,9}$')
);

comment on table public.cms_entry_type_fields is
  'Field patterns of a type with a route as Edit Mode saw them on its entries: labels and order for the Texts screen only. No text of an entry (default text, block name): one entry''s values never show for another.';

alter table public.cms_entry_type_fields enable row level security;

create policy "cms_entry_type_fields_select_editors"
  on public.cms_entry_type_fields
  for select
  to authenticated
  using (public.cms_can('pages.edit'));

revoke all on table public.cms_entry_type_fields from anon, authenticated;
grant select on table public.cms_entry_type_fields to authenticated;

-- Internal helpers ------------------------------------------------------------------

-- Content marker of a page: when its original last changed (draft saved or
-- published). Translations add no fields, so only the default language counts.
-- Compared with `is distinct from`: a discarded draft moves it back.
create function public.cms_fields_page_marker(page uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(greatest(
    (select max(d.updated_at) from public.cms_page_draft d
      where d.page_id = page and d.locale::text = coalesce(public.cms_default_locale(null), d.locale::text)),
    (select max(p.published_at) from public.cms_page_published p
      where p.page_id = page and p.locale::text = coalesce(public.cms_default_locale(null), p.locale::text))
  ), '-infinity'::timestamptz);
$$;

-- The target of a discovery call: { "page": key } or { "type": key }. Takes
-- the page mutex and the scan row (created when missing). `create_page`: a
-- declared page never opened gets its row, as cms_page_lock_acquire does.
create function public.cms_fields_lock(target jsonb, create_page boolean, out scope text, out target_key text, out page uuid)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if jsonb_typeof(target) is distinct from 'object' then
    raise exception 'A target is an object'
      using errcode = '22023';
  end if;

  if jsonb_typeof(target -> 'page') = 'string' then
    scope := 'page';
    target_key := target ->> 'page';

    if create_page then
      insert into public.cms_pages (key) values (target_key) on conflict (key) do nothing;
    end if;

    select p.id into page from public.cms_pages p where p.key = target_key for no key update;

    if page is null then
      raise exception 'Page "%" does not exist', target_key
        using errcode = 'P0002';
    end if;
  elsif jsonb_typeof(target -> 'type') = 'string' then
    scope := 'type';
    target_key := target ->> 'type';

    if target_key !~ '^[a-z][a-z0-9-]{0,39}$' then
      raise exception 'A type key is lowercase letters, digits and hyphens'
        using errcode = '22023';
    end if;
  else
    raise exception 'Unknown target'
      using errcode = '22023';
  end if;

  insert into public.cms_field_scans (scope, key) values (scope, target_key) on conflict do nothing;
  perform 1 from public.cms_field_scans s where s.scope = cms_fields_lock.scope and s.key = target_key for update;
end;
$$;

-- Merges registry entries: seen fields are written with `scan`, the others
-- stay. Pages store addresses, types patterns (`*` for an item id).
create function public.cms_fields_merge(scope text, target_key text, page uuid, fields jsonb, scan uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if jsonb_typeof(fields) is distinct from 'array' or jsonb_array_length(fields) > 2000 then
    raise exception 'Fields must be a list of up to 2000 fields'
      using errcode = '23514';
  end if;

  if scope = 'page' then
    insert into public.cms_page_fields as pf (page_id, address, kind, label, default_text, section, position, tag, item, seen_at, seen_scan)
      select distinct on (f ->> 'address')
          page,
          f ->> 'address',
          f ->> 'kind',
          nullif(left(f ->> 'label', 2000), ''),
          nullif(left(f ->> 'defaultText', 2000), ''),
          nullif(left(f ->> 'section', 200), ''),
          case when jsonb_typeof(f -> 'position') = 'number' then (f ->> 'position')::numeric::integer end,
          nullif(lower(f ->> 'tag'), ''),
          case when jsonb_typeof(f -> 'item') = 'number' then (f ->> 'item')::numeric::integer end,
          now(),
          scan
        from jsonb_array_elements(fields) as f
        where jsonb_typeof(f) = 'object'
      on conflict (page_id, address) do update
        set kind = excluded.kind,
            label = excluded.label,
            default_text = excluded.default_text,
            section = excluded.section,
            position = excluded.position,
            tag = excluded.tag,
            item = excluded.item,
            seen_at = excluded.seen_at,
            seen_scan = excluded.seen_scan;
  else
    insert into public.cms_entry_type_fields as tf (type, pattern, kind, label, position, tag, seen_at)
      select distinct on (f ->> 'address')
          target_key,
          f ->> 'address',
          f ->> 'kind',
          nullif(left(f ->> 'label', 2000), ''),
          case when jsonb_typeof(f -> 'position') = 'number' then (f ->> 'position')::numeric::integer end,
          nullif(lower(f ->> 'tag'), ''),
          now()
        from jsonb_array_elements(fields) as f
        where jsonb_typeof(f) = 'object'
      on conflict (type, pattern) do update
        set kind = excluded.kind,
            label = excluded.label,
            position = excluded.position,
            tag = excluded.tag,
            seen_at = excluded.seen_at;
  end if;

  -- The registry only grows (a scan never deletes), so it has a limit of its
  -- own: the texts of a document are read against it on every Texts screen.
  if (scope = 'page' and (select count(*) from public.cms_page_fields pf where pf.page_id = page) > 5000)
    or (scope <> 'page' and (select count(*) from public.cms_entry_type_fields tf where tf.type = target_key) > 5000) then
    raise exception 'A page or a type holds up to 5000 fields'
      using errcode = '23514';
  end if;
end;
$$;

revoke all on function public.cms_fields_page_marker(uuid) from public, anon, authenticated, service_role;
revoke all on function public.cms_fields_lock(jsonb, boolean) from public, anon, authenticated, service_role;
revoke all on function public.cms_fields_merge(text, text, uuid, jsonb, uuid) from public, anon, authenticated, service_role;

-- A write from an older deployment than the one the schema was last synced
-- from (010c-1, C-121: ordered by (built_at, build_id)): a tab left open
-- across a deploy must not overwrite the metadata of the newer code. A build
-- newer than the synced one writes (its sync may simply not have run yet).
-- Takes the schema row `for share` first, as every text write does (F3), so a
-- sync waits for the write or the write sees the new build.
create function public.cms_fields_build_older(build_id text, built_at timestamptz)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  stored record;
begin
  select s.build_id, s.built_at into stored from public.cms_schema s where s.id = 1 for share;

  if not found then
    return false;
  end if;

  return built_at is null or build_id is null or (built_at, build_id) < (stored.built_at, stored.build_id);
end;
$$;

revoke all on function public.cms_fields_build_older(text, timestamptz) from public, anon, authenticated, service_role;

-- Edit Mode -------------------------------------------------------------------------

drop function public.cms_page_register_fields(text, text, jsonb, text[]);

-- Records the fields Edit Mode sees on a page or an entry (default language).
-- Merged: a field Edit Mode does not see now stays, unconfirmed. A page needs
-- its row (Edit Mode took the lock first); a type gets its scan row.
-- For a type the registry is current for the build from then on: patterns
-- depend on the code, not on the entry.
-- 'saved', or 'stale_build' with nothing written: the tab runs code older
-- than the synced schema (reload it).
create function public.cms_fields_register(target jsonb, edit_path text, build_id text, fields jsonb, built_at timestamptz)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked record;
  scan uuid := gen_random_uuid();
begin
  perform public.cms_require_permission('pages.edit');

  if char_length(build_id) > 100 then
    raise exception 'A build id is up to 100 characters'
      using errcode = '23514';
  end if;

  if public.cms_fields_build_older(build_id, built_at) then
    return 'stale_build';
  end if;

  select * into locked from public.cms_fields_lock(target, false);
  perform public.cms_fields_merge(locked.scope, locked.target_key, locked.page, fields, scan);

  if locked.scope = 'page' and edit_path is not null then
    update public.cms_pages p set edit_path = cms_fields_register.edit_path where p.id = locked.page;
  end if;

  update public.cms_field_scans s
    set confirmed_scan = scan,
        written_at = clock_timestamp(),
        fields_build = case when locked.scope = 'type' then build_id else s.fields_build end,
        scanned_at = case when locked.scope = 'type' and build_id is not null then now() else s.scanned_at end,
        error = case when locked.scope = 'type' then null else s.error end
    where s.scope = locked.scope and s.key = locked.target_key;

  return 'saved';
end;
$$;

-- Discovery -------------------------------------------------------------------------

-- Starts a scan of a target, or says why not:
--   { status: 'claimed', token, entry?: { id, slug } } — scan now; for a type,
--     the entry to open: on the site and last published first, else any entry
--     with content of the default language (unpublished, taken off);
--   { status: 'fresh' } — the registry is current for this build (and, for a
--     page, its content), nothing to do unless `force`;
--   { status: 'busy', until } — another tab scans it;
--   { status: 'empty' } — a type without entries: nothing to scan, no error;
--   { status: 'stale_build' } — the admin runs code older than the synced
--     schema: its scan would write outdated metadata (reload the admin).
-- `previous_token`: the caller's own lease, renewed for a retry.
create function public.cms_fields_discover_claim(
  target jsonb, build_id text, built_at timestamptz, force boolean default false, previous_token uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked record;
  state public.cms_field_scans;
  marker timestamptz;
  sample_id uuid;
  sample_slug text;
  original text := public.cms_default_locale(null);
  token uuid;
begin
  perform public.cms_require_permission('pages.edit');

  if build_id is null or char_length(build_id) > 100 then
    raise exception 'A build id is required, up to 100 characters'
      using errcode = '23514';
  end if;

  if public.cms_fields_build_older(build_id, built_at) then
    return jsonb_build_object('status', 'stale_build');
  end if;

  select * into locked from public.cms_fields_lock(target, true);
  select * into state from public.cms_field_scans s where s.scope = locked.scope and s.key = locked.target_key;

  if locked.scope = 'page' then
    marker := public.cms_fields_page_marker(locked.page);
  end if;

  if not force
    and state.error is null
    and state.scanned_at is not null
    and state.fields_build = build_id
    and (locked.scope = 'type' or state.fields_marker is not distinct from marker) then
    return jsonb_build_object('status', 'fresh');
  end if;

  if state.scan_token is not null and state.scan_until > now()
    and state.scan_token is distinct from previous_token then
    return jsonb_build_object('status', 'busy', 'until', state.scan_until);
  end if;

  if locked.scope = 'type' then
    select e.id, coalesce(d.content, p.content) ->> 'slug'
      into sample_id, sample_slug
      from public.cms_entries e
        left join public.cms_page_published p on p.page_id = e.id and p.locale::text = coalesce(original, p.locale::text)
        left join public.cms_page_draft d on d.page_id = e.id and d.locale::text = coalesce(original, d.locale::text)
      where e.type = locked.target_key and (p.page_id is not null or d.page_id is not null)
      order by (e.archived_at is null and p.page_id is not null) desc,
        p.published_at desc nulls last,
        d.updated_at desc nulls last,
        e.id
      limit 1;

    if sample_id is null then
      update public.cms_field_scans s
        set scan_token = null, scan_until = null
        where s.scope = locked.scope and s.key = locked.target_key;
      return jsonb_build_object('status', 'empty');
    end if;
  end if;

  token := gen_random_uuid();

  update public.cms_field_scans s
    set scan_token = token,
        scan_until = now() + interval '60 seconds',
        scan_started_at = clock_timestamp(),
        scan_marker = marker
    where s.scope = locked.scope and s.key = locked.target_key;

  return jsonb_strip_nulls(jsonb_build_object(
    'status', 'claimed',
    'token', token,
    'entry', case when sample_id is not null then jsonb_build_object(
      'id', sample_id,
      'slug', case when public.cms_entry_slug_valid(sample_slug) then sample_slug end
    ) end
  ));
end;
$$;

-- Saves what a scan found, under the page mutex:
--   'saved'      — merged; the registry is current for the build and content;
--   'changed'    — merged, but the page changed during the scan: it stays
--                  stale and is scanned again;
--   'superseded' — Edit Mode wrote the registry after the scan started: the
--                  live render is newer, nothing is written;
--   'stale_scan' — the token is not the current lease (expired or taken over);
--   'stale_build' — a deploy synced newer code during the scan: nothing written.
-- Writes the registry and the scan state only, never content.
create function public.cms_fields_discover_save(target jsonb, token uuid, build_id text, edit_path text, fields jsonb, built_at timestamptz)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked record;
  state public.cms_field_scans;
  marker timestamptz;
  is_current boolean;
begin
  perform public.cms_require_permission('pages.edit');

  if build_id is null or char_length(build_id) > 100 then
    raise exception 'A build id is required, up to 100 characters'
      using errcode = '23514';
  end if;

  if public.cms_fields_build_older(build_id, built_at) then
    return 'stale_build';
  end if;

  select * into locked from public.cms_fields_lock(target, false);
  select * into state from public.cms_field_scans s where s.scope = locked.scope and s.key = locked.target_key;

  if token is null or state.scan_token is distinct from token or state.scan_until <= now() then
    return 'stale_scan';
  end if;

  if state.written_at > state.scan_started_at then
    update public.cms_field_scans s
      set scan_token = null, scan_until = null
      where s.scope = locked.scope and s.key = locked.target_key;
    return 'superseded';
  end if;

  perform public.cms_fields_merge(locked.scope, locked.target_key, locked.page, fields, token);

  if locked.scope = 'page' then
    marker := public.cms_fields_page_marker(locked.page);

    if edit_path is not null then
      update public.cms_pages p set edit_path = cms_fields_discover_save.edit_path where p.id = locked.page;
    end if;
  end if;

  is_current := locked.scope = 'type' or marker is not distinct from state.scan_marker;

  update public.cms_field_scans s
    set scan_token = null,
        scan_until = null,
        confirmed_scan = token,
        written_at = clock_timestamp(),
        error = null,
        fields_build = case when is_current then build_id else s.fields_build end,
        fields_marker = case when is_current then marker else s.fields_marker end,
        scanned_at = case when is_current then now() else s.scanned_at end
    where s.scope = locked.scope and s.key = locked.target_key;

  return case when is_current then 'saved' else 'changed' end;
end;
$$;

-- A scan that gave up (after its retries): the reason is kept and the target
-- counts as stale until a scan saves. Only the current lease may say so.
create function public.cms_fields_discover_fail(target jsonb, token uuid, reason text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked record;
begin
  perform public.cms_require_permission('pages.edit');

  select * into locked from public.cms_fields_lock(target, false);

  update public.cms_field_scans s
    set scan_token = null, scan_until = null, error = reason
    where s.scope = locked.scope and s.key = locked.target_key
      and s.scan_token = token and s.scan_until > now();

  return found;
end;
$$;

-- Removes the fields of a page that the last registry write did not see:
-- rows of the registry only, never content. Without its row a text is no
-- longer written from the Texts screen (C-122). Returns how many.
create function public.cms_fields_prune(target jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked record;
  confirmed uuid;
  removed integer;
begin
  perform public.cms_require_permission('pages.edit');

  select * into locked from public.cms_fields_lock(target, false);

  if locked.scope <> 'page' then
    raise exception 'Only the fields of a page are confirmed by a scan'
      using errcode = '22023';
  end if;

  select s.confirmed_scan into confirmed
    from public.cms_field_scans s where s.scope = 'page' and s.key = locked.target_key;

  if confirmed is null then
    return 0;
  end if;

  delete from public.cms_page_fields f
    where f.page_id = locked.page and f.seen_scan is distinct from confirmed;
  get diagnostics removed = row_count;

  return removed;
end;
$$;

-- Discovery state of every page and type the database knows, for this build:
--   'scanning' — a lease is running;
--   'failed'   — the last scan gave up (`error`);
--   'new'      — never scanned nor registered;
--   'fresh'    — current for this build (a page: and its content);
--   'stale'    — anything else.
-- `unconfirmed`: fields of a page the last registry write did not see.
create function public.cms_fields_discovery(build_id text)
returns table (scope text, key text, status text, error text, unconfirmed integer, fields integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.cms_require_permission('pages.edit');

  return query
    select t.target_scope, t.target_key,
        case
          when t.scan_token is not null and t.scan_until > now() then 'scanning'
          when t.scan_error is not null then 'failed'
          when t.scanned_at is null and t.written_at is null then 'new'
          when t.scanned_at is not null and t.fields_build = build_id
            and (t.target_scope = 'type' or t.fields_marker is not distinct from t.marker) then 'fresh'
          else 'stale'
        end,
        t.scan_error, t.unconfirmed_count, t.field_count
      from (
        select 'page'::text as target_scope, p.key as target_key, s.scan_token, s.scan_until, s.error as scan_error,
            s.scanned_at, s.written_at, s.fields_build, s.fields_marker,
            public.cms_fields_page_marker(p.id) as marker,
            (select count(*) from public.cms_page_fields f
              where f.page_id = p.id and s.confirmed_scan is not null
                and f.seen_scan is distinct from s.confirmed_scan)::integer as unconfirmed_count,
            (select count(*) from public.cms_page_fields f where f.page_id = p.id)::integer as field_count
          from public.cms_pages p
            left join public.cms_field_scans s on s.scope = 'page' and s.key = p.key
        union all
        select 'type'::text, s.key, s.scan_token, s.scan_until, s.error,
            s.scanned_at, s.written_at, s.fields_build, s.fields_marker,
            null::timestamptz,
            0,
            (select count(*) from public.cms_entry_type_fields f where f.type = s.key)::integer
          from public.cms_field_scans s
          where s.scope = 'type'
      ) t
      order by t.target_scope, t.target_key;
end;
$$;

revoke all on function public.cms_fields_register(jsonb, text, text, jsonb, timestamptz) from public, anon;
revoke all on function public.cms_fields_discover_claim(jsonb, text, timestamptz, boolean, uuid) from public, anon;
revoke all on function public.cms_fields_discover_save(jsonb, uuid, text, text, jsonb, timestamptz) from public, anon;
revoke all on function public.cms_fields_discover_fail(jsonb, uuid, text) from public, anon;
revoke all on function public.cms_fields_prune(jsonb) from public, anon;
revoke all on function public.cms_fields_discovery(text) from public, anon;

grant execute on function public.cms_fields_register(jsonb, text, text, jsonb, timestamptz) to authenticated;
grant execute on function public.cms_fields_discover_claim(jsonb, text, timestamptz, boolean, uuid) to authenticated;
grant execute on function public.cms_fields_discover_save(jsonb, uuid, text, text, jsonb, timestamptz) to authenticated;
grant execute on function public.cms_fields_discover_fail(jsonb, uuid, text) to authenticated;
grant execute on function public.cms_fields_prune(jsonb) to authenticated;
grant execute on function public.cms_fields_discovery(text) to authenticated;
