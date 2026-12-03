-- CMS Core migration: reads of the Texts screen (010c-3, MASTER_PLAN C-119,
-- C-122, C-123).
--
-- One definition of the texts of a document (cms_texts_units) serves the
-- editor rows, the counters, the search and, in 010c-4, the translation file:
-- the candidates of each kind of document, kept only where the write rule
-- (cms_texts_leaf, the whitelist of cms_texts_set) accepts them and, in a
-- tree, where the address can still be written (not through a collection
-- item the original no longer has). Metadata (the field registry of a page,
-- the patterns of a type) never adds a text: it is a candidate source of a
-- page only, as C-122 already says.
--
-- Values (cms_texts_values) follow the agreed semantics (B9, F4):
--   - the working state of a language is its draft as a whole when there is
--     one, else what is published;
--   - the original of a text is the stored one, else its text from code (the
--     field registry of a page, the defaults of site texts in the schema);
--   - a text counts when its original is not empty; it is translated when the
--     working translation holds a non-empty value for it. The fallback to the
--     original is never counted as a translation.
--
-- Reads only. Every RPC asks pages.edit; the schema is needed for site texts
-- and entries only (pages work without a synced schema, as in 010c-1). The
-- RPCs are not `stable`: they hold the schema row FOR SHARE (as every text
-- write does), which a read-only transaction of the API does not allow, and
-- the counters remember what they compute (cms_texts_counts).

-- Helpers ---------------------------------------------------------------------------

-- Strings and rich text documents stored in a tree, by address: through
-- objects and through collection items (objects with a string id). `items`:
-- the position of each collection item on the way (the order of the page).
create function public.cms_texts_stored_leaves(doc jsonb)
returns table (address text, node jsonb, items integer[])
language sql
immutable
set search_path = ''
as $$
  with recursive walk (address, node, items) as (
    select e.key, e.value, '{}'::integer[]
      from jsonb_each(case when jsonb_typeof(doc) = 'object' then doc else '{}'::jsonb end) as e
    union all
    select w.address || '.' || c.key, c.value, w.items || c.items
      from walk w
      cross join lateral (
        select o.key, o.value, '{}'::integer[] as items
          from jsonb_each(case
            when jsonb_typeof(w.node) = 'object' and w.node ->> 'type' is distinct from 'doc' then w.node
            else '{}'::jsonb
          end) as o
        union all
        select i.value ->> 'id', i.value, array[i.n::integer]
          from jsonb_array_elements(case when jsonb_typeof(w.node) = 'array' then w.node else '[]'::jsonb end)
            with ordinality as i (value, n)
          where jsonb_typeof(i.value) = 'object' and jsonb_typeof(i.value -> 'id') = 'string'
      ) as c
  )
  select w.address, w.node, w.items
    from walk w
    where jsonb_typeof(w.node) = 'string'
       or (jsonb_typeof(w.node) = 'object' and w.node ->> 'type' = 'doc');
$$;

revoke all on function public.cms_texts_stored_leaves(jsonb) from public, anon, authenticated, service_role;

