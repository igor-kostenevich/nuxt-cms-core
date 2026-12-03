-- CMS Core migration: one way to write, publish and discard texts (010c-1,
-- MASTER_PLAN C-119, C-122).
--
-- The Texts screen and the translation file write pages, groups of site texts
-- and entries through the same functions:
--
--   cms_texts_set(target, locale, entries, expected, schema_hash)
--   cms_texts_publish(locale, items, schema_hash)
--   cms_texts_discard(locale, items, schema_hash)
--   cms_texts_drafts(locale, schema_hash, page_limit, page_offset)
--   cms_text_group_restore(group, locale, revision, replace_draft, schema_hash)
--
-- A target is `{"page": key}`, `{"texts": group}` or `{"entry": id, "type": t}`.
--
-- What is a text (the whitelist):
--   - a page: a leaf of its field registry (text, rich text, the label of a
--     link or button, the alt of an image) that passes the structural rule
--     (cms_page_text_fits). The registry is written by the client: it opens
--     no more than texts the stored values allow (C-122);
--   - an entry of a type with fields: the text, textarea and rich text fields,
--     the label of a link field and the title, from the schema (C-121), with
--     maxLength and required of the original;
--   - an entry of a type with a route: its texts are rendered by the Client's
--     primitives and are not declared, so a text is what the stored original
--     holds as a string or a rich text document under the structural rule;
--     never the slug;
--   - a group of site texts: a key of the group in the schema.
--
-- Lock order everywhere: the schema row (FOR SHARE), the languages (FOR
-- SHARE), the document (page / group / entry row, FOR NO KEY UPDATE), its
-- lock row, its draft. A document open in an editor is refused (CMSLK), a
-- stale lock is cleared, as cms_page_set_texts did (010d).
--
-- Publish and Discard from the Texts screen act only on drafts that changed
-- texts only, checked here under the document mutex (cms_texts_other_changes):
-- changes of images, slugs or structure are published and discarded in the
-- editor, where they are seen. An entry is published from here only while it
-- is on the site, which includes the first publication of a translation; its
-- first publication and its return to the site stay in its editor (C-108,
-- C-109). Discard of an entry's original needs a published version on the
-- site: an initial draft may be all the content the entry has.
--
-- Publish, Discard and the list of drafts need the schema only for what
-- depends on it: pages work without a synced schema (no secret key on the
-- server), entries and site texts are then refused with `schema`.
--
-- cms_language_publish (010d) is replaced by cms_texts_publish;
-- cms_page_set_texts (an older write without `expected`) is dropped.

-- Helpers ---------------------------------------------------------------------------

-- The draft of a document in a language when there is one, else what is published.
create function public.cms_texts_working(document uuid, target_locale text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select d.content from public.cms_page_draft d where d.page_id = document and d.locale = target_locale),
    (select pub.content from public.cms_page_published pub where pub.page_id = document and pub.locale = target_locale)
  );
$$;

revoke all on function public.cms_texts_working(uuid, text) from public, anon, authenticated, service_role;

