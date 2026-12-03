-- Dev only (010c-3): a large site for measuring the Texts screen. Never in the
-- working database (docs: test data goes to an isolated stack such as t10c).
--   docker exec -i <db container> psql -U postgres < scripts/texts-perf-fixture.sql
-- 2000 entries of `post` (a type with a route) with ~20 texts each, nested
-- collections and rich text; half of them translated to `uk`; 200 vacancies.
-- Rows are marked by ids starting with `ee000000`, so they can be removed:
--   delete from public.cms_documents where id::text like 'ee000000%';

begin;

-- The entry trigger creates its document.
insert into public.cms_entries (id, type, sort_order, first_published_at)
select ('ee000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
       case when n <= 2000 then 'post' else 'vacancy' end, n, now() - make_interval(mins => n)
  from generate_series(1, 2200) as n
  on conflict do nothing;

insert into public.cms_page_published (page_id, locale, content, published_at)
select ('ee000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'en',
       jsonb_build_object(
         'slug', 'perf-post-' || n,
         'title', 'Performance post number ' || n,
         'excerpt', 'An excerpt about coffee, design and studio life, part ' || n,
         'body', jsonb_build_object('type', 'doc', 'content', jsonb_build_array(
           jsonb_build_object('type', 'paragraph', 'content', jsonb_build_array(
             jsonb_build_object('type', 'text', 'text', 'A long paragraph of the body text number ' || n || ' with '),
             jsonb_build_object('type', 'text', 'text', 'bold words', 'marks', jsonb_build_array(jsonb_build_object('type', 'bold')))
           )),
           jsonb_build_object('type', 'paragraph', 'content', jsonb_build_array(
             jsonb_build_object('type', 'text', 'text', 'Second paragraph about interfaces and people.')
           ))
         )),
         'sections', (
           select jsonb_agg(jsonb_build_object(
             'id', 'sec' || s,
             'title', 'Section ' || s || ' of post ' || n,
             'text', 'Section text ' || s,
             'facts', (select jsonb_agg(jsonb_build_object('id', 'f' || f, 'text', 'Fact ' || f || ' of section ' || s)) from generate_series(1, 3) f)
           ))
           from generate_series(1, 4) s
         ),
         'cta', jsonb_build_object('label', 'Read more', 'href', '/blog/perf-post-' || n)
       ),
       now() - make_interval(mins => n)
  from generate_series(1, 2000) as n
  on conflict do nothing;

-- Half of the posts translated (a few texts each).
insert into public.cms_page_published (page_id, locale, content, published_at)
select ('ee000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'uk',
       jsonb_build_object('slug', 'perf-uk-' || n, 'title', 'Пост продуктивності ' || n,
         'excerpt', 'Уривок про каву ' || n, 'sections.sec1.title', 'Розділ 1 поста ' || n),
       now()
  from generate_series(1, 2000, 2) as n
  on conflict do nothing;

insert into public.cms_page_published (page_id, locale, content, published_at)
select ('ee000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'en',
       jsonb_build_object('title', 'Vacancy ' || n, 'summary', 'Join the team ' || n, 'location', 'Lviv'),
       now()
  from generate_series(2001, 2200) as n
  on conflict do nothing;

commit;
