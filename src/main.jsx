import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import '@fontsource/fira-sans/400.css'
import '@fontsource/fira-sans/500.css'
import '@fontsource/fira-sans/700.css'
import './style.css'

// Vangnet: bij een onverwachte fout een uitleg tonen in plaats van een wit scherm
class Vangnet extends React.Component {
  state = { fout: false }
  static getDerivedStateFromError() { return { fout: true } }
  render() {
    if (!this.state.fout) return this.props.children
    return (
      <main className="pagina">
        <div className="kaart smal">
          <h1>Er ging iets mis</h1>
          <p>Laad de pagina opnieuw. Een afspraak die al was bevestigd, blijft gewoon staan.</p>
          <p className="zacht">Gebeurt het vaker? Geef het door aan de mentor of de beheerder.</p>
          <button onClick={() => window.location.reload()}>Pagina opnieuw laden</button>
        </div>
      </main>
    )
  }
}

createRoot(document.getElementById('root')).render(<Vangnet><App /></Vangnet>)
