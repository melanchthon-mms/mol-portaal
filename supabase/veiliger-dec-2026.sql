-- December 2026: agenda-links afschermen, mentoren importeren in één keer, inloggegevens opruimen, SSO per sessie.

-- 1. Agenda-links: eigen tabel zonder policies, dus alleen te lezen via de functies hieronder ------------------
create table if not exists public.docent_agenda (
  docent_id uuid primary key references public.docenten(id) on delete cascade,
  token uuid not null unique default gen_random_uuid()
);
alter table public.docent_agenda enable row level security;
revoke all on public.docent_agenda from anon, authenticated;

-- Bestaande links blijven werken (kolom bestaat alleen nog bij de eerste keer uitvoeren)
do $m$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'docenten' and column_name = 'agenda_token') then
    execute 'insert into public.docent_agenda (docent_id, token) select id, agenda_token from public.docenten on conflict (docent_id) do nothing';
  end if;
end $m$;

-- Eigen link ophalen (wordt gemaakt als hij er nog niet is)
create or replace function public.mijn_agenda_link() returns uuid
language plpgsql security definer set search_path = public as $$
declare v_docent uuid := my_docent_id(); v uuid;
begin
  if v_docent is null then raise exception 'Alleen voor docenten'; end if;
  insert into docent_agenda (docent_id) values (v_docent) on conflict (docent_id) do nothing;
  select token into v from docent_agenda where docent_id = v_docent;
  return v;
end $$;

create or replace function public.nieuwe_agenda_link() returns uuid
language plpgsql security definer set search_path = public as $$
declare v_docent uuid := my_docent_id(); v uuid;
begin
  if v_docent is null then raise exception 'Alleen voor docenten'; end if;
  insert into docent_agenda (docent_id) values (v_docent)
    on conflict (docent_id) do update set token = gen_random_uuid() returning token into v;
  return v;
end $$;

-- Toegang uit bij de docent = de agenda-link werkt ook niet meer
create or replace function public.agenda_feed(token uuid) returns "*/*"
language plpgsql stable security definer set search_path = public as $$
declare
  d docenten;
  r record;
  uit text;
  fmt constant text := 'YYYYMMDD"T"HH24MISS"Z"';
begin
  select x.* into d from docenten x join docent_agenda a on a.docent_id = x.id
   where a.token = agenda_feed.token and (x.toegang or x.is_admin);
  if not found then raise exception 'Onbekende agenda'; end if;
  perform set_config('response.headers',
    '[{"Content-Type": "text/calendar; charset=utf-8"}, {"Content-Disposition": "inline; filename=mol.ics"}, {"Cache-Control": "no-cache"}]', true);
  uit := 'BEGIN:VCALENDAR' || E'\r\n' || 'VERSION:2.0' || E'\r\n' ||
         'PRODID:-//MOL-portaal//NL' || E'\r\n' || 'METHOD:PUBLISH' || E'\r\n' ||
         'X-WR-CALNAME:MOL-gesprekken ' || ics_tekst(d.naam) || E'\r\n' ||
         'REFRESH-INTERVAL;VALUE=DURATION:PT1H' || E'\r\n' || 'X-PUBLISHED-TTL:PT1H' || E'\r\n';
  for r in
    select b.id, b.aangemaakt, s.start, s.eind, s.lokaal, l.naam, l.klas, b.opmerking
      from slots s
      join boekingen b on b.slot_id = s.id
      join leerlingen l on l.id = b.leerling_id
     where s.docent_id = d.id and s.eind > now() - interval '60 days'
     order by s.start
  loop
    uit := uit || 'BEGIN:VEVENT' || E'\r\n' ||
      'UID:' || r.id || '@mol-portaal' || E'\r\n' ||
      'DTSTAMP:' || to_char(now() at time zone 'UTC', fmt) || E'\r\n' ||
      'LAST-MODIFIED:' || to_char(r.aangemaakt at time zone 'UTC', fmt) || E'\r\n' ||
      'SEQUENCE:' || extract(epoch from r.aangemaakt)::bigint % 100000 || E'\r\n' ||
      'DTSTART:' || to_char(r.start at time zone 'UTC', fmt) || E'\r\n' ||
      'DTEND:' || to_char(r.eind at time zone 'UTC', fmt) || E'\r\n' ||
      'SUMMARY:' || ics_tekst('MOL: ' || r.naam || ' (' || r.klas || ')') || E'\r\n' ||
      case when r.lokaal is not null then 'LOCATION:' || ics_tekst('Lokaal ' || r.lokaal) || E'\r\n' else '' end ||
      case when r.opmerking is not null then 'DESCRIPTION:' || ics_tekst('Opmerking: ' || r.opmerking) || E'\r\n' else '' end ||
      'END:VEVENT' || E'\r\n';
  end loop;
  return convert_to(uit || 'END:VCALENDAR' || E'\r\n', 'UTF8');
end $$;

