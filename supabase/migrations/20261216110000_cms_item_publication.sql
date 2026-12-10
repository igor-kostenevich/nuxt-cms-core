-- CMS Core migration: publication of an item (020-1, with the gate of 020-2).
--
-- An item — a page, an entry, a group of site texts — is published, discarded,
-- restored and put back on the site whole, in every language at once. Content
-- is still stored per language (drafts, published copies, revisions); only the
-- life cycle is the item's. Editing (autosave, drafts) does not change.
--
-- One server path. The per-language functions of 007 / 010c / 014 are no
-- longer callable by clients (they stay as they were until 020-8 removes
-- them): every publication goes through cms_item_publish, with:
--   - the marker of the item: everything the person confirmed (drafts and
--     published copies of every language, the archive flag, the languages);
--     the server recomputes it under the locks and refuses on any difference;
--   - the gate of 020-2 (cms_item_new_gaps / cms_item_gaps);
--   - one version: a snapshot of every language on the site, under one
--     version_id (cms_page_revisions), and one Activity event;
--   - idempotency: the same version_id publishes once.
--
-- Lock order, everywhere: schema row → languages (the table, SHARE for a
-- publication; SHARE ROW EXCLUSIVE, first, for every change of the languages)
-- → document row (FOR NO KEY UPDATE, the mutex of 010d) → version (advisory)
-- → Content Lock row → drafts (by locale). A publication therefore runs after
-- or before a change of the languages, never across it; publications do not
-- block each other (SHARE with SHARE).
--
-- Permissions (cms_can, no new names): publish, discard, restore, archive and
-- put back need pages.publish; the drafts stay open to pages.edit.

-- Versions ---------------------------------------------------------------------------

alter table public.cms_page_revisions
  add column version_id uuid,
  add column version_marker text;

comment on column public.cms_page_revisions.version_id is
  'Publication of the item (020): every language on the site is snapshotted under one id. Null: a revision of one language from before 020.';
comment on column public.cms_page_revisions.version_marker is
  'The marker of the item the publication was confirmed with: a repeat of the same version is recognised, a different one refused.';

create index cms_page_revisions_version on public.cms_page_revisions (version_id) where version_id is not null;

-- The marker of an item ----------------------------------------------------------

