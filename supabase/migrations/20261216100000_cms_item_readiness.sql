-- CMS Core migration: readiness of an item for publication (020-2).
--
-- An item (a page, an entry, a group of site texts) goes on the site whole, in
-- every language at once (020-1). Whether it may go depends on its
-- translations, judged by the one definition of the texts of a document
-- (cms_texts_values, 010c-3) on one of two bases:
--   - `working`: the draft of a language as a whole when there is one, else
--     what is published — the state a Publish would put on the site;
--   - `published`: only what is published, with the texts from code (the
--     field registry of a page, the defaults of site texts) — the site now.
--
-- missing(L) of a language L: the addresses whose original holds a text and
-- whose translation in L holds none. The gate (MASTER_PLAN, epic 020 §8):
--   - a live item may be published when the change adds no address to
--     missing(L) of any active language (sets of addresses, not counts):
--     working \ published = ∅;
--   - the first publication of an entry, putting an entry back on the site and
--     the activation of a language need missing(L) = ∅.
-- Hidden languages never block. The original is not a translation.
--
-- The memo of the counters (cms_texts_counts) gets the basis in its key, so a
-- language activation (published) and the Texts screen (working) never evict
-- each other's rows.

-- The memo: one row per document, language and basis -----------------------------

alter table public.cms_texts_counts
  add column basis text not null default 'working'
    constraint cms_texts_counts_basis check (basis in ('working', 'published'));

alter table public.cms_texts_counts drop constraint cms_texts_counts_pkey;
alter table public.cms_texts_counts add constraint cms_texts_counts_pkey primary key (document, locale, basis);

-- The content of a language on a basis --------------------------------------------

