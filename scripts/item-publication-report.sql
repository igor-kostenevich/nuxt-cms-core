-- Dev only (020): what the publication of items changes for the data of a
-- database, before its migration (020-8). Reads only; run it as the owner:
--   docker exec -i <db container> psql -U postgres < scripts/item-publication-report.sql
--
-- 1. Entries no longer on the site: a translation is published, the original
--    is not (an entry is on the site by its original since 020).
-- 2. Live items with texts untranslated on the site, per active language: they
--    stay on the site; a publication may not add to them, and an activation of
--    a language needs none (020-2).
-- 3. Revisions from before 020 (no version): History shows them per language.

\echo '1. Entries no longer on the site (translation published, original not)'
select e.type, e.id, string_agg(pub.locale::text, ',' order by pub.locale) as published_in
  from public.cms_entries e
  join public.cms_page_published pub on pub.page_id = e.id
  where e.archived_at is null
    and not exists (
      select 1 from public.cms_page_published o
        where o.page_id = e.id and o.locale = (select l.code from public.cms_languages l where l.is_default)
    )
  group by e.type, e.id
  order by e.type, e.id;

\echo '2. Live items with untranslated texts on the site (active languages)'
with spec as (select s.spec from public.cms_schema s where s.id = 1),
items as (
  select 'page'::text as kind, p.id, p.key as label, null::text as entry_type from public.cms_pages p
  union all
  select 'texts', g.id, g.key, null from public.cms_text_groups g
  union all
  select 'entry', e.id, e.type || ':' || e.id, e.type from public.cms_entries e where public.cms_entry_public(e.id)
)
select i.kind, i.label, g.locale, count(*) as untranslated
  from items i
  cross join spec
  cross join lateral public.cms_item_gaps(i.kind, i.id, i.entry_type, spec.spec, 'published') as g
  group by i.kind, i.label, g.locale
  order by i.kind, i.label, g.locale;

\echo '3. Revisions from before 020 (per language, no version)'
select count(*) as legacy_revisions, count(distinct page_id) as documents
  from public.cms_page_revisions
  where version_id is null;
