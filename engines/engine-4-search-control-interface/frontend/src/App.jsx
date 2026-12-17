import { useCallback, useEffect, useState } from 'react'
import { BookOpen, Search, FileText, UploadCloud, Shield, LogOut, Menu, Database, Cpu, Workflow, Download, Eye, RefreshCw, CheckCircle2, CircleAlert, Clock3, UserRound, ArrowRight, X } from 'lucide-react'
import { api, documentBlob, listenToStatuses } from './api.js'

const ACCESS = ['PUBLIC', 'UNIVERSITY', 'DEPARTMENT', 'RESTRICTED', 'PRIVATE']
const TABS = [
  { id: 'search', label: 'Document Search', icon: Search },
  { id: 'documents', label: 'Library', icon: FileText },
  { id: 'upload', label: 'Upload & Index', icon: UploadCloud },
  { id: 'admin', label: 'Engine Status', icon: Cpu, roles: ['ADMIN'] },
]
function Notice({ message, onClose }) {
  if (!message) return null
  return <div className="notice" role="alert"><CircleAlert size={18}/><span>{message}</span><button onClick={onClose} aria-label="Dismiss message"><X size={16}/></button></div>
}
function Status({ status }) {
  const icon = status === 'READY' ? <CheckCircle2 size={13}/> : status === 'FAILED' ? <CircleAlert size={13}/> : <Clock3 size={13}/>
  return <span className={`status ${String(status).toLowerCase()}`}>{icon} {status}</span>
}
function DocumentCard({ document, onPreview, onDownload, busy }) {
  return <article className="doc-card">
    <div className="doc-card-main"><div className="doc-icon"><FileText size={23}/></div><div>
      <h3>{document.title}</h3><p className="description">{document.snippet || document.description || document.original_filename}</p>
      <div className="doc-meta"><span>{document.access_level}</span><span>·</span><span>{new Date(document.created_at).toLocaleDateString()}</span><Status status={document.status}/></div>
    {document.status === 'FAILED' && document.processing_error && <p className="error-inline">{document.processing_error}</p>}</div></div>
    <div className="doc-actions"><button className="quiet-button" onClick={() => onPreview(document)} disabled={busy} title="Preview PDF or open Office document"><Eye size={17}/> {document.original_filename?.toLowerCase().endsWith('.pdf') ? 'Preview' : 'Open'}</button><button className="quiet-button" onClick={() => onDownload(document)} disabled={busy} title="Download original document"><Download size={17}/> Download</button></div>
  </article>
}
function Login({ onLogin }) {
  const [mode, setMode] = useState('login')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  async function submit(event) {
    event.preventDefault()
    setLoading(true); setError('')
    try {
      if (mode === 'register') {
        await api('/api/auth/register', null, { method: 'POST', body: { fullName: name, email, password } })
        setMode('login'); setPassword(''); setError('Account created. Sign in to continue.'); return
      }
      const result = await api('/api/auth/login', null, { method: 'POST', body: { email, password } })
      onLogin(result.data)
    } catch (problem) { setError(problem.message) } finally { setLoading(false) }
  }
  return <div className="auth-page"><div className="auth-aside">
    <div className="brand large"><div className="brand-mark"><BookOpen size={24}/></div><span>Uni<span className="accent">Search</span></span></div>
    <div className="auth-hero"><p className="eyebrow">FOUR-ENGINE ARCHITECTURE</p><h1>Academic knowledge, organized and discoverable.</h1><p>Process documents with independent workers. Persist an inverted index. Retrieve relevant information using your own search algorithms.</p></div>
    <div className="hero-engine-list"><span>01 · Processing</span><span>02 · Retrieval</span><span>03 · Persistence</span><span>04 · Interface</span></div>
  </div><main className="auth-content"><div className="auth-form-wrap"><div className="small-illustration"><Shield size={28}/></div><h2>{mode === 'login' ? 'Welcome back' : 'Create student account'}</h2><p className="muted">{mode === 'login' ? 'Sign in to access your academic document library.' : 'Student accounts can upload and search authorized documents.'}</p>
    <form onSubmit={submit} className="form stack">{mode === 'register' && <label>Full name<input required minLength={2} maxLength={100} value={name} onChange={(event) => setName(event.target.value)} placeholder="Your full name"/></label>}<label>Email address<input required type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@university.edu"/></label><label>Password<input required type="password" minLength={mode === 'register' ? 12 : undefined} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="••••••••••••" autoComplete={mode === 'login' ? 'current-password' : 'new-password'}/></label>{error && <p className="form-message" role="status">{error}</p>}<button className="primary-button full" disabled={loading}>{loading ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Register'} <ArrowRight size={17}/></button></form>
    <div className="form-footer">{mode === 'login' ? "Don't have an account?" : 'Already registered?'} <button className="text-button" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError('') }}>{mode === 'login' ? 'Create account' : 'Sign in'}</button></div>
    <p className="auth-note">JWT sessions expire after 15 minutes. Faculty and admin roles are assigned by a database administrator.</p></div></main></div>
}

