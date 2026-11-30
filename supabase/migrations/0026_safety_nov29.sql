-- Release 0.19 (29 Nov 2026): last items of the 17 Nov security review.
-- L-31 a password on the publishing timer, L-32 WhatsApp number for one
-- school only + face questions use the same school's photo, L-33 upload
-- slots so unfinished photographer uploads can be cleared.

-- L-31: the 5-minute timer (pg_cron, 0006) calls /api/cron/publish. The
-- database now makes its own long random password, keeps it where only the
-- database owner and the server key can read it, and sends it with every
-- call. The website refuses calls without it. Nothing to add in Vercel.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.cron_secret (
  only_row boolean primary key default true check (only_row),
  secret text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  created_at timestamptz not null default now()
);
revoke all on private.cron_secret from public, anon, authenticated;
-- A second lock (Supabase's SQL Editor asks for it); the owner still reads it.
alter table private.cron_secret enable row level security;
insert into private.cron_secret default values on conflict do nothing;

-- The website asks "is this the timer's password?" (server key only).
create or replace function public.cron_token_ok(p_token text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(p_token is not null and length(p_token) >= 32 and p_token = (select secret from private.cron_secret), false)
$$;
revoke execute on function public.cron_token_ok(text) from public, anon, authenticated;
grant execute on function public.cron_token_ok(text) to service_role;

-- The same timer job, now sending the password. Keeps the address the job
-- already uses (the live site may have been moved to another address).
do $$
declare
  old text;
  site text;
begin
  if not exists (select 1 from pg_namespace where nspname = 'cron') then
    return;
  end if;
  select command into old from cron.job where jobname = 'publish-due-posts';
  site := coalesce(substring(old from $re$url := '([^']+)'$re$), 'https://schools-social.vercel.app/api/cron/publish');
  if old is not null then
    perform cron.unschedule('publish-due-posts');
  end if;
  perform cron.schedule(
    'publish-due-posts',
    '*/5 * * * *',
    format(
      $job$ select net.http_get(url := %L, headers := jsonb_build_object('authorization', 'Bearer ' || (select secret from private.cron_secret)), timeout_milliseconds := 60000) $job$,
      site
    )
  );
end
$$;

-- L-32 (a): one WhatsApp photo number belongs to one school. If two schools
-- already typed the same number, the first one to save it keeps it.
update public.school_integrations s
set whatsapp_phone_id = null
where s.whatsapp_phone_id is not null
  and exists (
    select 1 from public.school_integrations o
    where o.whatsapp_phone_id = s.whatsapp_phone_id
      and o.school_id <> s.school_id
      and (o.updated_at, o.school_id) < (s.updated_at, s.school_id)
  );
create unique index if not exists school_integrations_whatsapp_once
  on public.school_integrations (whatsapp_phone_id) where whatsapp_phone_id is not null;

-- L-32 (b): an "Is this ...?" question may only show the same school's photo.
create or replace function public.face_check_same_school()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.photo_id is not null and not exists (
    select 1 from public.photos p where p.id = new.photo_id and p.school_id = new.school_id
  ) then
    raise exception 'face check photo belongs to another school' using errcode = '42501';
  end if;
  return new;
end
$$;
revoke execute on function public.face_check_same_school() from public, anon, authenticated;
drop trigger if exists face_checks_same_school on public.face_checks;
create trigger face_checks_same_school
  before insert or update of photo_id, school_id on public.face_checks
  for each row execute function public.face_check_same_school();

-- L-33: every photographer upload slot is written down when it is handed
-- out and crossed off when the photo is finished. The nightly clean-up
-- removes the files of slots older than a day that were never finished.
-- Only the server key uses this table.
create table if not exists public.upload_slots (
  photo_id uuid primary key,
  school_id uuid not null references public.schools (id) on delete cascade,
  link_id uuid references public.upload_links (id) on delete set null,
  path text not null,
  thumb text not null,
  created_at timestamptz not null default now(),
  constraint upload_slots_own_files check (
    path like school_id::text || '/%' and thumb like school_id::text || '/%'
  )
);
alter table public.upload_slots enable row level security;
-- No policies: members can't read or change it (row security hides every row); the server key can.
create index if not exists upload_slots_created on public.upload_slots (created_at);
create index if not exists upload_slots_school_fk on public.upload_slots (school_id);
create index if not exists upload_slots_link_fk on public.upload_slots (link_id);

-- The robot tests read the password with the server key (as the timer does).
create or replace function public.cron_token()
returns text
language sql stable security definer set search_path = ''
as $$ select secret from private.cron_secret $$;
revoke execute on function public.cron_token() from public, anon, authenticated;
grant execute on function public.cron_token() to service_role;
