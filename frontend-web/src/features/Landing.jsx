import Icon from '../components/Icon'

const photos = import.meta.env.BASE_URL + 'assets/editorial/'

const categories = [
  { label: 'Sandwichs', icon: 'sandwich', filters: { q: 'sandwich' } },
  { label: 'Repas', icon: 'meal', filters: { category: 'Repas' } },
  { label: 'Pâtisseries', icon: 'pastry', filters: { q: 'pâtisserie' } },
  { label: 'Salades', icon: 'salad', filters: { q: 'salade' } },
  { label: 'Paniers surprise', icon: 'surprise', filters: { type: 'surprise_basket' } },
]

const steps = [
  ['catalog', 'Choisis une offre', 'Explore les invendus proposés par les commerces près de ton campus.'],
  ['bookings', 'Réserve tes portions', 'Choisis la quantité et vérifie le créneau de retrait avant de réserver.'],
  ['pickup', 'Récupère ton repas', 'Présente ton QR code au commerce pendant le créneau indiqué.'],
]

export function Landing({ navigate, student }) {
  return <>
    <section className="cs-editorial-hero" id="accueil" aria-labelledby="home-title">
      <div className="cs-hero-copy">
        <p className="cs-eyebrow"><Icon name="points" size={17} /> L’anti-gaspi autour du campus</p>
        <h1 id="home-title">Bien manger,<br /><em>sans se ruiner.</em></h1>
        <p>Réserve à prix réduit les bons plats et les paniers invendus des commerces près de ton campus.</p>
        <div className="cs-hero-actions">
          <button className="primary-btn" onClick={() => navigate('catalog')}>Découvrir les offres <Icon name="arrow" size={18} /></button>
          <a className="cs-text-link" href={student ? '#bookings' : '#comment-ca-marche'}
            onClick={event => {
              event.preventDefault()
              if (student) navigate('bookings')
              else document.getElementById('comment-ca-marche')?.scrollIntoView()
            }}>
            {student ? 'Mes réservations' : 'Comment ça marche ?'} <Icon name={student ? 'arrow' : 'down'} size={17} />
          </a>
        </div>
      </div>
      <img className="cs-hero-photo" src={photos + 'sandwich.webp'} alt="Sandwich garni et légumes frais sur une table de café" fetchPriority="high" />
    </section>
    <section className="cs-categories cs-editorial-wrap" aria-labelledby="category-title">
      <h2 id="category-title">Explorer par catégorie</h2>
      <div className="cs-category-list">
        {categories.map(({ label, icon, filters }) => <button key={label} type="button" onClick={() => navigate('catalog', null, filters)}>
          <span><Icon name={icon} size={24} /></span>{label}<Icon name="arrow" size={16} />
        </button>)}
      </div>
    </section>
  </>
}

export function LandingBrochure({ navigate, student, login, registerMerchant }) {
  return <div className="cs-editorial-wrap cs-brochure">
    <section id="comment-ca-marche" aria-labelledby="steps-title">
      <h2 id="steps-title">Comment ça marche ?</h2>
      <ol className="cs-steps">
        {steps.map(([icon, title, description]) => <li key={icon}>
          <span className="cs-step-icon"><Icon name={icon} size={25} /></span>
          <h3>{title}</h3><p>{description}</p>
        </li>)}
      </ol>
    </section>
    <div className="cs-feature-grid">
      <section className="cs-feature-photo cs-photo-basket" aria-labelledby="surprise-title">
        <img src={photos + 'panier.webp'} alt="" loading="lazy" />
        <div><Icon name="surprise" size={24} /><h2 id="surprise-title">Paniers surprise</h2>
          <p>Le contenu varie selon les invendus du jour.</p>
          <button className="cs-photo-action" onClick={() => navigate('catalog', null, { type: 'surprise_basket' })}>Voir les paniers <Icon name="arrow" size={18} /></button>
        </div>
      </section>
      <section className="cs-radar-feature" aria-labelledby="radar-title">
        <Icon name="radar" size={34} /><h2 id="radar-title">Campus Radar</h2>
        <p>Repère les commerces partenaires sur la carte et consulte leurs offres près de ton campus.</p>
        <button className="cs-text-link" onClick={student ? () => navigate('radar') : login}>
          {student ? 'Ouvrir la carte' : 'Se connecter pour voir la carte'} <Icon name="arrow" size={18} />
        </button>
      </section>
    </div>
    <section className="cs-editorial-row" aria-labelledby="impact-title">
      <img src={photos + 'campus.webp'} alt="" loading="lazy" />
      <div><Icon name="points" size={26} /><h2 id="impact-title">Moins de gaspillage, un repas à la fois.</h2>
        <p>Chaque portion récupérée donne une seconde chance à un repas invendu. Après le retrait, retrouve tes portions sauvées, tes économies et tes EcoPoints dans ton espace.</p>
        {student && <button className="cs-text-link" onClick={() => navigate('dashboard')}>Voir mon impact <Icon name="arrow" size={18} /></button>}
      </div>
    </section>
    <section className="cs-editorial-row is-merchant" aria-labelledby="merchant-title">
      <img src={photos + 'commerce.webp'} alt="" loading="lazy" />
      <div><Icon name="shop" size={26} /><h2 id="merchant-title">Vous avez des invendus ?</h2>
        <p>Publiez vos portions restantes, choisissez vos créneaux et accueillez les étudiants au moment du retrait.</p>
        {!student && <button className="primary-btn" onClick={registerMerchant}>Devenir partenaire <Icon name="arrow" size={18} /></button>}
      </div>
    </section>
  </div>
}

export function SiteFooter({ backoffice, student, navigate }) {
  return <footer className="cs-site-footer">
    <div><a className="logo" href={backoffice ? '#dashboard' : '#home'} onClick={event => {
      event.preventDefault()
      navigate(backoffice ? 'dashboard' : 'home')
    }}>Campus<span>Save</span></a><p>© {new Date().getFullYear()} CampusSave</p></div>
    {!backoffice && <nav aria-label="Pied de page">
      <a href="#catalog" onClick={event => { event.preventDefault(); navigate('catalog') }}>Découvrir le catalogue</a>
      {student && <a href="#radar" onClick={event => { event.preventDefault(); navigate('radar') }}>Carte des commerces</a>}
    </nav>}
  </footer>
}
