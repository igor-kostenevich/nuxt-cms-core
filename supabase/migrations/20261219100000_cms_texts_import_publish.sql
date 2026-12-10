-- CSV import with publication (020-6).
--
-- A translation file is imported into drafts (010c-4, unchanged) or, by an
-- owner or admin who chose it, imported and saved to the site: each live item
-- whose Review was clean goes on the site whole, in every language, through
-- the gate of every publication (020-1, 020-2), only when every row of it was
-- written as agreed. The body of one document of Apply is shared, so both
-- paths write exactly alike.

-- One document of a CSV import (010c-4), unchanged: the rows of the document
-- checked again under its mutex and written with `expected` (cms_texts_set),
-- whole or not at all (a subtransaction). The caller holds the schema, the
-- languages and the document order. Shared by Apply (drafts) and Apply with
-- publication (020-6), so both write exactly alike.
create function public.cms_texts_import_doc(
  target_locale text,
  original text,
  spec jsonb,
  schema_hash text,
  overwrite boolean,
  doc_target jsonb,
  doc_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  resolved record;
  units jsonb;
  base jsonb;
  item record;
  unit jsonb;
  writes jsonb;
  expected jsonb;
  decided jsonb;
  part record;
  written jsonb;
  conflicts jsonb;
  doc_results jsonb;
  outcome jsonb;
  hint_code text;
begin
    doc_results := '[]'::jsonb;

    begin
      -- A subtransaction: an expected failure rolls back this document only.
      begin
        select * into resolved from public.cms_texts_resolve(doc_target);
      exception when sqlstate '22023' then
        -- Not a target (an id that is no uuid): a document that is not there.
        raise exception 'The document does not exist'
          using errcode = 'P0002';
      end;

      if resolved.kind <> 'page' and spec is null then
        raise exception 'The schema of the site changed'
          using errcode = 'CMSSC';
      end if;

      perform public.cms_texts_lock_document(resolved.kind, resolved.document);

      if resolved.kind <> 'texts' and public.cms_page_open_in_editor(resolved.document) then
        select coalesce(jsonb_agg(jsonb_build_object('i', (x ->> 'i')::integer, 'status', 'skipped', 'reason', 'open_in_editor')), '[]'::jsonb)
          into doc_results
          from jsonb_array_elements(doc_items) as x;
        return doc_results;
      end if;

      select coalesce(jsonb_object_agg(v.address, jsonb_build_object(
          'leaf', v.leaf,
          'original', public.cms_texts_file_original(v.leaf, coalesce(v.original, to_jsonb(v.code_text))),
          'translation', v.translation
        )), '{}'::jsonb)
        into units
        from public.cms_texts_values(resolved.kind, resolved.document, resolved.entry_type, spec, target_locale) as v;
      base := coalesce(public.cms_texts_working(resolved.document, original), '{}'::jsonb);
      writes := '{}'::jsonb;
      expected := '{}'::jsonb;
      decided := '[]'::jsonb;

      for item in select (x ->> 'i')::integer as i, x ->> 'address' as address, x ->> 'leaf' as row_leaf,
                         x -> 'original' as file_original, x -> 'value' as value, x -> 'previous' as previous
        from jsonb_array_elements(doc_items) as x
      loop
        unit := units -> item.address;

        if unit is null then
          outcome := jsonb_build_object('status', 'skipped', 'reason', 'not_a_text');
        elsif item.row_leaf is not null and item.row_leaf <> unit ->> 'leaf' then
          -- The kind of the field is not the one the value was read as: never converted.
          outcome := jsonb_build_object('status', 'conflict', 'reason', 'kind_changed');
        elsif not public.cms_texts_same(item.file_original, unit -> 'original') then
          outcome := jsonb_build_object('status', 'conflict', 'reason', 'original_changed');
        elsif not public.cms_texts_has_text(item.value) then
          -- An empty cell never deletes a translation.
          outcome := jsonb_build_object('status', 'skipped', 'reason', 'empty');
        elsif public.cms_texts_same(unit -> 'translation', item.value) then
          outcome := jsonb_build_object('status', 'already_applied');
        elsif not public.cms_texts_same(unit -> 'translation', item.previous) then
          -- Changed after Review (another editor, another tab): never overwritten.
          outcome := jsonb_build_object('status', 'conflict', 'reason', 'changed');
        elsif public.cms_texts_has_text(unit -> 'translation') and not coalesce(overwrite, false) then
          outcome := jsonb_build_object('status', 'skipped', 'reason', 'exists');
        elsif writes ? item.address then
          outcome := jsonb_build_object('status', 'skipped', 'reason', 'duplicate');
        else
          begin
            perform public.cms_texts_check_value(resolved.kind, resolved.document, resolved.entry_type, spec,
              resolved.target_key, false, base, item.address, item.value);
            writes := writes || jsonb_build_object(item.address, item.value);
            -- The value as it is now (checked against `previous` above).
            expected := expected || jsonb_build_object(item.address, coalesce(unit -> 'translation', 'null'::jsonb));
            -- `a`: the address, for the conflict report below (not returned).
            outcome := jsonb_build_object('status', 'applied', 'a', item.address);
          exception when sqlstate '23514' then
            -- The rule that refused it, as a code (the client words it).
            get stacked diagnostics hint_code = pg_exception_hint;
            outcome := jsonb_build_object('status', 'failed', 'reason', 'invalid', 'rule', coalesce(nullif(hint_code, ''), 'not_valid'));
          end;
        end if;

        decided := decided || jsonb_build_array(outcome || jsonb_build_object('i', item.i));
      end loop;

      -- A translation of a page or an entry holds up to 1000 texts (the shape of a draft,
      -- cms_page_check_draft_shape): a document that would pass it is refused whole, with the
      -- reason, not as an error of the database.
      if writes <> '{}'::jsonb and resolved.kind <> 'texts'
        and (select count(*) from jsonb_object_keys(coalesce(public.cms_texts_working(resolved.document, target_locale), '{}'::jsonb) || writes)) > 1000 then
        select coalesce(jsonb_agg(case
            when d ->> 'status' = 'applied' then jsonb_build_object('i', d -> 'i', 'status', 'failed', 'reason', 'invalid', 'rule', 'too_many')
            else d
          end), '[]'::jsonb)
          into decided
          from jsonb_array_elements(decided) as d;
        writes := '{}'::jsonb;
      end if;

      if writes <> '{}'::jsonb then
        -- The write of the Texts screen: its locks, lock check and `expected`,
        -- in parts of 500 texts (its limit), in this subtransaction: a later
        -- part that fails (a conflict, an error) undoes the earlier ones, so a
        -- document is written whole or not at all.
        for part in
          select jsonb_object_agg(k.key, writes -> k.key) as w, jsonb_object_agg(k.key, expected -> k.key) as x
            from (
              select key, (row_number() over (order by key) - 1) / 500 as n from jsonb_object_keys(writes) as key
            ) as k
            group by k.n
            order by k.n
        loop
          written := public.cms_texts_set(doc_target, target_locale, part.w, part.x, schema_hash);

          if jsonb_array_length(written -> 'conflicts') > 0 then
            raise exception '%', (written -> 'conflicts')::text
              using errcode = 'CMSCC';
          end if;
        end loop;
      end if;

      select coalesce(jsonb_agg(d - 'a'), '[]'::jsonb) into doc_results from jsonb_array_elements(decided) as d;
      return doc_results;
    exception
      when sqlstate 'CMSSC' then
        raise;
      when sqlstate 'CMSCC' then
        -- The document was changed under the write (`expected`): nothing of it
        -- is written; the texts that changed are conflicts, the rest skipped.
        conflicts := sqlerrm::jsonb;

        select coalesce(jsonb_agg((case
            when d ->> 'status' = 'applied' and conflicts ? (d ->> 'a') then d || '{"status": "conflict", "reason": "changed"}'::jsonb
            when d ->> 'status' = 'applied' then d || '{"status": "skipped", "reason": "document_conflict"}'::jsonb
            else d
          end) - 'a'), '[]'::jsonb)
          into doc_results
          from jsonb_array_elements(decided) as d;

        return doc_results;
      when sqlstate 'P0002' then
        select coalesce(jsonb_agg(jsonb_build_object('i', (x ->> 'i')::integer, 'status', 'skipped', 'reason', 'not_found')), '[]'::jsonb)
          into doc_results from jsonb_array_elements(doc_items) as x;
        return doc_results;
      when sqlstate 'CMSLK' then
        select coalesce(jsonb_agg(jsonb_build_object('i', (x ->> 'i')::integer, 'status', 'skipped', 'reason', 'open_in_editor')), '[]'::jsonb)
          into doc_results from jsonb_array_elements(doc_items) as x;
        return doc_results;
      when others then
        -- Only the SQLSTATE goes to the client: never the text of an internal error.
        select coalesce(jsonb_agg(jsonb_build_object('i', (x ->> 'i')::integer, 'status', 'failed', 'reason', 'error',
            'code', sqlstate)), '[]'::jsonb)
          into doc_results from jsonb_array_elements(doc_items) as x;
        return doc_results;
    end;

  return doc_results;
end;
$$;

revoke all on function public.cms_texts_import_doc(text, text, jsonb, text, boolean, jsonb, jsonb) from public, anon, authenticated, service_role;

create or replace function public.cms_texts_import_apply(target_locale text, docs jsonb, overwrite boolean, schema_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  spec jsonb;
  original text;
  doc record;
  results jsonb := '[]'::jsonb;
  total_rows integer;
begin
  perform public.cms_require_permission('pages.edit');

  if jsonb_typeof(docs) is distinct from 'array' or jsonb_array_length(docs) > 200 or octet_length(docs::text) > 2097152 then
    raise exception 'A batch is up to 200 documents and 2 MB'
      using errcode = '23514';
  end if;

  if exists (select 1 from jsonb_array_elements(docs) as d where jsonb_typeof(d) is distinct from 'object' or jsonb_typeof(d -> 'rows') is distinct from 'array') then
    raise exception 'A document of a batch is { target, rows }'
      using errcode = '23514';
  end if;

  select coalesce(sum(jsonb_array_length(d -> 'rows')), 0) into total_rows from jsonb_array_elements(docs) as d;

  if total_rows > 2000 then
    raise exception 'A batch is up to 2000 rows'
      using errcode = '23514';
  end if;

  -- Lock order: the schema row, the languages, then the documents.
  spec := public.cms_schema_try(schema_hash);

  if schema_hash is not null and spec is null then
    raise exception 'The schema of the site changed'
      using errcode = 'CMSSC';
  end if;

  original := public.cms_texts_lock_languages(target_locale);
  perform public.cms_texts_file_locale(target_locale);

  for doc in
    select d.value -> 'target' as target, d.value -> 'rows' as items,
           coalesce(p.key, g.key, e.id::text) as sort_key,
           case when p.id is not null then 0 when g.id is not null then 1 else 2 end as rank
      from jsonb_array_elements(docs) as d
      left join public.cms_pages p on jsonb_typeof(d.value -> 'target' -> 'page') = 'string' and p.key = d.value -> 'target' ->> 'page'
      left join public.cms_text_groups g on jsonb_typeof(d.value -> 'target' -> 'texts') = 'string' and g.key = d.value -> 'target' ->> 'texts'
      left join public.cms_entries e on jsonb_typeof(d.value -> 'target' -> 'entry') = 'string'
        -- A case, not an AND: the cast must not run on a value that is not a uuid.
        and e.id = case when (d.value -> 'target' ->> 'entry') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
          then (d.value -> 'target' ->> 'entry')::uuid end
      order by rank, sort_key
  loop
    results := results || public.cms_texts_import_doc(target_locale, original, spec, schema_hash, overwrite, doc.target, doc.items);
  end loop;

  return results;
end;
$$;

-- Import and save to the site (020-6) ----------------------------------------------------

-- What a CSV publication of one item was agreed on: the item's marker at
-- Review (M0), the language of the file, Overwrite and exactly the rows of the
-- file for it. Stored as the version_marker of the version it publishes: a
-- retry of the same operation is recognised (already_published); the same
-- version id with another state, language, Overwrite or other rows is not
-- (version_conflict).
create function public.cms_texts_import_agreed(marker text, target_locale text, overwrite boolean, doc_items jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select 'csv:' || md5(concat_ws('|', marker, target_locale, coalesce(overwrite, false)::text, (
    select coalesce(jsonb_agg(jsonb_build_array(x -> 'address', x -> 'leaf', x -> 'original', x -> 'value', x -> 'previous')
      order by x ->> 'address', (x ->> 'i')::integer), '[]'::jsonb)::text
      from jsonb_array_elements(doc_items) as x
  )));
$$;

revoke all on function public.cms_texts_import_agreed(text, text, boolean, jsonb) from public, anon, authenticated, service_role;

-- The names of items (020-6): what a person reads in the plan and the report
-- of an import (an entry by its title, as the lists of the admin name it).
-- Up to 200 targets; an item that is not there has no name.
create function public.cms_item_labels(targets jsonb)
returns table (target jsonb, label text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  raw jsonb;
  found_target record;
  event record;
begin
  perform public.cms_require_permission('pages.edit');

  if jsonb_typeof(targets) is distinct from 'array' or jsonb_array_length(targets) > 200 then
    raise exception 'Targets must be a list of up to 200 documents'
      using errcode = '22023';
  end if;

  for raw in select x.value from jsonb_array_elements(targets) as x loop
    target := raw;
    label := null;

    begin
      select * into found_target from public.cms_texts_resolve(raw);
      select * into event from public.cms_document_event(found_target.document);
      label := event.entity_label;
    exception when sqlstate 'P0002' or sqlstate '22023' then
      label := null;
    end;

    return next;
  end loop;
end;
$$;

revoke all on function public.cms_item_labels(jsonb) from public, anon, authenticated;
grant execute on function public.cms_item_labels(jsonb) to authenticated;

-- Up to 20 items of a file, each confirmed with its marker from Review (M0)
-- and a version id made once for the confirmation. Per item, in its own
-- subtransaction:
--   1. a version with this id already published: the same item and the same
--      agreed state → already_published (a retry); otherwise refused;
--   2. M1 (the marker now, under the item's lock) ≠ M0 → the rows are written
--      as Apply writes them (each with `expected`), nothing is published
--      (`changed`);
--   3. M1 = M0 → the rows are written; only when every row of the item was
--      written as agreed (applied / already applied, at least one applied) the
--      item is published in a savepoint, through the gate of every
--      publication (cms_item_publish_one, texts only, no lock token): a
--      refusal rolls back the savepoint only, the imported texts stay in
--      the draft, the reason is returned.
-- Lock order as cms_item_publish: the schema, the languages (SHARE), the
-- addresses of the entry types of the batch, then the items by id.
--
-- docs: [{ target, rows, marker, versionId }]; the limits of Apply hold too.
create function public.cms_texts_import_publish(target_locale text, docs jsonb, overwrite boolean, schema_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  spec jsonb;
  original text;
  total_rows integer;
  raw jsonb;
  resolved jsonb := '[]'::jsonb;
  found_target record;
  item jsonb;
  doc_id uuid;
  version uuid;
  m0 text;
  m1 text;
  agreed text;
  prior record;
  doc_rows jsonb;
  written_rows integer;
  agreed_rows integer;
  published jsonb;
  failed_state text;
  failed_detail text;
  item_status text;
  item_reason text;
  item_details jsonb;
  rows_out jsonb := '[]'::jsonb;
  items_out jsonb := '[]'::jsonb;
begin
  perform public.cms_require_permission('pages.edit');
  perform public.cms_require_permission('pages.publish');

  if jsonb_typeof(docs) is distinct from 'array' or jsonb_array_length(docs) not between 1 and 20 or octet_length(docs::text) > 2097152 then
    raise exception 'A batch with publication is 1 to 20 documents and up to 2 MB'
      using errcode = '23514';
  end if;

  for raw in select d.value from jsonb_array_elements(docs) as d loop
    if jsonb_typeof(raw) is distinct from 'object' or jsonb_typeof(raw -> 'rows') is distinct from 'array'
      or jsonb_typeof(raw -> 'marker') is distinct from 'string'
      or jsonb_typeof(raw -> 'versionId') is distinct from 'string'
      or (raw ->> 'versionId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      raise exception 'A document of a batch with publication is { target, rows, marker, versionId }'
        using errcode = '23514';
    end if;
  end loop;

  select coalesce(sum(jsonb_array_length(d -> 'rows')), 0) into total_rows from jsonb_array_elements(docs) as d;

  if total_rows > 2000 then
    raise exception 'A batch is up to 2000 rows'
      using errcode = '23514';
  end if;

  -- Lock order: the schema, the languages (SHARE, as every publication), the
  -- addresses of the entry types, then the documents by id.
  spec := public.cms_schema_try(schema_hash);

  if schema_hash is not null and spec is null then
    raise exception 'The schema of the site changed'
      using errcode = 'CMSSC';
  end if;

  lock table public.cms_languages in share mode;
  original := public.cms_texts_lock_languages(target_locale);
  perform public.cms_texts_file_locale(target_locale);

  for raw in select d.value from jsonb_array_elements(docs) as d loop
    begin
      select * into found_target from public.cms_texts_resolve(raw -> 'target');
      resolved := resolved || jsonb_build_array(jsonb_build_object(
        'raw', raw, 'kind', found_target.kind, 'document', found_target.document, 'type', found_target.entry_type
      ));
    exception when sqlstate 'P0002' or sqlstate '22023' then
      resolved := resolved || jsonb_build_array(jsonb_build_object('raw', raw));
    end;
  end loop;

  -- As cms_item_publish (C-3): the addresses of each entry type before any document.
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
    raw := item -> 'raw';
    item_reason := null;
    item_details := null;

    if item ->> 'document' is null then
      rows_out := rows_out || public.cms_texts_import_doc(target_locale, original, spec, schema_hash, overwrite, raw -> 'target', raw -> 'rows');
      items_out := items_out || jsonb_build_array(jsonb_build_object('target', raw -> 'target', 'status', 'skipped', 'reason', 'not_found'));
      continue;
    end if;

    doc_id := (item ->> 'document')::uuid;
    version := (raw ->> 'versionId')::uuid;
    m0 := raw ->> 'marker';
    agreed := public.cms_texts_import_agreed(m0, target_locale, overwrite, raw -> 'rows');

    -- The item first, then its version (the order of cms_item_publish_one).
    perform public.cms_texts_lock_document(item ->> 'kind', doc_id);
    perform pg_advisory_xact_lock(hashtextextended('cms_item_version:' || version::text, 0));

    select r.page_id, r.version_marker into prior
      from public.cms_page_revisions r
      where r.version_id = version
      limit 1;

    if found then
      if prior.page_id <> doc_id then
        item_status := 'skipped';
        item_reason := 'invalid_version';
        -- Nothing of it is written: its rows are refused with the item.
        select coalesce(jsonb_agg(jsonb_build_object('i', (x ->> 'i')::integer, 'status', 'skipped', 'reason', 'invalid_version')), '[]'::jsonb)
          into doc_rows from jsonb_array_elements(raw -> 'rows') as x;
      elsif prior.version_marker is distinct from agreed then
        item_status := 'skipped';
        item_reason := 'version_conflict';
        select coalesce(jsonb_agg(jsonb_build_object('i', (x ->> 'i')::integer, 'status', 'skipped', 'reason', 'version_conflict')), '[]'::jsonb)
          into doc_rows from jsonb_array_elements(raw -> 'rows') as x;
      else
        -- A retry of this very operation: its rows are on the site already.
        item_status := 'already_published';
        doc_rows := public.cms_texts_import_doc(target_locale, original, spec, schema_hash, overwrite, raw -> 'target', raw -> 'rows');
      end if;

      rows_out := rows_out || doc_rows;
      items_out := items_out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'target', raw -> 'target', 'status', item_status, 'reason', item_reason, 'versionId', version)));
      continue;
    end if;

    m1 := public.cms_item_marker(doc_id);
    doc_rows := public.cms_texts_import_doc(target_locale, original, spec, schema_hash, overwrite, raw -> 'target', raw -> 'rows');
    rows_out := rows_out || doc_rows;

    select count(*) filter (where d ->> 'status' = 'applied'),
           count(*) filter (where d ->> 'status' in ('applied', 'already_applied'))
      into written_rows, agreed_rows
      from jsonb_array_elements(doc_rows) as d;

    if m1 is distinct from m0 then
      -- Changed since Review: what passed `expected` is in the draft, nothing goes live.
      item_status := 'changed';
    elsif agreed_rows < jsonb_array_length(raw -> 'rows') then
      -- Not every agreed row was written: no publication of a part.
      item_status := 'partial';
    elsif written_rows = 0 then
      -- The file wrote nothing new: other people's drafts are not published for it.
      item_status := 'nothing_written';
    else
      begin
        published := public.cms_item_publish_one(
          item ->> 'kind', doc_id, item ->> 'type', spec,
          public.cms_item_marker(doc_id), version, null, true, 'csv'
        );
        -- The version records what was agreed, not the state after the write.
        update public.cms_page_revisions r set version_marker = agreed where r.version_id = version;
        item_status := published ->> 'status';
        item_details := published;
      exception when others then
        get stacked diagnostics failed_state = returned_sqlstate, failed_detail = pg_exception_detail;
        item_reason := public.cms_item_reason(failed_state);

        if item_reason is null then
          raise;
        end if;

        item_status := 'skipped';
        item_details := case failed_state
          when 'CMSIG' then jsonb_build_object('gaps', failed_detail::jsonb)
          when 'CMSOC' then jsonb_build_object('locales', failed_detail::jsonb)
        end;
      end;
    end if;

    items_out := items_out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'target', raw -> 'target', 'status', item_status, 'reason', item_reason, 'versionId', version, 'details', item_details)));
  end loop;

  return jsonb_build_object('rows', rows_out, 'items', items_out);
end;
$$;

revoke all on function public.cms_texts_import_publish(text, jsonb, boolean, text) from public, anon, authenticated;
grant execute on function public.cms_texts_import_publish(text, jsonb, boolean, text) to authenticated;
