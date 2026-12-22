import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase.js'
import { dag, dagKey, dagTijd, datumLabel, hhmm, perDag, tijd } from '../lib/fmt.js'
import { download, maakCsv, maakIcs, veiligeCel } from '../lib/files.js'
import { KopieerKnop, Laden, LeerlingLijst, Statistiek, Tabs, useActie, bevestig, bevestigTyp } from '../components/ui.jsx'
import { SCHOOL } from '../config.js'
import { WachtwoordWijzigen } from './Login.jsx'

export default function Mentor({ docent }) {
  const [rondes, setRondes] = useState(null)
  const [rondeId, setRondeId] = useState('')
  const [tab, setTab] = useState('overzicht')

  useEffect(() => {
    supabase.from('rondes').select('*').order('aangemaakt', { ascending: false }).then(({ data }) => {
      setRondes(data || [])
      const eerste = (data || []).find((r) => r.open) || (data || [])[0]
      if (eerste) setRondeId(eerste.id)
    })
  }, [])

  if (!rondes) return <Laden />
  const ronde = rondes.find((r) => r.id === rondeId)

  return (
    <>
      <h1 className="niet-op-papier">Hoi {docent.naam.split(' ')[0]}</h1>
      {!rondes.length && <div className="kaart"><p>Er is nog geen gespreksronde aangemaakt door de beheerder.</p></div>}
      {!!rondes.length && (
        <>
          <label className="inline niet-op-papier">Gespreksronde
            <select value={rondeId} onChange={(e) => setRondeId(e.target.value)}>
              {rondes.map((r) => <option key={r.id} value={r.id}>{r.naam}{r.open ? ' (open)' : ' (dicht)'}</option>)}
            </select>
          </label>
          <Tabs actief={tab} kies={setTab} tabs={[
            ['overzicht', 'Overzicht'], ['beschikbaarheid', 'Tijden'],
            ['inplannen', 'Inplannen'], ['instellingen', 'Info'],
          ]} />
          {ronde && <MentorRonde key={ronde.id + tab} tab={tab} ronde={ronde} docent={docent} />}
        </>
      )}
      {!docent.is_admin && <MijnWachtwoord />}
    </>
  )
}

// Ingelogd met e-mail + wachtwoord? Dan kan de medewerker het tijdelijke wachtwoord hier zelf wijzigen
function MijnWachtwoord() {
  const [metWachtwoord, setMetWachtwoord] = useState(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setMetWachtwoord((data.user?.app_metadata?.providers || []).includes('email')))
  }, [])
  if (!metWachtwoord) return null
  return (
    <div className="mijn-wachtwoord">
      {!open && <button className="link" onClick={() => setOpen(true)}>Mijn wachtwoord wijzigen</button>}
      {open && <WachtwoordWijzigen />}
    </div>
  )
}

function useMentorData(ronde, docent) {
  const [data, setData] = useState(null)
  const laad = useCallback(async () => {
    const [km, slots, dagen] = await Promise.all([
      supabase.from('klas_mentoren').select('klas, docent_id, docenten(naam)'),
      supabase.from('slots').select('*, boekingen(id, opmerking, door_mentor, leerling_id, leerlingen(naam, klas, email))')
        .eq('ronde_id', ronde.id).eq('docent_id', docent.id).order('start'),
      supabase.from('ronde_dagen').select('*').eq('ronde_id', ronde.id).order('datum'),
    ])
    // Even geen verbinding? Houd dan de gegevens op het scherm die er al stonden
    const fout = (...x) => x.some((y) => y.error) && (setData((oud) => oud || 'fout'), true)
    if (fout(km, slots, dagen)) return
    const mijnKlassen = [...new Set((km.data || []).filter((k) => k.docent_id === docent.id).map((k) => k.klas))].sort()
    const collegas = (km.data || []).filter((k) => mijnKlassen.includes(k.klas))
    let leerlingen = []
    let boekingen = []
    let kanNiet = []
    if (mijnKlassen.length) {
      const l = await supabase.from('leerlingen').select('*').in('klas', mijnKlassen).order('naam')
      if (fout(l)) return
      leerlingen = l.data || []
      if (leerlingen.length) {
        const b = await supabase.from('boekingen').select('*, slots(start, eind, docent_id, docenten(naam))')
          .eq('ronde_id', ronde.id).in('leerling_id', leerlingen.map((x) => x.id))
        if (fout(b)) return
        boekingen = b.data || []
        const k = await supabase.from('kan_niet').select('*').eq('ronde_id', ronde.id).in('leerling_id', leerlingen.map((x) => x.id))
        if (fout(k)) return
        kanNiet = k.data || []
      }
    }
    // Duo-mentoren: ook de slots van collega-mentoren van mijn klassen (voor 'Hele klas')
    const andereIds = [...new Set(collegas.map((c) => c.docent_id).filter((id) => id !== docent.id))]
    let klasSlots = []
    if (andereIds.length) {
      const ks = await supabase.from('slots').select('*, docenten(naam), boekingen(id, opmerking, door_mentor, leerling_id, leerlingen(naam, klas, email))')
        .eq('ronde_id', ronde.id).in('docent_id', andereIds).order('start')
      if (fout(ks)) return
      klasSlots = ks.data || []
    }
    setData({ mijnKlassen, collegas, klasSlots, slots: slots.data || [], dagen: dagen.data || [], leerlingen, boekingen, kanNiet })
  }, [ronde.id, docent.id])
  useEffect(() => { laad() }, [laad])
  // Terug op dit tabblad: meteen de laatste stand ophalen
  useEffect(() => {
    const vers = () => { if (!document.hidden) laad() }
    document.addEventListener('visibilitychange', vers)
    return () => document.removeEventListener('visibilitychange', vers)
  }, [laad])
  return [data, laad]
}

function MentorRonde({ tab, ronde, docent }) {
  const [data, laad] = useMentorData(ronde, docent)
  if (!data) return <Laden />
  if (data === 'fout') return <div className="melding fout">De gegevens konden niet worden geladen. <button className="link" onClick={laad}>Opnieuw proberen</button></div>
  if (tab === 'overzicht') return <Overzicht ronde={ronde} docent={docent} data={data} laad={laad} />
  if (tab === 'beschikbaarheid') return <Beschikbaarheid ronde={ronde} docent={docent} data={data} laad={laad} />
  if (tab === 'inplannen') return <Inplannen data={data} laad={laad} />
  return <Instellingen ronde={ronde} docent={docent} data={data} laad={laad} />
}

