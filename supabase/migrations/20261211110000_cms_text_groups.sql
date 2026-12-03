-- CMS Core migration: site texts become documents (010c-1, MASTER_PLAN C-120).
--
-- Site texts (C-85) were rows of cms_site_texts, live on the site the moment
-- they were saved: no draft, no review, no history. They now live in the
-- documents of 014 like pages and entries: a draft, Publish, revisions,
-- Restore, Activity and the cascade of a deleted language come with them.
--
-- A group is the first segment of a key (`nav`, `footer`, `forms`): one
-- document per group, kind `texts`, subtype cms_text_groups. Its content is
-- flat in every language, `{ "nav.contact": "…" }`, because both `a.b` and
-- `a.b.c` are valid keys and a tree could not hold them. Only overrides are
-- stored: the texts from code stay in cms.texts.ts.
--
-- The working state of a group in a language is its draft when there is one,
-- the whole document, else what is published: a key reset in the draft is
-- gone from the working state before it is published. A language falls back
-- to the original language, then to the text from code (useCmsText).
--
-- Groups are created by the schema sync (20261211120000) without a draft, a
-- revision or an event; the existing values move here as published documents
-- with one revision each.

-- Kind ------------------------------------------------------------------------------

alter table public.cms_documents
  drop constraint cms_documents_kind_check,
  add constraint cms_documents_kind_check check (kind in ('page', 'entry', 'texts'));

comment on table public.cms_documents is
  'Identity of a document with content (a static page, an entry, a group of site texts). Rows are created and deleted by triggers of the subtype tables.';

-- Groups ----------------------------------------------------------------------------

create table public.cms_text_groups (
  id uuid primary key default gen_random_uuid(),
  key text not null unique
    constraint cms_text_groups_key check (key ~ '^[A-Za-z0-9_-]{1,200}$'),
  created_at timestamptz not null default now()
);

comment on table public.cms_text_groups is
  'A group of site texts (the first segment of their keys, cms.texts.ts): a document of kind texts with flat content.';

create trigger cms_text_groups_document_insert
  after insert on public.cms_text_groups
  for each row execute function public.cms_document_insert('texts');

create trigger cms_text_groups_document_delete
  after delete on public.cms_text_groups
  for each row execute function public.cms_document_delete();

create trigger cms_text_groups_keep_id
  before update of id on public.cms_text_groups
  for each row execute function public.cms_document_keep_id();

alter table public.cms_text_groups
  add constraint cms_text_groups_document_fkey
    foreign key (id) references public.cms_documents (id) on delete cascade
    deferrable initially deferred;

-- The keys are public anyway (cms.texts.ts ships in the client bundle); the
-- public read of site texts joins them.
alter table public.cms_text_groups enable row level security;

create policy cms_text_groups_select
  on public.cms_text_groups
  for select
  to anon, authenticated
  using (true);

revoke all on table public.cms_text_groups from anon, authenticated;
grant select (id, key) on table public.cms_text_groups to anon, authenticated;

-- The existing values -----------------------------------------------------------------

insert into public.cms_text_groups (key)
  select distinct split_part(t.key, '.', 1) from public.cms_site_texts t;

insert into public.cms_page_published (page_id, locale, content, published_at)
  select g.id, t.locale, jsonb_object_agg(t.key, t.value), max(t.updated_at)
    from public.cms_site_texts t
    join public.cms_text_groups g on g.key = split_part(t.key, '.', 1)
    group by g.id, t.locale;

insert into public.cms_page_revisions (page_id, locale, content, created_at, created_by)
  select pub.page_id, pub.locale, pub.content, pub.published_at, null
    from public.cms_page_published pub
    where pub.page_id in (select g.id from public.cms_text_groups g);

-- Activity labels a group by its key -----------------------------------------------

create or replace function public.cms_document_event(document_id uuid)
returns table (entity_type text, entity_label text, details jsonb)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  entry_type text;
  group_key text;
  lang text := public.cms_default_locale(null);
