-- 025 — Maintenance & Site Availability (C-140): CMS Forms take no new
-- submissions while the site is closed for visitors.
--
-- The same function as in 20261122100000_cms_forms.sql (signature, body,
-- privileges) with one more status:
--   maintenance   the site is closed (cms_site_settings.maintenance_mode);
--                 nothing is stored and no limit is counted.
-- Checked after the advisory lock and the token check: a retry of a submission
-- stored before the closing still answers `duplicate`. A submission whose check
-- ran before the closing committed may still finish (Read Committed); no lock
-- is added for it.

create or replace function public.cms_form_submit(
  form_key text,
  payload jsonb,
  client_token uuid,
  search_text text,
  client_hash text,
  page_path text,
  page_locale text,
  form_limit integer default 5,
  client_limit integer default 10,
  window_seconds integer default 600,
  total_limit integer default 50
)
returns table (status text, submission_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  fingerprint text;
  existing record;
  window_begin timestamptz;
  form_count integer;
  client_count integer;
  total_count integer;
  new_id uuid;
  stored_locale public.cms_locale;
begin
  if jsonb_typeof(payload) is distinct from 'object' or client_token is null
    or form_key is null or char_length(client_hash) > 128
    or window_seconds is null or window_seconds < 1
    or form_limit is null or form_limit < 1 or client_limit is null or client_limit < 1
    or total_limit is null or total_limit < 1 then
    raise exception 'Invalid submission' using errcode = '22023';
  end if;

  fingerprint := encode(sha256(convert_to(payload::text, 'UTF8')), 'hex');
  window_begin := to_timestamp(floor(extract(epoch from now()) / window_seconds) * window_seconds);

  -- Requests with one client token run one after another: a retry that comes
  -- while the first is still being written waits, finds it and does not count
  -- against the limit a second time.
  perform pg_advisory_xact_lock(hashtextextended(form_key || ':' || client_token::text, 0));

  select s.id, s.payload_fingerprint
    into existing
    from public.cms_form_submissions s
    where s.form_key = cms_form_submit.form_key and s.client_token = cms_form_submit.client_token;

  if found then
    if existing.payload_fingerprint = fingerprint then
      return query select 'duplicate'::text, existing.id;
    else
      return query select 'token_reused'::text, null::uuid;
    end if;

    return;
  end if;

  -- 025: a closed site takes no new submissions. After the token check, so a
  -- retry of a stored submission has answered `duplicate` above (its sender
  -- gets `ok`); before the cleanup and the limits, so a refusal counts nothing.
  if (select s.maintenance_mode from public.cms_site_settings s where s.id = 1) then
    return query select 'maintenance'::text, null::uuid;
    return;
  end if;

  -- Bounded cleanup of old windows: only for attempts that count, so retries
  -- of a stored submission stay cheap; before the limits, so it runs for
  -- refused attempts too.
  delete from public.cms_form_rate_limits r
    where r.ctid in (
      select o.ctid
        from public.cms_form_rate_limits o
        where o.window_start < now() - interval '1 day'
        limit 100
    );

  if client_hash is not null then
    insert into public.cms_form_rate_limits as r (bucket, window_start, count)
      values ('form:' || form_key || ':' || client_hash, window_begin, 1)
      on conflict (bucket, window_start) do update set count = r.count + 1
      returning r.count into form_count;

    insert into public.cms_form_rate_limits as r (bucket, window_start, count)
      values ('client:' || client_hash, window_begin, 1)
      on conflict (bucket, window_start) do update set count = r.count + 1
      returning r.count into client_count;

    if form_count > form_limit or client_count > client_limit then
      return query select 'rate_limited'::text, null::uuid;
      return;
    end if;
  end if;

  -- The ceiling of the form for everyone, counted only for attempts a visitor
  -- limit let through: one blocked sender does not use it up for the others.
  insert into public.cms_form_rate_limits as r (bucket, window_start, count)
    values ('total:' || form_key, window_begin, 1)
    on conflict (bucket, window_start) do update set count = r.count + 1
    returning r.count into total_count;

  if total_count > total_limit then
    return query select 'form_limited'::text, null::uuid;
    return;
  end if;

  if exists (select 1 from public.cms_forms f where f.key = cms_form_submit.form_key and not f.enabled) then
    return query select 'disabled'::text, null::uuid;
    return;
  end if;

  -- The language the page was in, when it is an active language of the site.
  select l.code
    into stored_locale
    from public.cms_languages l
    where l.code::text = page_locale and l.active;

  begin
    insert into public.cms_form_submissions
      (form_key, payload, payload_fingerprint, page_path, locale, client_token, search_text)
      values (
        form_key,
        payload,
        fingerprint,
        left(page_path, 300),
        stored_locale,
        client_token,
        left(coalesce(search_text, ''), 2000)
      )
      returning id into new_id;
  exception when unique_violation then
    -- Not expected under the lock above; the counters stay as they are.
    select s.id, s.payload_fingerprint
      into existing
      from public.cms_form_submissions s
      where s.form_key = cms_form_submit.form_key and s.client_token = cms_form_submit.client_token;

    if existing.payload_fingerprint = fingerprint then
      return query select 'duplicate'::text, existing.id;
    else
      return query select 'token_reused'::text, null::uuid;
    end if;

    return;
  end;

  return query select 'ok'::text, new_id;
end;
$$;

-- create or replace keeps the privileges; restated so the file reads alone.
revoke all on function public.cms_form_submit(text, jsonb, uuid, text, text, text, text, integer, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.cms_form_submit(text, jsonb, uuid, text, text, text, text, integer, integer, integer, integer)
  to service_role;