// ---------------------------------------------------------------- Overzicht
function Overzicht({ ronde, docent, data, laad }) {
  const { bezig, voer, melding } = useActie()
  const geboekt = data.slots.filter((s) => s.boekingen)
  // Welke agenda staat op het scherm? Printen en Excel volgen dezelfde keuze.
  const [wie, setWie] = useState('ik') // 'ik', 'klas' of het id van de duo-collega
  const [alles, setAlles] = useState(false)
  const collegas = [...new Map(data.collegas.filter((c) => c.docent_id !== docent.id).map((c) => [c.docent_id, c.docenten?.naam || ''])).entries()]
  const tijden = [
    ...data.slots.map((s) => ({ ...s, mentor: docent.naam })),
    ...data.klasSlots.map((s) => ({ ...s, mentor: s.docenten?.naam || '' })),
  ].filter((s) => wie === 'klas' || s.docent_id === (wie === 'ik' ? docent.id : wie)).sort((a, b) => a.start.localeCompare(b.start))
  const opLijst = alles ? tijden : tijden.filter((s) => s.boekingen)
  const titel = wie === 'klas' ? `Klas ${data.mijnKlassen.join(', ')}` : wie === 'ik' ? docent.naam : collegas.find(([id]) => id === wie)?.[1]
  const boekingPer = useMemo(() => Object.fromEntries(data.boekingen.map((b) => [b.leerling_id, {
    tekst: `${dag(b.slots.start)} ${tijd(b.slots.start)} · ${b.slots.docenten?.naam || ''}`, opmerking: b.opmerking,
  }])), [data.boekingen])
  const nietIngepland = data.leerlingen.filter((l) => !boekingPer[l.id])
  const kanNietPer = Object.fromEntries(data.kanNiet.map((k) => [k.leerling_id, k]))
  const kanNietLijst = nietIngepland.filter((l) => kanNietPer[l.id])

  function agenda() {
    download(`mol-${ronde.naam}.ics`.replace(/\s+/g, '-'), maakIcs(geboekt.map((s) => ({
      id: s.id, start: s.start, eind: s.eind,
      titel: `MOL: ${s.boekingen.leerlingen.naam} (${s.boekingen.leerlingen.klas})`,
      locatie: s.lokaal ? `Lokaal ${s.lokaal}` : '',
      omschrijving: s.boekingen.opmerking ? `Opmerking: ${s.boekingen.opmerking}` : '',
    }))), 'text/calendar')
  }
  function csv() {
    download(`mol-${titel}.csv`.replace(/\s+/g, '-'), maakCsv([
      ['Dag', 'Start', 'Eind', 'Lokaal', 'Mentor', 'Leerling', 'Klas', 'Opmerking'],
      ...opLijst.map((s) => [dag(s.start), tijd(s.start), tijd(s.eind), s.lokaal || '', s.mentor,
        s.boekingen?.leerlingen.naam || '', s.boekingen?.leerlingen.klas || '', veiligeCel(s.boekingen?.opmerking)]),
    ]), 'text/csv;charset=utf-8')
  }
  async function verzet(van, naar) {
    if (!naar) return
    const bij = naar.docent_id === van.docent_id ? '' : ` bij ${naar.docent_id === docent.id ? 'jou' : collegas.find(([id]) => id === naar.docent_id)?.[1]}`
    if (!await bevestig(`${van.boekingen.leerlingen.naam} verzetten naar ${dagTijd(naar.start)}${bij}? De leerling ziet de nieuwe tijd in het portaal, maar krijgt geen bericht. Laat het dus zelf even weten.`, { knop: 'Verzetten' })) return
    await voer(async () => {
      const { error } = await supabase.rpc('mentor_plan_in', { p_slot: naar.id, p_leerling: van.boekingen.leerling_id })
      if (error) throw error
      await laad()
    }, `Verzet naar ${dagTijd(naar.start)}${bij}.`)
  }
  async function annuleer(b) {
    if (!await bevestig(`Afspraak van ${b.leerlingen.naam} annuleren?`)) return
    await voer(async () => {
      const { error } = await supabase.rpc('mentor_annuleer', { p_boeking: b.id })
      if (error) throw error
      await laad()
    }, 'Afspraak geannuleerd.')
  }

  return (
    <>
      <PrintAgenda ronde={ronde} titel={titel} tijden={opLijst} metMentor={wie === 'klas'} />
      <div className="niet-op-papier">
      <Statistiek items={[
        [data.boekingen.length, 'Ingepland'],
        [kanNietLijst.length, 'Contact nodig'],
        [nietIngepland.length - kanNietLijst.length, 'Niet ingepland'],
        [data.slots.length - geboekt.length, 'Vrije slots'],
      ]} />
      {!!kanNietLijst.length && (
        <div className="melding fout">
          <strong>{kanNietLijst.length} {kanNietLijst.length === 1 ? 'leerling geeft' : 'leerlingen geven'} aan dat geen moment past.</strong> Neem contact op en plan
          in via <em>Inplannen</em>. Je kunt daarvoor ook een extra tijd toevoegen bij <em>Tijden</em>.
        </div>
      )}
      <Wijzigingen data={data} />
      <Uitnodiging ronde={ronde} docent={docent} />
      {melding}
      <div className="kaart">
        <div className="kop-rij">
          <h2>Gespreksagenda</h2>
          <div className="knoppen">
            <button className="secundair" onClick={csv} disabled={!opLijst.length}>Excel (.csv)</button>
            <button className="secundair" onClick={() => window.print()} disabled={!opLijst.length}>Printen</button>
          </div>
        </div>
        <AgendaRaster data={data} docent={docent} collegas={collegas} wie={wie} setWie={setWie} alles={alles} setAlles={setAlles}
          tijden={tijden} bezig={bezig} annuleer={annuleer} verzet={verzet} />
      </div>
      <AgendaKoppeling geboekt={geboekt.length} downloaden={agenda} />
      {!!data.leerlingen.length && (
        <div className="kaart">
          <div className="kop-rij">
            <h2>Mijn leerlingen ({data.boekingen.length}/{data.leerlingen.length})</h2>
          </div>
          <Herinnering ronde={ronde} docent={docent} leerlingen={nietIngepland.filter((l) => !kanNietPer[l.id])} />
          <LeerlingLijst leerlingen={data.leerlingen} boekingPer={boekingPer} kanNietPer={kanNietPer} />
        </div>
      )}
      </div>
    </>
  )
}

