
import { useEffect, useState } from 'react'
import { supabase } from './supabase'
import './App.css'

function createVisitorUuid() {
  // Utilise l'API cryptographique du navigateur quand elle est disponible.
  const cryptoApi = globalThis.crypto

  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID()
  }

  // Compatibilité avec certains navigateurs qui n'ont pas randomUUID().
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    cryptoApi.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0'))
    return (
      hex.slice(0, 4).join('') + '-' +
      hex.slice(4, 6).join('') + '-' +
      hex.slice(6, 8).join('') + '-' +
      hex.slice(8, 10).join('') + '-' +
      hex.slice(10, 16).join('')
    )
  }

  // Dernier recours pour les anciens navigateurs sans API crypto.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
    const random = Math.floor(Math.random() * 16)
    const value = character === 'x' ? random : ((random & 0x3) | 0x8)
    return value.toString(16)
  })
}

function getVisitorToken() {
  let token = localStorage.getItem('campus_connect_token')

  if (!token) {
    token = createVisitorUuid()
    localStorage.setItem('campus_connect_token', token)
  }

  return token
}

function App() {
  const [name, setName] = useState(
    localStorage.getItem('campus_connect_name') || ''
  )

  const [stands, setStands] = useState([])
  const [choices, setChoices] = useState(['', '', '', '', ''])
  const [result, setResult] = useState('')
  const [assignedStand, setAssignedStand] = useState(null)
  const [editingStand, setEditingStand] = useState(null)
  const [savingStand, setSavingStand] = useState(false)
  const [page, setPage] = useState('visitor')
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  const [adminCode, setAdminCode] = useState('')
  const [adminToken, setAdminToken] = useState(
    sessionStorage.getItem('campus_admin_token') || ''
  )
  const [adminVerified, setAdminVerified] = useState(false)
  const [adminMessage, setAdminMessage] = useState('')
  const [adminLoading, setAdminLoading] = useState(false)
  const [resettingStand, setResettingStand] = useState('')

  const [history, setHistory] = useState([])
  const [historyVisible, setHistoryVisible] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState('')

  // Charger les stands
  async function loadStands() {
    const { data, error } = await supabase
      .from('stands')
      .select('id, name, capacity, used_count')
      .order('name')

    if (error) {
      setError(error.message)
    } else {
      setStands(data || [])
      setError('')
    }

    setLoading(false)
  }

  // Actualiser les disponibilités en direct
  useEffect(() => {
    loadStands()

    const channel = supabase
      .channel('stands-changes')
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'stands',
        },
        () => loadStands()
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
    }
  }, [])

  // Vérifier la session administrateur
  useEffect(() => {
    let cancelled = false

    async function checkSession() {
      if (!adminToken) {
        setAdminVerified(false)
        return
      }

      setAdminVerified(false)

      const { data, error } = await supabase.rpc(
        'admin_check_session',
        { p_token: adminToken }
      )

      if (cancelled) return

      if (error || data !== true) {
        sessionStorage.removeItem('campus_admin_token')
        setAdminToken('')
        setAdminVerified(false)
        setAdminMessage('Session expirée. Reconnecte-toi.')
        return
      }

      setAdminVerified(true)
    }

    checkSession()

    return () => {
      cancelled = true
    }
  }, [adminToken])

  // Connexion administrateur
  async function loginAdmin(event) {
    event.preventDefault()
    setAdminLoading(true)
    setAdminMessage('')

    try {
      const { data, error } = await supabase.rpc('admin_login', {
        p_code: adminCode,
      })

      if (error) throw error

      if (!data?.success) {
        setAdminMessage('Code incorrect.')
        return
      }

      sessionStorage.setItem('campus_admin_token', data.token)
      setAdminToken(data.token)
      setAdminCode('')
      setAdminMessage('Connexion réussie !')
    } catch (err) {
      setAdminMessage('Erreur : ' + err.message)
    } finally {
      setAdminLoading(false)
    }
  }

  // Déconnexion
  function logoutAdmin() {
    sessionStorage.removeItem('campus_admin_token')
    setAdminToken('')
    setAdminVerified(false)
    setHistory([])
    setHistoryVisible(false)
    setAdminMessage('Tu es déconnecté.')
  }

  // Réinitialiser un stand
  async function resetStand(stand) {
    const confirmed = window.confirm(
      `Veux-tu vraiment réinitialiser ${stand.name} ?\n\nToutes ses places seront remises à zéro. L'historique sera conservé.`
    )

    if (!confirmed) return

    setResettingStand(stand.id)
    setAdminMessage('')

    try {
      const { data, error } = await supabase.rpc(
        'admin_reset_stand',
        {
          p_token: adminToken,
          p_stand_id: stand.id,
        }
      )

      if (error) throw error
      if (!data?.success) {
        throw new Error('Réinitialisation impossible.')
      }

      setAdminMessage(`${data.stand_name} a été réinitialisé avec succès !`)

      await loadStands()

      if (historyVisible) {
        await loadHistory()
      }
    } catch (err) {
      setAdminMessage('Erreur : ' + err.message)
    } finally {
      setResettingStand('')
    }
  }

  // Modifier le nom et la capacité d'un stand
  async function saveStand(event) {
    event.preventDefault()
    if (!editingStand) return

    const cleanName = editingStand.name.trim()
    const capacity = Number(editingStand.capacity)

    if (!cleanName || !Number.isInteger(capacity) || capacity < 1) {
      setAdminMessage('Vérifie le nom et la capacité du stand.')
      return
    }

    if (capacity < Number(editingStand.used_count)) {
      setAdminMessage(`La capacité ne peut pas être inférieure aux ${editingStand.used_count} places déjà attribuées.`)
      return
    }

    setSavingStand(true)
    setAdminMessage('')

    try {
      const { data, error } = await supabase.rpc('admin_update_stand', {
        p_token: adminToken,
        p_stand_id: String(editingStand.id),
        p_name: cleanName,
        p_capacity: capacity,
      })

      if (error) throw error
      if (!data?.success) throw new Error(data?.message || 'Modification impossible.')

      setAdminMessage(`${cleanName} a bien été modifié.`)
      setEditingStand(null)
      await loadStands()
    } catch (err) {
      setAdminMessage('Erreur : ' + err.message)
    } finally {
      setSavingStand(false)
    }
  }

  // Charger l'historique
  async function loadHistory() {
    setHistoryLoading(true)
    setHistoryError('')

    try {
      const { data, error } = await supabase.rpc(
        'admin_get_history',
        { p_token: adminToken }
      )

      if (error) throw error

      setHistory(Array.isArray(data) ? data : [])
    } catch (err) {
      setHistoryError(err.message)
    } finally {
      setHistoryLoading(false)
    }
  }

  // Afficher ou masquer l'historique
  async function toggleHistory() {
    if (historyVisible) {
      setHistoryVisible(false)
      return
    }

    setHistoryVisible(true)
    await loadHistory()
  }

  // Modifier les préférences
  function updateChoice(index, value) {
    setAssignedStand(null)
    const updated = [...choices]
    updated[index] = value
    setChoices(updated)
    setResult('')
  }

  // Attribuer un stand
  async function assignStand(event) {
    event.preventDefault()
    setResult('')
    setAssignedStand(null)

    if (!name.trim()) {
      setResult('Entre ton prénom pour continuer.')
      return
    }

    if (choices.some(choice => !choice)) {
      setResult('Choisis tes 5 stands préférés.')
      return
    }

    if (new Set(choices).size !== 5) {
      setResult('Choisis 5 stands différents.')
      return
    }

    setSubmitting(true)

    try {
      const token = getVisitorToken()

      const { data, error } = await supabase.rpc(
        'allocate_next_stand',
        {
          p_token: token,
          p_name: name.trim(),
          p_preferences: choices,
        }
      )

      if (error) throw error

      if (!data.success) {
        setResult(data.message)
        return
      }

      localStorage.setItem('campus_connect_name', name.trim())

      setAssignedStand({ standName: data.stand_name, visitorName: name.trim() })

      setChoices(['', '', '', '', ''])
      await loadStands()
    } catch (err) {
      setResult('Une erreur est survenue : ' + err.message)
    } finally {
      setSubmitting(false)
    }
  }

  // Interface
  return (
    <main className="app">

      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">↗</div>
          <div>
            <span className="eyebrow">PARCOURS VISITEURS</span>
            <h1>Campus Connect</h1>
          </div>
        </div>

        <span className="status">● En ligne</span>
      </header>

      <nav className="navigation">
        <button
          className={page === 'visitor' ? 'nav-button active' : 'nav-button'}
          onClick={() => setPage('visitor')}
        >
          Visiteur
        </button>

        <button
          className={page === 'admin' ? 'nav-button active' : 'nav-button'}
          onClick={() => setPage('admin')}
        >
          Administration
        </button>
      </nav>

      {page === 'visitor' ? (

        // ESPACE VISITEUR
        <section className="content">

          <div className="intro">
            <span className="eyebrow">BIENVENUE SUR CAMPUS CONNECT</span>
            <h2>À toi de choisir<br />ton parcours.</h2>
            <p>
              Indique ton prénom et classe tes 5 stands préférés.
              Nous te proposerons le premier qui dispose encore de places.
            </p>
          </div>

          <form className="panel" onSubmit={assignStand}>

            <div className="panel-heading">
              <div>
                <h3>Prépare ta visite</h3>
                <p>Classe tes préférences dans l'ordre.</p>
              </div>

              <span className="choice-count">5 choix</span>
            </div>

            <label htmlFor="visitor-name">Ton prénom</label>

            <input
              id="visitor-name"
              type="text"
              placeholder="Exemple : Alex"
              value={name}
              onChange={event => setName(event.target.value)}
              maxLength={35}
            />

            {loading ? (
              <p>Chargement des stands...</p>
            ) : (
              <div className="preferences">
                {choices.map((choice, index) => (
                  <div className="preference" key={index}>
                    <label htmlFor={`choice-${index}`}>
                      <span className="rank">{index + 1}</span>
                      Ton choix n° {index + 1}
                    </label>

                    <select
                      id={`choice-${index}`}
                      value={choice}
                      onChange={event =>
                        updateChoice(index, event.target.value)
                      }
                    >
                      <option value="">Sélectionner un stand</option>

                      {stands.map(stand => {
                        const available =
                          stand.capacity - stand.used_count

                        return (
                          <option
                            key={stand.id}
                            value={stand.id}
                            disabled={
                              available <= 0 ||
                              (choices.includes(stand.id) &&
                                choice !== stand.id)
                            }
                          >
                            {stand.name} — {available} place(s)
                          </option>
                        )
                      })}
                    </select>
                  </div>
                ))}
              </div>
            )}

            <button
              className="submit-button"
              type="submit"
              disabled={loading || submitting || !!error}
            >
              {submitting
                ? 'Attribution en cours...'
                : 'Valider mes préférences'}
              <span>→</span>
            </button>

            {error && <div className="result">{error}</div>}
            {result && <div className="result">{result}</div>}
            {assignedStand && (
              <div className="assignment-card" role="status">
                <span className="assignment-kicker">TON PROCHAIN STAND</span>
                <span className="assignment-check">✓</span>
                <h3>{assignedStand.standName}</h3>
                <p>Bonne visite, {assignedStand.visitorName} !</p>
                <span className="assignment-foot">Ton parcours continue ici.</span>
              </div>
            )}

            <p className="privacy-note">
              Après chaque stand, reviens sur cette page avec le même
              appareil pour choisir ton prochain stand.
            </p>

          </form>

          <div className="panel">
            <h3>Disponibilité des stands</h3>

            {stands.map(stand => (
              <p key={stand.id}>
                {stand.name} : {stand.capacity - stand.used_count}
                {' / '}
                {stand.capacity} places
              </p>
            ))}
          </div>

        </section>

      ) : (

        // ESPACE ADMINISTRATION
        <section className="content">

          <div className="intro">
            <span className="eyebrow">ESPACE ÉQUIPE</span>
            <h2>Administration.</h2>
            <p>Gestion rapide des stands et des visiteurs.</p>
          </div>

          {!adminToken ? (

            // CONNEXION
            <form className="panel" onSubmit={loginAdmin}>
              <h3>Connexion équipe</h3>
              <p>Entre le code commun des membres des stands.</p>

              <label htmlFor="admin-code">Code d'accès</label>

              <input
                id="admin-code"
                type="password"
                placeholder="Code administrateur"
                value={adminCode}
                onChange={event => setAdminCode(event.target.value)}
                required
              />

              <button
                className="submit-button"
                type="submit"
                disabled={adminLoading}
              >
                {adminLoading ? 'Vérification...' : 'Se connecter'}
                <span>→</span>
              </button>

              {adminMessage && (
                <div className="result">{adminMessage}</div>
              )}
            </form>

          ) : !adminVerified ? (

            // VERIFICATION
            <div className="panel">
              <h3>Vérification de la session...</h3>
              <p>Patiente quelques secondes.</p>

              {adminMessage && (
                <div className="result">{adminMessage}</div>
              )}
            </div>

          ) : (

            // TABLEAU DE BORD
            <>

              <div className="panel">

                <div className="panel-heading">
                  <div>
                    <h3>Gestion des stands</h3>
                    <p>Réinitialise un stand dès qu'il est terminé.</p>
                  </div>
                  <span className="choice-count">
                    {stands.length} stands
                  </span>
                </div>

                <div className="admin-stats">
                  <p>
                    <strong>{stands.length}</strong> stands au total
                  </p>

                  <p>
                    <strong>
                      {stands.reduce(
                        (total, stand) =>
                          total + stand.capacity - stand.used_count,
                        0
                      )}
                    </strong> places disponibles
                  </p>
                </div>

                {adminMessage && (
                  <div className="result">{adminMessage}</div>
                )}

                {loading ? (
                  <p>Chargement des stands...</p>
                ) : (
                  <div className="admin-stands">
                    {stands.map(stand => {
                      const remaining =
                        stand.capacity - stand.used_count

                      const percentage = stand.capacity > 0
                        ? Math.round(
                            (stand.used_count / stand.capacity) * 100
                          )
                        : 0

                      return (
                        <div className="preference" key={stand.id}>

                          <div className="panel-heading">
                            <div>
                              <h3>{stand.name}</h3>
                              <p>
                                {remaining} place(s) restante(s)
                                sur {stand.capacity}
                              </p>
                            </div>

                            <span className="choice-count">
                              {percentage} %
                            </span>
                          </div>

                          <div
                            style={{
                              height: '8px',
                              background: '#252a35',
                              borderRadius: '20px',
                              overflow: 'hidden',
                              margin: '12px 0 18px',
                            }}
                          >
                            <div
                              style={{
                                height: '100%',
                                width: `${percentage}%`,
                                background: '#3987ff',
                                borderRadius: '20px',
                              }}
                            />
                          </div>

                          <div className="stand-actions">
                            <button
                              type="button"
                              className="secondary-button"
                              onClick={() => setEditingStand({ ...stand })}
                            >
                              Modifier
                            </button>
                            <button
                            className="submit-button"
                            onClick={() => resetStand(stand)}
                            disabled={resettingStand === stand.id}
                          >
                            {resettingStand === stand.id
                              ? 'Réinitialisation...'
                              : '↻ Réinitialiser ce stand'}
                            </button>
                          </div>

                        </div>
                      )
                    })}
                  </div>
                )}

                {editingStand && (
                  <form className="edit-stand-form" onSubmit={saveStand}>
                    <div className="panel-heading">
                      <div>
                        <h3>Modifier le stand</h3>
                        <p>Les réservations existantes seront conservées.</p>
                      </div>
                    </div>
                    <label htmlFor="edit-stand-name">Nom du stand</label>
                    <input
                      id="edit-stand-name"
                      value={editingStand.name}
                      maxLength={60}
                      onChange={event => setEditingStand({ ...editingStand, name: event.target.value })}
                      required
                    />
                    <label htmlFor="edit-stand-capacity">Nombre maximal de places</label>
                    <input
                      id="edit-stand-capacity"
                      type="number"
                      min={Math.max(1, Number(editingStand.used_count))}
                      step="1"
                      value={editingStand.capacity}
                      onChange={event => setEditingStand({ ...editingStand, capacity: event.target.value })}
                      required
                    />
                    <p className="edit-hint">{editingStand.used_count} place(s) déjà attribuée(s). La capacité ne peut pas être inférieure à ce nombre.</p>
                    <div className="stand-actions">
                      <button type="button" className="secondary-button" onClick={() => setEditingStand(null)}>Annuler</button>
                      <button type="submit" className="submit-button" disabled={savingStand}>{savingStand ? 'Enregistrement...' : 'Enregistrer les modifications'}</button>
                    </div>
                  </form>
                )}

              </div>

              {/* HISTORIQUE DISCRET ET ACCESSIBLE */}

              <div className="panel">

                <div className="panel-heading">
                  <div>
                    <h3>Historique des visiteurs</h3>
                    <p>
                      Consulte les prénoms et les passages enregistrés.
                    </p>
                  </div>
                </div>

                <button
                  className="submit-button"
                  onClick={toggleHistory}
                  disabled={historyLoading}
                >
                  {historyVisible
                    ? 'Masquer l’historique'
                    : 'Voir l’historique des visiteurs'}
                  <span>{historyVisible ? '−' : '+'}</span>
                </button>

                {historyVisible && (
                  <div className="history-list">

                    {historyLoading ? (
                      <p>Chargement de l'historique...</p>
                    ) : historyError ? (
                      <div className="result">
                        Erreur : {historyError}
                      </div>
                    ) : history.length === 0 ? (
                      <p>Aucun passage enregistré pour le moment.</p>
                    ) : (
                      <>
                        <p>
                          <strong>{history.length}</strong> passage(s)
                          enregistré(s).
                        </p>

                        {history.map((item, index) => (
                          <div className="preference" key={`${item.assigned_at}-${index}`}>
                            <h3>{item.visitor_name}</h3>

                            <p>
                              Stand attribué : <strong>{item.stand_name}</strong>
                            </p>

                            <p>
                              Date : {item.assigned_at
                                ? new Date(item.assigned_at).toLocaleString('fr-FR')
                                : 'Non renseignée'}
                            </p>

                            <p>
                              Statut : {
                                item.status === 'active'
                                  ? 'Réservation en cours'
                                  : 'Passage terminé'
                              }
                            </p>
                          </div>
                        ))}
                      </>
                    )}

                    {!historyLoading && (
                      <button
                        className="submit-button"
                        onClick={loadHistory}
                      >
                        Actualiser l'historique
                      </button>
                    )}

                  </div>
                )}

              </div>

              <div className="panel">
                <button
                  className="submit-button"
                  onClick={logoutAdmin}
                >
                  Se déconnecter
                </button>
              </div>

            </>
          )}

        </section>
      )}


    </main>
  )
}

export default App
