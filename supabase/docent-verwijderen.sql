-- Beheer: docent verwijderen, met tijden en afspraken, in één keer (Klassen & gebruikers → Docenten → Verwijderen).
-- Nodig omdat boekingen.slot_id "on delete restrict" heeft: los verwijderen geeft een fout zodra er afspraken zijn.
-- Die beperking blijft bewust staan: een mentor kan zo nooit per ongeluk een geboekt tijdslot weggooien.
create or replace function beheer_verwijder_docent(p_docent uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Alleen beheerders kunnen docenten verwijderen.'; end if;
  if p_docent = my_docent_id() then raise exception 'Je kunt jezelf niet verwijderen.'; end if;
  perform pg_advisory_xact_lock(hashtext('docent:' || p_docent)); -- zelfde slot als boek(): geen boeking tussendoor
  delete from boekingen b using slots s where s.id = b.slot_id and s.docent_id = p_docent;
  delete from docenten where id = p_docent;
end $$;
revoke all on function beheer_verwijder_docent(uuid) from public, anon;
grant execute on function beheer_verwijder_docent(uuid) to authenticated;
