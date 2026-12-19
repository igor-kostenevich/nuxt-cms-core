-- 023 fix (X-7, docs/implementation/023-account.md): a name cannot be made of characters that show as nothing.
--
-- The rule of 20261224110000 treated as invisible only spaces, zero-width
-- characters and the BOM, so a name made of one Hangul filler (U+3164), a
-- Braille blank (U+2800) or emoji variation selectors still looked empty in
-- the owner's list and the confirmations. Now two groups count as invisible:
--
-- * fillers and spaces: Unicode spaces, zero-width characters, the soft
--   hyphen, Hangul fillers (U+115F, U+1160, U+3164, U+FFA0), the Braille blank;
--   not at either edge;
-- * modifiers of the character before them: variation selectors (U+FE00-U+FE0F,
--   U+E0100-U+E01EF), tags (U+E0000-U+E007F), the grapheme joiner (U+034F),
--   Mongolian (U+180B-U+180F) and Khmer (U+17B4, U+17B5) invisible signs; not at
--   the start. They may end a name: a red heart or a subdivision flag ends
--   with one.
--
-- A name needs at least one character of neither group. Bidi controls,
-- separators and the BOM stay refused anywhere; joiners inside a name, marks,
-- RTL text and emoji stay allowed. The trigger of 20261224110000 is unchanged
-- (an older name does not block a role or status change); `create or replace`
-- keeps the grants. The characters are written as \uXXXX / \UXXXXXXXX escapes of
-- the regular expressions, never literally. app/auth/display-name.ts applies
-- the same rule.

create or replace function public.cms_display_name_ok(value text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select value is null or (
    value !~ '[\u202A-\u202E\u2066-\u2069\u2028\u2029\uFEFF]'
    and value !~ '^[[:space:]\u00A0\u00AD\u115F\u1160\u1680\u2000-\u200F\u2028-\u202F\u205F-\u206F\u2800\u3000\u3164\uFEFF\uFFA0\u034F\u17B4\u17B5\u180B-\u180F\uFE00-\uFE0F\U000E0000-\U000E007F\U000E0100-\U000E01EF]'
    and value !~ '[[:space:]\u00A0\u00AD\u115F\u1160\u1680\u2000-\u200F\u2028-\u202F\u205F-\u206F\u2800\u3000\u3164\uFEFF\uFFA0]$'
    and value ~ '[^[:space:]\u00A0\u00AD\u115F\u1160\u1680\u2000-\u200F\u2028-\u202F\u205F-\u206F\u2800\u3000\u3164\uFEFF\uFFA0\u034F\u17B4\u17B5\u180B-\u180F\uFE00-\uFE0F\U000E0000-\U000E007F\U000E0100-\U000E01EF]'
  );
$$;