begin
  select g.key into group_key from public.cms_text_groups g where g.id = document_id;

  if group_key is not null then
    return query select 'texts'::text, group_key, null::jsonb;
    return;
  end if;

  select e.type into entry_type from public.cms_entries e where e.id = document_id;

  if entry_type is null then
    return query
      select 'page'::text, (select p.key from public.cms_pages p where p.id = document_id), null::jsonb;
    return;
  end if;

  return query
    select
      'entry'::text,
      coalesce(
        (select public.cms_entry_title_of(d.content) from public.cms_page_draft d
           where d.page_id = document_id and (lang is null or d.locale = lang) order by d.updated_at desc limit 1),
        (select public.cms_entry_title_of(pub.content) from public.cms_page_published pub
           where pub.page_id = document_id and (lang is null or pub.locale = lang) order by pub.published_at desc limit 1)
      ),
      jsonb_build_object('type', entry_type);
end;
$$;

-- The shape of a group's content -----------------------------------------------------

-- A group is a flat dictionary of its own keys, in every language: a string
-- of 1–2000 characters per key. Its keys come from the trusted schema
-- (cms_texts_set checks them against it), so the name of a key carries no
-- meaning here: `forms.company.id` is a label like any other. The checks of
-- page and entry translations (cms_page_check_draft_shape: no `id`, `href`,
-- `mediaId` leaf) protect values of primitives, which a group does not have.
create function public.cms_text_group_check_shape(group_id uuid, target_locale text, next_content jsonb)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  group_key text;
  entry record;
