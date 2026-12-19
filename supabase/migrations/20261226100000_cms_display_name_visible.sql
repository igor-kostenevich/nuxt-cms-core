-- 023 fix (X-8, docs/implementation/023-account.md): a name needs a meaningful visible character.
--
-- The rules of 20261224110000 / 20261225100000 listed invisible characters one
-- by one, so others (U+061C ARABIC LETTER MARK, the interlinear annotation
-- controls, the Egyptian hieroglyph format controls) still made names that
-- show as nothing. The rule is now built from one set of ranges, the same as
-- app/auth/display-name.ts (`DISPLAY_NAME_CLASSES`; tests/account-session.test.ts
-- checks that this function has exactly those classes):
--
-- * invisible = spaces (an explicit list, not the locale's [[:space:]]) +
--   Unicode 15.1 Default_Ignorable_Code_Point + blanks outside it (U+2800,
--   U+13430-U+1343F);
-- * a name needs one character that is not invisible and not a control;
-- * no invisible character at the start; at the end only modifiers that
--   complete the character before them (variation selectors, emoji tags, CGJ,
--   Mongolian and Khmer signs);
-- * refused anywhere: bidi embedding / override / isolate, line and paragraph
--   separators, the BOM, interlinear annotation controls (U+FFF9-U+FFFB).
--
-- Invisible characters inside a name stay allowed (ZWJ in emoji, ZWNJ in
-- Persian, LRM / ALM in mixed scripts), as do letters, marks, digits, symbols
-- of any script and emoji. The trigger of 20261224110000 is unchanged: an older
-- name does not block a role or status change. `create or replace` keeps the
-- grants. Characters are written as \uXXXX / \UXXXXXXXX escapes, never literally;
-- NUL cannot occur in text, so the control range starts at U+0001.

create or replace function public.cms_display_name_ok(value text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select value is null or (
    value !~ '[\u2028-\u202E\u2066-\u2069\uFEFF\uFFF9-\uFFFB]'
    and value !~ '^[\u0009-\u000D\u0020\u0085\u00A0\u00AD\u034F\u061C\u115F-\u1160\u1680\u17B4-\u17B5\u180B-\u180F\u2000-\u200F\u2028-\u202F\u205F-\u206F\u2800\u3000\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFF8\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0000-\U000E0FFF]'
    and value !~ '[\u0009-\u000D\u0020\u0085\u00A0\u00AD\u061C\u115F-\u1160\u1680\u180E\u2000-\u200F\u2028-\u202F\u205F-\u206F\u2800\u3000\u3164\uFEFF\uFFA0\uFFF0-\uFFF8\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0000-\U000E001F\U000E0080-\U000E00FF\U000E01F0-\U000E0FFF]$'
    and value ~ '[^\u0001-\u0020\u007F-\u00A0\u00AD\u034F\u061C\u115F-\u1160\u1680\u17B4-\u17B5\u180B-\u180F\u2000-\u200F\u2028-\u202F\u205F-\u206F\u2800\u3000\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFF8\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0000-\U000E0FFF]'
  );
$$;