-- Resolves a target without locking it: kind, document, entry type and group / page key.
create function public.cms_texts_resolve(target jsonb, out kind text, out document uuid, out entry_type text, out target_key text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if jsonb_typeof(target) is distinct from 'object' then
    raise exception 'A target is an object'
      using errcode = '22023';
  end if;

  if jsonb_typeof(target -> 'page') = 'string' then
    kind := 'page';
    target_key := target ->> 'page';
    select p.id into document from public.cms_pages p where p.key = target_key;
  elsif jsonb_typeof(target -> 'texts') = 'string' then
    kind := 'texts';
    target_key := target ->> 'texts';
    select g.id into document from public.cms_text_groups g where g.key = target_key;
  elsif jsonb_typeof(target -> 'entry') = 'string' and jsonb_typeof(target -> 'type') = 'string' then
    kind := 'entry';
    entry_type := target ->> 'type';

    if (target ->> 'entry') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      raise exception 'An entry id is a uuid'
        using errcode = '22023';
    end if;

    select e.id, e.id::text into document, target_key
      from public.cms_entries e
      where e.id = (target ->> 'entry')::uuid and e.type = entry_type;
  else
    raise exception 'Unknown target'
      using errcode = '22023';
  end if;

  if document is null then
    raise exception 'The document does not exist'
      using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.cms_texts_resolve(jsonb) from public, anon, authenticated, service_role;

-- Takes the document mutex (page / group / entry row, FOR NO KEY UPDATE).
create function public.cms_texts_lock_document(kind text, document uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if kind = 'page' then
    perform 1 from public.cms_pages p where p.id = document for no key update;
  elsif kind = 'texts' then
    perform 1 from public.cms_text_groups g where g.id = document for no key update;
  else
    perform 1 from public.cms_entries e where e.id = document for no key update;
  end if;

  if not found then
    raise exception 'The document does not exist'
      using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.cms_texts_lock_document(text, uuid) from public, anon, authenticated, service_role;

-- The languages a write reads, FOR SHARE (a language is not deleted under it).
-- The language must exist once the site has languages.
create function public.cms_texts_lock_languages(target_locale text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  original text := public.cms_default_locale(null);
begin
  perform 1 from public.cms_languages l where l.code in (target_locale, original) order by l.code for share;

  if exists (select 1 from public.cms_languages)
    and not exists (select 1 from public.cms_languages l where l.code = target_locale) then
    raise exception 'Language "%" does not exist', target_locale
      using errcode = 'P0002';
  end if;

  return original;
end;
$$;

revoke all on function public.cms_texts_lock_languages(text) from public, anon, authenticated, service_role;

-- How a text is written at `address`: 'text' (a string), 'rich' (a rich text
-- document), null when it is not a text of the document (see the header).
-- `original` is the working original (tree), `field` gets maxLength / required.
create function public.cms_texts_leaf(
  kind text, document uuid, entry_type text, spec jsonb, original jsonb, leaf_address text,
  out leaf text, out max_length integer, out required boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  field jsonb;
  fields jsonb;
  node jsonb;
  base_key text := split_part(leaf_address, '.', 1);
begin
  required := false;

  if leaf_address is null or leaf_address !~ '^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$' or char_length(leaf_address) > 200 then
    return;
  end if;

  if kind = 'texts' then
    if exists (select 1 from jsonb_array_elements_text(spec -> 'texts') k where k = leaf_address)
      and base_key = (select g.key from public.cms_text_groups g where g.id = document) then
      leaf := 'text';
      max_length := 2000;
    end if;

    return;
  end if;

  if kind = 'page' then
    select case f.kind when 'richText' then 'rich' else 'text' end
      into leaf
      from public.cms_page_fields f
      where f.page_id = document
        -- The field of the address, or of the address without its `.alt` / `.label`: by the
        -- primary key, not a scan of the registry for every text of the page.
        and f.address in (leaf_address, regexp_replace(leaf_address, '\.(alt|label)$', ''))
        and leaf_address = case f.kind
          when 'text' then f.address
          when 'richText' then f.address
          when 'image' then f.address || '.alt'
          when 'link' then f.address || '.label'
          when 'button' then f.address || '.label'
        end
      limit 1;

    if leaf is null or not public.cms_page_text_fits(original, leaf_address, case leaf when 'rich' then '{"type": "doc"}'::jsonb else '""'::jsonb end) then
      leaf := null;
      return;
    end if;

    max_length := case leaf when 'text' then 2000 end;
    return;
  end if;

  -- An entry.
  if leaf_address = 'slug' then
    return;
  end if;

  fields := spec -> 'types' -> entry_type -> 'fields';

  if jsonb_typeof(fields) = 'object' then
    if leaf_address = 'title' then
      field := coalesce(fields -> 'title', '{"type": "text"}'::jsonb);
      leaf := 'text';
      required := true;
    elsif position('.' in leaf_address) = 0 then
      field := fields -> leaf_address;
      leaf := case field ->> 'type' when 'text' then 'text' when 'textarea' then 'text' when 'richText' then 'rich' end;
      required := coalesce((field ->> 'required')::boolean, false);
    elsif leaf_address = base_key || '.label' and fields -> base_key ->> 'type' = 'link' then
      leaf := 'text';
    end if;

    if leaf is null then
      return;
    end if;

    -- A text is a string of up to 2000 characters (the field may ask for less);
    -- a rich text is limited by its field only, and by size.
    max_length := case leaf
      when 'text' then least(coalesce((field ->> 'maxLength')::integer, 2000), 2000)
      else (field ->> 'maxLength')::integer
    end;

    return;
  end if;

  if jsonb_typeof(spec -> 'types' -> entry_type) is distinct from 'object' then
    -- The type left the schema: nothing of it is written from here.
    return;
  end if;

  -- A type with a route: what the stored original holds as a text.
  node := public.cms_content_get(original, leaf_address);

  if leaf_address = 'title' then
    leaf := 'text';
    required := true;
  elsif jsonb_typeof(node) = 'string' then
    leaf := 'text';
  elsif jsonb_typeof(node) = 'object' and node ->> 'type' = 'doc' then
    leaf := 'rich';
  else
    return;
  end if;

  if not public.cms_page_text_fits(original, leaf_address, case leaf when 'rich' then '{"type": "doc"}'::jsonb else '""'::jsonb end) then
    leaf := null;
    return;
  end if;

  max_length := case leaf when 'text' then 2000 end;
end;
$$;

revoke all on function public.cms_texts_leaf(text, uuid, text, jsonb, jsonb, text) from public, anon, authenticated, service_role;

-- Addresses where two documents differ, at the depth a text lives: objects
-- recurse (a missing side counts as empty), a list recurses item by item when
-- both keep the same items in the same order, else the list itself differs;
-- a rich text document and any other value are leaves.
create function public.cms_texts_diff(a jsonb, b jsonb, prefix text default null)
returns setof text
language plpgsql
immutable
set search_path = ''
as $$
declare
  key text;
  a_ids text[];
  b_ids text[];
  item_id text;
  a_object boolean := jsonb_typeof(a) = 'object' and a ->> 'type' is distinct from 'doc';
  b_object boolean := jsonb_typeof(b) = 'object' and b ->> 'type' is distinct from 'doc';
begin
  if a is not distinct from b then
    return;
  end if;

  if (a_object or a is null) and (b_object or b is null) then
    for key in
      select k from jsonb_object_keys(coalesce(a, '{}'::jsonb)) k
      union
      select k from jsonb_object_keys(coalesce(b, '{}'::jsonb)) k
    loop
      return query select * from public.cms_texts_diff(a -> key, b -> key, concat_ws('.', prefix, key));
    end loop;

    return;
  end if;

  if jsonb_typeof(a) = 'array' and jsonb_typeof(b) = 'array' then
    select array_agg(e ->> 'id' order by n) into a_ids from jsonb_array_elements(a) with ordinality as x (e, n);
    select array_agg(e ->> 'id' order by n) into b_ids from jsonb_array_elements(b) with ordinality as x (e, n);

    if a_ids is not distinct from b_ids and array_position(a_ids, null) is null then
      foreach item_id in array coalesce(a_ids, '{}') loop
        return query select * from public.cms_texts_diff(
          (select e from jsonb_array_elements(a) e where e ->> 'id' = item_id limit 1),
          (select e from jsonb_array_elements(b) e where e ->> 'id' = item_id limit 1),
          concat_ws('.', prefix, item_id)
        );
      end loop;

      return;
    end if;
  end if;

  return next coalesce(prefix, '');
end;
$$;

revoke all on function public.cms_texts_diff(jsonb, jsonb, text) from public, anon, authenticated, service_role;

-- Whether the draft of a document in a language changes anything but texts.
-- A translation holds texts only (C-78), so only an entry's own slug counts
-- there; groups of site texts hold texts only.
create function public.cms_texts_other_changes(kind text, document uuid, entry_type text, spec jsonb, target_locale text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  original text := public.cms_default_locale(null);
  draft_content jsonb;
  published_content jsonb;
  path text;
  draft_leaf text;
  published_leaf text;
  draft_node jsonb;
  published_node jsonb;
begin
  select d.content into draft_content from public.cms_page_draft d where d.page_id = document and d.locale = target_locale;

  if draft_content is null or kind = 'texts' then
    return false;
  end if;

  select pub.content into published_content
    from public.cms_page_published pub
    where pub.page_id = document and pub.locale = target_locale;

  if original is not null and target_locale <> original then
    return kind = 'entry' and (draft_content -> 'slug') is distinct from (published_content -> 'slug');
  end if;

  for path in select * from public.cms_texts_diff(published_content, draft_content) loop
    draft_node := public.cms_content_get(draft_content, path);
    published_node := public.cms_content_get(published_content, path);

    -- The value on each side is a text or nothing, and the address is a text
    -- of the document on the side that holds it.
    if (draft_node is not null and jsonb_typeof(draft_node) <> 'string' and draft_node ->> 'type' is distinct from 'doc')
      or (published_node is not null and jsonb_typeof(published_node) <> 'string' and published_node ->> 'type' is distinct from 'doc') then
      return true;
    end if;

    draft_leaf := (public.cms_texts_leaf(kind, document, entry_type, spec, draft_content, path)).leaf;
    published_leaf := (public.cms_texts_leaf(kind, document, entry_type, spec, coalesce(published_content, '{}'::jsonb), path)).leaf;

    if (draft_node is not null and draft_leaf is null) or (published_node is not null and published_leaf is null)
      or (draft_node is null and published_node is null) then
      return true;
    end if;
  end loop;

  return false;
end;
$$;

revoke all on function public.cms_texts_other_changes(text, uuid, text, jsonb, text) from public, anon, authenticated, service_role;

-- Write -----------------------------------------------------------------------------

-- The rules of a value ---------------------------------------------------------------

-- Raises when `value` cannot be written at `address` of the document: not a
-- text of it, required, too long, not a valid rich text, or (a translation)
-- not fitting its original. The rules of cms_texts_set; the translation file (cms_texts_import_*) checks values with the same function.
create function public.cms_texts_check_value(
  doc_kind text, doc_id uuid, doc_type text, spec jsonb, target_key text,
  is_original boolean, original_content jsonb, address text, value jsonb
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  rule record;
  plain_length integer;
begin
  select * into rule from public.cms_texts_leaf(doc_kind, doc_id, doc_type, spec, original_content, address);

  if rule.leaf is null then
    raise exception 'Address "%" is not a text of "%"', left(address, 80), target_key
      using errcode = '23514', hint = 'not_a_text';
  end if;

  if jsonb_typeof(value) = 'null' then
    if rule.required and is_original then
      raise exception 'Address "%" is required', left(address, 80)
        using errcode = '23514', hint = 'required';
    end if;
  elsif rule.leaf = 'text' then
    if jsonb_typeof(value) <> 'string' or char_length(value #>> '{}') > coalesce(rule.max_length, 2000) then
      raise exception 'The text of "%" must be a string of up to % characters', left(address, 80), coalesce(rule.max_length, 2000)
        using errcode = '23514', hint = case when jsonb_typeof(value) <> 'string' then 'not_valid' else 'too_long' end;
    end if;

    if rule.required and is_original and btrim(value #>> '{}') = '' then
      raise exception 'Address "%" is required', left(address, 80)
        using errcode = '23514', hint = 'required';
    end if;
  else
    if octet_length(value::text) > 65536 or not public.cms_rich_text_valid(value, rule.max_length) then
      raise exception 'The rich text of "%" is not valid', left(address, 80)
        using errcode = '23514', hint = 'not_valid';
    end if;

    select coalesce(sum(char_length(t #>> '{}')), 0) into plain_length
      from jsonb_path_query(value, 'lax $.**.text') t;

    if rule.required and is_original and plain_length = 0 then
      raise exception 'Address "%" is required', left(address, 80)
        using errcode = '23514', hint = 'required';
    end if;
  end if;

  -- A translation changes texts only (C-78), checked against its original.
  if not is_original and doc_kind <> 'texts'
    and not public.cms_page_text_fits(original_content, address, value) then
    raise exception 'Address "%" is not a text of "%"', left(address, 80), target_key
      using errcode = '23514', hint = 'not_a_text';
  end if;
end;
$$;

revoke all on function public.cms_texts_check_value(text, uuid, text, jsonb, text, boolean, jsonb, text, jsonb) from public, anon, authenticated, service_role;

-- Writes texts of one document in one language to its draft. `entries` maps an
-- address (a key of a group) to a string, a rich text document or null (back
-- to the text from code / no translation). `expected` maps an address to the
-- value the caller saw (null: nothing stored); a different current value is a
-- conflict and nothing is written. Returns `{ updatedAt, conflicts }`.
create function public.cms_texts_set(target jsonb, target_locale text, entries jsonb, expected jsonb, schema_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  resolved record;
  spec jsonb := '{"types": {}, "texts": []}'::jsonb;
  original text;
  is_original boolean;
  current_content jsonb;
  original_content jsonb;
  next_content jsonb;
  entry record;
  rule record;
  current_value jsonb;
  conflicts text[] := '{}';
  plain_length integer;
  saved_at timestamptz;
begin
  perform public.cms_require_permission('pages.edit');

  if jsonb_typeof(entries) is distinct from 'object' then
    raise exception 'Entries must be an object'
      using errcode = '23514';
  end if;

  if (select count(*) from jsonb_object_keys(entries)) > 500 then
    raise exception 'Too many texts at once'
      using errcode = '23514';
  end if;

  if expected is not null and jsonb_typeof(expected) <> 'object' then
    raise exception 'Expected values must be an object'
      using errcode = '23514';
  end if;

  select * into resolved from public.cms_texts_resolve(target);

  -- Lock order: schema, languages, document, lock row, draft.
  if resolved.kind <> 'page' or schema_hash is not null then
    spec := public.cms_schema_require(schema_hash);
  end if;

  original := public.cms_texts_lock_languages(target_locale);
  is_original := original is null or target_locale = original;

  perform public.cms_texts_lock_document(resolved.kind, resolved.document);

  if resolved.kind <> 'texts' then
    perform 1 from public.cms_page_locks l where l.page_id = resolved.document for update;

    if public.cms_page_open_in_editor(resolved.document) then
      raise exception '"%" is open in Edit Mode', resolved.target_key
        using errcode = 'CMSLK';
    end if;

    delete from public.cms_page_locks l where l.page_id = resolved.document;
  end if;

  current_content := coalesce(public.cms_texts_working(resolved.document, target_locale), '{}'::jsonb);
  original_content := case
    when is_original then current_content
    else coalesce(public.cms_texts_working(resolved.document, original), '{}'::jsonb)
  end;

  for entry in select e.key, e.value from jsonb_each(entries) as e loop
    -- The rules of a text (010c-4: shared with the import of a translation file).
    perform public.cms_texts_check_value(resolved.kind, resolved.document, resolved.entry_type, spec, resolved.target_key,
      is_original, original_content, entry.key, entry.value);

    current_value := case
      when resolved.kind = 'texts' or not is_original then current_content -> entry.key
      else public.cms_content_get(current_content, entry.key)
    end;

    if expected is not null and expected ? entry.key
      and coalesce(current_value, 'null'::jsonb) is distinct from expected -> entry.key then
      conflicts := conflicts || entry.key;
    end if;
  end loop;

  if cardinality(conflicts) > 0 then
    return jsonb_build_object('updatedAt', null, 'conflicts', to_jsonb(conflicts));
  end if;

  for entry in select e.key, e.value from jsonb_each(entries) as e loop
    if resolved.kind = 'texts' or not is_original then
      current_content := case
        when jsonb_typeof(entry.value) = 'null' then current_content - entry.key
        else current_content || jsonb_build_object(entry.key, entry.value)
      end;

      continue;
    end if;

    if jsonb_typeof(entry.value) = 'null' then
      next_content := public.cms_content_remove(current_content, string_to_array(entry.key, '.'));

      if next_content is null then
        raise exception 'Address "%" has no text from code to return to', left(entry.key, 80)
          using errcode = '23514';
      end if;
    else
      next_content := public.cms_content_set(current_content, string_to_array(entry.key, '.'), entry.value);

      if next_content is null then
        raise exception 'Address "%" no longer exists', left(entry.key, 80)
          using errcode = '23514';
      end if;
    end if;

    current_content := next_content;
  end loop;

  if resolved.kind = 'entry' then
    perform public.cms_entry_check_title(target_locale, current_content);
  end if;

  saved_at := public.cms_page_write_draft(resolved.document, target_locale, current_content);

  return jsonb_build_object('updatedAt', saved_at, 'conflicts', '[]'::jsonb);
end;
$$;

revoke all on function public.cms_texts_set(jsonb, text, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.cms_texts_set(jsonb, text, jsonb, jsonb, text) to authenticated;

-- Replaced by cms_texts_set: the older RPC wrote without `expected`.
drop function if exists public.cms_page_set_texts(text, text, jsonb);

-- Publish and discard -----------------------------------------------------------------

-- Items in lock order: pages by key, groups by key, entries by id. Every item
-- carries the marker (`draftUpdatedAt`) of the draft it was read with.
create function public.cms_texts_items(items jsonb)
returns table (target jsonb, marker text, kind text, document uuid, entry_type text, target_key text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  item jsonb;
  resolved record;
begin
  if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) > 1000 then
    raise exception 'Items must be a list of up to 1000 documents'
      using errcode = '23514';
  end if;

  for item in select i from jsonb_array_elements(items) i loop
    -- Publish and Discard act on the draft the caller read: no marker, no act.
    if jsonb_typeof(item -> 'draftUpdatedAt') is distinct from 'string' then
      raise exception 'Every item needs the draftUpdatedAt it was read with'
        using errcode = '22023';
    end if;

    begin
      select * into resolved from public.cms_texts_resolve(item -> 'target');
    exception when sqlstate 'P0002' then
      target := item -> 'target';
      marker := item ->> 'draftUpdatedAt';
      kind := null;
      document := null;
      entry_type := null;
      target_key := null;
      return next;
      continue;
    end;

    target := item -> 'target';
    marker := item ->> 'draftUpdatedAt';
    kind := resolved.kind;
    document := resolved.document;
    entry_type := resolved.entry_type;
    target_key := resolved.target_key;
    return next;
  end loop;
end;
$$;

revoke all on function public.cms_texts_items(jsonb) from public, anon, authenticated, service_role;

-- Why a document cannot be published or discarded from the Texts screen now,
-- null when it can (the caller holds the document mutex).
create function public.cms_texts_refusal(
  action text, kind text, document uuid, entry_type text, spec jsonb, target_locale text, marker text
)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  original text := public.cms_default_locale(null);
  draft_at timestamptz;
  on_site boolean;
  has_published boolean;
begin
  select d.updated_at into draft_at
    from public.cms_page_draft d
    where d.page_id = document and d.locale = target_locale;

  if draft_at is null then
    return 'no_draft';
  end if;

  if marker is not null and draft_at <> marker::timestamptz then
    return 'changed';
  end if;

  if kind <> 'texts' and public.cms_page_open_in_editor(document) then
    return 'open_in_editor';
  end if;

  -- Entries and site texts are judged by the schema of this build (C-121).
  if kind = 'texts' and spec is null then
    return 'schema';
  end if;

  if kind = 'entry' and jsonb_typeof(spec -> 'types' -> entry_type) is distinct from 'object' then
    return 'schema';
  end if;

  if public.cms_texts_other_changes(kind, document, entry_type, spec, target_locale) then
    return 'other_changes';
  end if;

  if kind = 'entry' then
    on_site := exists (
      select 1 from public.cms_entries e
        where e.id = document and e.archived_at is null
          and exists (
            select 1 from public.cms_page_published pub
              where pub.page_id = document and pub.locale = coalesce(original, target_locale)
          )
    );

    if action = 'publish' and not on_site then
      return 'entry_off_site';
    end if;

    if action = 'discard' and (original is null or target_locale = original) then
      has_published := exists (
        select 1 from public.cms_page_published pub where pub.page_id = document and pub.locale = target_locale
      );

      if not (on_site and has_published) then
        return 'entry_initial_draft';
      end if;
    end if;
  end if;

  return null;
end;
$$;

revoke all on function public.cms_texts_refusal(text, text, uuid, text, jsonb, text, text) from public, anon, authenticated, service_role;

-- Publishes the drafts of a language on the chosen documents: items are
-- `[{ "target": …, "draftUpdatedAt": "<as the screen read it>" }]`. A document
-- is skipped with a reason (see cms_texts_refusal; `slug_conflict` when the
-- address of an entry is taken, `not_found`). One transaction: a document
-- that fails does not undo the others.
create function public.cms_texts_publish(target_locale text, items jsonb, schema_hash text)
returns table (target jsonb, status text, reason text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  spec jsonb;
  item record;
  refusal text;
begin
  perform public.cms_require_permission('pages.publish');
  spec := public.cms_schema_try(schema_hash);
  perform public.cms_texts_lock_languages(target_locale);

  for item in
    select * from public.cms_texts_items(items) i
      order by case i.kind when 'page' then 0 when 'texts' then 1 else 2 end, i.target_key
  loop
    target := item.target;

    if item.document is null then
      status := 'skipped';
      reason := 'not_found';
      return next;
      continue;
    end if;

    begin
      perform public.cms_texts_lock_document(item.kind, item.document);

      if item.kind <> 'texts' then
        perform 1 from public.cms_page_locks l where l.page_id = item.document for update;
      end if;

      perform 1 from public.cms_page_draft d where d.page_id = item.document and d.locale = target_locale for update;

      refusal := public.cms_texts_refusal('publish', item.kind, item.document, item.entry_type, spec, target_locale, item.marker);

      if refusal is null then
        perform public.cms_page_promote_draft(item.document, target_locale);
        status := 'published';
        reason := null;
      else
        status := 'skipped';
        reason := refusal;
      end if;
    exception
      when sqlstate 'CMSSL' then
        status := 'skipped';
        reason := 'slug_conflict';
      when sqlstate 'P0002' then
        status := 'skipped';
        reason := 'not_found';
    end;

    return next;
  end loop;
end;
$$;

revoke all on function public.cms_texts_publish(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.cms_texts_publish(text, jsonb, text) to authenticated;

-- Deletes the drafts of a language on the chosen documents, under the same
-- checks; an entry's original keeps a draft that may be all it has.
create function public.cms_texts_discard(target_locale text, items jsonb, schema_hash text)
returns table (target jsonb, status text, reason text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  spec jsonb;
  item record;
  refusal text;
begin
  perform public.cms_require_permission('pages.edit');
  spec := public.cms_schema_try(schema_hash);
  perform public.cms_texts_lock_languages(target_locale);

  for item in
    select * from public.cms_texts_items(items) i
      order by case i.kind when 'page' then 0 when 'texts' then 1 else 2 end, i.target_key
  loop
    target := item.target;

    if item.document is null then
      status := 'skipped';
      reason := 'not_found';
      return next;
      continue;
    end if;

    perform public.cms_texts_lock_document(item.kind, item.document);

    if item.kind <> 'texts' then
      perform 1 from public.cms_page_locks l where l.page_id = item.document for update;
    end if;

    perform 1 from public.cms_page_draft d where d.page_id = item.document and d.locale = target_locale for update;

    refusal := public.cms_texts_refusal('discard', item.kind, item.document, item.entry_type, spec, target_locale, item.marker);

    if refusal is null then
      delete from public.cms_page_draft d where d.page_id = item.document and d.locale = target_locale;
      status := 'discarded';
      reason := null;
    else
      status := 'skipped';
      reason := refusal;
    end if;

    return next;
  end loop;
end;
$$;

revoke all on function public.cms_texts_discard(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.cms_texts_discard(text, jsonb, text) to authenticated;

-- Documents with a draft in a language: what Publish changes counts and its
-- dialog lists, with why a document cannot be published or discarded from the
-- Texts screen. `draftUpdatedAt` is the marker for publish / discard, as text
-- (JS Date loses microseconds).
-- A page of at most `page_limit` documents (default and most 1000) from
-- `page_offset`, in a stable order (pages, groups, entries by id): the API
-- returns at most `max_rows` (1000) rows of a function and cuts the rest
-- without an error, so a site with more drafts reads them page by page, until
-- it has `total_count` of them.
create function public.cms_texts_drafts(target_locale text, schema_hash text, page_limit integer default 1000, page_offset integer default 0)
returns table (
  target jsonb, kind text, label text, entry_type text, draft_updated_at text,
  publish_reason text, discard_reason text, total_count bigint
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  spec jsonb;
  doc record;
  event record;
  everything bigint;
begin
  perform public.cms_require_permission('pages.edit');
  spec := public.cms_schema_try(schema_hash);
  -- All documents with a draft: the reader knows when it has read them all, whatever the API cuts.
  select count(*) into everything from public.cms_page_draft d where d.locale = target_locale;

  for doc in
    select d.page_id, d.updated_at, dc.kind,
           p.key as page_key, g.key as group_key, e.type as type_key
      from public.cms_page_draft d
      join public.cms_documents dc on dc.id = d.page_id
      left join public.cms_pages p on p.id = d.page_id
      left join public.cms_text_groups g on g.id = d.page_id
      left join public.cms_entries e on e.id = d.page_id
      where d.locale = target_locale
      order by case dc.kind when 'page' then 0 when 'texts' then 1 else 2 end,
               coalesce(p.key, g.key, d.page_id::text)
      limit least(greatest(coalesce(page_limit, 1000), 1), 1000)
      offset greatest(coalesce(page_offset, 0), 0)
  loop
    total_count := everything;
    kind := doc.kind;
    entry_type := doc.type_key;
    target := case doc.kind
      when 'page' then jsonb_build_object('page', doc.page_key)
      when 'texts' then jsonb_build_object('texts', doc.group_key)
      else jsonb_build_object('entry', doc.page_id, 'type', doc.type_key)
    end;
    select * into event from public.cms_document_event(doc.page_id);
    label := event.entity_label;
    draft_updated_at := doc.updated_at::text;
    publish_reason := public.cms_texts_refusal('publish', doc.kind, doc.page_id, doc.type_key, spec, target_locale, null);
    discard_reason := public.cms_texts_refusal('discard', doc.kind, doc.page_id, doc.type_key, spec, target_locale, null);

    -- Only users who may publish see publishing as possible.
    if publish_reason is null and not public.cms_can('pages.publish') then
      publish_reason := 'permission';
    end if;

    return next;
  end loop;
end;
$$;

revoke all on function public.cms_texts_drafts(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.cms_texts_drafts(text, text, integer, integer) to authenticated;

-- Restore of a group of site texts ------------------------------------------------------

-- A revision of a group back into its draft: the same lock order, a revision
-- of this group and language whose content is flat texts of the group, then
-- the shared Restore of documents (Activity `restore`).
create function public.cms_text_group_restore(
  group_key text, target_locale text, revision uuid, replace_draft boolean, schema_hash text
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  document uuid;
  revision_content jsonb;
begin
  perform public.cms_require_permission('pages.edit');
  perform public.cms_schema_require(schema_hash);
  perform public.cms_texts_lock_languages(target_locale);

  select g.id into document from public.cms_text_groups g where g.key = group_key for no key update;

  if document is null then
    raise exception 'Group "%" does not exist', group_key
      using errcode = 'P0002';
  end if;

  select r.content into revision_content
    from public.cms_page_revisions r
    where r.id = revision and r.page_id = document and r.locale = target_locale;

  if revision_content is null then
    raise exception 'Revision % does not belong to this group in locale "%"', revision, target_locale
      using errcode = 'P0002';
  end if;

  if jsonb_typeof(revision_content) <> 'object' or exists (
    select 1 from jsonb_each(revision_content) e
      where jsonb_typeof(e.value) <> 'string'
        or char_length(e.value #>> '{}') not between 1 and 2000
        or split_part(e.key, '.', 1) <> group_key
  ) then
    raise exception 'Revision % is not a group of site texts', revision
      using errcode = '23514';
  end if;

  return public.cms_document_restore(document, target_locale, revision, coalesce(replace_draft, false));
end;
$$;

revoke all on function public.cms_text_group_restore(text, text, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.cms_text_group_restore(text, text, uuid, boolean, text) to authenticated;

-- Replaced by cms_texts_publish.
drop function public.cms_language_publish(text, jsonb);