-- Everything a confirmation of publish / discard / restore relies on: drafts
-- (time and content) and published copies of every language, the archive flag
-- of an entry, the languages of the site. Opaque to clients.
create function public.cms_item_marker(document uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select md5(concat_ws('#',
    coalesce((
      select string_agg(d.locale || '=' || extract(epoch from d.updated_at)::text || ':' || md5(d.content::text), ',' order by d.locale)
        from public.cms_page_draft d where d.page_id = document
    ), '-'),
    coalesce((
      select string_agg(pub.locale || '=' || extract(epoch from pub.published_at)::text, ',' order by pub.locale)
        from public.cms_page_published pub where pub.page_id = document
    ), '-'),
    coalesce((
      select coalesce(extract(epoch from e.archived_at)::text, 'live') from public.cms_entries e where e.id = document
    ), '-'),
    coalesce((
      select string_agg(l.code || ':' || l.active || ':' || l.is_default, ',' order by l.code) from public.cms_languages l
    ), '-')
  ));
$$;

revoke all on function public.cms_item_marker(uuid) from public, anon, authenticated, service_role;

-- Internal steps -------------------------------------------------------------------

-- Addresses of static pages next to the route of a type (`/blog/archive` for
-- `/blog/[slug]`): no entry of the type takes them. The deployed schema says
-- which (cms_schema.spec.types.<type>.reserved, from the routes of the build).
create function public.cms_entry_slug_reserved(entry_type text, slug text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  -- Compared in lower case on both sides, as the build writes them (020).
  select coalesce((
    select exists (
      select 1 from jsonb_array_elements_text(s.spec -> 'types' -> entry_type -> 'reserved') as r (value)
        where lower(r.value) = lower(slug)
    )
      from public.cms_schema s
      where s.id = 1 and jsonb_typeof(s.spec -> 'types' -> entry_type -> 'reserved') = 'array'
  ), false);
$$;

revoke all on function public.cms_entry_slug_reserved(text, text) from public, anon, authenticated, service_role;

-- The address of an entry follows its publication (014), and is never one of
-- a static page of the site (020; before, only the admin UI checked it).
create or replace function public.cms_entry_publish_slug(target uuid, target_locale text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  entry_type text;
  published_slug text;
  conflict record;
begin
  select e.type into entry_type from public.cms_entries e where e.id = target;

  if entry_type is null then
    return;
  end if;

  -- One publish of the type at a time checks and writes addresses.
  perform pg_advisory_xact_lock(hashtext('cms_entry_slug:' || entry_type));

  published_slug := public.cms_entry_slug_of(
    (select pub.content from public.cms_page_published pub where pub.page_id = target and pub.locale = target_locale)
  );

  if published_slug is not null and public.cms_entry_slug_reserved(entry_type, published_slug) then
    raise exception 'The address "%" is a page of the site', published_slug
      using errcode = 'CMSSL',
            detail = 'reserved';
  end if;

  select * into conflict from public.cms_entry_slug_conflict(entry_type, target, target_locale, published_slug);

  if conflict.holder is not null then
    raise exception 'The address "%" is taken in locale "%"', published_slug, conflict.conflict_locale
      using errcode = 'CMSSL',
            detail = conflict.holder::text;
  end if;

  if published_slug is null then
    delete from public.cms_entry_slugs s where s.entry_id = target and s.locale = target_locale;
  else
    insert into public.cms_entry_slugs as s (entry_id, locale, type, slug)
      values (target, target_locale, entry_type, published_slug)
      on conflict (entry_id, locale) do update set slug = excluded.slug;
  end if;
end;
$$;

-- The draft of one language goes on the site: copied, with the address of an
-- entry, and removed. No revision, Activity, lock or gate: the caller does those.
create function public.cms_item_write_locale(document uuid, target_locale text, publication_time timestamptz)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  draft_content jsonb;
begin
  delete from public.cms_page_draft d
    where d.page_id = document and d.locale = target_locale
    returning d.content into draft_content;

  if draft_content is null then
    return false;
  end if;

  insert into public.cms_page_published as pub (page_id, locale, content, published_at)
    values (document, target_locale, draft_content, publication_time)
    on conflict (page_id, locale) do update
      set content = excluded.content,
          published_at = excluded.published_at;

  perform public.cms_entry_publish_slug(document, target_locale);
  return true;
end;
$$;

revoke all on function public.cms_item_write_locale(uuid, text, timestamptz) from public, anon, authenticated, service_role;

-- Every address an entry holds is still its own: before it goes back on the site.
create function public.cms_entry_slugs_free(target uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  slug record;
  conflict record;
begin
  for slug in
    select s.type, s.locale::text as locale, s.slug from public.cms_entry_slugs s where s.entry_id = target order by s.locale
  loop
    perform pg_advisory_xact_lock(hashtext('cms_entry_slug:' || slug.type));

    if public.cms_entry_slug_reserved(slug.type, slug.slug) then
      raise exception 'The address "%" is a page of the site', slug.slug
        using errcode = 'CMSSL',
              detail = 'reserved';
    end if;

    select * into conflict from public.cms_entry_slug_conflict(slug.type, target, slug.locale, slug.slug);

    if conflict.holder is not null then
      raise exception 'The address "%" is taken in locale "%"', slug.slug, conflict.conflict_locale
        using errcode = 'CMSSL',
              detail = conflict.holder::text;
    end if;
  end loop;
end;
$$;

revoke all on function public.cms_entry_slugs_free(uuid) from public, anon, authenticated, service_role;

-- The Content Lock step: Edit Mode proves its session with the token; every
-- other path (Texts, the lists) is refused while the item is open in an editor.
create function public.cms_item_hold(kind text, document uuid, lock_token uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if kind = 'texts' then
    return;
  end if;

  if lock_token is not null then
    perform 1
      from public.cms_page_locks l
      where l.page_id = document
        and l.token = lock_token
        and l.user_id = auth.uid()
      for update;

    if not found then
      raise exception 'This editing session no longer holds the lock'
        using errcode = 'CMSLL';
    end if;

    return;
  end if;

  perform 1 from public.cms_page_locks l where l.page_id = document for update;

  if public.cms_page_open_in_editor(document) then
    raise exception 'The document is open in the editor'
      using errcode = 'CMSLK';
  end if;
end;
$$;

revoke all on function public.cms_item_hold(text, uuid, uuid) from public, anon, authenticated, service_role;

-- The reason a client is told for a refusal of one item (null: not a refusal).
create function public.cms_item_reason(state text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case state
    when 'CMSCH' then 'changed'
    when 'CMSIG' then 'incomplete'
    when 'CMSOC' then 'other_changes'
    when 'CMSLK' then 'open_in_editor'
    when 'CMSLL' then 'lock_lost'
    when 'CMSSL' then 'slug_conflict'
    when 'CMSSR' then 'slug_required'
    when 'CMSSC' then 'schema'
    when 'CMSVC' then 'version_conflict'
    when 'CMSIV' then 'invalid_version'
    when 'CMSND' then 'no_draft'
    when 'CMSOF' then 'entry_off_site'
    when 'CMSID' then 'entry_initial_draft'
    when 'CMSNO' then 'no_original'
    when 'P0002' then 'not_found'
  end;
$$;

revoke all on function public.cms_item_reason(text) from public, anon, authenticated, service_role;

-- What the declarations say an item needs: entries and site texts are judged by
-- the schema of this build (C-121); pages by their field registry.
create function public.cms_item_require_spec(kind text, entry_type text, spec jsonb)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if (kind = 'texts' and spec is null)
    or (kind = 'entry' and jsonb_typeof(spec -> 'types' -> entry_type) is distinct from 'object') then
    raise exception 'The schema of the site changed'
      using errcode = 'CMSSC';
  end if;
end;
$$;

revoke all on function public.cms_item_require_spec(text, text, jsonb) from public, anon, authenticated, service_role;

-- Publication of one item -----------------------------------------------------------

-- The caller holds the schema row and the languages (SHARE). Raises with a
-- CMS code on a refusal; returns what happened.
create function public.cms_item_publish_one(
  kind text,
  document uuid,
  entry_type text,
  spec jsonb,
  marker text,
  version uuid,
  lock_token uuid,
  texts_only boolean,
  source text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  original text := public.cms_default_locale(null);
  prior record;
  drafts text[];
  archived boolean := false;
  original_published boolean;
  live boolean;
  other text[];
  gaps jsonb;
  publication_time timestamptz := now();
  loc text;
  snapshot record;
  revision uuid;
  event_revision uuid;
  event_locale text;
  event record;
  unarchived boolean := false;
begin
  perform public.cms_texts_lock_document(kind, document);

  if version is null then
    raise exception 'A publication needs a version id'
      using errcode = 'CMSIV';
  end if;

  -- The same version, sent twice at once, is decided once.
  perform pg_advisory_xact_lock(hashtextextended('cms_item_version:' || version::text, 0));

  select r.page_id, r.version_marker, r.created_at into prior
    from public.cms_page_revisions r
    where r.version_id = version
    limit 1;

  if found then
    if prior.page_id <> document then
      raise exception 'The version belongs to another document'
        using errcode = 'CMSIV';
    end if;

    if prior.version_marker is distinct from marker then
      raise exception 'The version was published with another confirmation'
        using errcode = 'CMSVC';
    end if;

    return jsonb_build_object('status', 'already_published', 'versionId', version, 'publishedAt', prior.created_at);
  end if;

  perform public.cms_item_hold(kind, document, lock_token);
  perform 1 from public.cms_page_draft d where d.page_id = document order by d.locale for update;

  if marker is null or marker <> public.cms_item_marker(document) then
    raise exception 'The item changed since it was confirmed'
      using errcode = 'CMSCH';
  end if;

  perform public.cms_item_require_spec(kind, entry_type, spec);

  select coalesce(array_agg(d.locale::text order by d.locale), '{}') into drafts
    from public.cms_page_draft d where d.page_id = document;

  original_published := exists (
    select 1 from public.cms_page_published pub
      where pub.page_id = document and (original is null or pub.locale = original)
  );

  if kind = 'entry' then
    select e.archived_at is not null into archived from public.cms_entries e where e.id = document;
    live := not archived and original_published;

    -- An entry is its original: no publication of translations alone.
    if not original_published and not exists (
      select 1 from public.cms_page_draft d where d.page_id = document and (original is null or d.locale = original)
    ) then
      raise exception 'The original of the entry has no content to publish'
        using errcode = 'CMSNO';
    end if;
  else
    -- A static page and the site texts are always on the site (their code is).
    live := true;
  end if;

  -- Nothing to publish, unless an entry taken off the site goes back as it was.
  if cardinality(drafts) = 0 and not (archived and original_published) then
    raise exception 'Nothing to publish'
      using errcode = 'CMSND';
  end if;

  if texts_only then
    if kind = 'entry' and not live then
      raise exception 'The entry is not on the site'
        using errcode = 'CMSOF';
    end if;

    select coalesce(array_agg(x.loc order by x.loc), '{}') into other
      from unnest(drafts) as x (loc)
      where public.cms_texts_other_changes(kind, document, entry_type, spec, x.loc);

    if cardinality(other) > 0 then
      raise exception 'Changes other than texts'
        using errcode = 'CMSOC',
              detail = to_jsonb(other)::text;
    end if;
  end if;

  -- The gate (020-2): a live item adds no gap; anything else needs none.
  if live then
    select coalesce(jsonb_agg(jsonb_build_object('locale', g.locale, 'address', g.address)), '[]'::jsonb) into gaps
      from public.cms_item_new_gaps(kind, document, entry_type, spec) as g;
  else
    select coalesce(jsonb_agg(jsonb_build_object('locale', g.locale, 'address', g.address)), '[]'::jsonb) into gaps
      from public.cms_item_gaps(kind, document, entry_type, spec, 'working') as g;
  end if;

  if jsonb_array_length(gaps) > 0 then
    raise exception 'The publication would leave texts untranslated'
      using errcode = 'CMSIG',
            detail = public.cms_item_gaps_json(gaps)::text;
  end if;

  foreach loc in array drafts loop
    perform public.cms_item_write_locale(document, loc, publication_time);
  end loop;

  if kind = 'entry' then
    -- A type with a route: the entry needs the address of its original (the
    -- other languages fall back to it).
    if coalesce((spec -> 'types' -> entry_type ->> 'route')::boolean, false) and not exists (
      select 1 from public.cms_entry_slugs s where s.entry_id = document and (original is null or s.locale = original)
    ) then
      raise exception 'The entry needs an address to be published'
        using errcode = 'CMSSR';
    end if;

    if archived then
      perform public.cms_entry_slugs_free(document);
      update public.cms_entries e set archived_at = null where e.id = document;
      unarchived := true;
    end if;

    update public.cms_entries e
      set first_published_at = publication_time
      where e.id = document
        and e.first_published_at is null;
  end if;

  -- One version: a snapshot of every language on the site, the original first.
  for snapshot in
    select pub.locale::text as locale, pub.content
      from public.cms_page_published pub
      where pub.page_id = document
      order by (pub.locale::text = original) desc, pub.locale
  loop
    insert into public.cms_page_revisions (page_id, locale, content, created_at, created_by, version_id, version_marker)
      values (document, snapshot.locale, snapshot.content, publication_time, auth.uid(), version, marker)
      returning id into revision;

    if event_revision is null then
      event_revision := revision;
      event_locale := snapshot.locale;
    end if;
  end loop;

  select * into event from public.cms_document_event(document);

  perform public.cms_activity_log(
    'publish', event.entity_type, document::text, event.entity_label, event_locale, event_revision,
    coalesce(event.details, '{}'::jsonb)
      || jsonb_build_object('locales', to_jsonb(drafts), 'versionId', version, 'source', source)
      || case when unarchived then jsonb_build_object('unarchived', true) else '{}'::jsonb end
  );

  return jsonb_build_object(
    'status', 'published',
    'versionId', version,
    'publishedAt', publication_time,
    'locales', to_jsonb(drafts),
    'unarchived', unarchived
  );
end;
$$;

revoke all on function public.cms_item_publish_one(text, uuid, text, jsonb, text, uuid, uuid, boolean, text) from public, anon, authenticated, service_role;

-- Publication: the RPC ------------------------------------------------------------

-- Publishes up to 20 items, each confirmed with its marker and a version id
-- the client made for it. One call, one transaction: every item in its own
-- subtransaction, so a refused item changes nothing and the others go. Items
-- are locked in the order of their ids (no deadlock between two calls).
-- `source`: 'editor' (Edit Mode, the entry editor: publishes everything the
-- item holds) or 'texts' (refuses changes other than texts).
--
-- items: [{ target, marker, versionId, lockToken? }]
create function public.cms_item_publish(items jsonb, schema_hash text, source text default 'editor')
returns table (target jsonb, status text, reason text, details jsonb)
language plpgsql
security definer
set search_path = ''
as $$
declare
  spec jsonb;
  raw jsonb;
  resolved jsonb := '[]'::jsonb;
  found_target record;
  item jsonb;
  result jsonb;
  failed_state text;
  failed_detail text;
begin
  perform public.cms_require_permission('pages.publish');

  if source is null or source not in ('editor', 'texts') then
    raise exception 'Unknown source of a publication'
      using errcode = '22023';
  end if;

  if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 20 then
    raise exception 'Items must be a list of 1 to 20 items'
      using errcode = '22023';
  end if;

  for raw in select x.value from jsonb_array_elements(items) as x loop
    if jsonb_typeof(raw -> 'marker') is distinct from 'string'
      or jsonb_typeof(raw -> 'versionId') is distinct from 'string'
      or (raw ->> 'versionId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      or (raw ? 'lockToken' and jsonb_typeof(raw -> 'lockToken') <> 'null' and (
        jsonb_typeof(raw -> 'lockToken') <> 'string'
        or (raw ->> 'lockToken') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      )) then
      raise exception 'Every item needs its marker and a version id'
        using errcode = '22023';
    end if;
  end loop;

  -- Lock order: schema, languages, then the documents.
  spec := public.cms_schema_try(schema_hash);
  lock table public.cms_languages in share mode;

  for raw in select x.value from jsonb_array_elements(items) as x loop
    begin
      select * into found_target from public.cms_texts_resolve(raw -> 'target');
      resolved := resolved || jsonb_build_array(jsonb_build_object(
        'raw', raw, 'kind', found_target.kind, 'document', found_target.document, 'type', found_target.entry_type
      ));
    exception when sqlstate 'P0002' then
      resolved := resolved || jsonb_build_array(jsonb_build_object('raw', raw));
    end;
  end loop;

  -- The addresses of each entry type of the batch, before any document, in
  -- one order (cms_entry_publish_slug takes the same lock later, re-entrant):
  -- an item that took it mid-batch would wait for another batch holding a
  -- document of this one (a deadlock).
  perform pg_advisory_xact_lock(hashtext('cms_entry_slug:' || t.entry_type))
    from (
      select distinct x.value ->> 'type' as entry_type
        from jsonb_array_elements(resolved) as x
        where x.value ->> 'kind' = 'entry'
        order by 1
    ) as t;

  for item in
    select x.value from jsonb_array_elements(resolved) as x
      order by (x.value ->> 'document')::uuid nulls first
  loop
    target := item -> 'raw' -> 'target';

    if item ->> 'document' is null then
      status := 'skipped';
      reason := 'not_found';
      details := null;
      return next;
      continue;
    end if;

    begin
      result := public.cms_item_publish_one(
        item ->> 'kind',
        (item ->> 'document')::uuid,
        item ->> 'type',
        spec,
        item -> 'raw' ->> 'marker',
        (item -> 'raw' ->> 'versionId')::uuid,
        (item -> 'raw' ->> 'lockToken')::uuid,
        source <> 'editor',
        source
      );
      status := result ->> 'status';
      reason := null;
      details := result;
    exception when others then
      get stacked diagnostics failed_state = returned_sqlstate, failed_detail = pg_exception_detail;
      reason := public.cms_item_reason(failed_state);

      if reason is null then
        raise;
      end if;

      status := 'skipped';
      details := case failed_state
        when 'CMSIG' then jsonb_build_object('gaps', failed_detail::jsonb)
        when 'CMSOC' then jsonb_build_object('locales', failed_detail::jsonb)
        when 'CMSSL' then jsonb_build_object('holder', failed_detail)
      end;
    end;

    return next;
  end loop;
end;
$$;

revoke all on function public.cms_item_publish(jsonb, text, text) from public, anon, authenticated;
grant execute on function public.cms_item_publish(jsonb, text, text) to authenticated;

-- Preview: what a confirmation shows -----------------------------------------------

-- For up to 200 items: the marker to confirm with, the languages with their
-- drafts (who, when) and published copies, what a publication would leave
-- untranslated, and why it could not go now. Reads only.
create function public.cms_item_preview(targets jsonb, schema_hash text)
returns table (target jsonb, preview jsonb)
language plpgsql
security definer
set search_path = ''
as $$
declare
  spec jsonb;
  raw jsonb;
  found_target record;
  original text := public.cms_default_locale(null);
  archived boolean;
  original_published boolean;
  live boolean;
  spec_ok boolean;
  working jsonb;
  added jsonb;
  locales jsonb;
  has_drafts boolean;
  holder text;
  open_now boolean;
  blocked text;
begin
  perform public.cms_require_permission('pages.edit');

  if jsonb_typeof(targets) is distinct from 'array' or jsonb_array_length(targets) not between 1 and 200 then
    raise exception 'Targets must be a list of 1 to 200 documents'
      using errcode = '22023';
  end if;

  spec := public.cms_schema_try(schema_hash);

  -- Each item once, in the order first asked.
  for raw in
    select t.value from (
      select x.value, min(x.n) as n from jsonb_array_elements(targets) with ordinality as x (value, n) group by x.value
    ) as t
    order by t.n
  loop
    target := raw;

    begin
      select * into found_target from public.cms_texts_resolve(raw);
    exception when sqlstate 'P0002' then
      preview := jsonb_build_object('blocked', 'not_found');
      return next;
      continue;
    end;

    original_published := exists (
      select 1 from public.cms_page_published pub
        where pub.page_id = found_target.document and (original is null or pub.locale = original)
    );
    archived := false;

    if found_target.kind = 'entry' then
      select e.archived_at is not null into archived from public.cms_entries e where e.id = found_target.document;
      live := not archived and original_published;
    else
      live := true;
    end if;

    spec_ok := not ((found_target.kind = 'texts' and spec is null)
      or (found_target.kind = 'entry' and jsonb_typeof(spec -> 'types' -> found_target.entry_type) is distinct from 'object'));

    select coalesce(jsonb_agg(jsonb_build_object('locale', g.locale, 'address', g.address)), '[]'::jsonb) into working
      from public.cms_item_gaps(found_target.kind, found_target.document, found_target.entry_type, spec, 'working') as g;

    if live then
      select coalesce(jsonb_agg(jsonb_build_object('locale', g.locale, 'address', g.address)), '[]'::jsonb) into added
        from public.cms_item_new_gaps(found_target.kind, found_target.document, found_target.entry_type, spec) as g;
    else
      added := working;
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
        'locale', l.code,
        'active', l.active,
        'isDefault', l.is_default,
        'draftUpdatedAt', d.updated_at,
        'draftBy', u.email,
        -- Whose draft (Discard warns about other people's work) and how much it changes.
        'draftMine', d.page_id is not null and d.updated_by is not distinct from auth.uid(),
        'changes', case when d.page_id is not null
          then (select count(*)::integer from public.cms_texts_diff(pub.content, d.content)) end,
        'publishedAt', pub.published_at,
        'otherChanges', d.page_id is not null
          and public.cms_texts_other_changes(found_target.kind, found_target.document, found_target.entry_type, spec, l.code)
      ) order by l.sort_order, l.code), '[]'::jsonb)
      into locales
      from public.cms_languages l
      left join public.cms_page_draft d on d.page_id = found_target.document and d.locale = l.code
      -- Who saved the draft: a member of the CMS only (not a former one).
      left join public.cms_users cu on cu.user_id = d.updated_by and cu.status = 'active'
      left join auth.users u on u.id = cu.user_id
      left join public.cms_page_published pub on pub.page_id = found_target.document and pub.locale = l.code;

    has_drafts := exists (select 1 from public.cms_page_draft d where d.page_id = found_target.document);
    open_now := found_target.kind <> 'texts' and public.cms_page_open_in_editor(found_target.document);
    holder := null;

    if open_now then
      -- Who holds it: a member of the CMS only (as draftBy).
      select u.email into holder
        from public.cms_page_locks l
        join public.cms_users cu on cu.user_id = l.user_id and cu.status = 'active'
        join auth.users u on u.id = l.user_id
        where l.page_id = found_target.document;
    end if;

    blocked := case
      when not spec_ok then 'schema'
      when not has_drafts and not (archived and original_published) then 'no_draft'
      when jsonb_array_length(added) > 0 then 'incomplete'
    end;

    preview := jsonb_build_object(
      'kind', found_target.kind,
      'key', found_target.target_key,
      'entryType', found_target.entry_type,
      'marker', public.cms_item_marker(found_target.document),
      'live', live,
      'archived', archived,
      'originalPublished', original_published,
      'openInEditor', open_now,
      'openBy', holder,
      'locales', locales,
      'gaps', public.cms_item_gaps_json(added),
      'missing', public.cms_item_gaps_json(working),
      'blocked', blocked
    );
    return next;
  end loop;
end;
$$;

revoke all on function public.cms_item_preview(jsonb, text) from public, anon, authenticated;
grant execute on function public.cms_item_preview(jsonb, text) to authenticated;

-- Discard -----------------------------------------------------------------------

-- Drops the drafts of every language of an item; the site keeps what it has.
-- Not for an entry never published in its original (deleting it is a separate
-- action, C-108).
create function public.cms_item_discard(target jsonb, marker text, schema_hash text, lock_token uuid default null, source text default 'editor')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  found_target record;
  spec jsonb;
  original text := public.cms_default_locale(null);
  drafts text[];
  other text[];
begin
  perform public.cms_require_permission('pages.publish');

  if source is null or source not in ('editor', 'texts') then
    raise exception 'Unknown source of a discard'
      using errcode = '22023';
  end if;

  select * into found_target from public.cms_texts_resolve(target);
  spec := public.cms_schema_try(schema_hash);
  lock table public.cms_languages in share mode;
  perform public.cms_texts_lock_document(found_target.kind, found_target.document);
  perform public.cms_item_hold(found_target.kind, found_target.document, lock_token);
  perform 1 from public.cms_page_draft d where d.page_id = found_target.document order by d.locale for update;

  if marker is null or marker <> public.cms_item_marker(found_target.document) then
    raise exception 'The item changed since it was confirmed'
      using errcode = 'CMSCH';
  end if;

  select coalesce(array_agg(d.locale::text order by d.locale), '{}') into drafts
    from public.cms_page_draft d where d.page_id = found_target.document;

  if cardinality(drafts) = 0 then
    raise exception 'Nothing to discard'
      using errcode = 'CMSND';
  end if;

  if found_target.kind = 'entry' and not exists (
    select 1 from public.cms_page_published pub
      where pub.page_id = found_target.document and (original is null or pub.locale = original)
  ) then
    raise exception 'The entry was never published: delete it instead'
      using errcode = 'CMSID';
  end if;

  if source <> 'editor' then
    perform public.cms_item_require_spec(found_target.kind, found_target.entry_type, spec);

    select coalesce(array_agg(x.loc order by x.loc), '{}') into other
      from unnest(drafts) as x (loc)
      where public.cms_texts_other_changes(found_target.kind, found_target.document, found_target.entry_type, spec, x.loc);

    if cardinality(other) > 0 then
      raise exception 'Changes other than texts'
        using errcode = 'CMSOC',
              detail = to_jsonb(other)::text;
    end if;
  end if;

  delete from public.cms_page_draft d where d.page_id = found_target.document;

  return jsonb_build_object('status', 'discarded', 'locales', to_jsonb(drafts));
end;
$$;

revoke all on function public.cms_item_discard(jsonb, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.cms_item_discard(jsonb, text, text, uuid, text) to authenticated;

-- Restore -------------------------------------------------------------------------

-- A version back into the drafts; nothing goes on the site. A version of 020:
-- every language it holds (a language added since keeps its own state, a
-- deleted one is skipped). A revision from before 020: its language only.
-- Drafts there are replaced only with `replace_drafts` (confirmed).
create function public.cms_item_restore(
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

-- Back on the site ----------------------------------------------------------------

-- Puts an entry taken off the site back as it was published: drafts stay
-- drafts. Confirmed with a marker (required). Its published state must leave no active language untranslated
-- (020-2); a complete translation that is only in a draft is published with
-- the entry instead (cms_item_publish of an archived entry).
create function public.cms_item_unarchive(target jsonb, marker text, schema_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  found_target record;
  spec jsonb;
  original text := public.cms_default_locale(null);
  gaps jsonb;
  event record;
begin
  perform public.cms_require_permission('pages.publish');
  select * into found_target from public.cms_texts_resolve(target);

  if found_target.kind <> 'entry' then
    raise exception 'Only an entry is taken off the site'
      using errcode = '22023';
  end if;

  spec := public.cms_schema_try(schema_hash);
  lock table public.cms_languages in share mode;
  -- The addresses of the type before the document (as cms_item_publish does).
  perform pg_advisory_xact_lock(hashtext('cms_entry_slug:' || found_target.entry_type));
  perform public.cms_texts_lock_document('entry', found_target.document);
  perform public.cms_item_hold('entry', found_target.document, null);

  -- Confirmed with the state the person acted on: the marker Archive returned
  -- (Undo) or a preview. Anything newer (another admin) refuses it.
  if marker is null or marker <> public.cms_item_marker(found_target.document) then
    raise exception 'The item changed since it was confirmed'
      using errcode = 'CMSCH';
  end if;

  if not exists (select 1 from public.cms_entries e where e.id = found_target.document and e.archived_at is not null) then
    return jsonb_build_object('status', 'unchanged');
  end if;

  perform public.cms_item_require_spec('entry', found_target.entry_type, spec);

  if exists (
    select 1 from public.cms_page_published pub
      where pub.page_id = found_target.document and (original is null or pub.locale = original)
  ) then
    select coalesce(jsonb_agg(jsonb_build_object('locale', g.locale, 'address', g.address)), '[]'::jsonb) into gaps
      from public.cms_item_gaps('entry', found_target.document, found_target.entry_type, spec, 'published') as g;

    if jsonb_array_length(gaps) > 0 then
      raise exception 'The entry would be on the site with texts untranslated'
        using errcode = 'CMSIG',
              detail = public.cms_item_gaps_json(gaps)::text;
    end if;

    if coalesce((spec -> 'types' -> found_target.entry_type ->> 'route')::boolean, false) and not exists (
      select 1 from public.cms_entry_slugs s where s.entry_id = found_target.document and (original is null or s.locale = original)
    ) then
      raise exception 'The entry needs an address to be on the site'
        using errcode = 'CMSSR';
    end if;

    perform public.cms_entry_slugs_free(found_target.document);
  end if;

  update public.cms_entries e set archived_at = null where e.id = found_target.document;

  select * into event from public.cms_document_event(found_target.document);
  perform public.cms_activity_log('unarchive', 'entry', found_target.document::text, event.entity_label, null, null, event.details);

  return jsonb_build_object('status', 'unarchived');
end;
$$;

revoke all on function public.cms_item_unarchive(jsonb, text, text) from public, anon, authenticated;
grant execute on function public.cms_item_unarchive(jsonb, text, text) to authenticated;

-- Taking an entry off the site: item-wide by nature, with an optional marker; it
-- returns the marker of the state it left, for Undo -----------------------------

drop function public.cms_entry_archive(text, uuid);

create function public.cms_entry_archive(entry_type text, entry_id uuid, expected_marker text default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  event record;
begin
  perform public.cms_require_permission('pages.publish');
  perform public.cms_entry_lock_row(entry_type, entry_id);

  if public.cms_page_open_in_editor(entry_id) then
    raise exception 'The entry is open in the editor'
      using errcode = 'CMSLK';
  end if;

  if expected_marker is not null and expected_marker <> public.cms_item_marker(entry_id) then
    raise exception 'The item changed since it was confirmed'
      using errcode = 'CMSCH';
  end if;

  update public.cms_entries e
    set archived_at = now()
    where e.id = entry_id
      and e.archived_at is null;

  if found then
    select * into event from public.cms_document_event(entry_id);
    perform public.cms_activity_log('archive', 'entry', entry_id::text, event.entity_label, null, null, event.details);
  end if;

  -- The state after it: what Undo confirms (cms_item_unarchive).
  return public.cms_item_marker(entry_id);
end;
$$;

revoke all on function public.cms_entry_archive(text, uuid, text) from public, anon, authenticated;
grant execute on function public.cms_entry_archive(text, uuid, text) to authenticated;

drop function public.cms_entry_take_off(text, uuid, uuid);

create function public.cms_entry_take_off(entry_type text, entry_id uuid, lock_token uuid, expected_marker text default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  event record;
begin
  perform public.cms_require_permission('pages.publish');
  perform public.cms_entry_lock_row(entry_type, entry_id);
  perform public.cms_entry_held_lock(entry_type, entry_id, lock_token);

  if expected_marker is not null and expected_marker <> public.cms_item_marker(entry_id) then
    raise exception 'The item changed since it was confirmed'
      using errcode = 'CMSCH';
  end if;

  update public.cms_entries e
    set archived_at = now()
    where e.id = entry_id
      and e.archived_at is null;

  if found then
    select * into event from public.cms_document_event(entry_id);
    perform public.cms_activity_log('archive', 'entry', entry_id::text, event.entity_label, null, null, event.details);
  end if;

  -- The state after it: what Undo confirms (cms_item_unarchive).
  return public.cms_item_marker(entry_id);
end;
$$;

revoke all on function public.cms_entry_take_off(text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.cms_entry_take_off(text, uuid, uuid, text) to authenticated;

-- An entry is on the site by its original --------------------------------------------

-- Visible while not taken off the site and published in the original. A
-- published translation alone never shows an entry; a translation that is not
-- published shows the original (decision 9 of 020).
create or replace function public.cms_entry_public(entry_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.cms_entries e
      where e.id = entry_id
        and e.archived_at is null
        and exists (
          select 1
            from public.cms_page_published pub
            where pub.page_id = e.id
              and (
                not exists (select 1 from public.cms_languages)
                or pub.locale = (select l.code from public.cms_languages l where l.is_default)
              )
        )
  );
$$;

-- Published content of an entry is public only while the entry is (by its
-- original): the policies of cms_page_published read this. A translation of an
-- entry whose original is not published stays off the site (020).
create or replace function public.cms_document_public(document_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  -- The rule of cms_entry_public, written out: the policies call this for every
  -- published row, and a nested security definer call there made a public
  -- list of 5000 entries five times slower (measured on t10c).
  select not exists (
    select 1
      from public.cms_entries e
      where e.id = document_id
        and (e.archived_at is not null or not exists (
          select 1
            from public.cms_page_published pub
            where pub.page_id = e.id
              and (
                pub.locale = (select l.code from public.cms_languages l where l.is_default)
                or not exists (select 1 from public.cms_languages)
              )
        ))
  );
$$;

-- Languages: serialized with publications; a language goes live complete -------------

create or replace function public.cms_language_set_active(code text, active boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_is_default boolean;
  target_active boolean;
  target_name text;
  stored record;
  doc record;
  counted record;
  blocked integer := 0;
  missing integer := 0;
begin
  perform public.cms_require_permission('languages.manage');

  -- First: no publication runs across the check below, and none starts until
  -- the change commits.
  lock table public.cms_languages in share row exclusive mode;

  select l.is_default, l.active, l.name
    into target_is_default, target_active, target_name
    from public.cms_languages l
    where l.code = cms_language_set_active.code
    for update;

  if target_is_default is null then
    raise exception 'Language "%" does not exist', code
      using errcode = 'P0002';
  end if;

  if target_is_default and not active then
    raise exception 'The default language cannot be disabled'
      using errcode = '23514';
  end if;

  -- A language goes live complete (020-2): what is published, with the texts
  -- from code, leaves nothing untranslated in it. Drafts are not published.
  if active and not target_active and not target_is_default then
    select s.spec, s.hash into stored from public.cms_schema s where s.id = 1;

    for doc in
      select 0 as rank, 'page'::text as doc_kind, p.id, null::text as doc_type
        from public.cms_pages p
      union all
      select 1, 'texts', g.id, null
        from public.cms_text_groups g
        join public.cms_texts_schema_groups(stored.spec) as s on s.group_key = g.key
      union all
      select 2, 'entry', e.id, e.type
        from public.cms_entries e
        where public.cms_entry_public(e.id)
      order by 1, 3
    loop
      select c.total, c.translated into counted
        from public.cms_texts_counted(doc.doc_kind, doc.id, doc.doc_type, stored.spec, stored.hash, code, 'published') as c;

      if counted.translated < counted.total then
        blocked := blocked + 1;
        missing := missing + counted.total - counted.translated;
      end if;
    end loop;

    if blocked > 0 then
      raise exception 'Language "%" is not translated completely', code
        using errcode = 'CMSIG',
              detail = jsonb_build_object('documents', blocked, 'missing', missing)::text;
    end if;
  end if;

  update public.cms_languages l
    set active = cms_language_set_active.active
    where l.code = cms_language_set_active.code;

  if target_active is distinct from active then
    perform public.cms_activity_log(case when active then 'show' else 'hide' end, 'language', code, target_name);
  end if;
end;
$$;

create or replace function public.cms_language_update(code text, name text, native_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.cms_require_permission('languages.manage');
  lock table public.cms_languages in share row exclusive mode;

  update public.cms_languages l
    set name = btrim(cms_language_update.name),
        native_name = btrim(cms_language_update.native_name)
    where l.code = cms_language_update.code;

  if not found then
    raise exception 'Language "%" does not exist', code
      using errcode = 'P0002';
  end if;
end;
$$;

create or replace function public.cms_language_reorder(codes text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.cms_require_permission('languages.manage');
  lock table public.cms_languages in share row exclusive mode;

  -- Every row. Supabase rejects UPDATE / DELETE without WHERE (safeupdate),
  -- inside functions too, hence the explicit condition.
  update public.cms_languages l
    set sort_order = coalesce(
      array_position(codes, l.code::text) - 1,
      cardinality(codes) + l.sort_order
    )
    where l.code is not null;
end;
$$;

-- The per-language paths are internal now (removed in 020-8) --------------------------

revoke all on function public.cms_page_publish(text, text, uuid) from public, anon, authenticated;
revoke all on function public.cms_page_restore(text, text, uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.cms_entry_publish(text, uuid, text, uuid, boolean) from public, anon, authenticated;
revoke all on function public.cms_entry_restore(text, uuid, text, uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.cms_entry_unarchive(text, uuid) from public, anon, authenticated;
revoke all on function public.cms_texts_publish(text, jsonb, text) from public, anon, authenticated;
revoke all on function public.cms_texts_discard(text, jsonb, text) from public, anon, authenticated;
revoke all on function public.cms_text_group_restore(text, text, uuid, boolean, text) from public, anon, authenticated;