create function public.cms_texts_state(document uuid, target_locale text, basis text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case basis
    when 'published' then (
      select pub.content from public.cms_page_published pub where pub.page_id = document and pub.locale = target_locale
    )
    else public.cms_texts_working(document, target_locale)
  end;
$$;

revoke all on function public.cms_texts_state(uuid, text, text) from public, anon, authenticated, service_role;

-- The texts of a document on a basis (the working basis is the 010c-3 behaviour) ---

drop function public.cms_texts_values(text, uuid, text, jsonb, text);

create function public.cms_texts_values(
  doc_kind text,
  doc_id uuid,
  doc_type text,
  spec jsonb,
  target_locale text,
  basis text default 'working'
)
returns table (
  address text,
  leaf text,
  max_length integer,
  required boolean,
  code_text text,
  sort_position integer,
  original jsonb,
  translation jsonb,
  original_text text,
  translation_text text,
  counted boolean,
  translated boolean,
  items integer[]
)
language sql
stable
security definer
set search_path = ''
as $$
  with docs as (
    select l.lang,
           coalesce(public.cms_texts_state(doc_id, l.lang, basis), '{}'::jsonb) as base,
           case when target_locale is distinct from l.lang then public.cms_texts_state(doc_id, target_locale, basis) end as other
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

revoke all on function public.cms_texts_values(text, uuid, text, jsonb, text, text) from public, anon, authenticated, service_role;

drop function public.cms_texts_count(text, uuid, text, jsonb, text);

create function public.cms_texts_count(
  doc_kind text,
  doc_id uuid,
  doc_type text,
  spec jsonb,
  target_locale text,
  basis text default 'working'
)
returns table (total integer, translated integer)
language sql
stable
security definer
set search_path = ''
as $$
  with docs as (
    select l.lang,
           coalesce(public.cms_texts_state(doc_id, l.lang, basis), '{}'::jsonb) as base,
           case when target_locale is distinct from l.lang then public.cms_texts_state(doc_id, target_locale, basis) end as other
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

revoke all on function public.cms_texts_count(text, uuid, text, jsonb, text, text) from public, anon, authenticated, service_role;

-- The key of the memo: on the published basis, drafts do not matter.
drop function public.cms_texts_count_key(text, uuid, text, text);

create function public.cms_texts_count_key(
  doc_kind text,
  doc_id uuid,
  spec_hash text,
  target_locale text,
  basis text default 'working'
)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select md5(concat_ws('|',
    l.lang,
    coalesce(spec_hash, '-'),
    case when basis = 'published' then 'published' else
      (select md5(d.content::text) from public.cms_page_draft d where d.page_id = doc_id and d.locale = l.lang)
    end,
    (select md5(p.content::text) from public.cms_page_published p where p.page_id = doc_id and p.locale = l.lang),
    case when target_locale is distinct from l.lang then concat_ws('|',
      case when basis = 'published' then null else
        (select md5(d.content::text) from public.cms_page_draft d where d.page_id = doc_id and d.locale = target_locale)
      end,
      (select md5(p.content::text) from public.cms_page_published p where p.page_id = doc_id and p.locale = target_locale)
    ) end,
    case when doc_kind = 'page' then (
      select md5(coalesce(string_agg(concat_ws(':', f.address, f.kind, f.default_text, f.position), ',' order by f.address), ''))
        from public.cms_page_fields f where f.page_id = doc_id
    ) end
  ))
    from (select public.cms_default_locale(null) as lang) as l;
$$;

revoke all on function public.cms_texts_count_key(text, uuid, text, text, text) from public, anon, authenticated, service_role;

drop function public.cms_texts_counted(text, uuid, text, jsonb, text, text);

create function public.cms_texts_counted(
  doc_kind text,
  doc_id uuid,
  doc_type text,
  spec jsonb,
  spec_hash text,
  target_locale text,
  basis text default 'working'
)
returns table (total integer, translated integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  memo_basis text := case when basis = 'published' then 'published' else 'working' end;
  current_key text := public.cms_texts_count_key(doc_kind, doc_id, case when spec is null then null else spec_hash end, target_locale, memo_basis);
  memo record;
  computed record;
begin
  select m.total, m.translated into memo
    from public.cms_texts_counts m
    where m.document = doc_id and m.locale = target_locale and m.basis = memo_basis and m.memo_key = current_key;

  if found then
    total := memo.total;
    translated := memo.translated;
    return next;
    return;
  end if;

  -- The key and the counts in one statement: one snapshot (010c-3).
  select k.memo_key, c.total, c.translated into computed
    from public.cms_texts_count_key(doc_kind, doc_id, case when spec is null then null else spec_hash end, target_locale, memo_basis) as k (memo_key)
    cross join public.cms_texts_count(doc_kind, doc_id, doc_type, spec, target_locale, memo_basis) as c;

  -- Only for a language of the site (010c-3).
  if exists (select 1 from public.cms_languages l where l.code = target_locale) then
    insert into public.cms_texts_counts as m (document, locale, basis, memo_key, total, translated)
      values (doc_id, target_locale, memo_basis, computed.memo_key, computed.total, computed.translated)
      on conflict on constraint cms_texts_counts_pkey do update
        set memo_key = excluded.memo_key, total = excluded.total, translated = excluded.translated
        where m.memo_key is distinct from excluded.memo_key;
  end if;

  total := computed.total;
  translated := computed.translated;
  return next;
end;
$$;

revoke all on function public.cms_texts_counted(text, uuid, text, jsonb, text, text, text) from public, anon, authenticated, service_role;

-- The gate ---------------------------------------------------------------------------

-- missing(L) of every active translation (not the original, not hidden
-- languages) on a basis: (language, address), in a stable order.
create function public.cms_item_gaps(doc_kind text, doc_id uuid, doc_type text, spec jsonb, basis text)
returns table (locale text, address text)
language sql
stable
security definer
set search_path = ''
as $$
  select l.code::text, v.address
    from public.cms_languages l
    cross join lateral public.cms_texts_values(doc_kind, doc_id, doc_type, spec, l.code, basis) as v
    where l.active
      and not l.is_default
      and v.counted
      and not v.translated
    order by l.sort_order, l.code, v.address;
$$;

revoke all on function public.cms_item_gaps(text, uuid, text, jsonb, text) from public, anon, authenticated, service_role;

-- What a publication of a live item would add to missing(L): working \ published,
-- per active translation. Both sides are read in the caller's transaction, with
-- the same schema, languages and field registry: only the content differs.
create function public.cms_item_new_gaps(doc_kind text, doc_id uuid, doc_type text, spec jsonb)
returns table (locale text, address text)
language sql
stable
security definer
set search_path = ''
as $$
  select w.locale, w.address
    from public.cms_item_gaps(doc_kind, doc_id, doc_type, spec, 'working') as w
  except
  select p.locale, p.address
    from public.cms_item_gaps(doc_kind, doc_id, doc_type, spec, 'published') as p
  order by 1, 2;
$$;

revoke all on function public.cms_item_new_gaps(text, uuid, text, jsonb) from public, anon, authenticated, service_role;

-- Gaps as the client sees them: per language how many, and the first addresses.
create function public.cms_item_gaps_json(gaps jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('locale', g.locale, 'count', g.n, 'addresses', g.addresses) order by g.first), '[]'::jsonb)
    from (
      select r.locale,
             count(*)::integer as n,
             min(r.ord) as first,
             -- Up to 200 addresses per language: enough to show, small to send.
             coalesce(jsonb_agg(r.address order by r.ord) filter (where r.n <= 200), '[]'::jsonb) as addresses
        from (
          select x.value ->> 'locale' as locale,
                 x.value -> 'address' as address,
                 x.ord,
                 row_number() over (partition by x.value ->> 'locale' order by x.ord) as n
            from jsonb_array_elements(coalesce(gaps, '[]'::jsonb)) with ordinality as x (value, ord)
        ) as r
        group by r.locale
    ) as g;
$$;

revoke all on function public.cms_item_gaps_json(jsonb) from public, anon, authenticated, service_role;
