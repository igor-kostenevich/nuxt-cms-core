-- The per-language publication paths are gone (020-8): `npm run test:db`.
--
-- 020-1 closed them to clients; 020-8 drops them with the helpers only they
-- called. Publication, restore, discard and Put back are cms_item_* only
-- (cms_item_publication.test.sql). History stays: legacy revisions are read
-- and restored through cms_item_versions / cms_item_restore
-- (cms_item_versions.test.sql).

begin;

create extension if not exists pgtap with schema extensions;

select plan(15);

select hasnt_function('public', 'cms_page_publish', 'cms_page_publish is gone');
select hasnt_function('public', 'cms_page_restore', 'cms_page_restore is gone');
select hasnt_function('public', 'cms_entry_publish', 'cms_entry_publish is gone');
select hasnt_function('public', 'cms_entry_restore', 'cms_entry_restore is gone');
select hasnt_function('public', 'cms_entry_unarchive', 'cms_entry_unarchive is gone');
select hasnt_function('public', 'cms_texts_publish', 'cms_texts_publish is gone');
select hasnt_function('public', 'cms_texts_discard', 'cms_texts_discard is gone');
select hasnt_function('public', 'cms_text_group_restore', 'cms_text_group_restore is gone');
select hasnt_function('public', 'cms_texts_drafts', 'cms_texts_drafts is gone');
select hasnt_function('public', 'cms_document_restore', 'its helper cms_document_restore is gone');
select hasnt_function('public', 'cms_page_promote_draft', 'its helper cms_page_promote_draft is gone');
select hasnt_function('public', 'cms_texts_items', 'its helper cms_texts_items is gone');
select hasnt_function('public', 'cms_texts_refusal', 'its helper cms_texts_refusal is gone');

-- Nothing in the database still names one of them (a body would fail only when called).
select is(
  (select count(*)::int
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname not in ('pg_catalog', 'information_schema')
       and p.prosrc ~ '\m(cms_page_publish|cms_page_restore|cms_entry_publish|cms_entry_restore|cms_entry_unarchive|cms_texts_publish|cms_texts_discard|cms_text_group_restore|cms_texts_drafts|cms_document_restore|cms_page_promote_draft|cms_texts_items|cms_texts_refusal)\M'),
  0,
  'no function body calls a removed one'
);

-- The item paths that replace them are there for signed-in CMS users.
select ok(
  has_function_privilege('authenticated', 'public.cms_item_publish(jsonb, text, text)', 'execute')
    and has_function_privilege('authenticated', 'public.cms_item_restore(jsonb, uuid, text, boolean, text, uuid)', 'execute')
    and has_function_privilege('authenticated', 'public.cms_item_discard(jsonb, text, text, uuid, text)', 'execute')
    and has_function_privilege('authenticated', 'public.cms_item_unarchive(jsonb, text, text)', 'execute')
    and has_function_privilege('authenticated', 'public.cms_item_drafts(integer, integer)', 'execute'),
  'the item RPCs that replace them are open to signed-in users'
);

select * from finish();

rollback;