// Wat ouders of de duo-collega in mijn agenda hebben veranderd sinds de laatste keer 'Gezien'
const SOORT = {
  geboekt: ['Nieuw', 'badge groen'], verzet: ['Verzet', 'badge'], overgezet: ['Naar collega', 'badge'],
  geannuleerd: ['Geannuleerd', 'badge rood'], opmerking: ['Opmerking', 'badge'],
}
function Wijzigingen({ data }) {
  const [lijst, setLijst] = useState([])
  const [alle, setAlle] = useState(false)
  const { bezig, voer, melding } = useActie()
  const laad = useCallback(async () => {
    const { data: d, error } = await supabase.rpc('mijn_wijzigingen')
    if (!error) setLijst(d || [])
  }, [])
  useEffect(() => { laad() }, [data, laad]) // ververst mee met de agenda
  if (!lijst.length) return null
  const kort = (t) => `${dag(t)} ${tijd(t)}`
  const wat = (w) => ({
    geboekt: () => kort(w.naar),
    verzet: () => `van ${kort(w.van)} naar ${kort(w.naar)}`,
    overgezet: () => `naar ${w.naar_mentor || 'een collega'}, ${kort(w.naar)} (was ${kort(w.van)})`,
    geannuleerd: () => `was ${kort(w.van)}`,
    opmerking: () => `gewijzigd bij ${kort(w.naar)}`,
  })[w.soort]()
  const gezien = () => voer(async () => {
    const { error } = await supabase.rpc('wijzigingen_gezien', { p_tot: lijst[0].id })
    if (error) throw error
    await laad()
  })
  return (
    <div className="kaart wijzigingen">
      <div className="kop-rij">
        <h2>Nieuw in je agenda ({lijst.length === 100 ? '100+' : lijst.length})</h2>
        <button className="secundair klein-knop" onClick={gezien} disabled={bezig}>Gezien ✓</button>
      </div>
      {melding}
      <ul className="lijst">
        {(alle ? lijst : lijst.slice(0, 5)).map((w) => (
          <li key={w.id}>
            <div>
              <strong>{w.leerling}</strong> <span className="zacht klein">{w.klas}</span>
              <div className="klein">{wat(w)}{w.door ? ` · door ${w.door}` : ''}</div>
            </div>
            <span className={SOORT[w.soort][1]}>{SOORT[w.soort][0]}</span>
          </li>
        ))}
      </ul>
      {lijst.length > 5 && <button className="link" onClick={() => setAlle(!alle)}>{alle ? 'Minder tonen' : `Toon alle ${lijst.length}`}</button>}
    </div>
  )
}

// Herinnering voor ouders die nog niets hebben gekozen: eerst de adressen, dan de tekst
function Herinnering({ ronde, docent, leerlingen }) {
  const [open, setOpen] = useState(false)
  if (!leerlingen.length) return null
  const dicht = !ronde.open || (ronde.inschrijven_tot && new Date(ronde.inschrijven_tot) < new Date())
  const site = window.location.origin + window.location.pathname
  const tekst = `Beste leerling en ouder(s)/verzorger(s),

Voor het MOL-gesprek (mentor, ouder(s)/verzorger(s) en leerling) is nog geen moment gekozen. Dit gesprek is verplicht.

${dicht ? 'Inschrijven via de website kan niet meer. Neem daarom contact met mij op, dan plannen we samen een moment.'
    : `Kies een moment via ${site}
${SCHOOL.microsoft ? 'Log in met het schoolaccount van de leerling.' : 'Log in met de persoonlijke inlogcode. Code kwijt? Laat het mij weten.'}
${ronde.inschrijven_tot ? `\nInschrijven kan tot ${dagTijd(ronde.inschrijven_tot)}.\n` : ''}
Past geen van de momenten? Geef dat dan aan op dezelfde website; ik neem daarna contact op.`}

Met vriendelijke groet,

${mentorNaam(docent)}
Mentor`
  return (
    <div className="herinnering">
      <strong>Herinnering sturen aan {leerlingen.length} {leerlingen.length === 1 ? 'leerling' : 'leerlingen'} zonder afspraak</strong>
      <div className="knoppen">
        <KopieerKnop tekst={leerlingen.map((l) => l.email).join('; ')} label="1. E-mails kopiëren" />
        <KopieerKnop tekst={tekst} label="2. Tekst kopiëren" />
        <button className="link" onClick={() => setOpen(!open)}>{open ? 'Tekst verbergen' : 'Tekst bekijken'}</button>
      </div>
      <p className="zacht klein">Plak de adressen in Outlook bij <strong>BCC</strong>, zodat niemand elkaars adres ziet. Wie “geen moment past” heeft gemeld, staat er niet bij: die bel of mail je zelf.</p>
      {open && <div className="uitnodiging">{tekst}</div>}
    </div>
  )
}

