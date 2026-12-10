-- Items with unpublished changes (020-3).
--
-- The Texts screen saves an item on the site whole, in every language
-- (020-1), so its list of changes is a list of items, not of the drafts of one
-- language: one row per document with a draft in any language, the languages
-- of those drafts, and whether the item is on the site. Nothing else is
-- checked here: why an item cannot go now is the answer of cms_item_preview,
-- which the confirmation reads. Cheap on purpose: no content is read.
--
-- cms_texts_drafts (per language, with the per-language refusals of 010c)
-- stays until 020-8.

create function public.cms_item_drafts(page_limit integer default 500, page_offset integer default 0)
returns table (
  target jsonb, kind text, label text, entry_type text, locales text[], draft_updated_at text,
  live boolean, total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  original text := public.cms_default_locale(null);
  doc record;
  event record;
  everything bigint;
begin
  perform public.cms_require_permission('pages.edit');

  -- Every item with a draft: the reader knows when it has read them all, whatever the API cuts.
  select count(distinct d.page_id) into everything from public.cms_page_draft d;

  for doc in
    select d.page_id, dc.kind, p.key as page_key, g.key as group_key, e.type as type_key,
           e.archived_at, d.locales, d.updated_at
      from (
        select x.page_id, array_agg(x.locale order by x.locale) as locales, max(x.updated_at) as updated_at
          from public.cms_page_draft x
          group by x.page_id
      ) d
      join public.cms_documents dc on dc.id = d.page_id
      left join public.cms_pages p on p.id = d.page_id
      left join public.cms_text_groups g on g.id = d.page_id
      left join public.cms_entries e on e.id = d.page_id
      order by case dc.kind when 'page' then 0 when 'texts' then 1 else 2 end,
               coalesce(p.key, g.key, d.page_id::text)
      limit least(greatest(coalesce(page_limit, 500), 1), 1000)
      offset greatest(coalesce(page_offset, 0), 0)
  loop
    total_count := everything;
    kind := doc.kind;
    entry_type := doc.type_key;
    locales := doc.locales;
    draft_updated_at := doc.updated_at::text;
    target := case doc.kind
      when 'page' then jsonb_build_object('page', doc.page_key)
      when 'texts' then jsonb_build_object('texts', doc.group_key)
      else jsonb_build_object('entry', doc.page_id, 'type', doc.type_key)
    end;
    select * into event from public.cms_document_event(doc.page_id);
    label := event.entity_label;

    -- On the site, as cms_item_preview says it: pages and site texts always;
    -- an entry published in its original and not taken off.
    live := doc.kind <> 'entry' or (doc.archived_at is null and exists (
      select 1 from public.cms_page_published pub
        where pub.page_id = doc.page_id and (original is null or pub.locale = original)
    ));

    return next;
  end loop;
end;
$$;

comment on function public.cms_item_drafts(integer, integer) is
  'Items with a draft in any language (020-3): one row per document, the languages of its drafts and whether it is on the site. Reasons a publication is refused come from cms_item_preview.';

revoke all on function public.cms_item_drafts(integer, integer) from public, anon, authenticated;
grant execute on function public.cms_item_drafts(integer, integer) to authenticated;