begin
  perform target_locale::public.cms_locale;

  if exists (select 1 from public.cms_languages)
    and not exists (select 1 from public.cms_languages l where l.code = target_locale) then
    raise exception 'Locale "%" is not a language of this site', target_locale
      using errcode = '22023';
  end if;

  select g.key into group_key from public.cms_text_groups g where g.id = group_id;

  if jsonb_typeof(next_content) <> 'object' then
    raise exception 'Site texts are an object' using errcode = '22023';
  end if;

  if (select count(*) from jsonb_object_keys(next_content)) > 2000 then
    raise exception 'A group holds too many texts' using errcode = '22023';
  end if;

  for entry in select e.key, e.value from jsonb_each(next_content) as e loop
    if char_length(entry.key) > 200
      or entry.key !~ '^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$'
      or split_part(entry.key, '.', 1) <> group_key
      or string_to_array(entry.key, '.') && array['__proto__', 'prototype', 'constructor']
      or jsonb_typeof(entry.value) <> 'string'
      or char_length(entry.value #>> '{}') not between 1 and 2000
    then
      raise exception 'Key "%" is not a site text of group "%"', left(entry.key, 80), group_key
        using errcode = '22023';
    end if;
  end loop;
end;
$$;

revoke all on function public.cms_text_group_check_shape(uuid, text, jsonb) from public, anon, authenticated, service_role;

-- Same as in 20261127100000, with the shape of a group of site texts instead
-- of the shape of a page translation for documents of kind texts.
create or replace function public.cms_page_write_draft(target_page_id uuid, target_locale text, next_content jsonb)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  published_content jsonb;
  saved_at timestamptz;
begin
  if exists (select 1 from public.cms_text_groups g where g.id = target_page_id) then
    perform public.cms_text_group_check_shape(target_page_id, target_locale, next_content);
  else
    perform public.cms_page_check_draft_shape(target_locale, next_content);
  end if;

  perform 1
    from public.cms_media m
    where m.deleted_at is null
      and m.id::text in (
        select ref #>> '{}'
          from jsonb_path_query(next_content, 'lax $.**.mediaId') as ref
          where jsonb_typeof(ref) = 'string'
      )
    order by m.id
    for key share;

  select content
    into published_content
    from public.cms_page_published
    where page_id = target_page_id
      and locale = target_locale;

  if published_content is not null and published_content = next_content then
    delete from public.cms_page_draft
      where page_id = target_page_id
        and locale = target_locale;

    return null;
  end if;

  insert into public.cms_page_draft (page_id, locale, content, updated_by)
    values (target_page_id, target_locale, next_content, auth.uid())
    on conflict (page_id, locale) do update
      set content = excluded.content,
          updated_at = now(),
          updated_by = excluded.updated_by
    returning updated_at into saved_at;

  return saved_at;
end;
$$;

-- Reads -----------------------------------------------------------------------------

-- The public site: what is published, in the language with the original
-- language behind it. The same signature and result as before (C-85): one
-- object of key → text. Invoker: the RLS of published content serves active
-- languages only.
create or replace function public.cms_site_texts_for(page_locale text, bootstrap_locale text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with langs as (
    select public.cms_default_locale(bootstrap_locale) as original, page_locale as wanted
  ),
  docs as (
    select pub.locale::text as locale, pub.content
      from public.cms_page_published pub
      join public.cms_text_groups g on g.id = pub.page_id
      cross join langs
      where pub.locale::text in (coalesce(langs.original, ''), coalesce(langs.wanted, ''))
  )
  select coalesce(
      (select jsonb_object_agg(e.key, e.value)
         from docs d, langs, jsonb_each(d.content) e
        where d.locale = langs.original and jsonb_typeof(e.value) = 'string'),
      '{}'::jsonb
    ) || coalesce(
      (select jsonb_object_agg(e.key, e.value)
         from docs d, langs, jsonb_each(d.content) e
        where d.locale = langs.wanted and d.locale is distinct from langs.original and jsonb_typeof(e.value) = 'string'),
      '{}'::jsonb
    );
$$;

-- Edit Mode and the Texts screen: the working state, the draft of a group
-- when there is one (the whole document, so a reset key is gone), else what
-- is published; hidden languages too. Editors only.
create function public.cms_site_texts_working(page_locale text, bootstrap_locale text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  original text := public.cms_default_locale(bootstrap_locale);
  result jsonb;
begin
  if not public.cms_can('pages.edit') then
    raise exception 'Not allowed: pages.edit'
      using errcode = '42501';
  end if;

  with docs as (
    select l.locale, coalesce(d.content, pub.content) as content
      from public.cms_text_groups g
      cross join (select original as locale union select page_locale) l
      left join public.cms_page_draft d on d.page_id = g.id and d.locale = l.locale
      left join public.cms_page_published pub on pub.page_id = g.id and pub.locale = l.locale
      where l.locale is not null
  )
  select coalesce(
      (select jsonb_object_agg(e.key, e.value)
         from docs, jsonb_each(coalesce(docs.content, '{}'::jsonb)) e
        where docs.locale = original and jsonb_typeof(e.value) = 'string'),
      '{}'::jsonb
    ) || coalesce(
      (select jsonb_object_agg(e.key, e.value)
         from docs, jsonb_each(coalesce(docs.content, '{}'::jsonb)) e
        where docs.locale = page_locale and docs.locale is distinct from original and jsonb_typeof(e.value) = 'string'),
      '{}'::jsonb
    )
    into result;

  return result;
end;
$$;

revoke all on function public.cms_site_texts_working(text, text) from public, anon, authenticated;
grant execute on function public.cms_site_texts_working(text, text) to authenticated;

-- Deleting a language: site texts go with the documents (no table of their own).
create or replace function public.cms_language_delete(code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_is_default boolean;
  target_name text;
begin
  perform public.cms_require_permission('languages.manage');

  lock table public.cms_languages in share row exclusive mode;

  select l.is_default, l.name
    into target_is_default, target_name
    from public.cms_languages l
    where l.code = cms_language_delete.code;

  if target_is_default is null then
    raise exception 'Language "%" does not exist', code
      using errcode = 'P0002';
  end if;

  if target_is_default then
    raise exception 'The default language cannot be deleted'
      using errcode = '23514';
  end if;

  -- The language row first, as every text write takes it (the lock order
  -- schema, languages, document, lock row, draft): it waits for the writes
  -- that hold the language FOR SHARE and keeps new ones out, so no draft or
  -- published copy of a language that is gone is written behind it, and it
  -- never waits for a lock row while a writer waits for the language.
  perform 1 from public.cms_languages l where l.code = cms_language_delete.code for update;

  perform 1 from public.cms_page_locks where page_id is not null for update;

  if exists (
    select 1
      from public.cms_page_locks
      where heartbeat_at > now() - public.cms_page_lock_ttl()
  ) then
    raise exception 'A page is being edited'
      using errcode = 'CMSCF';
  end if;

  delete from public.cms_page_locks where page_id is not null;
  delete from public.cms_page_draft d where d.locale = code;
  delete from public.cms_page_published pub where pub.locale = code;
  delete from public.cms_page_revisions r where r.locale = code;
  delete from public.cms_entry_slugs s where s.locale = code;
  delete from public.cms_site_settings_translations t where t.locale = code;
  delete from public.cms_languages l where l.code = cms_language_delete.code;

  perform public.cms_activity_log('delete', 'language', code, target_name);
end;
$$;

-- The old table -----------------------------------------------------------------------

drop table public.cms_site_texts;
drop function public.cms_site_texts_touch();
