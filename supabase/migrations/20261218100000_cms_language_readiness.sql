-- Readiness of a hidden language (020-5).
--
-- A language goes live complete (020-2): cms_language_set_active checks, under
-- its locks, that what is published (with the texts from code) leaves nothing
-- untranslated in it. On a large site that check is slow when cold (2200
-- entries on t10c: ~7.5 s of the 8 s statement_timeout), and a refusal rolls
-- the memo back with it. Here:
--
--   * cms_language_documents: the documents the check covers, one definition
--     for the activation and for the readiness (no drift between them);
--   * cms_language_readiness: the same counts, a slice of documents per call.
--     Each call is its own transaction, so it commits the memo it computes
--     (basis `published`): the screen warms it slice by slice, and the final
--     check in cms_language_set_active reads it warm. It also says, by
--     address, which missing texts are already translated in the drafts (those
--     need "Save to site", not a translation). Slices are read by a cursor
--     (rank, id), and every slice carries a marker of what the check depends
--     on: a reader compares the markers of its first and last slice and reads
--     again when they differ (a document added, published, archived or
--     deleted between slices), so no document is missed or counted twice.
--
-- The final check stays in cms_language_set_active, with the same lock order
-- (languages first, then the row of the language) and the same rules.

-- The documents a language must be complete in ----------------------------------------

-- Pages, groups of site texts the schema declares, entries on the site, in a
-- stable order: (rank, id).
create function public.cms_language_documents(spec jsonb)
returns table (doc_rank integer, doc_kind text, doc_id uuid, doc_type text)
language sql
stable
security definer
set search_path = ''
as $$
  select 0, 'page'::text, p.id, null::text
    from public.cms_pages p
  union all
  select 1, 'texts', g.id, null
    from public.cms_text_groups g
    join public.cms_texts_schema_groups(spec) as s on s.group_key = g.key
  union all
  select 2, 'entry', e.id, e.type
    from public.cms_entries e
    where public.cms_entry_public(e.id)
  order by 1, 3;
$$;

revoke all on function public.cms_language_documents(jsonb) from public, anon, authenticated, service_role;