-- 2. Mentoren importeren: alles of niets. Bestaande docenten houden hun naam -----------------------------------
-- p_rijen: [{"klas": "M3A", "naam": "…", "email": "…"}, …]. Mentoren van de klassen in de lijst worden vervangen.
create or replace function public.importeer_mentoren(p_rijen jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not is_admin() then raise exception 'Alleen beheerders kunnen mentoren importeren.'; end if;
  if jsonb_typeof(p_rijen) is distinct from 'array' or jsonb_array_length(p_rijen) = 0 then raise exception 'De lijst is leeg.'; end if;
  if exists (select 1 from jsonb_array_elements(p_rijen) r
              where coalesce(trim(r ->> 'klas'), '') = '' or coalesce(trim(r ->> 'email'), '') !~ '^\S+@\S+\.\S+$') then
    raise exception 'Er staat een regel in zonder klas of geldig e-mailadres.';
  end if;
  insert into docenten (email, naam)
    select distinct on (lower(trim(r ->> 'email'))) lower(trim(r ->> 'email')),
           coalesce(nullif(trim(r ->> 'naam'), ''), lower(trim(r ->> 'email')))
      from jsonb_array_elements(p_rijen) r
    on conflict (email) do nothing;
  delete from klas_mentoren where klas in (select upper(trim(r ->> 'klas')) from jsonb_array_elements(p_rijen) r);
  insert into klas_mentoren (klas, docent_id)
    select distinct upper(trim(r ->> 'klas')), d.id
      from jsonb_array_elements(p_rijen) r join docenten d on d.email = lower(trim(r ->> 'email'));
  get diagnostics n = row_count;
  return n;
end $$;

-- 3. Elke nacht: inlogcodes van afgelopen rondes en lege anonieme accounts weg ----------------------------------
create or replace function public.ruim_inloggegevens_op() returns text
language plpgsql security definer set search_path = public as $$
declare n_codes int; n_anon int; v_laatste date;
begin
  -- Codes: 7 dagen na de laatste gespreksdag, en alleen als er geen andere ronde loopt of klaarstaat
  select max(datum) into v_laatste from ronde_dagen;
  delete from leerling_codes c
   where v_laatste < current_date - 7
     and c.aangemaakt < v_laatste + 1
     and not exists (select 1 from rondes r where not exists (select 1 from ronde_dagen d where d.ronde_id = r.id));
  get diagnostics n_codes = row_count;
  -- Anonieme accounts ontstaan bij elke login met een code; na 2 dagen zonder gebruik zijn ze leeg en overbodig
  delete from auth.users u
   where u.is_anonymous and u.created_at < now() - interval '2 days'
     and not exists (select 1 from code_sessies c where c.uid = u.id)
     and not exists (select 1 from auth.sessions s where s.user_id = u.id and coalesce(s.updated_at, s.created_at) > now() - interval '2 days');
  get diagnostics n_anon = row_count;
  return n_codes || ' codes, ' || n_anon || ' anonieme accounts';
end $$;

-- Docentcodes hebben geen scherm meer: niemand kan ze nog maken of opvragen
revoke execute on function public.maak_docentcodes(uuid[]), public.beheer_docentcodes(uuid[]), public.beheer_docentcode_status() from authenticated;
delete from public.docent_codes where docent_id is not null;

-- 4. Wie ben ik? Kijkt naar hoe déze sessie is ingelogd (amr), niet naar hoe het account ooit is begonnen.
--    Zo werkt Microsoft ook voor een docent die eerst een wachtwoord had, en telt een wachtwoord nooit als Microsoft.
create or replace function public.my_email() returns text
language sql stable security definer set search_path = public as $$
  with j as (select auth.jwt() jwt),
  s as (
    select lower(nullif(jwt ->> 'email', '')) e,
           coalesce((jwt ->> 'is_anonymous')::boolean, false) anon,
           jwt -> 'app_metadata' ->> 'provider' p0,
           coalesce(jwt -> 'app_metadata' -> 'providers' ? 'azure', false) heeft_azure,
           (select m ->> 'method' from jsonb_array_elements(case when jsonb_typeof(jwt -> 'amr') = 'array' then jwt -> 'amr' else '[]'::jsonb end) m
             where m ->> 'method' in ('password', 'oauth') limit 1) methode
      from j),
  t as (
    select e, anon, case when methode = 'password' then 'email'
                         when methode = 'oauth' and heeft_azure then 'azure'
                         else p0 end p
      from s)
  select coalesce(
    (select e from t where not anon and e is not null
       and not exists (select 1 from docenten d where lower(d.email) = t.e and not d.toegang and not d.is_admin)
       and (
         (p = 'azure' and not exists (select 1 from leerlingen l where lower(l.email) = t.e and not l.sso))
         or (p = 'email' and exists (select 1 from docenten d where lower(d.email) = t.e and (d.is_admin or not d.sso))))),
    (select lower(coalesce(l.email, d.email)) from code_sessies c
       left join leerlingen l on l.id = c.leerling_id and not l.sso
       left join docenten d on d.id = c.docent_id and not d.sso and not d.is_admin and d.toegang
      where c.uid = auth.uid() and c.aangemaakt > now() - interval '12 hours'),
    '')
$$;

revoke all on function public.mijn_agenda_link(), public.nieuwe_agenda_link(), public.importeer_mentoren(jsonb) from public, anon;
grant execute on function public.mijn_agenda_link(), public.nieuwe_agenda_link(), public.importeer_mentoren(jsonb) to authenticated;
revoke all on function public.ruim_inloggegevens_op() from public, anon, authenticated;

select cron.schedule('mol-inloggegevens-opschonen', '30 2 * * *', 'select public.ruim_inloggegevens_op()');

-- 5. Pas uitvoeren als het nieuwe portaal online staat (de oude versie leest deze kolom nog):
-- alter table public.docenten drop column if exists agenda_token;
