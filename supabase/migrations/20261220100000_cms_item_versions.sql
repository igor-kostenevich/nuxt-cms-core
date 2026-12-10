-- History of an item (020-7).
--
-- Since 020-1 every publication writes one version of the item: a revision of
-- each language on the site, with one version_id. Revisions before it have no
-- version_id (legacy: one language each). History reads them as versions:
-- one row per version (its languages, who, from where), one row per legacy
-- revision. Read only; Restore stays cms_item_restore.
--
--   * cms_item_versions: a page of them, newest first, by a cursor
--     (created_at, revision) — equal times never skip or repeat a row;
--   * cms_item_version_of: the one row a revision belongs to (a link from
--     Activity to a version older than the first page).
--
-- The source of a version (editor / texts / csv) is read from its `publish`
-- event by the exact version id, never by time; no event, no source.

-- Every version and legacy revision of a document, with its place in time.
-- `current`: what the site shows now — only while the item is on the site
-- (pages and site texts always; an entry published in its original and not
-- taken off): the newest version, or, with no version at all, the newest legacy
-- revision of each language.
create function public.cms_item_version_rows(document uuid, doc_kind text)
returns table (
  revision uuid, version_id uuid, created_at timestamptz, locales text[], legacy boolean,
  author text, current boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  with original as (
    select public.cms_default_locale(null) as code
  ),
  live as (
    select doc_kind <> 'entry' or exists (
      select 1 from public.cms_entries e
        where e.id = document and e.archived_at is null
          and exists (
            select 1 from public.cms_page_published pub, original o
              where pub.page_id = e.id and (o.code is null or pub.locale = o.code)
          )
    ) as on_site
  ),
  groups as (
    select r.version_id,
           -- The revision a Restore of the row names: the original's in a version, else the first language.
           (array_agg(r.id order by (r.locale::text = (select o.code from original o)) desc, r.locale))[1] as revision,
           max(r.created_at) as created_at,
           array_agg(r.locale::text order by r.locale) as locales,
           (array_agg(r.created_by))[1] as created_by,
           -- The language of a legacy row (one revision).
           min(r.locale::text) as locale
      from public.cms_page_revisions r
      where r.page_id = document
      group by coalesce(r.version_id, r.id), r.version_id
  ),
  newest_version as (
    select g.revision from groups g where g.version_id is not null
      order by g.created_at desc, g.revision desc limit 1
  ),
  newest_legacy as (
    select distinct on (g.locale) g.revision
      from groups g
      where g.version_id is null
      order by g.locale, g.created_at desc, g.revision desc
  )
  select g.revision,
         g.version_id,
         g.created_at,
         g.locales,
         g.version_id is null,
         u.email,
         (select l.on_site from live l) and (
           case
             when exists (select 1 from newest_version) then g.revision = (select n.revision from newest_version n)
             else g.revision in (select n.revision from newest_legacy n)
           end
         )
    from groups g
    -- Who published: a member of the CMS only (as the author of a draft, 020-1).
    left join public.cms_users cu on cu.user_id = g.created_by and cu.status = 'active'
    left join auth.users u on u.id = cu.user_id;
$$;

revoke all on function public.cms_item_version_rows(uuid, text) from public, anon, authenticated, service_role;

-- Where versions of a document were published from: its `publish` events,
-- read once, for exactly these version ids (never by time). A version without
-- an event has no source.
create function public.cms_item_version_sources(document uuid, version_ids uuid[])
returns table (version_id uuid, source text)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct on (a.details ->> 'versionId') (a.details ->> 'versionId')::uuid, a.details ->> 'source'
    from public.cms_activity a
    where a.action = 'publish'
      and a.entity_id = document::text
      and a.details ->> 'versionId' = any (select v::text from unnest(version_ids) as v)
    order by a.details ->> 'versionId', a.created_at desc;
$$;

revoke all on function public.cms_item_version_sources(uuid, uuid[]) from public, anon, authenticated, service_role;

-- A page of the history of an item, newest first, after the cursor
-- (before_at, before_revision; null: from the newest).
create function public.cms_item_versions(
  target jsonb,
  page_limit integer default 30,
  before_at timestamptz default null,
  before_revision uuid default null
)
returns table (
  revision uuid, version_id uuid, created_at timestamptz, locales text[], legacy boolean,
  author text, source text, current boolean, total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  found_target record;
begin
  perform public.cms_require_permission('pages.edit');
  select * into found_target from public.cms_texts_resolve(target);

  -- The page first, then the sources of its versions only (one reading of Activity).
  return query
    with everything as (
      select v.*, count(*) over () as total
        from public.cms_item_version_rows(found_target.document, found_target.kind) as v
    ),
    page as (
      select e.* from everything e
        where before_at is null or (e.created_at, e.revision) < (before_at, before_revision)
        order by e.created_at desc, e.revision desc
        limit least(greatest(coalesce(page_limit, 30), 1), 100)
    )
    select p.revision, p.version_id, p.created_at, p.locales, p.legacy, p.author, s.source, p.current, p.total
      from page p
      left join public.cms_item_version_sources(
        found_target.document, (select array_agg(x.version_id) from page x where x.version_id is not null)
      ) as s on s.version_id = p.version_id
      order by p.created_at desc, p.revision desc;
end;
$$;

comment on function public.cms_item_versions(jsonb, integer, timestamptz, uuid) is
  'History of an item (020-7): one row per version (every language of one publication) and per legacy revision, newest first, by a cursor (created_at, revision).';

revoke all on function public.cms_item_versions(jsonb, integer, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.cms_item_versions(jsonb, integer, timestamptz, uuid) to authenticated;

-- The row of the history a revision belongs to (its version, or itself when
-- legacy). A revision of another item: no row.
create function public.cms_item_version_of(target jsonb, of_revision uuid)
returns table (
  revision uuid, version_id uuid, created_at timestamptz, locales text[], legacy boolean,
  author text, source text, current boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  found_target record;
  picked record;
begin
  perform public.cms_require_permission('pages.edit');
  select * into found_target from public.cms_texts_resolve(target);

  select r.id, r.version_id into picked
    from public.cms_page_revisions r
    where r.id = of_revision and r.page_id = found_target.document;

  if not found then
    return;
  end if;

  return query
    select v.revision, v.version_id, v.created_at, v.locales, v.legacy, v.author, s.source, v.current
      from public.cms_item_version_rows(found_target.document, found_target.kind) as v
      left join public.cms_item_version_sources(found_target.document, array[picked.version_id]) as s
        on s.version_id = v.version_id
      where (picked.version_id is not null and v.version_id = picked.version_id)
         or (picked.version_id is null and v.legacy and v.revision = picked.id);
end;
$$;

revoke all on function public.cms_item_version_of(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.cms_item_version_of(jsonb, uuid) to authenticated;

-- Restore: unchanged, but a version none of whose languages is in the CMS any
-- more restores nothing and says so (it used to answer `restored` with an
-- empty list and log a `restore` event).
create or replace function public.cms_item_restore(
  target jsonb,
  revision uuid,
  marker text,
  replace_drafts boolean,
  schema_hash text,
  lock_token uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  found_target record;
  spec jsonb;
  picked record;
  snapshot record;
  restored text[] := '{}';
  replaced boolean := false;
  restored_at timestamptz;
  written timestamptz;
  event record;
begin
  perform public.cms_require_permission('pages.publish');
  select * into found_target from public.cms_texts_resolve(target);

  if found_target.kind = 'texts' then
    spec := public.cms_schema_require(schema_hash);
  else
    spec := public.cms_schema_try(schema_hash);
  end if;

  lock table public.cms_languages in share mode;
  perform public.cms_texts_lock_document(found_target.kind, found_target.document);
  perform public.cms_item_hold(found_target.kind, found_target.document, lock_token);
  perform 1 from public.cms_page_draft d where d.page_id = found_target.document order by d.locale for update;

  if marker is null or marker <> public.cms_item_marker(found_target.document) then
    raise exception 'The item changed since it was confirmed'
      using errcode = 'CMSCH';
  end if;

  select r.version_id, r.locale::text as locale into picked
    from public.cms_page_revisions r
    where r.id = revision and r.page_id = found_target.document;

  if not found then
    raise exception 'Revision % does not belong to this document', revision
      using errcode = 'P0002';
  end if;

  for snapshot in
    select r.locale::text as locale, r.content
      from public.cms_page_revisions r
      where r.page_id = found_target.document
        and (case when picked.version_id is null then r.id = revision else r.version_id = picked.version_id end)
        and (not exists (select 1 from public.cms_languages) or exists (
          select 1 from public.cms_languages l where l.code = r.locale
        ))
      order by r.locale
  loop
    if exists (select 1 from public.cms_page_draft d where d.page_id = found_target.document and d.locale = snapshot.locale) then
      if not coalesce(replace_drafts, false) then
        raise exception 'The document already has a draft in locale "%"', snapshot.locale
          using errcode = 'CMSCF';
      end if;

      replaced := true;
    end if;

    written := public.cms_page_write_draft(found_target.document, snapshot.locale, snapshot.content);
    restored_at := greatest(restored_at, coalesce(written, now()));
    restored := restored || snapshot.locale;
  end loop;

  -- Every language of the version was deleted: nothing is restored, so nothing
  -- is said to be (020-7: no success and no Activity event for an empty restore).
  if cardinality(restored) = 0 then
    raise exception 'The version holds no language of the site'
      using errcode = 'P0002';
  end if;

  select * into event from public.cms_document_event(found_target.document);

  perform public.cms_activity_log(
    'restore', event.entity_type, found_target.document::text, event.entity_label, picked.locale, revision,
    coalesce(event.details, '{}'::jsonb) || jsonb_build_object(
      'replacedDraft', replaced, 'locales', to_jsonb(restored), 'versionId', picked.version_id
    )
  );

  return jsonb_build_object(
    'status', 'restored',
    'restoredAt', restored_at,
    'locales', to_jsonb(restored),
    'legacy', picked.version_id is null
  );
end;
$$;

revoke all on function public.cms_item_restore(jsonb, uuid, text, boolean, text, uuid) from public, anon, authenticated;
grant execute on function public.cms_item_restore(jsonb, uuid, text, boolean, text, uuid) to authenticated;