-- What a readiness check depends on, besides the memo keys of each document:
-- the schema, the set of documents, every publication (a publication always
-- moves published_at forward; a deleted language removes rows), the field
-- registry of pages (its content, not when a scan last saw it) and the
-- languages. Equal markers at the first and the last slice: the slices read
-- one state.
create function public.cms_language_readiness_marker(spec_hash text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select md5(concat_ws('|',
    coalesce(spec_hash, '-'),
    (select md5(coalesce(string_agg(d.doc_id::text, ',' order by d.doc_rank, d.doc_id), ''))
       from public.cms_language_documents((select s.spec from public.cms_schema s where s.id = 1)) as d),
    (select concat_ws(':', count(*), max(p.published_at)) from public.cms_page_published p),
    (select md5(coalesce(string_agg(concat_ws(':', f.page_id, f.address, f.kind, f.default_text), ',' order by f.page_id, f.address), ''))
       from public.cms_page_fields f),
    (select string_agg(concat_ws(':', l.code, l.active, l.is_default), ',' order by l.code) from public.cms_languages l)
  ));
$$;

revoke all on function public.cms_language_readiness_marker(text) from public, anon, authenticated, service_role;

-- Activation: the same rules, over cms_language_documents ---------------------------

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
  -- The memo is used only while its key, computed here, matches (020-2).
  if active and not target_active and not target_is_default then
    select s.spec, s.hash into stored from public.cms_schema s where s.id = 1;

    for doc in
      select * from public.cms_language_documents(stored.spec)
    loop
      select c.total, c.translated into counted
        from public.cms_texts_counted(doc.doc_kind, doc.doc_id, doc.doc_type, stored.spec, stored.hash, code, 'published') as c;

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

-- Readiness, a slice at a time -----------------------------------------------------------

-- One row per document of the slice after the cursor (after_rank, after_id;
-- null: from the start): its texts that count, how many of them are
-- translated on the site (basis `published`, as the activation counts), and
-- how many of the missing ones are already translated in the drafts (by
-- address). `marker`: what the check depends on now; `total_count`: the
-- documents in all.
create function public.cms_language_readiness(
  code text,
  after_rank integer default null,
  after_id uuid default null,
  page_limit integer default 100
)
returns table (
  doc_rank integer, doc_id uuid, target jsonb, kind text, label text, entry_type text,
  total integer, translated integer, drafted integer, marker text, total_count bigint
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  stored record;
  target_is_default boolean;
  doc record;
  counted record;
  event record;
  current_marker text;
  everything bigint;
begin
  -- Owner and admin see it; only the owner activates (languages.manage, C-83).
  if not (public.cms_can('languages.manage') or public.cms_can('pages.publish')) then
    raise exception 'Not allowed to read the readiness of a language'
      using errcode = '42501';
  end if;

  select l.is_default into target_is_default from public.cms_languages l where l.code = cms_language_readiness.code;

  if target_is_default is null then
    raise exception 'Language "%" does not exist', code
      using errcode = 'P0002';
  end if;

  if target_is_default then
    raise exception 'The default language is the original: it has nothing to translate'
      using errcode = '23514';
  end if;

  select s.spec, s.hash into stored from public.cms_schema s where s.id = 1;
  current_marker := public.cms_language_readiness_marker(stored.hash);
  select count(*) into everything from public.cms_language_documents(stored.spec);

  for doc in
    select d.*
      from public.cms_language_documents(stored.spec) as d
      where after_rank is null or (d.doc_rank, d.doc_id) > (after_rank, after_id)
      order by d.doc_rank, d.doc_id
      limit least(greatest(coalesce(page_limit, 100), 1), 200)
  loop
    -- Through the memo: computed (and kept, when this call commits) as the activation reads it.
    select c.total, c.translated into counted
      from public.cms_texts_counted(doc.doc_kind, doc.doc_id, doc.doc_type, stored.spec, stored.hash, code, 'published') as c;

    doc_rank := doc.doc_rank;
    doc_id := doc.doc_id;
    kind := doc.doc_kind;
    entry_type := doc.doc_type;
    total := counted.total;
    translated := counted.translated;
    drafted := 0;

    -- Missing on the site but translated in the drafts: by address, not by a
    -- difference of counts (a draft can also add fields or clear others).
    -- Only a draft of this language holds a translation the site does not
    -- have: without one, the working translation is the published one.
    if counted.translated < counted.total and exists (
      select 1 from public.cms_page_draft d where d.page_id = doc.doc_id and d.locale = code
    ) then
      select count(*) into drafted
        from public.cms_texts_values(doc.doc_kind, doc.doc_id, doc.doc_type, stored.spec, code, 'published') as p
        join public.cms_texts_values(doc.doc_kind, doc.doc_id, doc.doc_type, stored.spec, code, 'working') as w
          on w.address = p.address
        where p.counted and not p.translated and w.translated;
    end if;

    select * into event from public.cms_document_event(doc.doc_id);
    label := event.entity_label;
    target := case doc.doc_kind
      when 'page' then jsonb_build_object('page', (select p.key from public.cms_pages p where p.id = doc.doc_id))
      when 'texts' then jsonb_build_object('texts', (select g.key from public.cms_text_groups g where g.id = doc.doc_id))
      else jsonb_build_object('entry', doc.doc_id, 'type', doc.doc_type)
    end;
    marker := current_marker;
    total_count := everything;
    return next;
  end loop;

  -- An empty slice still says the marker (the reader compares it).
  if not found then
    marker := current_marker;
    total_count := everything;
    return next;
  end if;
end;
$$;

comment on function public.cms_language_readiness(text, integer, uuid, integer) is
  'Readiness of a language (020-5): the documents the activation checks, a slice per call after a cursor (rank, id), counted on what is published (memo kept on commit) and, by address, what is already translated in drafts. The final check is cms_language_set_active.';

revoke all on function public.cms_language_readiness(text, integer, uuid, integer) from public, anon, authenticated;
grant execute on function public.cms_language_readiness(text, integer, uuid, integer) to authenticated;
