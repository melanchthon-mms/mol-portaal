import { useState } from 'react'
import { supabase } from '../lib/supabase.js'
import { Melding } from '../components/ui.jsx'
import { SCHOOL } from '../config.js'

export default function Login({ klaar }) {
  const [fout, setFout] = useState('')
  const [anders, setAnders] = useState(false) // "Andere manier van inloggen" open?
  const [keuze, setKeuze] = useState('leerling') // 'leerling' | 'medewerker'

  async function microsoft() {
    setFout('')
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'azure',
      options: { scopes: 'email', redirectTo: window.location.href.split('#')[0] },
    })
    if (error) setFout(error.message)
  }

  const codeOfWachtwoord = (
    <>
      <div className="segment">
        <button className={keuze === 'leerling' ? 'actief' : ''} onClick={() => setKeuze('leerling')}>Leerlingen</button>
        <button className={keuze === 'medewerker' ? 'actief' : ''} onClick={() => setKeuze('medewerker')}>Medewerkers</button>
      </div>
      {keuze === 'leerling' ? <CodeLogin klaar={klaar} /> : <MedewerkerLogin />}
    </>
  )

  if (!SCHOOL.microsoft) {
    return (
      <div className="kaart smal">
        <h1>MOL-gesprekken</h1>
        <p>Plan hier het gesprek tussen mentor, ouder(s)/verzorger(s) en leerling.</p>
        {codeOfWachtwoord}
      </div>
    )
  }

  return (
    <div className="kaart smal">
      <h1>MOL-gesprekken</h1>
      <p>Plan hier het gesprek tussen mentor, ouder(s) en leerling. Log in met je schoolaccount.</p>
      <button className="groot" onClick={microsoft}>Inloggen met Microsoft (schoolaccount)</button>
      <Melding type="fout">{fout}</Melding>
      <div className="of"><span>of</span></div>
      <button className="link anders-knop" aria-expanded={anders} onClick={() => setAnders(!anders)}>
        Andere manier van inloggen <span aria-hidden="true">{anders ? '▴' : '▾'}</span>
      </button>
      {anders && (
        <div className="anders">
          {codeOfWachtwoord}
        </div>
      )}
    </div>
  )
}

// Leerling zonder (werkend) Office 365-account: inloggen met de code van de mentor
function CodeLogin({ klaar }) {
  const [code, setCode] = useState('')
  const [fout, setFout] = useState('')
  const [bezig, setBezig] = useState(false)

  async function inloggen(e) {
    e.preventDefault()
    setFout('')
    setBezig(true)
    try {
      const { data: s } = await supabase.auth.getSession()
      if (!s.session?.user?.is_anonymous) {
        const { error } = await supabase.auth.signInAnonymously()
        if (error) throw error
      }
      const { data, error } = await supabase.rpc('code_inloggen', { p_code: code })
      if (error) throw error
      if (data === 'ok') { klaar?.(); return }
      setFout(data === 'teveel' ? 'Te veel pogingen. Probeer het over een kwartier opnieuw.'
        : SCHOOL.microsoft ? 'Deze code klopt niet of werkt niet meer. Log dan in met je schoolaccount, of vraag om een nieuwe code.'
          : 'Deze code klopt niet of werkt niet meer. Controleer de code, of vraag de mentor om een nieuwe.')
    } catch (err) {
      setFout('Inloggen met code lukt nu niet: ' + (err.message || err))
    } finally {
      setBezig(false)
    }
  }

  return (
    <form onSubmit={inloggen}>
      <p className="zacht klein">{SCHOOL.microsoft ? 'Voor leerlingen die nog niet met hun schoolaccount kunnen inloggen. ' : 'Voor leerlingen en hun ouder(s)/verzorger(s). '}De inlogcode krijg je van je mentor.</p>
      <label>Inlogcode<input autoFocus value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="Bijv. K7QM-3XRT"
        autoComplete="off" autoCapitalize="characters" spellCheck={false} required minLength={8} maxLength={12} /></label>
      <Melding type="fout">{fout}</Melding>
      <button type="submit" disabled={bezig}>Inloggen</button>
    </form>
  )
}

// Medewerkers: e-mail + (tijdelijk) wachtwoord van de beheerder, zolang SSO bij hen uit staat.
// Geen mail-links: de linkcontrole van Outlook gebruikt eenmalige links al op.
function MedewerkerLogin() {
  const [email, setEmail] = useState('')
  const [ww, setWw] = useState('')
  const [bericht, setBericht] = useState(null)
  const [bezig, setBezig] = useState(false)

  async function inloggen(e) {
    e.preventDefault()
    setBezig(true)
    setBericht(null)
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password: ww })
    setBezig(false)
    if (error) setBericht({ type: 'fout', tekst: error.message === 'Invalid login credentials' ? 'E-mailadres of wachtwoord klopt niet.' : error.message })
  }

  return (
    <form onSubmit={inloggen}>
      <p className="zacht klein">Log in met je school-e-mailadres en het wachtwoord dat je van de beheerder hebt gekregen.</p>
      <label>E-mail<input autoFocus type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
      <label>Wachtwoord<input type="password" autoComplete="current-password" value={ww} onChange={(e) => setWw(e.target.value)} required /></label>
      {bericht && <Melding type={bericht.type}>{bericht.tekst}</Melding>}
      <button type="submit" disabled={bezig}>Inloggen</button>
      <p className="zacht klein">Wachtwoord vergeten? Vraag de beheerder van het portaal om een nieuw wachtwoord.</p>
    </form>
  )
}

// Eigen wachtwoord wijzigen (beheerder bij Beheer → Meer, medewerker onderaan de mentorpagina)
export function WachtwoordWijzigen() {
  const [ww, setWw] = useState('')
  const [ww2, setWw2] = useState('')
  const [bericht, setBericht] = useState(null)
  const [bezig, setBezig] = useState(false)

  async function bewaar(e) {
    e.preventDefault()
    if (ww.length < 10) { setBericht({ type: 'fout', tekst: 'Kies een wachtwoord van minstens 10 tekens.' }); return }
    if (ww !== ww2) { setBericht({ type: 'fout', tekst: 'De wachtwoorden zijn niet gelijk.' }); return }
    setBezig(true)
    const { error } = await supabase.auth.updateUser({ password: ww })
    setBezig(false)
    if (error) setBericht({ type: 'fout', tekst: error.message })
    else { setBericht({ type: 'ok', tekst: 'Je wachtwoord is gewijzigd.' }); setWw(''); setWw2('') }
  }

  return (
    <form className="kaart" onSubmit={bewaar}>
      <h2>Mijn wachtwoord</h2>
      <div className="raster2">
        <label>Nieuw wachtwoord<input type="password" autoComplete="new-password" value={ww} onChange={(e) => setWw(e.target.value)} required minLength={10} /></label>
        <label>Herhaal wachtwoord<input type="password" autoComplete="new-password" value={ww2} onChange={(e) => setWw2(e.target.value)} required /></label>
      </div>
      {bericht && <Melding type={bericht.type}>{bericht.tekst}</Melding>}
      <button type="submit" disabled={bezig}>Wachtwoord wijzigen</button>
    </form>
  )
}
