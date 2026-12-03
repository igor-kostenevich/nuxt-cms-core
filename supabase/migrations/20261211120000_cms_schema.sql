-- CMS Core migration: the server's copy of the declarations (010c-1, MASTER_PLAN C-121).
--
-- What a text write may change is decided by the Client Project's
-- declarations: the fields of entry types (cms.content.ts) and the keys of
-- site texts (cms.texts.ts). They live in the deployed code, so the server
-- copies them here: POST /api/cms/schema/sync builds the spec from its own
-- bundle (never from a request body) and writes it with the secret key. No
-- client role can write this table.
--
-- One row. A sync is accepted when its build is not older than the stored one
-- by (built_at, build_id); an accepted sync always moves the marker, and
-- rewrites the spec only when the hash differs. So a deployment that comes
-- back with the same schema still holds its place, and an older build that
-- syncs late gets `stale_build` instead of rolling the schema back. One
-- database serves one line of deployments (MASTER_PLAN §5, D-52); a rollback
-- to an older build does not roll the schema back: rebuild to change it.
--
-- Writes that depend on the schema pass the hash their UI was built with and
-- hold the row FOR SHARE (cms_schema_require): a sync waits for them, and a
-- tab of an older deployment gets `CMSSC` (schema_changed).
--
-- Spec:
--   { "types": { "<type>": { "route": bool,
--                            "fields": { "<key>": { "type", "maxLength"?, "required"? } } | null } },
--     "texts": ["nav.home", …] }

create table public.cms_schema (
  id smallint primary key default 1
    constraint cms_schema_single check (id = 1),
  spec jsonb not null
    constraint cms_schema_spec check (
      jsonb_typeof(spec) = 'object'
        and jsonb_typeof(spec -> 'types') = 'object'
        and jsonb_typeof(spec -> 'texts') = 'array'
    ),
  hash text not null
    constraint cms_schema_hash check (hash ~ '^[0-9a-f]{64}$'),
  build_id text not null
    constraint cms_schema_build_id check (char_length(build_id) between 1 and 200),
  built_at timestamptz not null,
  synced_at timestamptz not null default now()
);

comment on table public.cms_schema is
  'Declarations of the deployed Client Project (entry fields, site text keys), written by the server only (C-121).';

alter table public.cms_schema enable row level security;

create policy cms_schema_select_editors
  on public.cms_schema
  for select
  to authenticated
  using (public.cms_can('pages.edit'));

revoke all on table public.cms_schema from anon, authenticated;
grant select on table public.cms_schema to authenticated;

-- Sync ------------------------------------------------------------------------------

-- Returns 'created', 'updated' (new spec), 'marker' (same spec, newer build),
-- 'same' (this build) or 'stale_build' (an older build: nothing changes).
-- Groups of site texts get their document here, without a draft, a revision
-- or an event; a group that left the spec keeps its document and overrides.
create function public.cms_schema_sync(next_spec jsonb, next_hash text, next_build_id text, next_built_at timestamptz)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  stored record;
  status text;
begin
  if jsonb_typeof(next_spec) is distinct from 'object'
    or jsonb_typeof(next_spec -> 'types') is distinct from 'object'
    or jsonb_typeof(next_spec -> 'texts') is distinct from 'array'
    or exists (
      select 1 from jsonb_array_elements(next_spec -> 'texts') k
        where jsonb_typeof(k) <> 'string' or char_length(k #>> '{}') > 200
          or (k #>> '{}') !~ '^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$'
    ) then
    raise exception 'The schema spec is not valid'
      using errcode = '22023';
  end if;

  if next_hash !~ '^[0-9a-f]{64}$' or next_build_id is null or next_built_at is null then
    raise exception 'The schema build marker is not valid'
      using errcode = '22023';
  end if;

  -- Serialises syncs; waits for writes that hold the row FOR SHARE.
  select s.hash, s.build_id, s.built_at into stored from public.cms_schema s where s.id = 1 for update;

  if not found then
    insert into public.cms_schema (id, spec, hash, build_id, built_at)
      values (1, next_spec, next_hash, next_build_id, next_built_at);
    status := 'created';
  elsif (next_built_at, next_build_id) < (stored.built_at, stored.build_id) then
    return 'stale_build';
  elsif (next_built_at, next_build_id) = (stored.built_at, stored.build_id) then
    return 'same';
  elsif next_hash = stored.hash then
    update public.cms_schema
      set build_id = next_build_id, built_at = next_built_at, synced_at = now()
      where id = 1;
    status := 'marker';
  else
    update public.cms_schema
      set spec = next_spec, hash = next_hash, build_id = next_build_id, built_at = next_built_at, synced_at = now()
      where id = 1;
    status := 'updated';
  end if;

  insert into public.cms_text_groups (key)
    select distinct split_part(k, '.', 1) from jsonb_array_elements_text(next_spec -> 'texts') k
    on conflict (key) do nothing;

  return status;
end;
$$;

revoke all on function public.cms_schema_sync(jsonb, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.cms_schema_sync(jsonb, text, text, timestamptz) to service_role;

-- The spec a write may rely on: the stored hash must be the caller's, and the
-- row stays FOR SHARE until the transaction ends (a sync waits). First in the
-- lock order: schema, languages, document, lock row, draft.
create function public.cms_schema_require(expected_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  stored record;
begin
  select s.spec, s.hash into stored from public.cms_schema s where s.id = 1 for share;

  if not found or expected_hash is null or stored.hash <> expected_hash then
    raise exception 'The schema of the site changed'
      using errcode = 'CMSSC';
  end if;

  return stored.spec;
end;
$$;

revoke all on function public.cms_schema_require(text) from public, anon, authenticated, service_role;

-- The spec when the stored hash is the caller's (held FOR SHARE until the end
-- of the transaction), else null: Publish, Discard and the list of drafts
-- still work for pages without a synced schema, and refuse what depends on
-- it (entries, site texts) with the reason `schema`.
create function public.cms_schema_try(expected_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  stored record;
begin
  select s.spec, s.hash into stored from public.cms_schema s where s.id = 1 for share;

  if not found or expected_hash is null or stored.hash <> expected_hash then
    return null;
  end if;

  return stored.spec;
end;
$$;

revoke all on function public.cms_schema_try(text) from public, anon, authenticated, service_role;
