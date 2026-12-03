-- Validation of text writes (010c-1, C-122): `npm run test:db`.
-- cms_safe_href must agree with toSafeHref (tests/fixtures/safe-href.json,
-- copied below), cms_rich_text_valid accepts the stored rich text format
-- (C-49) only. One transaction, rolled back at the end.

begin;

create extension if not exists pgtap with schema extensions;

select plan(17);

-- The same cases as tests/fixtures/safe-href.json: SQL and JS must agree.
select set_config('cms_test.hrefs', $json$
[
  {
    "href": "https://example.com/a?b=1#c",
    "safe": "https://example.com/a?b=1#c"
  },
  {
    "href": "http://example.com",
    "safe": "http://example.com"
  },
  {
    "href": "HTTPS://EXAMPLE.COM",
    "safe": "HTTPS://EXAMPLE.COM"
  },
  {
    "href": "mailto:hello@example.com",
    "safe": "mailto:hello@example.com"
  },
  {
    "href": "tel:+380441234567",
    "safe": "tel:+380441234567"
  },
  {
    "href": "/about",
    "safe": "/about"
  },
  {
    "href": "#team",
    "safe": "#team"
  },
  {
    "href": "//cdn.example.com/x",
    "safe": "//cdn.example.com/x"
  },
  {
    "href": "  /trimmed  ",
    "safe": "/trimmed"
  },
  {
    "href": "/pa\tth\n",
    "safe": "/path"
  },
  {
    "href": "javascript:alert(1)",
    "safe": null
  },
  {
    "href": "JavaScript:alert(1)",
    "safe": null
  },
  {
    "href": "java\tscript:alert(1)",
    "safe": null
  },
  {
    "href": " javascript:alert(1)",
    "safe": null
  },
  {
    "href": "data:text/html,<b>x</b>",
    "safe": null
  },
  {
    "href": "vbscript:x",
    "safe": null
  },
  {
    "href": "ftp://example.com",
    "safe": null
  },
  {
    "href": "/\\evil.com",
    "safe": null
  },
  {
    "href": "example.com",
    "safe": null
  },
  {
    "href": "about",
    "safe": null
  },
  {
    "href": "",
    "safe": null
  },
  {
    "href": "   ",
    "safe": null
  },
  {
    "href": "/a\u0007b",
    "safe": null
  },
  {
    "href": "/ab",
    "safe": null
  }
]
$json$, true);

select is(
  (select coalesce(string_agg(c ->> 'href', ' | '), '')
     from jsonb_array_elements(current_setting('cms_test.hrefs')::jsonb) c
    where public.cms_safe_href(c ->> 'href') is distinct from (c ->> 'safe')),
  '',
  'cms_safe_href agrees with toSafeHref on every case of the fixture'
);

-- Rich text ---------------------------------------------------------------

select ok(public.cms_rich_text_valid('{"type": "doc", "content": []}'), 'an empty document');
select ok(public.cms_rich_text_valid('{"type": "doc"}'), 'a document without content');
select ok(public.cms_rich_text_valid($json${"type": "doc", "content": [
  {"type": "paragraph"},
  {"type": "paragraph", "content": [
    {"type": "text", "text": "Bold", "marks": [{"type": "bold"}, {"type": "italic"}]},
    {"type": "hardBreak"},
    {"type": "text", "text": "link", "marks": [{"type": "link", "attrs": {"href": "/about", "target": "_blank"}}]}
  ]}
]}$json$), 'paragraphs, marks, a hard break and a safe link');

select ok(not public.cms_rich_text_valid('"text"'), 'a string is not a document');
select ok(not public.cms_rich_text_valid('{"type": "doc", "content": [{"type": "heading"}]}'), 'a heading is not supported');
select ok(not public.cms_rich_text_valid('{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "image"}]}]}'), 'an inline node other than text or hard break');
select ok(not public.cms_rich_text_valid('{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": ""}]}]}'), 'an empty text node');
select ok(not public.cms_rich_text_valid('{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "x", "marks": [{"type": "underline"}]}]}]}'), 'an unsupported mark');
select ok(not public.cms_rich_text_valid('{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "x", "marks": [{"type": "link", "attrs": {"href": "javascript:alert(1)"}}]}]}]}'), 'an unsafe link');
select ok(not public.cms_rich_text_valid('{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "x", "marks": [{"type": "link", "attrs": {"href": "/a", "target": "_self"}}]}]}]}'), 'a target other than _blank');
select ok(not public.cms_rich_text_valid('{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "x", "marks": [{"type": "link", "attrs": {"href": "/a", "rel": "x"}}]}]}]}'), 'an unknown link attribute');
select ok(not public.cms_rich_text_valid('{"type": "doc", "attrs": {}, "content": []}'), 'an unknown key of the document');
select ok(not public.cms_rich_text_valid('{"type": "doc", "content": [{"type": "paragraph", "attrs": {"class": "x"}}]}'), 'an unknown key of a paragraph');
select ok(not public.cms_rich_text_valid('{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "hardBreak", "marks": []}]}]}'), 'an unknown key of a hard break');

select ok(public.cms_rich_text_valid('{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "12345"}]}]}', 5), 'text within the limit');
select ok(not public.cms_rich_text_valid('{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "123"}, {"type": "text", "text": "456"}]}]}', 5), 'text over the limit, counted across nodes');

select * from finish();

rollback;
