-- CMS Core migration: translation file, CSV (010c-4, MASTER_PLAN C-124, C-125).
--
-- Export and import of one translation (a language that is not the original)
-- through the same texts, rules and drafts as the Texts screen:
--   - the texts of a document are cms_texts_units / cms_texts_values (010c-3);
--   - a value is checked by cms_texts_check_value, the rules cms_texts_set
--     writes with (010c-1);
--   - a document is written by cms_texts_set itself, with its locks, lock
--     check and `expected`, in parts of 500 texts (its limit) inside one
--     subtransaction of the document: a later part that fails undoes the
--     earlier ones.
-- Nothing is published; no import job, history or report is stored: the
-- drafts are the result, Publish is the existing one (Activity there).
--
-- An import is a sequence of batches, one RPC each (cms_texts_import_apply):
-- one transaction; each document in a subtransaction, so an expected failure
-- of one document (open in an editor, a value the rules refuse, the document
-- gone) rolls back that document only and is reported, while the others of
-- the batch commit together. Lock order as every text write: the schema row,
-- the languages, then the documents (pages by key, groups by key, entries by
-- id), each with its lock row and draft (cms_texts_set). A batch can be sent
-- again after a lost answer: what is already there is `already_applied`.
--
-- Comparisons (the original in the file with the current one, a translation
-- with the one read at Review): a text exactly, CRLF and LF alike; a rich
-- text by structure (cms_rich_text_canonical: the order of marks and split
-- text nodes do not matter; text, marks and links do).

-- Comparisons ---------------------------------------------------------------------------

