-- 23 dec 2026: mentor ziet wat er veranderd is, en kan een afspraak overzetten naar de duo-collega.
-- Uitgevoerd als migratie wijzigingen_mentor.

-- 1. Wijzigingen bijhouden. Alleen leesbaar via mijn_wijzigingen(); verdwijnt mee met ronde, leerling of docent.
create table if not exists public.boeking_log (
  id bigint generated always as identity primary key,
  tx bigint not null default txid_current(),
  tijd timestamptz not null default now(),
  ronde_id uuid not null references public.rondes(id) on delete cascade,
  leerling_id uuid not null references public.leerlingen(id) on delete cascade,
  docent_id uuid not null references public.docenten(id) on delete cascade,
  soort text not null check (soort in ('geboekt', 'verzet', 'overgezet', 'geannuleerd', 'opmerking')),
  van timestamptz,
  naar timestamptz,
  naar_docent uuid references public.docenten(id) on delete set null,
  door uuid references public.docenten(id) on delete set null -- leeg = leerling/ouder
);
create index if not exists boeking_log_docent on public.boeking_log (docent_id, id);
create index if not exists boeking_log_leerling on public.boeking_log (leerling_id);
create index if not exists boeking_log_ronde on public.boeking_log (ronde_id);
alter table public.boeking_log enable row level security;
revoke all on public.boeking_log from anon, authenticated;
alter table public.docent_agenda add column if not exists gezien_tot bigint not null default 0;

create or replace function public.log_boeking() returns trigger
language plpgsql security definer set search_path = public as $$
declare r boekingen; s slots; o boeking_log;
begin
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  select * into s from slots where id = r.slot_id;
  -- Wordt de ronde, leerling of tijd zelf verwijderd, dan valt er niets te melden
  if s.id is null or not exists (select 1 from rondes where id = r.ronde_id)
     or not exists (select 1 from leerlingen where id = r.leerling_id) then return null; end if;

  if tg_op = 'DELETE' then
    insert into boeking_log (ronde_id, leerling_id, docent_id, soort, van, door)
      values (r.ronde_id, r.leerling_id, s.docent_id, 'geannuleerd', s.start, my_docent_id());
  elsif tg_op = 'UPDATE' then
    if new.opmerking is distinct from old.opmerking then
      insert into boeking_log (ronde_id, leerling_id, docent_id, soort, naar, door)
        values (r.ronde_id, r.leerling_id, s.docent_id, 'opmerking', s.start, my_docent_id());
    end if;
  else
    -- Verzetten = verwijderen en opnieuw boeken in dezelfde transactie: maak daar één melding van
    select * into o from boeking_log where tx = txid_current() and leerling_id = r.leerling_id
       and ronde_id = r.ronde_id and soort = 'geannuleerd' order by id desc limit 1;
    if o.id is not null and o.docent_id = s.docent_id then
      update boeking_log set soort = 'verzet', naar = s.start where id = o.id;
      return null;
    elsif o.id is not null then
      update boeking_log set soort = 'overgezet', naar = s.start, naar_docent = s.docent_id where id = o.id;
    end if;
    insert into boeking_log (ronde_id, leerling_id, docent_id, soort, naar, door)
      values (r.ronde_id, r.leerling_id, s.docent_id, 'geboekt', s.start, my_docent_id());
  end if;
  return null;
end $$;
drop trigger if exists boeking_log on public.boekingen;
create trigger boeking_log after insert or update or delete on public.boekingen
  for each row execute function public.log_boeking();

-- Wat anderen in mijn agenda hebben veranderd sinds ik op 'Gezien' klikte
create or replace function public.mijn_wijzigingen()
returns table (id bigint, tijd timestamptz, soort text, van timestamptz, naar timestamptz, leerling text, klas text, naar_mentor text, door text)
language sql stable security definer set search_path = public as $$
  select g.id, g.tijd, g.soort, g.van, g.naar, l.naam, l.klas, n.naam, d.naam
    from boeking_log g
    join leerlingen l on l.id = g.leerling_id
    left join docenten n on n.id = g.naar_docent
    left join docenten d on d.id = g.door
   where g.docent_id = my_docent_id() and g.door is distinct from g.docent_id
     and g.id > coalesce((select a.gezien_tot from docent_agenda a where a.docent_id = g.docent_id), 0)
   order by g.id desc limit 100
$$;

create or replace function public.wijzigingen_gezien(p_tot bigint) returns void
language plpgsql security definer set search_path = public as $$
declare v_docent uuid := my_docent_id();
begin
  if v_docent is null then raise exception 'Alleen voor docenten'; end if;
  insert into docent_agenda (docent_id, gezien_tot) values (v_docent, p_tot)
    on conflict (docent_id) do update set gezien_tot = greatest(docent_agenda.gezien_tot, excluded.gezien_tot);
end $$;

-- 2. Inplannen mag ook op een tijd van de duo-collega, voor leerlingen van de gezamenlijke klas
create or replace function public.mentor_plan_in(p_slot uuid, p_leerling uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s slots; v_opmerking text;
begin
  select * into s from slots where id = p_slot;
  if not found then raise exception 'Tijdslot bestaat niet'; end if;
  if s.docent_id is distinct from my_docent_id() and not is_admin()
     and not (is_mentor_van_leerling(p_leerling) and exists (
       select 1 from leerlingen l join klas_mentoren km on km.klas = l.klas where l.id = p_leerling and km.docent_id = s.docent_id)) then
    raise exception 'Dit is niet jouw tijdslot';
  end if;
  perform pg_advisory_xact_lock(hashtext('leerling:' || p_leerling));
  perform pg_advisory_xact_lock(hashtext('docent:' || s.docent_id));
  select opmerking into v_opmerking from boekingen where ronde_id = s.ronde_id and leerling_id = p_leerling;
  delete from boekingen where ronde_id = s.ronde_id and leerling_id = p_leerling;
  insert into boekingen (ronde_id, slot_id, leerling_id, opmerking, door_mentor) values (s.ronde_id, s.id, p_leerling, v_opmerking, true);
exception when unique_violation then
  raise exception 'Dit tijdslot is al bezet';
end $$;

revoke all on function public.log_boeking() from public, anon, authenticated;
revoke all on function public.mijn_wijzigingen(), public.wijzigingen_gezien(bigint) from public, anon;
grant execute on function public.mijn_wijzigingen(), public.wijzigingen_gezien(bigint) to authenticated;

-- 3. Duidelijke melding als een mentor net vol is (migratie boek_melding_mentor_vol). Past alleen de tekst in boek() aan.
do $w$
declare d text := pg_get_functiondef('public.boek(uuid,text)'::regprocedure);
begin
  if d like '%Deze mentor zit net vol%' then return; end if;
  execute replace(d, '    raise exception ''Je kunt bij deze docent geen gesprek inplannen'';',
'    if s.docent_id in (select docent_id from beschikbare_mentoren(s.ronde_id)) then
      raise exception ''Deze mentor zit net vol. Kies een andere mentor.'';
    end if;
    raise exception ''Je kunt bij deze docent geen gesprek inplannen'';');
end $w$;
