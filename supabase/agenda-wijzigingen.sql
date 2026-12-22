-- 23 dec 2026: wijzigingen komen goed in Outlook; opmerking van de ouder blijft bij verzetten.
-- Uitgevoerd als migratie agenda_wijzigingen.
alter table public.boekingen add column if not exists gewijzigd timestamptz not null default now();

create or replace function public.wijzig_opmerking(p_ronde uuid, p_opmerking text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not inschrijving_open(p_ronde) then raise exception 'De inschrijving is gesloten'; end if;
  update boekingen set opmerking = nullif(left(trim(coalesce(p_opmerking, '')), 100), ''), gewijzigd = now()
   where ronde_id = p_ronde and leerling_id = my_leerling_id();
end $$;

create or replace function public.mentor_plan_in(p_slot uuid, p_leerling uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s slots; v_opmerking text;
begin
  select * into s from slots where id = p_slot;
  if not found then raise exception 'Tijdslot bestaat niet'; end if;
  if s.docent_id <> my_docent_id() and not is_admin() then raise exception 'Dit is niet jouw tijdslot'; end if;
  perform pg_advisory_xact_lock(hashtext('leerling:' || p_leerling));
  perform pg_advisory_xact_lock(hashtext('docent:' || s.docent_id));
  select opmerking into v_opmerking from boekingen where ronde_id = s.ronde_id and leerling_id = p_leerling;
  delete from boekingen where ronde_id = s.ronde_id and leerling_id = p_leerling;
  insert into boekingen (ronde_id, slot_id, leerling_id, opmerking, door_mentor) values (s.ronde_id, s.id, p_leerling, v_opmerking, true);
exception when unique_violation then
  raise exception 'Dit tijdslot is al bezet';
end $$;

-- agenda_feed (zie veiliger-dec-2026.sql): LAST-MODIFIED en SEQUENCE volgen nu gewijzigd in plaats van aangemaakt.
do $w$
declare d text := pg_get_functiondef('public.agenda_feed(uuid)'::regprocedure);
begin
  d := replace(d, 'select b.id, b.aangemaakt, ', 'select b.id, b.gewijzigd, ');
  d := replace(d, 'to_char(r.aangemaakt at time zone', 'to_char(r.gewijzigd at time zone');
  d := replace(d, 'extract(epoch from r.aangemaakt)::bigint % 100000', '(extract(epoch from r.gewijzigd)::bigint - 1700000000)');
  execute d;
end $w$;
