-- CMS Core migration: text colour in rich text (MASTER_PLAN C-49, additive).
--
-- A new mark of the stored format: `{ "type": "textStyle", "attrs": { "color":
-- "#RRGGBB" } }` — one colour, no other CSS. Both functions are replaced with
-- that mark added; nothing stored changes. `create or replace` keeps their
-- grants (nobody calls them directly).

-- A document of the stored rich text format (C-49): paragraphs of text and
-- hard breaks, marks bold / italic / link / textStyle, a link with a safe href
-- and at most target `_blank`, a colour as `#RRGGBB`. `max_length` limits the
-- length of its text.
create or replace function public.cms_rich_text_valid(doc jsonb, max_length integer default null)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  block jsonb;
  inline jsonb;
  mark jsonb;
  total integer := 0;
begin
  if jsonb_typeof(doc) is distinct from 'object' or doc ->> 'type' is distinct from 'doc'
    or exists (select 1 from jsonb_object_keys(doc) k where k not in ('type', 'content'))
    or (doc ? 'content' and jsonb_typeof(doc -> 'content') <> 'array') then
    return false;
  end if;

  for block in select b from jsonb_array_elements(coalesce(doc -> 'content', '[]'::jsonb)) as b loop
    if jsonb_typeof(block) <> 'object' or block ->> 'type' is distinct from 'paragraph'
      or exists (select 1 from jsonb_object_keys(block) k where k not in ('type', 'content'))
      or (block ? 'content' and jsonb_typeof(block -> 'content') <> 'array') then
      return false;
    end if;

    for inline in select i from jsonb_array_elements(coalesce(block -> 'content', '[]'::jsonb)) as i loop
      if jsonb_typeof(inline) <> 'object' then
        return false;
      end if;

      if inline ->> 'type' = 'hardBreak' then
        if exists (select 1 from jsonb_object_keys(inline) k where k <> 'type') then
          return false;
        end if;

        continue;
      end if;

      if inline ->> 'type' is distinct from 'text'
        or exists (select 1 from jsonb_object_keys(inline) k where k not in ('type', 'text', 'marks'))
        or jsonb_typeof(inline -> 'text') is distinct from 'string'
        or inline ->> 'text' = ''
        or (inline ? 'marks' and jsonb_typeof(inline -> 'marks') <> 'array') then
        return false;
      end if;

      total := total + char_length(inline ->> 'text');

      for mark in select m from jsonb_array_elements(coalesce(inline -> 'marks', '[]'::jsonb)) as m loop
        if jsonb_typeof(mark) <> 'object' then
          return false;
        end if;

        if mark ->> 'type' in ('bold', 'italic') then
          if exists (select 1 from jsonb_object_keys(mark) k where k <> 'type') then
            return false;
          end if;
        elsif mark ->> 'type' = 'textStyle' then
          -- The text colour: `#RRGGBB` and no other property.
          if exists (select 1 from jsonb_object_keys(mark) k where k not in ('type', 'attrs'))
            or jsonb_typeof(mark -> 'attrs') is distinct from 'object'
            or exists (select 1 from jsonb_object_keys(mark -> 'attrs') k where k <> 'color')
            or jsonb_typeof(mark -> 'attrs' -> 'color') is distinct from 'string'
            or (mark -> 'attrs' ->> 'color') !~ '^#[0-9a-fA-F]{6}$' then
            return false;
          end if;
        elsif mark ->> 'type' = 'link' then
          if exists (select 1 from jsonb_object_keys(mark) k where k not in ('type', 'attrs'))
            or jsonb_typeof(mark -> 'attrs') is distinct from 'object'
            or exists (select 1 from jsonb_object_keys(mark -> 'attrs') k where k not in ('href', 'target'))
            or jsonb_typeof(mark -> 'attrs' -> 'href') is distinct from 'string'
            or public.cms_safe_href(mark -> 'attrs' ->> 'href') is null
            or ((mark -> 'attrs') ? 'target' and (mark -> 'attrs' ->> 'target') is distinct from '_blank') then
            return false;
          end if;
        else
          return false;
        end if;
      end loop;
    end loop;
  end loop;

  return max_length is null or total <= max_length;
end;
$$;

-- A rich text document as structure (translation file, C-125): the colour of a
-- run is part of it; the case of its digits is not.
create or replace function public.cms_rich_text_canonical(doc jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  with blocks as (
    select b.n, b.block
      from jsonb_array_elements(case when jsonb_typeof(doc -> 'content') = 'array' then doc -> 'content' else '[]'::jsonb end)
        with ordinality as b (block, n)
  ),
  inline as (
    select bl.n, i.i,
           case i.node ->> 'type' when 'hardBreak' then 'br' else 't' end as k,
           replace(i.node ->> 'text', E'\r\n', E'\n') as t,
           coalesce((
             select jsonb_agg(
                 jsonb_build_object('type', mk ->> 'type')
                   || case when mk ->> 'type' = 'link'
                        then jsonb_build_object('href', mk -> 'attrs' ->> 'href', 'target', mk -> 'attrs' ->> 'target')
                        else '{}'::jsonb end
                   || case when mk ->> 'type' = 'textStyle'
                        then jsonb_build_object('color', lower(mk -> 'attrs' ->> 'color'))
                        else '{}'::jsonb end
                 order by mk ->> 'type', mk -> 'attrs' ->> 'href')
               from jsonb_array_elements(case when jsonb_typeof(i.node -> 'marks') = 'array' then i.node -> 'marks' else '[]'::jsonb end) as mk
           ), '[]'::jsonb) as m
      from blocks bl
      cross join lateral jsonb_array_elements(case when jsonb_typeof(bl.block -> 'content') = 'array' then bl.block -> 'content' else '[]'::jsonb end)
        with ordinality as i (node, i)
      where i.node ->> 'type' = 'hardBreak' or (i.node ->> 'type' = 'text' and coalesce(i.node ->> 'text', '') <> '')
  ),
  runs as (
    select x.*,
           row_number() over (partition by x.n order by x.i) - row_number() over (partition by x.n, x.k, x.m order by x.i) as grp
      from inline x
  ),
  grouped as (
    select r.n, min(r.i) as first, r.k, r.m, string_agg(r.t, '' order by r.i) as t
      from runs r
      group by r.n, r.k, r.m, case when r.k = 'br' then r.i else r.grp end
  )
  select coalesce(jsonb_agg(p.runs order by p.n), '[]'::jsonb)
    from (
      select bl.n, coalesce((
        select jsonb_agg(case when g.k = 'br' then '"br"'::jsonb else jsonb_build_object('t', g.t, 'm', g.m) end order by g.first)
          from grouped g where g.n = bl.n
      ), '[]'::jsonb) as runs
        from blocks bl
    ) as p;
$$;
