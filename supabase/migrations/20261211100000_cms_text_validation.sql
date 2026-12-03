-- CMS Core migration: what a text write may touch (010c-1, MASTER_PLAN C-122).
--
-- 1. The structural rule. A text leaf was refused only by name (id, href,
--    newTab, mediaId, focal, decorative, hidden). The field registry is
--    written by the client, so a forged entry such as `blog.mode` (the mode
--    of an entry selection, C-107), `hero.cta.target` or `hero.image.src`
--    passed: the stored original holds a string there, or nothing. A text now
--    never lies below a stored value of a primitive except where that
--    primitive keeps its text: the label of a link or button, the alt of an
--    image. A selection of entries, the switch of an optional block and a
--    rich text document hold no texts. A value is recognised by its exact set
--    of keys, so a collection item or a section that only happens to have an
--    `href` stays an ordinary object (items copied from code may carry one).
--    The rule is part of cms_page_text_fits, so the Texts screen
--    (cms_page_set_texts) and the translations Edit Mode saves
--    (cms_page_check_translation) both follow it. Same rule in TS:
--    translationFits (tests/fixtures/translation-fits.json).
--
--    Limit, unchanged (C-78): an address the original does not store yet is
--    accepted by name; the primitive ignores a value of the wrong type.
--
-- 2. cms_safe_href: the allow-list of toSafeHref (app/primitives/link.ts)
--    in SQL (tests/fixtures/safe-href.json).
--
-- 3. cms_rich_text_valid: a rich text document of the stored format (C-49)
--    with safe links and an optional length of its text. Used by the new
--    text writes (cms_texts_set); Edit Mode saves stay as they are (C-52).

-- The texts a stored value of a primitive keeps, by its exact set of keys:
-- '{label}' for a link or button, '{alt}' for an image, '{}' for a value
-- that holds none (a rich text document, an entry selection, an optional
-- switch); null when the node is not such a value.
create function public.cms_primitive_text_keys(node jsonb)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(node) is distinct from 'object' or node = '{}'::jsonb then null
    when node ->> 'type' = 'doc' then '{}'::text[]
    when (node ? 'href' or node ? 'newTab') and node - '{label,href,newTab}'::text[] = '{}'::jsonb then '{label}'::text[]
    when (node ? 'mediaId' or node ? 'focal' or node ? 'decorative')
      and node - '{mediaId,alt,decorative,focal}'::text[] = '{}'::jsonb then '{alt}'::text[]
    when node ->> 'mode' in ('automatic', 'manual') and node - '{mode,limit,ids}'::text[] = '{}'::jsonb then '{}'::text[]
    when node ? 'hidden' and node - 'hidden' = '{}'::jsonb then '{}'::text[]
  end;
$$;

revoke all on function public.cms_primitive_text_keys(jsonb) from public, anon, authenticated, service_role;

-- Same as in 20261121100000, plus the structural rule (see the header), in one
-- walk down the ancestors instead of a lookup from the root at every depth
-- (linear in the depth: the Texts screen asks it for every text of every
-- document). Keep identical to translationFits in app/primitives/translation.ts
-- (tests/fixtures/translation-fits.json).
create or replace function public.cms_page_text_fits(doc jsonb, address text, value jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  segments text[] := string_to_array(address, '.');
  depth_count integer := cardinality(segments);
  node jsonb := doc;
  texts text[];
begin
  if depth_count = 0
    or segments[depth_count] in ('id', 'href', 'newTab', 'mediaId', 'focal', 'decorative', 'hidden') then
    return false;
  end if;

  for depth in 1 .. depth_count loop
    -- A collection item by its string id; an expression, not a query. Strict:
    -- an item that is an array is not looked into (lax mode would unwrap it).
    node := case jsonb_typeof(node)
      when 'array' then jsonb_path_query_first(node, 'strict $[*] ? (@.id == $id)', jsonb_build_object('id', segments[depth]))
      when 'object' then node -> segments[depth]
    end;

    -- Nothing stored from here down: a text from code, accepted by name.
    if node is null then
      return true;
    end if;

    exit when depth = depth_count;

    if jsonb_typeof(node) not in ('object', 'array')
      or (jsonb_typeof(node) = 'object' and node ->> 'type' = 'doc') then
      return false;
    end if;

    texts := public.cms_primitive_text_keys(node);

    if texts is not null and (depth <> depth_count - 1 or not (segments[depth_count] = any (texts))) then
      return false;
    end if;
  end loop;

  if jsonb_typeof(node) = 'null' then
    return true;
  end if;

  return coalesce(case jsonb_typeof(value)
    when 'string' then jsonb_typeof(node) = 'string'
    when 'null' then jsonb_typeof(node) = 'string' or (jsonb_typeof(node) = 'object' and node ->> 'type' = 'doc')
    when 'object' then value ->> 'type' = 'doc' and jsonb_typeof(node) = 'object' and node ->> 'type' = 'doc'
    else false
  end, false);
end;
$$;

-- Safe href ------------------------------------------------------------------------

-- The href if it is safe to render, otherwise null: http(s), mailto, tel,
-- protocol-relative `//host`, site paths `/…`, anchors `#…`. Keep identical
-- to toSafeHref in app/primitives/link.ts (tests/fixtures/safe-href.json).
create function public.cms_safe_href(raw text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  href text;
  scheme text;
begin
  if raw is null then
    return null;
  end if;

  -- The URL parser strips edge controls and spaces and drops tabs and newlines.
  href := regexp_replace(raw, '^[\x01-\x20]+|[\x01-\x20]+$', '', 'g');
  href := regexp_replace(href, '[\t\n\r]', '', 'g');

  if href = '' or href ~ '[\x01-\x1f\x7f]' then
    return null;
  end if;

  scheme := substring(href from '^([A-Za-z][A-Za-z0-9+.-]*):');

  if scheme is not null then
    return case when lower(scheme) in ('http', 'https', 'mailto', 'tel') then href end;
  end if;

  -- Browsers read `\` as `/` in http(s) URLs: `/\evil.com` is another host.
  if position(E'\\' in href) > 0 then
    return null;
  end if;

  return case when left(href, 1) in ('/', '#') then href end;
end;
$$;

revoke all on function public.cms_safe_href(text) from public, anon, authenticated, service_role;

-- Rich text ------------------------------------------------------------------------

-- A document of the stored rich text format (C-49): paragraphs of text and
-- hard breaks, marks bold / italic / link, a link with a safe href and at
-- most target `_blank`. `max_length` limits the length of its text.
create function public.cms_rich_text_valid(doc jsonb, max_length integer default null)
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

revoke all on function public.cms_rich_text_valid(jsonb, integer) from public, anon, authenticated, service_role;