-- Plain text of a text: a string as is; a rich text document by paragraph,
-- the text nodes of a paragraph joined as they read (marks split words).
create function public.cms_texts_plain(value jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select case jsonb_typeof(value)
    when 'string' then value #>> '{}'
    when 'object' then (
      select string_agg(p.text, ' ' order by p.n)
        from (
          select b.n, (
            select string_agg(t #>> '{}', '')
              from jsonb_path_query(b.block, 'strict $.** ? (@.type == "text").text') as t
              where jsonb_typeof(t) = 'string'
          ) as text
          from jsonb_array_elements(case when jsonb_typeof(value -> 'content') = 'array' then value -> 'content' else '[]'::jsonb end)
            with ordinality as b (block, n)
        ) as p
        where p.text is not null
    )
  end;
$$;

revoke all on function public.cms_texts_plain(jsonb) from public, anon, authenticated, service_role;

-- The same lookup as before (20261118100000), without a query per collection
-- step: the first item whose `id` is the segment as a string.
create or replace function public.cms_content_get(doc jsonb, address text)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  node jsonb := doc;
  segment text;
begin
  foreach segment in array string_to_array(address, '.') loop
    node := case jsonb_typeof(node)
      when 'array' then jsonb_path_query_first(node, 'strict $[*] ? (@.id == $id)', jsonb_build_object('id', segment))
      when 'object' then node -> segment
    end;

    if node is null then
      return null;
    end if;
  end loop;

  return node;
end;
$$;

-- Whether a value holds text a reader sees: a string or a rich text document
-- with a text node that is not only whitespace. The one test of "not empty"
-- for counters (counted, translated).
create function public.cms_texts_has_text(value jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case jsonb_typeof(value)
    when 'string' then (value #>> '{}') ~ '\S'
    when 'object' then jsonb_path_exists(value, 'strict $.** ? (@.type == "text" && @.text like_regex "\\S")')
    else false
  end;
$$;

revoke all on function public.cms_texts_has_text(jsonb) from public, anon, authenticated, service_role;

-- Candidate texts of a document, before the write rule:
--   page   — leaves of its field registry (text, rich text, label, alt);
--   texts  — the keys of the group in the schema;
--   entry  — the title, then the fields of the schema (a type with fields) or
--            what the stored original holds as a string or a rich text (a
--            type with a route; properties that are never a text are skipped
--            early, the rule decides anyway).
-- `stored`: the original holds a value there (it can be written as is).
create function public.cms_texts_candidates(doc_kind text, doc_id uuid, doc_type text, spec jsonb, original jsonb)
returns table (address text, code_text text, sort_position integer, stored jsonb, items integer[])
language sql
stable
security definer
set search_path = ''
as $$
  with registry as (
    select r.address, r.code_text, r.sort_position
      from (
        select
          case f.kind
            when 'text' then f.address
            when 'richText' then f.address
            when 'image' then f.address || '.alt'
            when 'link' then f.address || '.label'
            when 'button' then f.address || '.label'
          end as address,
          f.default_text as code_text,
          f.position as sort_position,
          row_number() over (partition by f.address order by f.position nulls last) as n
        from public.cms_page_fields f
        where doc_kind = 'page' and f.page_id = doc_id
      ) as r
      where r.address is not null and r.n = 1
  ),
  fields as (
    select spec -> 'types' -> doc_type -> 'fields' as declared
  )
  select r.address, r.code_text, r.sort_position, public.cms_content_get(original, r.address), null::integer[]
    from registry r
  union all
  select k.key, spec -> 'textDefaults' ->> k.key, (k.n - 1)::integer, original -> k.key, null::integer[]
    from jsonb_array_elements_text(case
      when doc_kind = 'texts' and jsonb_typeof(spec -> 'texts') = 'array' then spec -> 'texts'
      else '[]'::jsonb
    end) with ordinality as k (key, n)
    where split_part(k.key, '.', 1) = (select g.key from public.cms_text_groups g where g.id = doc_id)
  union all
  select 'title', null, 0, original -> 'title', null::integer[] where doc_kind = 'entry'
  union all
  select a.address, null, null, public.cms_content_get(original, a.address), null::integer[]
    from fields f
    cross join lateral jsonb_each(case
      when doc_kind = 'entry' and jsonb_typeof(f.declared) = 'object' then f.declared
      else '{}'::jsonb
    end) as d
    cross join lateral (select case d.value ->> 'type' when 'link' then d.key || '.label' else d.key end as address) as a
    where d.key <> 'title'
  union all
  select s.address, null, null, s.node, s.items
    from fields f
    cross join lateral public.cms_texts_stored_leaves(case
      when doc_kind = 'entry' and jsonb_typeof(f.declared) is distinct from 'object' then original
    end) as s
    where s.address <> 'title'
      and substring(s.address from '[^.]*$') not in ('id', 'href', 'newTab', 'mediaId', 'focal', 'decorative', 'hidden');
$$;

revoke all on function public.cms_texts_candidates(text, uuid, text, jsonb, jsonb) from public, anon, authenticated, service_role;

-- Whether a candidate is a text of the document: the write rule
-- (cms_texts_leaf, the whitelist of cms_texts_set) accepts it and, in a tree,
-- it can be written (a stored value, or a path cms_content_set can make: not
-- through a collection item the original no longer has).
create function public.cms_texts_accepts(doc_kind text, doc_id uuid, doc_type text, spec jsonb, original jsonb, address text, stored jsonb)
returns table (leaf text, max_length integer, required boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select rule.leaf, rule.max_length, rule.required
    from public.cms_texts_leaf(doc_kind, doc_id, doc_type, spec, coalesce(original, '{}'::jsonb), address) as rule
    where rule.leaf is not null
      and (doc_kind = 'texts' or stored is not null
        or public.cms_content_set(coalesce(original, '{}'::jsonb), string_to_array(address, '.'), '""'::jsonb) is not null);
$$;

revoke all on function public.cms_texts_accepts(text, uuid, text, jsonb, jsonb, text, jsonb) from public, anon, authenticated, service_role;

-- The texts of a document: what the Texts screen shows, searches and counts
-- (and the translation file, 010c-4). `original` is the working original (a
-- tree; flat for a group of site texts). Candidates the rule accepts.
create function public.cms_texts_units(doc_kind text, doc_id uuid, doc_type text, spec jsonb, original jsonb)
returns table (address text, leaf text, max_length integer, required boolean, code_text text, sort_position integer, stored jsonb, items integer[])
language sql
stable
security definer
set search_path = ''
as $$
  select c.address, r.leaf, r.max_length, r.required, c.code_text, c.sort_position, c.stored, c.items
    from public.cms_texts_candidates(doc_kind, doc_id, doc_type, spec, original) as c
    cross join lateral public.cms_texts_accepts(doc_kind, doc_id, doc_type, spec, original, c.address, c.stored) as r;
$$;

revoke all on function public.cms_texts_units(text, uuid, text, jsonb, jsonb) from public, anon, authenticated, service_role;

-- The texts of a document with their values in `target_locale`:
--   original     — the stored original (null: none, the text from code shows);
--   translation  — the stored translation in a language that is not the
--                  original one (null in the original language);
--   counted      — the effective original is not empty;
--   translated   — counted, and the working translation holds a non-empty value.
create function public.cms_texts_values(doc_kind text, doc_id uuid, doc_type text, spec jsonb, target_locale text)
returns table (
  address text, leaf text, max_length integer, required boolean, code_text text, sort_position integer,
  original jsonb, translation jsonb, original_text text, translation_text text, counted boolean, translated boolean,
  items integer[]
)
language sql
stable
security definer
set search_path = ''
as $$
  with docs as (
    select l.lang,
           coalesce(public.cms_texts_working(doc_id, l.lang), '{}'::jsonb) as base,
           case when target_locale is distinct from l.lang then public.cms_texts_working(doc_id, target_locale) end as other
      from (select public.cms_default_locale(null) as lang) as l
  ),
  units as (
    select u.*,
           d.other -> u.address as translated_value,
           target_locale is distinct from d.lang as translating
      from docs d
      cross join lateral public.cms_texts_units(doc_kind, doc_id, doc_type, spec, d.base) as u
  ),
  texts as (
    select u.*,
           public.cms_texts_plain(coalesce(u.stored, to_jsonb(u.code_text))) as original_plain,
           public.cms_texts_plain(u.translated_value) as translation_plain
      from units u
  )
  select t.address, t.leaf, t.max_length, t.required, t.code_text, t.sort_position,
         t.stored, case when t.translating then t.translated_value end,
         t.original_plain, case when t.translating then t.translation_plain end,
         public.cms_texts_has_text(coalesce(t.stored, to_jsonb(t.code_text))),
         t.translating and public.cms_texts_has_text(coalesce(t.stored, to_jsonb(t.code_text)))
           and public.cms_texts_has_text(t.translated_value),
         t.items
    from texts t;
$$;

revoke all on function public.cms_texts_values(text, uuid, text, jsonb, text) from public, anon, authenticated, service_role;

-- Counters of a document in a language: texts counted and translated, by the
-- same units and the same test of "not empty" as cms_texts_values.
create function public.cms_texts_count(doc_kind text, doc_id uuid, doc_type text, spec jsonb, target_locale text)
returns table (total integer, translated integer)
language sql
stable
security definer
set search_path = ''
as $$
  with docs as (
    select l.lang,
           coalesce(public.cms_texts_working(doc_id, l.lang), '{}'::jsonb) as base,
           case when target_locale is distinct from l.lang then public.cms_texts_working(doc_id, target_locale) end as other
      from (select public.cms_default_locale(null) as lang) as l
  ),
  flags as (
    select public.cms_texts_has_text(coalesce(u.stored, to_jsonb(u.code_text))) as counted,
           public.cms_texts_has_text(d.other -> u.address) as has_translation
      from docs d
      cross join lateral public.cms_texts_units(doc_kind, doc_id, doc_type, spec, d.base) as u
  )
  select (count(*) filter (where f.counted))::integer,
         (count(*) filter (where f.counted and f.has_translation))::integer
    from flags f;
$$;

revoke all on function public.cms_texts_count(text, uuid, text, jsonb, text) from public, anon, authenticated, service_role;

-- Memo of the counters of a document (010c-3): computing them takes the rule
-- for every text, about 2 ms per entry, too slow to sum 2000 entries on each
-- read. A row is used only while its key matches: a hash of everything the
-- counters depend on (the working and published content of both languages,
-- the field registry of a page, the schema, the original language). No
-- trigger keeps it: a stale row is recomputed on read. Derived data only;
-- no client reads it.
create table public.cms_texts_counts (
  document uuid not null references public.cms_documents (id) on delete cascade,
  locale text not null,
  memo_key text not null,
  total integer not null,
  translated integer not null,
  primary key (document, locale)
);

alter table public.cms_texts_counts enable row level security;
revoke all on table public.cms_texts_counts from anon, authenticated;

comment on table public.cms_texts_counts is
  'Memo of the translation counters of a document (010c-3). Valid while memo_key matches; recomputed on read. Never read by clients.';

-- The key of the memo: what the counters of a document in a language depend on.
create function public.cms_texts_count_key(doc_kind text, doc_id uuid, spec_hash text, target_locale text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select md5(concat_ws('|',
    l.lang,
    coalesce(spec_hash, '-'),
    (select md5(d.content::text) from public.cms_page_draft d where d.page_id = doc_id and d.locale = l.lang),
    (select md5(p.content::text) from public.cms_page_published p where p.page_id = doc_id and p.locale = l.lang),
    case when target_locale is distinct from l.lang then concat_ws('|',
      (select md5(d.content::text) from public.cms_page_draft d where d.page_id = doc_id and d.locale = target_locale),
      (select md5(p.content::text) from public.cms_page_published p where p.page_id = doc_id and p.locale = target_locale)
    ) end,
    case when doc_kind = 'page' then (
      select md5(coalesce(string_agg(concat_ws(':', f.address, f.kind, f.default_text, f.position), ',' order by f.address), ''))
        from public.cms_page_fields f where f.page_id = doc_id
    ) end
  ))
    from (select public.cms_default_locale(null) as lang) as l;
$$;

revoke all on function public.cms_texts_count_key(text, uuid, text, text) from public, anon, authenticated, service_role;

-- The counters of a document, from the memo while its key matches, else
-- computed and remembered.
create function public.cms_texts_counted(doc_kind text, doc_id uuid, doc_type text, spec jsonb, spec_hash text, target_locale text)
returns table (total integer, translated integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_key text := public.cms_texts_count_key(doc_kind, doc_id, case when spec is null then null else spec_hash end, target_locale);
  memo record;
  computed record;
begin
  select m.total, m.translated into memo
    from public.cms_texts_counts m
    where m.document = doc_id and m.locale = target_locale and m.memo_key = current_key;

  if found then
    total := memo.total;
    translated := memo.translated;
    return next;
    return;
  end if;

  -- The key and the counts in one statement: one snapshot, so a row never
  -- pairs the key of one version with the counts of another (a write between
  -- two statements would, and a later return to that version would read it).
  select k.memo_key, c.total, c.translated into computed
    from public.cms_texts_count_key(doc_kind, doc_id, case when spec is null then null else spec_hash end, target_locale) as k (memo_key)
    cross join public.cms_texts_count(doc_kind, doc_id, doc_type, spec, target_locale) as c;

  -- One row per document and language, replaced in place: no history. Only
  -- for a language of the site: any other value of `target_locale` is computed
  -- and forgotten, so a caller cannot fill the memo with made-up languages.
  if exists (select 1 from public.cms_languages l where l.code = target_locale) then
    insert into public.cms_texts_counts as m (document, locale, memo_key, total, translated)
      values (doc_id, target_locale, computed.memo_key, computed.total, computed.translated)
      on conflict (document, locale) do update
        set memo_key = excluded.memo_key, total = excluded.total, translated = excluded.translated
        where m.memo_key is distinct from excluded.memo_key;
  end if;

  total := computed.total;
  translated := computed.translated;
  return next;
end;
$$;

revoke all on function public.cms_texts_counted(text, uuid, text, jsonb, text, text) from public, anon, authenticated, service_role;

-- A deleted language takes its counters with it (a document takes its own by
-- the foreign key).
create function public.cms_texts_counts_forget_language()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.cms_texts_counts c where c.locale = old.code;
  return old;
end;
$$;

revoke all on function public.cms_texts_counts_forget_language() from public, anon, authenticated, service_role;

create trigger cms_texts_counts_forget_language
  after delete on public.cms_languages
  for each row execute function public.cms_texts_counts_forget_language();

-- The groups of site texts the schema declares.
create function public.cms_texts_schema_groups(spec jsonb)
returns table (group_key text)
language sql
immutable
set search_path = ''
as $$
  select distinct split_part(k, '.', 1)
    from jsonb_array_elements_text(case when jsonb_typeof(spec -> 'texts') = 'array' then spec -> 'texts' else '[]'::jsonb end) as k;
$$;

revoke all on function public.cms_texts_schema_groups(jsonb) from public, anon, authenticated, service_role;

-- Whether a stored document may hold a text that matches: its JSON text does,
-- or the text nodes of its rich text do once whitespace is left out on both
-- sides (`squeezed` is the pattern of the query without whitespace). Marks
-- split words in the JSON and paragraphs join with a space in the plain text
-- a search matches, so this is a superset of the documents with a match.
create function public.cms_texts_may_match(content jsonb, pattern text, squeezed text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select content::text ilike pattern escape '\'
    or regexp_replace(
      array_to_string(array(
        select jsonb_array_elements_text(jsonb_path_query_array(content, 'strict $.** ? (@.type == "text").text'))
      ), ''),
      '\s', '', 'g'
    ) ilike squeezed escape '\';
$$;

revoke all on function public.cms_texts_may_match(jsonb, text, text) from public, anon, authenticated, service_role;

-- The entries list of 014 computed the order version for every row (2000
-- calls on a page of a large type, offset rows too): once per call now, the
-- same rows otherwise. The Texts screen lists entries through it.
create or replace function public.cms_entries_admin_list(
  entry_type text,
  search text default null,
  archived boolean default false,
  sort text default 'manual',
  page_limit integer default 50,
  page_offset integer default 0,
  bootstrap_locale text default null,
  status_filter text[] default null
)
returns table (
  id uuid,
  title text,
  slug text,
  status text,
  updated_at timestamptz,
  published_at timestamptz,
  first_published_at timestamptz,
  archived_at timestamptz,
  sort_order integer,
  total bigint,
  order_version text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  lang text := public.cms_default_locale(bootstrap_locale);
  pattern text := '%' || replace(replace(replace(coalesce(btrim(search), ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
begin
  perform public.cms_require_permission('pages.edit');

  if sort not in ('manual', 'newest', 'title', 'updated') then
    raise exception 'Unknown sort "%"', sort
      using errcode = '23514';
  end if;

  if exists (select 1 from unnest(status_filter) as s(value)
             where s.value is null or s.value not in ('draft', 'published', 'changed', 'archived')) then
    raise exception 'Unknown status in %', status_filter
      using errcode = '23514';
  end if;

  return query
    with rows as (
      select
        e.id,
        coalesce(public.cms_entry_title_of(d.content), public.cms_entry_title_of(pub.content)) as title,
        -- The address on the site once published (the list links to it), else the draft's.
        coalesce(pub.content ->> 'slug', d.content ->> 'slug') as slug,
        case
          when e.archived_at is not null then 'archived'
          when pub.page_id is null then 'draft'
          when exists (select 1 from public.cms_page_draft any_draft where any_draft.page_id = e.id) then 'changed'
          else 'published'
        end as status,
        coalesce(
          greatest(
            (select max(x.updated_at) from public.cms_page_draft x where x.page_id = e.id),
            (select max(x.published_at) from public.cms_page_published x where x.page_id = e.id)
          ),
          e.created_at
        ) as updated_at,
        pub.published_at,
        e.first_published_at,
        e.archived_at,
        e.sort_order
      from public.cms_entries e
      left join public.cms_page_draft d on d.page_id = e.id and d.locale = lang
      left join public.cms_page_published pub on pub.page_id = e.id and pub.locale = lang
      where e.type = entry_type
        and (archived is null or (e.archived_at is not null) = archived)
    )
    select r.id, r.title, r.slug, r.status, r.updated_at, r.published_at, r.first_published_at, r.archived_at, r.sort_order,
           count(*) over (),
           -- Once per call (an InitPlan), in the snapshot of the rows: in the
           -- select list it ran for every row, offset ones too.
           (select public.cms_entry_order_version(entry_type))
      from rows r
      where (search is null or btrim(search) = '' or r.title ilike pattern escape '\')
        and (coalesce(cardinality(status_filter), 0) = 0 or r.status = any (status_filter))
      order by
        -- The whole list in the order of the site: an entry taken off the site
        -- keeps its place and only its status changes.
        case when sort = 'manual' then r.sort_order end,
        case when sort = 'newest' then r.first_published_at end desc nulls first,
        case when sort = 'title' then lower(r.title) end,
        case when sort = 'updated' then r.updated_at end desc,
        r.id
      limit least(greatest(coalesce(page_limit, 50), 1), 500)
      offset greatest(coalesce(page_offset, 0), 0);
end;
$$;

-- Reads -----------------------------------------------------------------------------

-- Counters of the navigation: texts counted and translated, by page, by group
-- of site texts and by type (entries outside the archive). `entry_types`
-- limits the types (null: every type, an empty list: none), so a large site
-- can count the open type only. Without a synced schema: pages only.
-- Remembers the counters it computes (cms_texts_counts).
create function public.cms_texts_progress(target_locale text, schema_hash text, entry_types text[] default null)
returns table (kind text, key text, total integer, translated integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  spec jsonb;
  doc record;
  counted record;
  sums jsonb := '{}'::jsonb;
  type_key text;
begin
  perform public.cms_require_permission('pages.edit');
  spec := public.cms_schema_try(schema_hash);

  -- One walk, in one order (pages, groups, entries; by id): the memo rows are
  -- written in that order, so two cold reads at once never wait for each
  -- other's rows in a cycle (a deadlock).
  for doc in
    select 0 as rank, 'page'::text as doc_kind, p.id, p.key as doc_key, null::text as doc_type
      from public.cms_pages p
    union all
    select 1, 'texts', g.id, g.key, null
      from public.cms_text_groups g
      join public.cms_texts_schema_groups(spec) as s on s.group_key = g.key
    union all
    select 2, 'entry', e.id, e.type, e.type
      from public.cms_entries e
      where e.archived_at is null
        and jsonb_typeof(spec -> 'types') = 'object'
        and spec -> 'types' ? e.type
        and (entry_types is null or e.type = any (entry_types))
    order by 1, 3
  loop
    select c.total, c.translated into counted
      from public.cms_texts_counted(doc.doc_kind, doc.id, doc.doc_type, spec, schema_hash, target_locale) as c;

    if doc.doc_kind = 'entry' then
      sums := jsonb_set(sums, array[doc.doc_key], jsonb_build_array(
        coalesce((sums -> doc.doc_key ->> 0)::integer, 0) + counted.total,
        coalesce((sums -> doc.doc_key ->> 1)::integer, 0) + counted.translated));
    else
      kind := doc.doc_kind;
      key := doc.doc_key;
      total := counted.total;
      translated := counted.translated;
      return next;
    end if;
  end loop;

  for type_key in
    select t from jsonb_object_keys(case when jsonb_typeof(spec -> 'types') = 'object' then spec -> 'types' else '{}'::jsonb end) as t
      where entry_types is null or t = any (entry_types)
  loop
    kind := 'type';
    key := type_key;
    total := coalesce((sums -> type_key ->> 0)::integer, 0);
    translated := coalesce((sums -> type_key ->> 1)::integer, 0);
    return next;
  end loop;
end;
$$;

revoke all on function public.cms_texts_progress(text, text, text[]) from public, anon, authenticated;
grant execute on function public.cms_texts_progress(text, text, text[]) to authenticated;

-- The counters of one type, a slice of its entries at a time: `batch` entries
-- after `after_id` (by id, outside the archive), summed. A cold read of a type
-- of thousands of entries takes seconds (about 2 ms an entry), longer than a
-- request may last; in slices each request commits its memo rows, so what one
-- request computed is not lost to the next, and a type of any size is counted.
-- `last_id` is the cursor of the next slice (null: the type is counted).
create function public.cms_texts_progress_entries(
  target_locale text, schema_hash text, entry_type text, after_id uuid default null, batch integer default 300
)
returns table (docs integer, total integer, translated integer, last_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  spec jsonb;
  doc record;
  counted record;
  size integer := least(greatest(coalesce(batch, 300), 1), 1000);
begin
  perform public.cms_require_permission('pages.edit');
  spec := public.cms_schema_try(schema_hash);
  docs := 0;
  total := 0;
  translated := 0;
  last_id := null;

  if jsonb_typeof(spec -> 'types') is distinct from 'object' or not (spec -> 'types' ? entry_type) then
    return next;
    return;
  end if;

  for doc in
    select e.id from public.cms_entries e
      where e.type = entry_type and e.archived_at is null and (after_id is null or e.id > after_id)
      order by e.id
      limit size
  loop
    select c.total, c.translated into counted
      from public.cms_texts_counted('entry', doc.id, entry_type, spec, schema_hash, target_locale) as c;
    docs := docs + 1;
    total := total + counted.total;
    translated := translated + counted.translated;
    last_id := doc.id;
  end loop;

  -- A short slice is the last one.
  if docs < size then
    last_id := null;
  end if;

  return next;
end;
$$;

revoke all on function public.cms_texts_progress_entries(text, text, text, uuid, integer) from public, anon, authenticated;
grant execute on function public.cms_texts_progress_entries(text, text, text, uuid, integer) to authenticated;

-- One page of the entries of a type, in the order and with the status of the
-- entries list (cms_entries_admin_list), each with its counters. `archived`:
-- false (default) leaves the archive out, null lists both, true the archive
-- only. A new entry not yet published is listed: its texts are translated
-- before its first publication.
create function public.cms_texts_entries(
  entry_type text,
  target_locale text,
  schema_hash text,
  search text default null,
  archived boolean default false,
  sort text default 'manual',
  page_limit integer default 50,
  page_offset integer default 0
)
returns table (
  id uuid, title text, slug text, status text, updated_at timestamptz, archived_at timestamptz,
  total integer, translated integer, total_count bigint
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  spec jsonb;
begin
  perform public.cms_require_permission('pages.edit');
  spec := public.cms_schema_require(schema_hash);

  if jsonb_typeof(spec -> 'types' -> entry_type) is distinct from 'object' then
    raise exception 'Unknown type "%"', entry_type
      using errcode = 'P0002';
  end if;

  -- Counters are written to the memo in the order of the ids, as the slices of
  -- cms_texts_progress_entries do: two readers of a cold type never wait for
  -- each other's rows in opposite orders. The list below then reads the memo.
  perform public.cms_texts_counted('entry', l.id, entry_type, spec, schema_hash, target_locale)
    from (
      select a.id
        from public.cms_entries_admin_list(entry_type, search, archived, sort, page_limit, page_offset, null, null) as a
        order by a.id
    ) as l;

  return query
    select l.id, l.title, l.slug, l.status, l.updated_at, l.archived_at,
           coalesce(v.total, 0), coalesce(v.translated, 0), l.total
      from public.cms_entries_admin_list(entry_type, search, archived, sort, page_limit, page_offset, null, null)
        with ordinality as l (id, title, slug, status, updated_at, published_at, first_published_at, archived_at,
                              sort_order, total, order_version, n)
      cross join lateral public.cms_texts_counted('entry', l.id, entry_type, spec, schema_hash, target_locale) as v
      order by l.n;
end;
$$;

revoke all on function public.cms_texts_entries(text, text, text, text, boolean, text, integer, integer) from public, anon, authenticated;
grant execute on function public.cms_texts_entries(text, text, text, text, boolean, text, integer, integer) to authenticated;

-- One document for the editor of the Texts screen: its texts with values,
-- what the expected values of a write are (`original` / `translation` as
-- stored), and whether it can be written now (open in an editor: read only).
create function public.cms_texts_document(target jsonb, target_locale text, schema_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  resolved record;
  spec jsonb;
  original text := public.cms_default_locale(null);
  holder text;
  open_now boolean := false;
begin
  perform public.cms_require_permission('pages.edit');
  select * into resolved from public.cms_texts_resolve(target);

  if resolved.kind = 'page' then
    spec := public.cms_schema_try(schema_hash);
  else
    spec := public.cms_schema_require(schema_hash);
  end if;

  if resolved.kind <> 'texts' then
    open_now := public.cms_page_open_in_editor(resolved.document);

    if open_now then
      select u.email into holder
        from public.cms_page_locks l
        join auth.users u on u.id = l.user_id
        where l.page_id = resolved.document;
    end if;
  end if;

  return jsonb_build_object(
    'kind', resolved.kind,
    'key', resolved.target_key,
    'entryType', resolved.entry_type,
    'title', case when resolved.kind = 'entry'
      then public.cms_entry_title_of(public.cms_texts_working(resolved.document, original)) end,
    'archived', case when resolved.kind = 'entry'
      then (select e.archived_at is not null from public.cms_entries e where e.id = resolved.document) end,
    'openInEditor', open_now,
    'openBy', holder,
    'draftUpdatedAt', (select d.updated_at from public.cms_page_draft d
      where d.page_id = resolved.document and d.locale = target_locale),
    'units', coalesce((
      select jsonb_agg(jsonb_build_object(
          'address', v.address,
          'leaf', v.leaf,
          'maxLength', v.max_length,
          'required', v.required,
          'codeText', v.code_text,
          -- A stored text can go back to its text from code (Reset): not one inside a
          -- collection the original stores, which has no text from code to return to.
          'returnable', v.code_text is not null
            and public.cms_content_remove(b.base, string_to_array(v.address, '.')) is not null,
          'original', v.original,
          'translation', v.translation,
          'counted', v.counted,
          'translated', v.translated,
          'items', v.items
        ) order by v.sort_position nulls last, v.items nulls first, v.address)
        from public.cms_texts_values(resolved.kind, resolved.document, resolved.entry_type, spec, target_locale) as v
        cross join (select coalesce(public.cms_texts_working(resolved.document, original), '{}'::jsonb) as base) as b
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.cms_texts_document(jsonb, text, text) from public, anon, authenticated;
grant execute on function public.cms_texts_document(jsonb, text, text) to authenticated;

-- Search of every text of the site, in the original and in `target_locale`:
-- pages, groups of site texts, entries (the archive only with
-- `include_archived`). A document is read only when its stored content or its
-- texts from code may contain the query (cms_texts_may_match, a superset), then
-- its texts are matched one by one. From 2 characters; `%` and `_` match
-- themselves. Ordered by kind, document, place: stable pages of results.
create function public.cms_texts_search(
  target_locale text,
  query text,
  schema_hash text,
  include_archived boolean default false,
  page_limit integer default 50,
  page_offset integer default 0
)
returns table (
  kind text, target jsonb, title text, address text, leaf text,
  original_text text, translation_text text, total_count bigint
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  spec jsonb;
  needle text := btrim(coalesce(query, ''));
  pattern text;
  squeezed text;
  lang text := public.cms_default_locale(null);
begin
  perform public.cms_require_permission('pages.edit');
  spec := public.cms_schema_try(schema_hash);

  if char_length(needle) < 2 then
    return;
  end if;

  if char_length(needle) > 200 then
    raise exception 'A search is up to 200 characters'
      using errcode = '23514';
  end if;

  pattern := '%' || replace(replace(replace(needle, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  squeezed := '%' || replace(replace(replace(regexp_replace(needle, '\s', '', 'g'), '\', '\\'), '%', '\%'), '_', '\_') || '%';

  return query
    with docs as (
      select 'page'::text as doc_kind, 0 as rank, p.id, null::text as doc_type, p.key as title,
             jsonb_build_object('page', p.key) as doc_target
        from public.cms_pages p
      union all
      select 'texts', 1, g.id, null, g.key, jsonb_build_object('texts', g.key)
        from public.cms_text_groups g
        join public.cms_texts_schema_groups(spec) as s on s.group_key = g.key
      union all
      select 'entry', 2, e.id, e.type, public.cms_entry_title_of(public.cms_texts_working(e.id, lang)),
             jsonb_build_object('entry', e.id, 'type', e.type)
        from public.cms_entries e
        where spec is not null
          and jsonb_typeof(spec -> 'types' -> e.type) = 'object'
          and (include_archived or e.archived_at is null)
    ),
    -- A superset: some stored version or a text from code contains the query.
    candidates as (
      select d.*
        from docs d
        where exists (
            select 1 from public.cms_page_draft x
              where x.page_id = d.id and x.locale in (lang, target_locale) and public.cms_texts_may_match(x.content, pattern, squeezed)
          )
          or exists (
            select 1 from public.cms_page_published x
              where x.page_id = d.id and x.locale in (lang, target_locale) and public.cms_texts_may_match(x.content, pattern, squeezed)
          )
          or (d.doc_kind = 'page' and exists (
            select 1 from public.cms_page_fields f where f.page_id = d.id and f.default_text ilike pattern escape '\'
          ))
          or (d.doc_kind = 'texts' and exists (
            select 1 from jsonb_each_text(case when jsonb_typeof(spec -> 'textDefaults') = 'object' then spec -> 'textDefaults' else '{}'::jsonb end) as t
              where split_part(t.key, '.', 1) = d.title and t.value ilike pattern escape '\'
          ))
          -- A quote or a backslash is escaped in the stored JSON text: no shortcut.
          or needle ~ '["\\]'
    ),
    -- The rule is asked only of the candidates that match.
    hits as (
      select c.doc_kind, c.rank, c.id, c.doc_target, c.title, k.address, r.leaf, k.sort_position,
             k.original_text, k.translation_text
        from candidates c
        cross join lateral (
          select coalesce(public.cms_texts_working(c.id, lang), '{}'::jsonb) as base,
                 case when target_locale is distinct from lang then public.cms_texts_working(c.id, target_locale) end as other
        ) as w
        cross join lateral (
          select y.*
            from (
              select x.address, x.sort_position, x.stored,
                     public.cms_texts_plain(coalesce(x.stored, to_jsonb(x.code_text))) as original_text,
                     case when target_locale is distinct from lang then public.cms_texts_plain(w.other -> x.address) end as translation_text
                from public.cms_texts_candidates(c.doc_kind, c.id, c.doc_type, spec, w.base) as x
            ) as y
            where y.original_text ilike pattern escape '\'
               or y.translation_text ilike pattern escape '\'
        ) as k
        cross join lateral public.cms_texts_accepts(c.doc_kind, c.id, c.doc_type, spec, w.base, k.address, k.stored) as r
    )
    select h.doc_kind, h.doc_target, h.title, h.address, h.leaf, h.original_text, h.translation_text, count(*) over ()
      from hits h
      order by h.rank, lower(coalesce(h.title, '')), h.id, h.sort_position nulls last, h.address
      limit least(greatest(coalesce(page_limit, 50), 1), 200)
      offset greatest(coalesce(page_offset, 0), 0);
end;
$$;

revoke all on function public.cms_texts_search(text, text, text, boolean, integer, integer) from public, anon, authenticated;
grant execute on function public.cms_texts_search(text, text, text, boolean, integer, integer) to authenticated;
