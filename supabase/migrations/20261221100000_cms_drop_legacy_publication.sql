-- The per-language publication paths are gone (020-8).
--
-- Since 020-1 an item is published, restored and discarded whole through
-- cms_item_* (Edit Mode, Texts, CSV, History). The per-language functions of
-- 010 / 014 were closed to clients then and kept for this step; 020-3…020-7
-- moved every screen off them. They are dropped here with the helpers only
-- they called. Nothing else changes: no table, no data — legacy revisions
-- (version_id is null), Activity events and their links stay as they are, read
-- and restored through cms_item_versions / cms_item_restore (020-7).

-- Guard: nothing outside this set may still name a function of it — another
-- function's body (dynamic SQL included: the body is read as text), a view or
-- rule, a trigger, a policy, a default or a check. A database where something
-- does (a project's own SQL) stops here, before anything is dropped.
do $$
declare
  dropped text[] := array[
    'cms_page_publish', 'cms_page_restore', 'cms_entry_publish', 'cms_entry_restore', 'cms_entry_unarchive',
    'cms_texts_publish', 'cms_texts_discard', 'cms_text_group_restore', 'cms_texts_drafts',
    'cms_document_restore', 'cms_page_promote_draft', 'cms_texts_items', 'cms_texts_refusal'
  ];
  pattern text := '\m(' || array_to_string(dropped, '|') || ')\M';
  found text;
begin
  select string_agg(format('function %s.%s', n.nspname, p.proname), ', ') into found
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname not in ('pg_catalog', 'information_schema')
      and not (n.nspname = 'public' and p.proname = any (dropped))
      and p.prosrc ~ pattern;

  if found is null then
    select string_agg(format('view %s.%s', v.schemaname, v.viewname), ', ') into found
      from pg_views v
      where v.schemaname not in ('pg_catalog', 'information_schema')
        and v.definition ~ pattern;
  end if;

  if found is null then
    select string_agg(format('trigger %s', t.tgname), ', ') into found
      from pg_trigger t join pg_proc p on p.oid = t.tgfoid
      where not t.tgisinternal and p.proname = any (dropped);
  end if;

  if found is null then
    select string_agg(format('policy %s on %s.%s', pol.policyname, pol.schemaname, pol.tablename), ', ') into found
      from pg_policies pol
      where coalesce(pol.qual, '') || ' ' || coalesce(pol.with_check, '') ~ pattern;
  end if;

  if found is null then
    select string_agg(format('default of %s', d.adrelid::regclass), ', ') into found
      from pg_attrdef d
      where pg_get_expr(d.adbin, d.adrelid) ~ pattern;
  end if;

  if found is null then
    select string_agg(format('constraint %s', c.conname), ', ') into found
      from pg_constraint c
      where c.contype = 'c' and pg_get_constraintdef(c.oid) ~ pattern;
  end if;

  if found is not null then
    raise exception 'The per-language publication functions are still in use: %', found
      using errcode = '2BP01',
            hint = 'Move that code to cms_item_publish / cms_item_restore / cms_item_discard / cms_item_drafts first.';
  end if;
end;
$$;

-- The per-language paths (closed to clients since 020-1).
drop function public.cms_page_publish(text, text, uuid);
drop function public.cms_page_restore(text, text, uuid, uuid, boolean);
drop function public.cms_entry_publish(text, uuid, text, uuid, boolean);
drop function public.cms_entry_restore(text, uuid, text, uuid, uuid, boolean);
drop function public.cms_entry_unarchive(text, uuid);
drop function public.cms_texts_publish(text, jsonb, text);
drop function public.cms_texts_discard(text, jsonb, text);
drop function public.cms_text_group_restore(text, text, uuid, boolean, text);
-- The drafts of one language for Texts (replaced by cms_item_drafts, 020-3).
drop function public.cms_texts_drafts(text, text, integer, integer);

-- Helpers only those called.
drop function public.cms_document_restore(uuid, text, uuid, boolean);
drop function public.cms_page_promote_draft(uuid, text);
drop function public.cms_texts_items(jsonb);
drop function public.cms_texts_refusal(text, text, uuid, text, jsonb, text, text);