// Gespreksagenda: per dag een lijst. Bij een duo ook de agenda van de collega of de hele klas.
const MENTOR_KLEUREN = ['#5a2a68', '#0f766e', '#b45309', '#1d4ed8']
const voornaam = (naam) => (naam || '').split(' ')[0]
function AgendaRaster({ data, docent, collegas, wie, setWie, alles, setAlles, tijden, bezig, annuleer, verzet }) {
  const [dicht, setDicht] = useState({})
  const [open, setOpen] = useState(null)
  const [nu, setNu] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNu(Date.now()), 60000); return () => clearInterval(t) }, [])
  const duo = collegas.length > 0
  const mentoren = [[docent.id, docent.naam], ...collegas]
  const kleur = (id) => MENTOR_KLEUREN[Math.max(0, mentoren.findIndex(([m]) => m === id)) % MENTOR_KLEUREN.length]
  // Vrije tijden om naar te verzetten: eerst de eigen tijden, dan die van de duo-collega
  const vrij = [...data.slots, ...data.klasSlots].filter((s) => !s.boekingen && new Date(s.start) > nu)
  const vrijPer = mentoren.map(([id, naam]) => [id, naam, vrij.filter((s) => s.docent_id === id)]).filter(([, , l]) => l.length)
  // Op de gespreksdag zelf: laat zien welk gesprek bezig is of als volgende komt
  const vandaag = tijden.filter((s) => s.boekingen && dagKey(s.start) === dagKey(nu))
  const volgende = vandaag.map((s) => s.start).filter((t) => new Date(t) > nu).sort()[0]
  const stand = (s) => {
    if (!s.boekingen || dagKey(s.start) !== dagKey(nu)) return ''
    if (new Date(s.eind) <= nu) return 'voorbij'
    if (new Date(s.start) <= nu) return 'nu'
    return s.start === volgende ? 'volgende' : ''
  }
  return (
    <>
      <div className="raster-opties">
        {duo && (
          <div className="segment">
            {[['ik', 'Mijn afspraken'], ...collegas.map(([id, naam]) => [id, voornaam(naam)]), ['klas', 'Hele klas']].map(([id, label]) => (
              <button key={id} className={wie === id ? 'actief' : ''} aria-pressed={wie === id} onClick={() => { setWie(id); setOpen(null) }}>{label}</button>
            ))}
          </div>
        )}
        <label className="schakel klein"><input type="checkbox" checked={alles} onChange={(e) => setAlles(e.target.checked)} /> Toon ook vrije tijden</label>
      </div>
      {wie === 'klas' && (
        <p className="tellers">
          {mentoren.map(([id, naam]) => (
            <span key={id}><i style={{ background: kleur(id) }} /> {naam}: {data.boekingen.filter((b) => b.slots?.docent_id === id).length}</span>
          ))}
          <span>Niet ingepland: {data.leerlingen.length - data.boekingen.length}</span>
        </p>
      )}
      {!tijden.length && <p className="zacht">{wie === 'ik' ? 'Je hebt nog geen gesprekstijden. Voeg ze toe bij Tijden.' : 'Hier zijn nog geen gesprekstijden ingevuld.'}</p>}
      <div className="raster-dagen">
        {perDag(tijden).map(([k, lijst]) => {
          const bezet = lijst.filter((s) => s.boekingen).length
          const toon = alles ? lijst : lijst.filter((s) => s.boekingen)
          return (
            <div key={k} className="dag-blok">
              <button className="dag-kop" aria-expanded={!dicht[k]} onClick={() => setDicht({ ...dicht, [k]: !dicht[k] })}>
                <span>{dicht[k] ? '▸' : '▾'} {dag(lijst[0].start)}</span>
                <span className="zacht klein">{bezet} van {lijst.length} bezet</span>
              </button>
              {!dicht[k] && (
                <ul className="gesprekken">
                  {!toon.length && <li className="zacht klein">Nog geen afspraken</li>}
                  {toon.map((s) => {
                    const b = s.boekingen
                    if (!b) return <li key={s.id} className="gesprek vrij"><span className="tijd">{tijd(s.start)}</span> vrij{wie === 'klas' ? ` · ${voornaam(s.mentor)}` : ''}</li>
                    const st = stand(s)
                    return (
                      <li key={s.id} className={`gesprek ${st}`} style={{ borderLeftColor: kleur(s.docent_id) }}>
                        <button className="gesprek-rij" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)}>
                          <span className="tijd">{tijd(s.start)}</span>
                          <span className="groei">
                            <strong>{b.leerlingen.naam}</strong> <span className="zacht klein">{b.leerlingen.klas}</span>
                            {st === 'nu' && <span className="badge groen">Nu</span>}
                            {st === 'volgende' && <span className="badge">Volgende</span>}
                            {b.opmerking && <span className="gesprek-opm">“{b.opmerking}”</span>}
                          </span>
                          <span className="zacht klein gesprek-plek">{s.lokaal || ''}{wie === 'klas' && <span>{voornaam(s.mentor)}</span>}</span>
                        </button>
                        {open === s.id && (
                          <div className="blok-details">
                            {tijd(s.start)}–{tijd(s.eind)}{s.lokaal ? ` · lokaal ${s.lokaal}` : ''} · {s.mentor}
                            {b.door_mentor && <span className="label">door mentor ingepland</span>}
                            <div className="gesprek-acties">
                              {!!vrij.length && (
                                <select aria-label="Verzetten naar een andere tijd" value="" disabled={bezig}
                                  onChange={(e) => verzet(s, vrij.find((v) => v.id === e.target.value))}>
                                  <option value="">Verzetten naar…</option>
                                  {vrijPer.map(([id, naam, l]) => (
                                    <optgroup key={id} label={id === docent.id ? 'Mijn tijden' : naam}>
                                      {l.map((v) => <option key={v.id} value={v.id}>{dag(v.start)} {tijd(v.start)}{v.lokaal ? ` · ${v.lokaal}` : ''}</option>)}
                                    </optgroup>
                                  ))}
                                </select>
                              )}
                              {s.docent_id === docent.id && <button className="link" disabled={bezig} onClick={() => annuleer(b)}>Annuleren</button>}
                            </div>
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}

// Alleen op papier: nette tabel per dag, met dezelfde keuze als op het scherm
function PrintAgenda({ ronde, titel, tijden, metMentor }) {
  return (
    <div className="alleen-print">
      <h1>{ronde.naam}</h1>
      <p>{titel}</p>
      {!tijden.length && <p>Nog geen afspraken.</p>}
      {perDag(tijden).map(([k, lijst]) => (
        <section key={k}>
          <h2>{dag(lijst[0].start)}</h2>
          <table className="tabel">
            <thead><tr><th>Tijd</th><th>Leerling</th><th>Klas</th>{metMentor && <th>Mentor</th>}<th>Lokaal</th><th>Opmerking</th></tr></thead>
            <tbody>
              {lijst.map((s) => (
                <tr key={s.id}>
                  <td className="tijd">{tijd(s.start)}–{tijd(s.eind)}</td>
                  <td>{s.boekingen?.leerlingen.naam || 'vrij'}</td>
                  <td>{s.boekingen?.leerlingen.klas || ''}</td>
                  {metMentor && <td>{s.mentor}</td>}
                  <td>{s.lokaal || ''}</td>
                  <td>{s.boekingen?.opmerking || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  )
}

// ---------------------------------------------------------- Beschikbaarheid
// Naam voor leerlingen/ouders: ingestelde naam, anders voorletter + achternaam (zelfde als mentor_naam() in de database)
const mentorNaam = (d) => d.weergavenaam || (d.naam.includes(' ') ? `${d.naam[0].toUpperCase()}. ${d.naam.slice(d.naam.indexOf(' ') + 1)}` : d.naam)

const minuten = (t) => { const [h, m] = String(t || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0) }

function Beschikbaarheid({ ronde, docent, data, laad }) {
  const { bezig, voer, melding, setBericht } = useActie()
  const [form, setForm] = useState({
    datum: '', van: '', tot: '', duur: SCHOOL.standaardDuur, pauzeNa: 0, pauzeMin: 15, lokaal: data.slots.at(-1)?.lokaal || '',
    eetVan: SCHOOL.eetpauze?.[0] || '', eetTot: SCHOOL.eetpauze?.[1] || '',
  })
  const zet = (k) => (e) => { setBericht(null); setForm({ ...form, [k]: e.target.value }) }
  const dagInfo = data.dagen.find((d) => d.datum === form.datum)
  const [lokalen, setLokalen] = useState([]) // [{naam, capaciteit}]
  const [lokaalAnders, setLokaalAnders] = useState(false) // zelf een lokaal typen dat niet in de lijst staat
  useEffect(() => {
    supabase.from('lokalen').select('naam, capaciteit').order('volgorde').order('naam').then(({ data: d }) => {
      setLokalen(d || [])
      if (form.lokaal && !(d || []).some((x) => x.naam === form.lokaal)) setLokaalAnders(true)
    })
  }, []) // eslint-disable-line

  // Alle tijden met een lokaal in deze ronde (ook van andere mentoren), om de bezetting te tonen
  const [lokaalSlots, setLokaalSlots] = useState([])
  const laadBezetting = useCallback(async () => {
    const { data: d } = await supabase.from('slots').select('start, eind, lokaal, docent_id, docenten(naam, weergavenaam)')
      .eq('ronde_id', ronde.id).not('lokaal', 'is', null)
    setLokaalSlots(d || [])
  }, [ronde.id])
  useEffect(() => { laadBezetting() }, [laadBezetting])

  function kiesDag(e) {
    const d = data.dagen.find((x) => x.datum === e.target.value)
    setForm({ ...form, datum: e.target.value, van: hhmm(d?.van), tot: hhmm(d?.tot) })
  }

  // De delen waarin tijden gemaakt worden (vóór en na de eetpauze)
  const van = hhmm(form.van)
  const tot = hhmm(form.tot)
  const eet = form.eetVan && form.eetTot && form.eetVan < form.eetTot && form.eetVan < tot && form.eetTot > van
  const delen = !van || !tot ? [] : eet
    ? [[van, form.eetVan < van ? van : form.eetVan], [form.eetTot > tot ? tot : form.eetTot, tot]].filter(([a, b]) => a < b)
    : [[van, tot]]

  // Zelfde rekenwijze als genereer_slots: de tijden die gemaakt zouden worden, in minuten
  const kandidaten = useMemo(() => {
    const uit = []
    const duur = +form.duur
    if (!form.datum || !(duur >= 5)) return uit
    for (const [a, b] of delen) {
      let t = minuten(a)
      let n = 0
      while (t + duur <= minuten(b)) {
        uit.push([t, t + duur])
        n += 1
        t += duur
        if (+form.pauzeNa > 0 && n % +form.pauzeNa === 0) t += +form.pauzeMin || 0
      }
    }
    return uit
  }, [form.datum, form.duur, form.pauzeNa, form.pauzeMin, JSON.stringify(delen)]) // eslint-disable-line

  // Bezetting per lokaal op de gekozen dag, binnen de gekozen tijden
  const opDag = lokaalSlots.filter((s) => dagKey(s.start) === form.datum)
    .map((s) => ({ ...s, a: minuten(tijd(s.start)), b: minuten(tijd(s.eind)) }))
  function bezetting(naam) {
    const cap = lokalen.find((l) => l.naam.toLowerCase() === naam.toLowerCase())?.capaciteit ?? 2
    const hier = opDag.filter((s) => s.lokaal.toLowerCase() === naam.toLowerCase())
    const tellingen = kandidaten.map(([a, b]) => hier.filter((s) => s.a < b && s.b > a).length)
    const vol = tellingen.filter((n) => n >= cap).length
    return { cap, vol, totaal: kandidaten.length, piek: Math.max(0, ...tellingen), hier }
  }
  function lokaalLabel(naam) {
    if (!kandidaten.length) return naam
    const b = bezetting(naam)
    if (b.vol === b.totaal) return `${naam} — vol`
    if (b.vol) return `${naam} — deels vol (${b.vol} van ${b.totaal} tijden)`
    return b.piek ? `${naam} — ${b.piek}/${b.cap} in gebruik` : `${naam} — vrij (0/${b.cap})`
  }
  // Wie het gekozen lokaal die dag gebruikt (per docent eerste–laatste tijd)
  const gebruikers = (() => {
    if (!form.lokaal || !form.datum) return []
    const per = {}
    for (const s of opDag.filter((x) => x.lokaal.toLowerCase() === form.lokaal.toLowerCase())) {
      const p = per[s.docent_id] ??= { naam: s.docenten ? mentorNaam(s.docenten) : '?', a: s.start, b: s.eind, zelf: s.docent_id === docent.id }
      if (s.start < p.a) p.a = s.start
      if (s.eind > p.b) p.b = s.eind
    }
    return Object.values(per).sort((x, y) => x.a.localeCompare(y.a))
  })()

  async function maak(e) {
    e.preventDefault()
    const verwacht = kandidaten.length
    await voer(async () => {
      let n = 0
      for (const [a, b] of delen) {
        const { data: m, error } = await supabase.rpc('genereer_slots', {
          p_ronde: ronde.id, p_datum: form.datum, p_van: a, p_tot: b,
          p_duur: +form.duur, p_pauze_na: +form.pauzeNa || 0, p_pauze_min: +form.pauzeMin || 0,
          p_lokaal: form.lokaal || null,
        })
        if (error) throw error
        n += m || 0
      }
      await Promise.all([laad(), laadBezetting()])
      const alBezet = data.slots.some((s) => dagKey(s.start) === form.datum && tijd(s.start) < tot && tijd(s.eind) > van)
      const reden = alBezet && form.lokaal ? 'je had daar al tijden, of het lokaal was vol'
        : alBezet ? 'je had daar al tijden' : `lokaal ${form.lokaal} was op die tijden vol`
      if (n === 0) {
        throw new Error(alBezet
          ? `Er zijn geen nieuwe tijdslots gemaakt: je hebt op ${datumLabel(form.datum)} al tijden in dit tijdvak. Verwijder die eerst hieronder, of kies andere tijden.`
          : `Er zijn geen nieuwe tijdslots gemaakt: lokaal ${form.lokaal} is op die tijden al vol. Kies een ander lokaal.`)
      }
      if (n < verwacht) throw new Error(`${n} van de ${verwacht} tijden gemaakt; ${verwacht - n} overgeslagen (${reden}).`)
    }, `${kandidaten.length} tijdslots toegevoegd${eet ? ` (eetpauze ${form.eetVan}–${form.eetTot} vrijgehouden)` : ''}.`)
  }

  async function verwijder(ids) {
    if (!await bevestig(ids.length > 1 ? `${ids.length} vrije tijdslots verwijderen?` : 'Dit tijdslot verwijderen?')) return
    await voer(async () => {
      const { error } = await supabase.from('slots').delete().in('id', ids)
      if (error) throw error
      await Promise.all([laad(), laadBezetting()])
    })
  }

  return (
    <>
      <form className="kaart" onSubmit={maak}>
        <h2>Gesprekstijden toevoegen</h2>
        {!data.dagen.length && <p className="zacht">De beheerder heeft nog geen gespreksdagen ingesteld.</p>}
        <label>Dag
          <select value={form.datum} onChange={kiesDag} required>
            <option value="">Kies een dag</option>
            {data.dagen.map((d) => (
              <option key={d.id} value={d.datum}>{datumLabel(d.datum)} ({hhmm(d.van)}–{hhmm(d.tot)})</option>
            ))}
          </select>
        </label>
        <div className="raster2">
          <label>Van<input type="time" step="300" value={form.van} min={hhmm(dagInfo?.van)} max={hhmm(dagInfo?.tot)} onChange={zet('van')} required /></label>
          <label>Tot<input type="time" step="300" value={form.tot} min={hhmm(dagInfo?.van)} max={hhmm(dagInfo?.tot)} onChange={zet('tot')} required /></label>
          <label>Minuten per gesprek<input type="number" min="5" max="120" step="5" value={form.duur} onChange={zet('duur')} required /></label>
          <label>Lokaal
            <select value={lokaalAnders ? '__anders' : form.lokaal} onChange={(e) => {
              setBericht(null)
              if (e.target.value === '__anders') { setLokaalAnders(true); setForm({ ...form, lokaal: '' }) }
              else { setLokaalAnders(false); setForm({ ...form, lokaal: e.target.value }) }
            }}>
              <option value="">Geen lokaal</option>
              {lokalen.map((l) => {
                const b = kandidaten.length ? bezetting(l.naam) : null
                return <option key={l.naam} value={l.naam} disabled={!!b && b.vol === b.totaal && l.naam !== form.lokaal}>{lokaalLabel(l.naam)}</option>
              })}
              <option value="__anders">Ander lokaal…</option>
            </select>
            {lokaalAnders && <input value={form.lokaal} onChange={zet('lokaal')} placeholder="Typ het lokaal" maxLength={20} autoFocus />}
            {!kandidaten.length && <span className="zacht klein">Kies eerst een dag en tijden; dan zie je per lokaal hoe vol het is.</span>}
            {form.lokaal && kandidaten.length > 0 && (
              <span className={bezetting(form.lokaal).vol ? 'waarschuwing klein' : 'zacht klein'}>
                {lokaalLabel(form.lokaal).replace(`${form.lokaal} — `, `${form.lokaal}: `)}
                {gebruikers.length ? ` · die dag in gebruik door ${gebruikers.map((g) => `${g.zelf ? 'jou' : g.naam} ${tijd(g.a)}–${tijd(g.b)}`).join(', ')}` : ''}
              </span>
            )}
          </label>
          <label>Pauze na elke … gesprekken<input type="number" min="0" value={form.pauzeNa} onChange={zet('pauzeNa')} /></label>
          <label>Pauze (minuten)<input type="number" min="0" step="5" value={form.pauzeMin} onChange={zet('pauzeMin')} /></label>
          <label>Eetpauze van<input type="time" step="300" value={form.eetVan} onChange={zet('eetVan')} /></label>
          <label>Eetpauze tot<input type="time" step="300" value={form.eetTot} onChange={zet('eetTot')} /></label>
        </div>
        <p className="zacht klein">Zet 0 bij ‘pauze na’ voor geen korte pauzes. Maak de eetpauze leeg als je die niet wilt; in de eetpauze worden geen gesprekken gepland.</p>
        {melding}
        <button type="submit" disabled={bezig || !form.datum}>Tijdslots maken</button>
      </form>

      {perDag(data.slots).map(([k, lijst]) => {
        const vrij = lijst.filter((s) => !s.boekingen).map((s) => s.id)
        return (
          <div key={k} className="kaart">
            <div className="kop-rij">
              <h3>{dag(lijst[0].start)}</h3>
              {vrij.length > 1 && <button className="link" onClick={() => verwijder(vrij)}>Alle vrije slots verwijderen</button>}
            </div>
            <ul className="agenda compact">
              {lijst.map((s) => (
                <li key={s.id}>
                  <span className="tijd">{tijd(s.start)}–{tijd(s.eind)}</span>
                  <span className="groei">
                    {s.boekingen ? <span className="label ok">{s.boekingen.leerlingen.naam}</span> : <span className="zacht">vrij</span>}
                    {s.lokaal && <span className="zacht klein"> · {s.lokaal}</span>}
                  </span>
                  {!s.boekingen && <button className="link" aria-label="Verwijderen" onClick={() => verwijder([s.id])}>✕</button>}
                </li>
              ))}
            </ul>
          </div>
        )
      })}
    </>
  )
}

// ----------------------------------------------------------------- Inplannen
function Inplannen({ data, laad }) {
  const { bezig, voer, melding } = useActie()
  const [zoek, setZoek] = useState('')
  const [resultaten, setResultaten] = useState(null) // null = niet gezocht
  const [leerling, setLeerling] = useState('')
  const [slot, setSlot] = useState('')
  const geboekt = new Set(data.boekingen.map((b) => b.leerling_id))
  // Na zoeken: alleen de zoekresultaten. Anders: eigen klas, niet-ingeplande leerlingen eerst
  const keuzes = resultaten ?? [...data.leerlingen].sort((a, b) => geboekt.has(a.id) - geboekt.has(b.id))
  const vrij = data.slots.filter((s) => !s.boekingen)

  async function zoeken(e) {
    e.preventDefault()
    const t = zoek.trim().replace(/[,()*%]/g, ' ').trim()
    if (t.length < 2) { setResultaten(null); return }
    const q = `%${t}%`
    const { data: r } = await supabase.from('leerlingen').select('*').or(`naam.ilike.${q},klas.ilike.${q},email.ilike.${q}`).order('naam').limit(30)
    setResultaten(r || [])
    setLeerling(r?.length ? r[0].id : '')
  }

  async function plan(e) {
    e.preventDefault()
    await voer(async () => {
      const { error } = await supabase.rpc('mentor_plan_in', { p_slot: slot, p_leerling: leerling })
      if (error) throw error
      setSlot('')
      setLeerling('')
      await laad()
    }, 'Leerling ingepland. De leerling ziet de afspraak in het portaal.')
  }

  return (
    <form className="kaart" onSubmit={plan}>
      <h2>Leerling direct inplannen</h2>
      <p className="zacht">Voor leerlingen die je zeker wilt spreken. De leerling ziet de afspraak en kan die zolang de inschrijving open is nog zelf verplaatsen of annuleren.
        Een bestaande afspraak van de leerling wordt vervangen.</p>
      <div className="zoekrij">
        <input placeholder="Zoek leerling op naam, klas of e-mail (ook buiten je klas)" value={zoek}
          onChange={(e) => { setZoek(e.target.value); if (!e.target.value.trim()) setResultaten(null) }}
          onKeyDown={(e) => { if (e.key === 'Enter') zoeken(e) }} />
        <button type="button" className="secundair" onClick={zoeken}>Zoeken</button>
      </div>
      {resultaten && (
        <p className={resultaten.length ? 'zacht klein' : 'waarschuwing klein'}>
          {resultaten.length ? `${resultaten.length} leerling${resultaten.length === 1 ? '' : 'en'} gevonden: kies hieronder.` : `Geen leerling gevonden voor “${zoek.trim()}”.`}
          {' '}<button type="button" className="link" onClick={() => { setZoek(''); setResultaten(null); setLeerling('') }}>Toon mijn klas</button>
        </p>
      )}
      <label>Leerling
        <select value={leerling} onChange={(e) => setLeerling(e.target.value)} required>
          <option value="">Kies leerling</option>
          {keuzes.map((l) => <option key={l.id} value={l.id}>{l.naam} ({l.klas}){geboekt.has(l.id) ? ' – al ingepland' : ''}</option>)}
        </select>
      </label>
      <label>Tijdslot
        <select value={slot} onChange={(e) => setSlot(e.target.value)} required>
          <option value="">Kies tijdslot</option>
          {vrij.map((s) => <option key={s.id} value={s.id}>{dag(s.start)} {tijd(s.start)}{s.lokaal ? ` · ${s.lokaal}` : ''}</option>)}
        </select>
      </label>
      {!vrij.length && <p className="zacht">Je hebt geen vrije tijdslots. Voeg eerst beschikbaarheid toe.</p>}
      {melding}
      <button type="submit" disabled={bezig || !slot || !leerling}>Inplannen</button>
    </form>
  )
}

// -------------------------------------------------------------- Instellingen
function Instellingen({ ronde, docent, data, laad }) {
  const info = useActie()
  const [tekst, setTekst] = useState('')
  useEffect(() => {
    supabase.from('mentor_info').select('tekst').eq('ronde_id', ronde.id).eq('docent_id', docent.id).maybeSingle()
      .then(({ data: d }) => setTekst(d?.tekst || ''))
  }, [ronde.id, docent.id])

  async function bewaar(e) {
    e.preventDefault()
    await info.voer(async () => {
      const { error } = await supabase.from('mentor_info').upsert({ ronde_id: ronde.id, docent_id: docent.id, tekst })
      if (error) throw error
    }, 'Informatie opgeslagen.')
  }

  // Naam zoals leerlingen en ouders die zien, bijv. "Dhr. Bonte"
  const naamActie = useActie()
  const [weergave, setWeergave] = useState(docent.weergavenaam || '')
  async function bewaarNaam(e) {
    e.preventDefault()
    await naamActie.voer(async () => {
      const { error } = await supabase.rpc('zet_weergavenaam', { p_naam: weergave })
      if (error) throw error
      docent.weergavenaam = weergave.trim() || null
    }, 'Naam opgeslagen.')
  }

  return (
    <>
      <form className="kaart" onSubmit={bewaarNaam}>
        <h2>Je naam voor leerlingen en ouders</h2>
        <p className="zacht">Zo sta je in het portaal bij “Kies een moment”, bij de afspraak en onder je informatie.
          Leeg laten = {mentorNaam({ ...docent, weergavenaam: null })}.</p>
        <div className="zoekrij">
          <input value={weergave} onChange={(e) => setWeergave(e.target.value)} maxLength={40} placeholder={`Bijv. Dhr. ${docent.naam.split(' ').slice(-1)[0]} of Mevr. ${docent.naam.split(' ').slice(-1)[0]}`} />
          <button type="submit" disabled={naamActie.bezig || weergave === (docent.weergavenaam || '')}>Opslaan</button>
        </div>
        {naamActie.melding}
      </form>
      <form className="kaart" onSubmit={bewaar}>
        <h2>Informatie voor leerling en ouder(s)/verzorger(s)</h2>
        <p className="zacht">Dit ziet de leerling met ouder(s)/verzorger(s) na het inloggen, bijvoorbeeld waar het gesprek is en wat er voorbereid kan worden.
          Bij een duo-mentoraat ziet de leerling de berichten van beide mentoren onder elkaar, elk met de naam eronder.</p>
        <textarea rows={5} maxLength={1000} value={tekst} onChange={(e) => setTekst(e.target.value)}
          placeholder="Bijv. Het gesprek duurt 20 minuten en vindt plaats in lokaal M101. Neemt u het laatste rapport mee?" />
        {info.melding}
        <button type="submit" disabled={info.bezig}>Opslaan</button>
      </form>
      {data.mijnKlassen.map((k) => (
        <KlasInstelling key={k} klas={k} ronde={ronde} data={data} laad={laad} />
      ))}
    </>
  )
}

function KlasInstelling({ klas, ronde, data, laad }) {
  const { bezig, voer, melding } = useActie()
  const mentoren = data.collegas.filter((c) => c.klas === klas)
  const leerlingen = data.leerlingen.filter((l) => l.klas === klas)
  const [inst, setInst] = useState({ modus: 'vrij', max_per_mentor: '' })
  const [toew, setToew] = useState({})

  const laadKlas = useCallback(async () => {
    const [i, t] = await Promise.all([
      supabase.from('klas_instelling').select('*').eq('ronde_id', ronde.id).eq('klas', klas).maybeSingle(),
      supabase.from('toewijzing').select('*').eq('ronde_id', ronde.id).in('leerling_id', leerlingen.map((l) => l.id)),
    ])
    if (i.data) setInst({ modus: i.data.modus, max_per_mentor: i.data.max_per_mentor ?? '' })
    setToew(Object.fromEntries((t.data || []).map((x) => [x.leerling_id, x.docent_id])))
  }, [ronde.id, klas, leerlingen.length]) // eslint-disable-line
  useEffect(() => { laadKlas() }, [laadKlas])

  if (mentoren.length < 2) {
    return (
      <div className="kaart">
        <h3>Klas {klas}</h3>
        <p className="zacht">{leerlingen.length} leerlingen · jij bent de enige mentor. Alle leerlingen zien jouw tijden.</p>
      </div>
    )
  }

  async function bewaar() {
    await voer(async () => {
      const { error } = await supabase.from('klas_instelling').upsert({
        ronde_id: ronde.id, klas, modus: inst.modus,
        max_per_mentor: inst.modus === 'vrij' && inst.max_per_mentor ? +inst.max_per_mentor : null,
      })
      if (error) throw error
      await laad()
    }, 'Instelling opgeslagen.')
  }

  async function verdeelAlfabet() {
    if (!await bevestig('Leerlingen op alfabet verdelen over de mentoren? Bestaande verdeling wordt overschreven.')) return
    const gesorteerd = [...leerlingen].sort((a, b) => a.naam.localeCompare(b.naam))
    const per = Math.ceil(gesorteerd.length / mentoren.length)
    const rijen = gesorteerd.map((l, i) => ({ ronde_id: ronde.id, leerling_id: l.id, docent_id: mentoren[Math.floor(i / per)].docent_id }))
    await voer(async () => {
      const { error } = await supabase.from('toewijzing').upsert(rijen)
      if (error) throw error
      await laadKlas()
    }, 'Leerlingen verdeeld.')
  }

  async function wijs(leerlingId, docentId) {
    await voer(async () => {
      const { error } = await supabase.from('toewijzing').upsert({ ronde_id: ronde.id, leerling_id: leerlingId, docent_id: docentId })
      if (error) throw error
      setToew({ ...toew, [leerlingId]: docentId })
    })
  }

  const telling = mentoren.map((m) => [m.docenten?.naam, Object.values(toew).filter((d) => d === m.docent_id).length])

  return (
    <div className="kaart">
      <h3>Klas {klas} · duo-mentoraat</h3>
      <p className="zacht">Mentoren: {mentoren.map((m) => m.docenten?.naam).join(' en ')} · {leerlingen.length} leerlingen</p>
      <div className="keuzes">
        <label className="radio"><input type="radio" checked={inst.modus === 'vrij'} onChange={() => setInst({ ...inst, modus: 'vrij' })} />
          <span><strong>Vrije keuze</strong> — de leerling kiest een mentor. Stel een maximum in om het eerlijk te verdelen.</span></label>
        <label className="radio"><input type="radio" checked={inst.modus === 'verdelen'} onChange={() => setInst({ ...inst, modus: 'verdelen' })} />
          <span><strong>Verdelen</strong> — elke leerling ziet één vaste mentor.</span></label>
        <p className="zacht klein">Voeren jullie de gesprekken samen? Kies vrije keuze en laat één van jullie de tijden invullen.</p>
      </div>
      {inst.modus === 'vrij' && (
        <label className="inline">Maximum leerlingen per mentor
          <input type="number" min="1" value={inst.max_per_mentor} placeholder={String(Math.ceil(leerlingen.length / 2) + 2)}
            onChange={(e) => setInst({ ...inst, max_per_mentor: e.target.value })} />
        </label>
      )}
      {melding}
      <button onClick={bewaar} disabled={bezig}>Opslaan</button>

      {inst.modus === 'verdelen' && (
        <div className="verdeling">
          <div className="kop-rij">
            <span className="zacht">{telling.map(([n, c]) => `${n}: ${c}`).join(' · ')}</span>
            <button className="secundair" onClick={verdeelAlfabet} disabled={bezig}>Verdeel op alfabet</button>
          </div>
          <ul className="lijst">
            {leerlingen.map((l) => (
              <li key={l.id}>
                <span>{l.naam}</span>
                <select value={toew[l.id] || ''} onChange={(e) => wijs(l.id, e.target.value)}>
                  <option value="" disabled>Kies mentor</option>
                  {mentoren.map((m) => <option key={m.docent_id} value={m.docent_id}>{m.docenten?.naam}</option>)}
                </select>
              </li>
            ))}
          </ul>
          <p className="zacht klein">Leerlingen zonder toewijzing zien beide mentoren.</p>
        </div>
      )}
    </div>
  )
}

// --------------------------------------------------- Agenda-koppeling Outlook
function AgendaKoppeling({ geboekt, downloaden }) {
  // De link is geheim: alleen de docent zelf kan hem ophalen (zie supabase/veiliger-dec-2026.sql)
  const [token, setToken] = useState(null)
  const [stand, setStand] = useState(null) // null = bezig, getal = aantal afspraken in de link, 'fout'
  const [open, setOpen] = useState(false)
  const url = `${import.meta.env.VITE_SUPABASE_URL}/rest/v1/rpc/agenda_feed?token=${token}&apikey=${import.meta.env.VITE_SUPABASE_ANON_KEY}`
  useEffect(() => {
    supabase.rpc('mijn_agenda_link').then(({ data }) => { setToken(data || null); if (!data) setStand('fout') })
  }, [])
  // Haal de link op zoals Outlook dat doet: zo ziet de docent meteen of hij werkt
  useEffect(() => {
    if (!token) return
    let weg = false
    setStand(null)
    fetch(url, { cache: 'no-store' })
      .then(async (r) => { if (!r.ok) throw new Error(); return (await r.text()).split('BEGIN:VEVENT').length - 1 })
      .then((n) => { if (!weg) setStand(n) }, () => { if (!weg) setStand('fout') })
    return () => { weg = true }
  }, [token, geboekt]) // eslint-disable-line
  async function nieuw() {
    if (!await bevestig('Nieuwe link maken? De oude link werkt dan niet meer; je moet de agenda opnieuw toevoegen in Outlook.')) return
    const { data, error } = await supabase.rpc('nieuwe_agenda_link')
    if (!error && data) setToken(data)
  }
  return (
    <div className="kaart info">
      <div className="kop-rij">
        <h2>In je Outlook/Teams-agenda</h2>
        {stand === null && <span className="badge leeg">Link controleren…</span>}
        {typeof stand === 'number' && <span className="badge groen">✓ Link werkt · {stand} {stand === 1 ? 'afspraak' : 'afspraken'}</span>}
        {stand === 'fout' && <span className="badge rood">Link niet bereikbaar, herlaad de pagina</span>}
      </div>
      <p>Koppel één keer: nieuwe en gewijzigde afspraken komen daarna vanzelf in je agenda.</p>
      <div className="knoppen">
        <KopieerKnop tekst={token ? url : ''} label="Agenda-link kopiëren" klaarLabel="Link gekopieerd ✓" />
        <button className="secundair" onClick={downloaden} disabled={!geboekt}>Eenmalig downloaden (.ics)</button>
        <button className="link" onClick={() => setOpen(!open)}>{open ? 'Uitleg verbergen' : 'Hoe werkt het?'}</button>
      </div>
      <p className="klein"><strong>Outlook loopt achter:</strong> het haalt de link zelf op, ongeveer elke 6 uur en soms pas na een dag. Dit portaal is altijd actueel; kijk op de gespreksdag dus hier.</p>
      {open && (
        <ol className="klein uitleg">
          <li>Klik op <strong>Agenda-link kopiëren</strong>.</li>
          <li>Open Outlook op het web of de nieuwe Outlook → <strong>Agenda</strong> → <strong>Agenda toevoegen</strong> → <strong>Abonneren vanaf internet</strong>.</li>
          <li>Plak de link, geef de naam ‘MOL-gesprekken’ en klik op <strong>Importeren</strong>. De agenda verschijnt ook in Teams.</li>
          <li>Zie je niets? Zet links in Outlook een vinkje bij ‘MOL-gesprekken’ en ga naar de week van de gesprekken.</li>
          <li><strong>Eenmalig downloaden</strong> is een momentopname: latere wijzigingen komen daar niet in. Gebruik de link óf de download, anders staat alles dubbel.</li>
        </ol>
      )}
      <p className="zacht klein">Deel deze link niet: wie hem heeft, ziet je afspraken. <button className="link" onClick={nieuw}>Nieuwe link maken</button></p>
    </div>
  )
}

// ------------------------------------------ Uitnodiging voor ouders (kopiëren)
function Uitnodiging({ ronde, docent }) {
  const [open, setOpen] = useState(false)
  const site = window.location.origin + window.location.pathname
  const tekst = `Beste ouder(s)/verzorger(s),

Binnenkort vinden de mentorgesprekken plaats: een gesprek tussen u, uw zoon of dochter en de mentor (MOL-gesprek). Dit gesprek is verplicht. Graag nodig ik u hiervoor uit.

U kunt zelf een moment kiezen via ${site}
${SCHOOL.microsoft ? 'Log in met het schoolaccount van uw kind.' : 'Log in met de persoonlijke inlogcode van uw kind. Die ontvangt u van mij.'} U ziet dan de beschikbare tijden en kunt eventueel een vraag of opmerking voor mij achterlaten.
${ronde.inschrijven_tot ? `\nInschrijven en wijzigen kan tot ${dagTijd(ronde.inschrijven_tot)}.\n` : ''}
Past geen van de momenten? Geeft u dat dan aan via dezelfde website; ik neem daarna contact met u op.

Met vriendelijke groet,

${mentorNaam(docent)}
Mentor`
  return (
    <div className="kaart">
      <div className="kop-rij">
        <h2>Uitnodiging voor ouders</h2>
        <div className="knoppen">
          <KopieerKnop tekst={tekst} label="Tekst kopiëren" />
          <button className="link" onClick={() => setOpen(!open)}>{open ? 'Verbergen' : 'Bekijken'}</button>
        </div>
      </div>
      <p className="zacht klein">Plak deze tekst in een bericht aan de ouders van je klas, via Somtoday, Magister of Outlook.</p>
      {open && <div className="uitnodiging">{tekst}</div>}
    </div>
  )
}