-- A rich text document as structure: per paragraph, runs of text with the set
-- of their marks (links with href and target), adjacent runs with the same
-- marks joined; hard breaks kept. Two documents that render the same text
-- with the same formatting and links are equal.
create function public.cms_rich_text_canonical(doc jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  with blocks as (
    select b.n, b.block
      from jsonb_array_elements(case when jsonb_typeof(doc -> 'content') = 'array' then doc -> 'content' else '[]'::jsonb end)
        with ordinality as b (block, n)
  ),
  inline as (
    select bl.n, i.i,
           case i.node ->> 'type' when 'hardBreak' then 'br' else 't' end as k,
           replace(i.node ->> 'text', E'\r\n', E'\n') as t,
           coalesce((
             select jsonb_agg(
                 jsonb_build_object('type', mk ->> 'type')
                   || case when mk ->> 'type' = 'link'
                        then jsonb_build_object('href', mk -> 'attrs' ->> 'href', 'target', mk -> 'attrs' ->> 'target')
                        else '{}'::jsonb end
                 order by mk ->> 'type', mk -> 'attrs' ->> 'href')
               from jsonb_array_elements(case when jsonb_typeof(i.node -> 'marks') = 'array' then i.node -> 'marks' else '[]'::jsonb end) as mk
           ), '[]'::jsonb) as m
      from blocks bl
      cross join lateral jsonb_array_elements(case when jsonb_typeof(bl.block -> 'content') = 'array' then bl.block -> 'content' else '[]'::jsonb end)
        with ordinality as i (node, i)
      where i.node ->> 'type' = 'hardBreak' or (i.node ->> 'type' = 'text' and coalesce(i.node ->> 'text', '') <> '')
  ),
  runs as (
    select x.*,
           row_number() over (partition by x.n order by x.i) - row_number() over (partition by x.n, x.k, x.m order by x.i) as grp
      from inline x
  ),
  grouped as (
    select r.n, min(r.i) as first, r.k, r.m, string_agg(r.t, '' order by r.i) as t
      from runs r
      group by r.n, r.k, r.m, case when r.k = 'br' then r.i else r.grp end
  )
  select coalesce(jsonb_agg(p.runs order by p.n), '[]'::jsonb)
    from (
      select bl.n, coalesce((
        select jsonb_agg(case when g.k = 'br' then '"br"'::jsonb else jsonb_build_object('t', g.t, 'm', g.m) end order by g.first)
          from grouped g where g.n = bl.n
      ), '[]'::jsonb) as runs
        from blocks bl
    ) as p;
$$;

revoke all on function public.cms_rich_text_canonical(jsonb) from public, anon, authenticated, service_role;

-- Two values of a text are the same: nothing on both sides; strings equal
-- once CRLF is LF (no other normalization: a space, a letter case, a
-- punctuation mark is a change); rich text equal by structure.
create function public.cms_texts_same(a jsonb, b jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when a is null or jsonb_typeof(a) = 'null' then b is null or jsonb_typeof(b) = 'null'
    when b is null or jsonb_typeof(b) = 'null' then false
    when jsonb_typeof(a) = 'string' and jsonb_typeof(b) = 'string'
      then replace(a #>> '{}', E'\r\n', E'\n') = replace(b #>> '{}', E'\r\n', E'\n')
    when jsonb_typeof(a) = 'object' and jsonb_typeof(b) = 'object'
      then public.cms_rich_text_canonical(a) = public.cms_rich_text_canonical(b)
    else false
  end;
$$;

revoke all on function public.cms_texts_same(jsonb, jsonb) from public, anon, authenticated, service_role;

-- The original of a text as the file carries it: a rich text whose original
-- is its text from code (a string) is a document of that text, one paragraph
-- per line, so the file shows HTML and its translation is a rich text too.
create function public.cms_texts_file_original(leaf text, value jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when leaf = 'rich' and jsonb_typeof(value) = 'string' then jsonb_build_object('type', 'doc', 'content', coalesce((
      select jsonb_agg(jsonb_build_object('type', 'paragraph', 'content', jsonb_build_array(jsonb_build_object('type', 'text', 'text', line))) order by n)
        from regexp_split_to_table(replace(value #>> '{}', E'\r\n', E'\n'), E'\n') with ordinality as l (line, n)
        where btrim(line) <> ''
    ), '[]'::jsonb))
    else value
  end;
$$;

revoke all on function public.cms_texts_file_original(text, jsonb) from public, anon, authenticated, service_role;

-- A translation language: exists, and is not the original.
create function public.cms_texts_file_locale(target_locale text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  original text := public.cms_default_locale(null);
begin
  if target_locale is null or target_locale = original
    or not exists (select 1 from public.cms_languages l where l.code = target_locale) then
    raise exception 'A translation file is for a language that is not the original'
      using errcode = '22023';
  end if;

  return original;
end;
$$;

revoke all on function public.cms_texts_file_locale(text) from public, anon, authenticated, service_role;

-- Export --------------------------------------------------------------------------------

-- The texts of the chosen documents for a translation file, `page_docs`
-- documents at a time after `after_cursor`, in a stable order (pages by key,
-- groups by key, entries by type and list order). Texts are the units of
-- 010c-3 with an original that holds text; `only_untranslated`: those not
-- translated. Returns `{ rows, next }`; `next` is null after the last page.
--   selection: { pages: "*" | [key], texts: "*" | [group],
--                types: { <type>: { entries: "*" | [id], archived: bool } } }
create function public.cms_texts_export(
  target_locale text,
  selection jsonb,
  only_untranslated boolean,
  schema_hash text,
  after_cursor text default null,
  page_docs integer default 200
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  spec jsonb;
  original text;
  docs_limit integer := least(greatest(coalesce(page_docs, 200), 1), 500);
  result jsonb;
begin
  perform public.cms_require_permission('pages.edit');
  spec := public.cms_schema_try(schema_hash);
  original := public.cms_texts_file_locale(target_locale);

  if jsonb_typeof(selection) is distinct from 'object' then
    raise exception 'A selection is an object'
      using errcode = '22023';
  end if;

  -- Site texts and entries are judged by the schema of the build. Without it they would be
  -- left out of the file unseen: asked for, they are refused (the client says so), never skipped.
  if spec is null and (
    jsonb_typeof(selection -> 'texts') = 'string'
    or (jsonb_typeof(selection -> 'texts') = 'array' and jsonb_array_length(selection -> 'texts') > 0)
    or (jsonb_typeof(selection -> 'types') = 'object' and selection -> 'types' <> '{}'::jsonb)
  ) then
    raise exception 'The schema of the site changed'
      using errcode = 'CMSSC';
  end if;

  with docs as (
    select '0|' || p.key as sort_key, 'page'::text as doc_kind, p.id, null::text as doc_type, p.key as title,
           jsonb_build_object('page', p.key) as target
      from public.cms_pages p
      where selection -> 'pages' = '"*"'::jsonb
         or (jsonb_typeof(selection -> 'pages') = 'array' and selection -> 'pages' ? p.key)
    union all
    select '1|' || g.key, 'texts', g.id, null, g.key, jsonb_build_object('texts', g.key)
      from public.cms_text_groups g
      join public.cms_texts_schema_groups(spec) as s on s.group_key = g.key
      where selection -> 'texts' = '"*"'::jsonb
         or (jsonb_typeof(selection -> 'texts') = 'array' and selection -> 'texts' ? g.key)
    union all
    select '2|' || e.type || '|' || lpad((e.sort_order::bigint + 2147483648)::text, 10, '0') || '|' || e.id::text,
           'entry', e.id, e.type,
           public.cms_entry_title_of(public.cms_texts_working(e.id, original)),
           jsonb_build_object('entry', e.id, 'type', e.type)
      from public.cms_entries e
      where spec is not null
        and jsonb_typeof(spec -> 'types' -> e.type) = 'object'
        and jsonb_typeof(selection -> 'types' -> e.type) = 'object'
        and (selection -> 'types' -> e.type -> 'entries' = '"*"'::jsonb
          or (jsonb_typeof(selection -> 'types' -> e.type -> 'entries') = 'array'
            and selection -> 'types' -> e.type -> 'entries' ? e.id::text))
        and (e.archived_at is null or coalesce((selection -> 'types' -> e.type ->> 'archived')::boolean, false))
  ),
  page as (
    select d.* from docs d
      where after_cursor is null or d.sort_key > after_cursor
      order by d.sort_key
      limit docs_limit
  )
  select jsonb_build_object(
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
          'kind', p.doc_kind,
          'target', p.target,
          'entryType', p.doc_type,
          'title', p.title,
          'address', v.address,
          'leaf', v.leaf,
          'maxLength', v.max_length,
          'original', public.cms_texts_file_original(v.leaf, coalesce(v.original, to_jsonb(v.code_text))),
          'translation', v.translation,
          'items', v.items
        ) order by p.sort_key, v.sort_position nulls last, v.items nulls first, v.address)
        from page p
        cross join lateral public.cms_texts_values(p.doc_kind, p.id, p.doc_type, spec, target_locale) as v
        where v.counted and (not coalesce(only_untranslated, false) or not v.translated)
    ), '[]'::jsonb),
    'docs', (select count(*) from page),
    'next', case when (select count(*) from page) = docs_limit then (select max(p.sort_key) from page p) end
  ) into result;

  return result;
end;
$$;

revoke all on function public.cms_texts_export(text, jsonb, boolean, text, text, integer) from public, anon, authenticated;
grant execute on function public.cms_texts_export(text, jsonb, boolean, text, text, integer) to authenticated;

-- Import: kinds -------------------------------------------------------------------------

-- How each text of a file is written, by the document as it is now (010c-4):
-- 'text' (a string) or 'rich' (a rich text document). The kind of a field
-- comes from the field, never from what a cell looks like, so the client
-- reads a cell as HTML only where this says rich. Rows: [{ i, target,
-- address }], at most 2000, answered in batches, not row by row. Each gets
-- { i, leaf } or { i, status } (not_found, schema, not_a_text).
create function public.cms_texts_import_kinds(target_locale text, rows jsonb, schema_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  spec jsonb;
  original text;
  doc record;
  resolved record;
  doc_kind text;
  doc_id uuid;
  doc_type text;
  leaves jsonb;
  item record;
  leaf text;
  status text;
  results jsonb := '[]'::jsonb;
begin
  perform public.cms_require_permission('pages.edit');
  spec := public.cms_schema_try(schema_hash);
  original := public.cms_texts_file_locale(target_locale);

  if jsonb_typeof(rows) is distinct from 'array' or jsonb_array_length(rows) > 2000 or octet_length(rows::text) > 4194304 then
    raise exception 'Rows must be a list of up to 2000 rows and 4 MB'
      using errcode = '23514';
  end if;

  for doc in
    select r -> 'target' as target, jsonb_agg(r) as items
      from jsonb_array_elements(rows) as r
      group by r -> 'target'
  loop
    doc_id := null;
    leaves := null;

    begin
      select * into resolved from public.cms_texts_resolve(doc.target);
      doc_kind := resolved.kind;
      doc_id := resolved.document;
      doc_type := resolved.entry_type;
    exception when others then
      doc_id := null;
    end;

    if doc_id is not null and (doc_kind = 'page' or spec is not null) then
      select coalesce(jsonb_object_agg(u.address, u.leaf), '{}'::jsonb)
        into leaves
        from public.cms_texts_units(doc_kind, doc_id, doc_type, spec, coalesce(public.cms_texts_working(doc_id, original), '{}'::jsonb)) as u;
    end if;

    for item in select x ->> 'i' as i, x ->> 'address' as address from jsonb_array_elements(doc.items) as x loop
      leaf := leaves ->> item.address;
      status := case
        when doc_id is null then 'not_found'
        when leaves is null then 'schema'
        when leaf is null then 'not_a_text'
      end;
      results := results || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('i', item.i::integer, 'leaf', leaf, 'status', status)));
    end loop;
  end loop;

  return results;
end;
$$;

revoke all on function public.cms_texts_import_kinds(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.cms_texts_import_kinds(text, jsonb, text) to authenticated;

-- Import: Review ------------------------------------------------------------------------

-- What an import would do with each row, without writing (Review). Rows:
-- [{ i, target, address, leaf, original, value }], at most 2000; `leaf` is the
-- kind the value was read as (cms_texts_import_kinds): a field that is another
-- kind now is `kind_changed`, never converted. Each gets
-- { i, status, reason, leaf, previous }:
--   ready, already_applied, exists (a different translation is there; only
--   with Overwrite), empty (no value: skipped, never deletes), original_changed,
--   kind_changed, not_a_text, invalid (reason: the rule), not_found,
--   open_in_editor, schema, duplicate. `previous` is the translation now:
--   Apply expects it.
-- Apply checks everything again: this is a hint, not a decision.
create function public.cms_texts_import_check(target_locale text, rows jsonb, schema_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  spec jsonb;
  original text;
  doc record;
  resolved record;
  doc_kind text;
  doc_id uuid;
  doc_type text;
  doc_key text;
  units jsonb;
  base jsonb;
  open_now boolean;
  item record;
  unit jsonb;
  status text;
  reason text;
  results jsonb := '[]'::jsonb;
  -- A translation of a page or an entry holds up to 1000 texts (the shape of a draft).
  held integer;
  added integer;
  translated_now jsonb;
begin
  perform public.cms_require_permission('pages.edit');
  spec := public.cms_schema_try(schema_hash);
  original := public.cms_texts_file_locale(target_locale);

  if jsonb_typeof(rows) is distinct from 'array' or jsonb_array_length(rows) > 2000 or octet_length(rows::text) > 4194304 then
    raise exception 'Rows must be a list of up to 2000 rows and 4 MB'
      using errcode = '23514';
  end if;

  for doc in
    select r.rw -> 'target' as target, jsonb_agg(r.rw order by r.n) as items
      from jsonb_array_elements(rows) with ordinality as r (rw, n)
      group by r.rw -> 'target'
  loop
    doc_id := null;
    units := null;
    open_now := false;
    held := 0;
    added := 0;

    begin
      select * into resolved from public.cms_texts_resolve(doc.target);
      doc_kind := resolved.kind;
      doc_id := resolved.document;
      doc_type := resolved.entry_type;
      doc_key := resolved.target_key;
    exception when others then
      doc_id := null;
    end;

    if doc_id is not null and (doc_kind = 'page' or spec is not null) then
      select coalesce(jsonb_object_agg(v.address, jsonb_build_object(
          'leaf', v.leaf,
          'original', public.cms_texts_file_original(v.leaf, coalesce(v.original, to_jsonb(v.code_text))),
          'translation', v.translation
        )), '{}'::jsonb)
        into units
        from public.cms_texts_values(doc_kind, doc_id, doc_type, spec, target_locale) as v;
      base := coalesce(public.cms_texts_working(doc_id, original), '{}'::jsonb);
      open_now := doc_kind <> 'texts' and public.cms_page_open_in_editor(doc_id);

      if doc_kind <> 'texts' then
        translated_now := coalesce(public.cms_texts_working(doc_id, target_locale), '{}'::jsonb);
        select count(*) into held from jsonb_object_keys(translated_now);
      end if;
    end if;

    for item in select x.rw ->> 'i' as i, x.rw ->> 'address' as address, x.rw ->> 'leaf' as row_leaf,
                       x.rw -> 'original' as file_original, x.rw -> 'value' as value,
                       row_number() over (partition by x.rw ->> 'address' order by x.n) as same_address
      from jsonb_array_elements(doc.items) with ordinality as x (rw, n)
      order by x.n
    loop
      reason := null;
      unit := units -> item.address;

      if doc_id is null then
        status := 'not_found';
      elsif units is null then
        status := 'schema';
      elsif item.same_address > 1 then
        status := 'duplicate';
      elsif unit is null then
        status := 'not_a_text';
      elsif item.row_leaf is not null and item.row_leaf <> unit ->> 'leaf' then
        status := 'kind_changed';
      elsif not public.cms_texts_same(item.file_original, unit -> 'original') then
        status := 'original_changed';
      elsif not public.cms_texts_has_text(item.value) then
        status := 'empty';
      elsif public.cms_texts_same(unit -> 'translation', item.value) then
        status := 'already_applied';
      else
        begin
          perform public.cms_texts_check_value(doc_kind, doc_id, doc_type, spec, doc_key, false, base, item.address, item.value);
          status := case
            when open_now then 'open_in_editor'
            when public.cms_texts_has_text(unit -> 'translation') then 'exists'
            else 'ready'
          end;

          -- A text that is a new leaf of the translation counts against its limit.
          if status = 'ready' and doc_kind <> 'texts' then
            if held + added + 1 > 1000 and not translated_now ? item.address then
              status := 'invalid';
              reason := 'too_many';
            else
              added := added + 1;
            end if;
          end if;
        exception when sqlstate '23514' then
          -- The rule that refused it, as a code (the client words it).
          get stacked diagnostics reason = pg_exception_hint;
          status := 'invalid';
          reason := coalesce(nullif(reason, ''), 'not_valid');
        end;
      end if;

      results := results || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'i', item.i::integer,
        'status', status,
        'reason', reason,
        'leaf', unit ->> 'leaf',
        'previous', unit -> 'translation'
      )));
    end loop;
  end loop;

  return results;
end;
$$;

revoke all on function public.cms_texts_import_check(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.cms_texts_import_check(text, jsonb, text) to authenticated;

-- Import: Apply -------------------------------------------------------------------------

-- One batch of an import (see the header): docs [{ target, rows: [{ i,
-- address, leaf, original, value, previous }] }], at most 200 documents, 2000
-- rows and 2 MB. Each row is decided again under the document's mutex:
--   applied; already_applied (the value is there: a repeated batch);
--   conflict (original_changed; kind_changed: the field is not the kind the
--   value was read as; changed: the translation is not the one Review read —
--   Overwrite never skips this);
--   skipped (empty, exists without Overwrite, not_a_text, not_found,
--   open_in_editor); failed (invalid; error: the document failed as a whole).
-- A changed schema or a deleted language stops the batch (an error).
create function public.cms_texts_import_apply(target_locale text, docs jsonb, overwrite boolean, schema_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  spec jsonb;
  original text;
  doc record;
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
  results jsonb := '[]'::jsonb;
  doc_results jsonb;
  outcome jsonb;
  total_rows integer;
  hint_code text;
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
    doc_results := '[]'::jsonb;

    begin
      -- A subtransaction: an expected failure rolls back this document only.
      begin
        select * into resolved from public.cms_texts_resolve(doc.target);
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
          from jsonb_array_elements(doc.items) as x;
        results := results || doc_results;
        continue;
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
        from jsonb_array_elements(doc.items) as x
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
          written := public.cms_texts_set(doc.target, target_locale, part.w, part.x, schema_hash);

          if jsonb_array_length(written -> 'conflicts') > 0 then
            raise exception '%', (written -> 'conflicts')::text
              using errcode = 'CMSCC';
          end if;
        end loop;
      end if;

      select coalesce(jsonb_agg(d - 'a'), '[]'::jsonb) into doc_results from jsonb_array_elements(decided) as d;
      results := results || doc_results;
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

        results := results || doc_results;
      when sqlstate 'P0002' then
        select coalesce(jsonb_agg(jsonb_build_object('i', (x ->> 'i')::integer, 'status', 'skipped', 'reason', 'not_found')), '[]'::jsonb)
          into doc_results from jsonb_array_elements(doc.items) as x;
        results := results || doc_results;
      when sqlstate 'CMSLK' then
        select coalesce(jsonb_agg(jsonb_build_object('i', (x ->> 'i')::integer, 'status', 'skipped', 'reason', 'open_in_editor')), '[]'::jsonb)
          into doc_results from jsonb_array_elements(doc.items) as x;
        results := results || doc_results;
      when others then
        -- Only the SQLSTATE goes to the client: never the text of an internal error.
        select coalesce(jsonb_agg(jsonb_build_object('i', (x ->> 'i')::integer, 'status', 'failed', 'reason', 'error',
            'code', sqlstate)), '[]'::jsonb)
          into doc_results from jsonb_array_elements(doc.items) as x;
        results := results || doc_results;
    end;
  end loop;

  return results;
end;
$$;

revoke all on function public.cms_texts_import_apply(text, jsonb, boolean, text) from public, anon, authenticated;
grant execute on function public.cms_texts_import_apply(text, jsonb, boolean, text) to authenticated;