export default function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem('unidoc-token') || '')
  const [user, setUser] = useState(null)
  const [checking, setChecking] = useState(true)
  const [tab, setTab] = useState('search')
  const [mobileMenu, setMobileMenu] = useState(false)
  const [error, setError] = useState('')
  const [documents, setDocuments] = useState([])
  const [loadingDocs, setLoadingDocs] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState(null)
  const [searching, setSearching] = useState(false)
  const [busyDoc, setBusyDoc] = useState(null)
  const [uploading, setUploading] = useState(false)
  const [stats, setStats] = useState(null)
  const [jobs, setJobs] = useState([])
  const [auditEvents, setAuditEvents] = useState([])
  const [editing, setEditing] = useState(null)
  const [savingAdmin, setSavingAdmin] = useState(false)
  const [success, setSuccess] = useState('')

  const logout = useCallback(() => {
    sessionStorage.removeItem('unidoc-token'); setToken(''); setUser(null); setDocuments([]); setSearchResults(null); setTab('search')
  }, [])
  const handleError = useCallback((problem) => {
    if (problem.status === 401) { logout(); setError('Session expired. Please sign in again.') }
    else setError(problem.message || 'Request failed')
  }, [logout])

  useEffect(() => {
    if (!token) { setChecking(false); return }
    let active = true
    api('/api/auth/me', token).then((data) => { if (active) setUser(data.user) }).catch(() => {
      if (active) { sessionStorage.removeItem('unidoc-token'); setToken(''); setUser(null) }
    }).finally(() => { if (active) setChecking(false) })
    return () => { active = false }
  }, [token])

  const loadDocuments = useCallback(async () => {
    if (!token) return
    setLoadingDocs(true)
    try { const response = await api('/api/documents', token); setDocuments(response.documents) }
    catch (problem) { handleError(problem) }
    finally { setLoadingDocs(false) }
  }, [token, handleError])

  useEffect(() => { if (user) loadDocuments() }, [user, loadDocuments])
  useEffect(() => {
    if (!user || !token) return
    return listenToStatuses(token, (statuses) => {
      const byId = new Map(statuses.map((item) => [String(item.id), item]))
      setDocuments((current) => current.map((doc) => {
        const live = byId.get(String(doc.id))
        return live ? { ...doc, status: live.status, processing_error: live.error } : doc
      }))
    })
  }, [user, token])

  function signedIn(data) {
    sessionStorage.setItem('unidoc-token', data.accessToken)
    setUser(data.user); setToken(data.accessToken); setError(''); setChecking(false)
  }

  async function doSearch(event) {
    event.preventDefault()
    if (!searchQuery.trim()) return
    setSearching(true); setSearchResults(null); setError('')
    try { const results = await api(`/api/search?q=${encodeURIComponent(searchQuery.trim())}`, token); setSearchResults(results) }
    catch (problem) { handleError(problem) }
    finally { setSearching(false) }
  }

  async function openDocument(doc, action) {
    const isPdf = doc.original_filename?.toLowerCase().endsWith('.pdf')
    const previewPdf = action === 'preview' && isPdf
    const viewer = previewPdf ? window.open('', '_blank') : null
    setBusyDoc(doc.id); setError('')
    try {
      const blob = await documentBlob(doc.id, token, previewPdf ? 'preview' : 'download')
      const objectUrl = URL.createObjectURL(blob)
      if (previewPdf) {
        if (viewer) viewer.location.href = objectUrl
        else { const a = document.createElement('a'); a.href = objectUrl; a.target = '_blank'; a.rel = 'noopener'; a.click() }
      } else {
        const a = document.createElement('a'); a.href = objectUrl; a.download = doc.original_filename || `document-${doc.id}`; document.body.append(a); a.click(); a.remove()
      }
      // Allow time for the browser's PDF reader to consume the blob URL.
      setTimeout(() => URL.revokeObjectURL(objectUrl), 120_000)
    } catch (problem) { if (viewer) viewer.close(); handleError(problem) }
    finally { setBusyDoc(null) }
  }

  async function submitUpload(event) {
    event.preventDefault(); setUploading(true); setError('')
    const form = event.currentTarget
    const data = new FormData(form)
    try {
      await api('/api/documents/upload', token, { method: 'POST', body: data })
      form.reset(); setSuccess('Upload accepted. Watch for the READY status in the library.'); setTab('documents'); await loadDocuments()
    } catch (problem) { handleError(problem) }
    finally { setUploading(false) }
  }

  async function loadStats() {
    try {
      const [data, latestJobs, latestAudit] = await Promise.all([
        api('/api/admin/status', token),
        api('/api/admin/jobs', token),
        api('/api/admin/audit', token),
      ])
      setStats(data); setJobs(latestJobs.jobs); setAuditEvents(latestAudit.events)
    }
    catch (problem) { handleError(problem) }
  }
  useEffect(() => { if (tab === 'admin' && user?.role === 'ADMIN') loadStats() }, [tab, user])

  async function retryJob(id) {
    try {
      await api(`/api/admin/retry/${id}`, token, { method: 'POST' })
      setSuccess(`Document ${id} queued for indexing.`); await loadStats(); await loadDocuments()
    } catch (problem) { handleError(problem) }
  }
  async function saveMetadata(event) {
    event.preventDefault(); if (!editing) return
    setSavingAdmin(true)
    try {
      await api(`/api/admin/documents/${editing.id}`, token, { method: 'PATCH', body: {
        title: editing.title, description: editing.description, accessLevel: editing.access_level,
        departmentId: editing.department_id == null || editing.department_id === '' ? null : Number(editing.department_id),
      } })
      setEditing(null); setSuccess('Document metadata updated.'); await loadDocuments(); await loadStats()
    } catch (problem) { handleError(problem) } finally { setSavingAdmin(false) }
  }
  async function deleteDocument(doc) {
    if (!window.confirm(`Permanently delete “${doc.title}”?`)) return
    try {
      await api(`/api/admin/documents/${doc.id}`, token, { method: 'DELETE' })
      setSuccess('Document deleted.'); await loadDocuments(); await loadStats()
    } catch (problem) { handleError(problem) }
  } // User-triggered tab refresh is also available.

  if (checking) return <div className="loading-page"><div className="spinner"/>Checking session…</div>
  if (!user) return <><Login onLogin={signedIn}/><Notice message={error} onClose={() => setError('')}/></>
  const canUpload = true
  const navTabs = TABS.filter((entry) => !entry.roles || entry.roles.includes(user.role))
  return <div className="app-shell"><aside className={`sidebar ${mobileMenu ? 'open' : ''}`}>
    <div className="brand"><div className="brand-mark"><BookOpen size={23}/></div><span>Uni<span className="accent">Search</span></span></div>
    <div className="sidebar-caption">WORKSPACE</div>
    <nav className="nav-list" aria-label="Main navigation">{navTabs.map(({ id, label, icon: Icon }) => <button key={id} onClick={() => { setTab(id); setMobileMenu(false) }} className={`nav-button ${tab === id ? 'active' : ''}`}><Icon size={19}/>{label}</button>)}</nav>
    <div className="sidebar-footer"><div className="user-avatar"><UserRound size={19}/></div><div className="user-info"><strong>{user.full_name}</strong><small>{user.role}</small></div><button aria-label="Log out" className="icon-only" onClick={logout}><LogOut size={18}/></button></div>
  </aside>
  <main className="main-area"><header className="topbar"><button className="mobile-toggle icon-only" onClick={() => setMobileMenu(!mobileMenu)} aria-label="Toggle navigation"><Menu size={22}/></button><div className="topbar-crumb">UNIVERSITY <span>/</span> {tab.toUpperCase()}</div><div className="topbar-right"><span className="online-dot"/> Engine workspace <span className="role-pill">{user.role}</span></div></header>
    <div className="page-content"><Notice message={error} onClose={() => setError('')}/>{success && <div className="success-note" role="status">{success}<button className="text-button" onClick={() => setSuccess('')}>Dismiss</button></div>}
      {tab === 'search' && <><div className="page-heading"><p className="eyebrow">ENGINE 02 · SEARCH & RETRIEVAL</p><h1>Search academic documents</h1><p>Boolean retrieval and TF-IDF ranking powered by the persistent inverted index.</p></div><section className="search-hero"><div className="section-kicker"><Search size={16}/> FIND WHAT MATTERS</div><form className="search-form" onSubmit={doSearch}><Search size={23}/><input aria-label="Search query" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Try: machine AND learning, or (network OR security) NOT cryptography"/><button className="primary-button" disabled={searching}>{searching ? 'Searching…' : 'Search'} <ArrowRight size={17}/></button></form><p className="hint">Supports AND, OR, NOT, parentheses, and exact phrases such as "machine learning".</p></section>
        {searchResults ? <section className="results-block"><div className="section-head"><div><h2>Search results <span className="count">{searchResults.count}</span></h2><p>Ranked matches for “{searchResults.query}”</p></div></div>{searchResults.results.length ? <div className="doc-list">{searchResults.results.map((doc) => <DocumentCard key={doc.id} document={doc} onPreview={(doc) => openDocument(doc, 'preview')} onDownload={(doc) => openDocument(doc, 'download')} busy={busyDoc === doc.id}/>)}</div> : <div className="empty-state"><Search size={27}/><h3>No matching documents</h3><p>Try a simpler query or check whether your documents have finished indexing.</p></div>}</section> : <section className="feature-grid"><div className="feature-card"><Workflow size={25}/><strong>Document pipeline</strong><p>Upload → worker extraction → normalization → persistent index.</p></div><div className="feature-card"><Database size={25}/><strong>Persistent index</strong><p>Terms, posting lists, and positional data are stored in PostgreSQL.</p></div><div className="feature-card"><Shield size={25}/><strong>Permission aware</strong><p>Search and file retrieval enforce authorization before returning results.</p></div></section>}</>}
      {tab === 'documents' && <><div className="page-heading"><p className="eyebrow">DOCUMENT LIBRARY</p><div className="heading-actions"><div><h1>Your accessible documents</h1><p>Only files you are authorized to view appear here.</p></div><button className="secondary-button" onClick={loadDocuments} disabled={loadingDocs}><RefreshCw size={17}/> {loadingDocs ? 'Refreshing…' : 'Refresh'}</button></div></div><section className="panel"><div className="section-head"><h2>Academic documents <span className="count">{documents.length}</span></h2><span className="muted small">Indexing continues in the background</span></div>{documents.length ? <div className="doc-list">{documents.map((doc) => <DocumentCard key={doc.id} document={doc} onPreview={(doc) => openDocument(doc, 'preview')} onDownload={(doc) => openDocument(doc, 'download')} busy={busyDoc === doc.id}/>)}</div> : <div className="empty-state"><FileText size={27}/><h3>No documents yet</h3><p>{canUpload ? 'Upload your first document to build the index.' : 'Upload a document to start building your index.'}</p></div>}</section></>}
      {tab === 'upload' && canUpload && <><div className="page-heading"><p className="eyebrow">ENGINE 01 · PROCESSING WORKERS</p><h1>Upload and index a document</h1><p>PDF, DOC, DOCX, PPT and PPTX. Documents are validated before a background worker indexes them.</p></div><section className="panel upload-panel"><form className="form" onSubmit={submitUpload}><div className="form-grid"><label>Document title<input name="title" required maxLength={200} placeholder="e.g. Operating Systems Lecture Notes"/></label><label>Access level<select name="accessLevel" defaultValue="UNIVERSITY">{ACCESS.map((level) => <option key={level}>{level}</option>)}</select></label><label className="span-two">Description<textarea name="description" rows={3} maxLength={2000} placeholder="A short summary of this document"/></label><label>Department ID (optional for most access levels)<input type="number" min="1" name="departmentId" placeholder={user.department_id || 'Leave blank'}/></label><label>Document (PDF/DOC/DOCX/PPT/PPTX, up to 10 MB)<input name="document" type="file" accept=".pdf,.doc,.docx,.ppt,.pptx" required/></label></div><button className="primary-button" disabled={uploading}><UploadCloud size={19}/> {uploading ? 'Submitting…' : 'Upload document'}</button><p className="hint">Uploaded files start in PENDING or PROCESSING status. Refresh the library to check when indexing is READY.</p></form></section></>}
      {tab === 'admin' && user.role === 'ADMIN' && <><div className="page-heading"><p className="eyebrow">OPERATIONS & OBSERVABILITY</p><div className="heading-actions"><div><h1>Engine status</h1><p>Monitor document processing and available workers.</p></div><button className="secondary-button" onClick={loadStats}><RefreshCw size={17}/> Refresh</button></div></div><section className="panel"><div className="section-head"><h2>Indexing jobs</h2></div>{stats ? <><div className="stats-grid">{['READY', 'PROCESSING', 'PENDING', 'FAILED'].map((status) => <div className="stat-tile" key={status}><small>{status}</small><strong>{stats.documents.find((entry) => entry.status === status)?.count || 0}</strong></div>)}</div><p className="hint">Worker processes: {stats.workers.active} active · {stats.workers.waiting} waiting · capacity {stats.workers.concurrency}</p></> : <p>Load engine metrics to view current status.</p>}</section>
        <section className="panel admin-panel"><div className="section-head"><h2>Processing jobs</h2></div>
          {jobs.map((job) => <div className="admin-row" key={job.id}><div><strong>{job.title}</strong><div className="muted small">Job #{job.id} · {job.state} · {job.attempts} attempts</div>{job.last_error && <p className="error-inline">{job.last_error}</p>}</div><button className="secondary-button" disabled={['QUEUED','RUNNING','RETRY_WAIT'].includes(job.state)} onClick={() => retryJob(job.document_id)}><RefreshCw size={15}/> Retry / Reindex</button></div>)}
          {!jobs.length && <p className="muted">No processing jobs yet.</p>}
        </section>
        <section className="panel admin-panel"><div className="section-head"><h2>Document management</h2></div>
          {documents.map((doc) => <div className="admin-row" key={doc.id}><div><strong>{doc.title}</strong><div className="muted small">{doc.access_level} · {doc.status}</div></div><div className="doc-actions"><button className="quiet-button" onClick={() => setEditing({ ...doc })}>Edit</button><button className="quiet-button danger" onClick={() => deleteDocument(doc)}>Delete</button></div></div>)}
          {editing && <form className="form edit-form" onSubmit={saveMetadata}><h3>Edit document #{editing.id}</h3><label>Title<input required maxLength={200} value={editing.title} onChange={(event) => setEditing({ ...editing, title: event.target.value })}/></label><label>Description<textarea rows={2} maxLength={2000} value={editing.description} onChange={(event) => setEditing({ ...editing, description: event.target.value })}/></label><label>Access<select value={editing.access_level} onChange={(event) => setEditing({ ...editing, access_level: event.target.value })}>{ACCESS.map((x) => <option key={x}>{x}</option>)}</select></label><label>Department ID<input type="number" min="1" value={editing.department_id ?? ''} onChange={(event) => setEditing({ ...editing, department_id: event.target.value })}/></label><div className="doc-actions"><button className="primary-button" disabled={savingAdmin}>Save changes</button><button className="secondary-button" type="button" onClick={() => setEditing(null)}>Cancel</button></div></form>}
        </section>
        <section className="panel admin-panel"><div className="section-head"><h2>Audit trail</h2></div>
          {auditEvents.slice(0, 25).map((entry) => <div className="admin-row" key={entry.id}><div><strong>{entry.action}</strong><div className="muted small">{entry.actor_email || 'Unknown'} · {entry.outcome} · {new Date(entry.created_at).toLocaleString()}</div></div></div>)}
          {!auditEvents.length && <p className="muted">No audit events recorded yet.</p>}
        </section></>}
    </div>
  </main></div>
}
