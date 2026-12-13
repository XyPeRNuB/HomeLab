// Home Lab sign-in page
const $ = (s) => document.querySelector(s)
const next = (() => {
  const n = new URLSearchParams(location.search).get('next') || '/'
  const ok = n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/\\') ? n : '/'
  // the page you were opening (#settings…) rides along on the redirect's address
  return ok.includes('#') || !location.hash ? ok : ok + location.hash
})()
try { const u = localStorage.getItem('homelab-user'); if (u) $('#user').value = u } catch {}
;($('#user').value ? $('#pass') : $('#user')).focus()

$('#eye').addEventListener('click', () => {
  const p = $('#pass'), show = p.type === 'password'
  p.type = show ? 'text' : 'password'
  $('#eye').setAttribute('aria-label', show ? 'Hide password' : 'Show password')
  p.focus()
})

$('#f').addEventListener('submit', async (e) => {
  e.preventDefault()
  const user = $('#user').value.trim(), password = $('#pass').value
  const err = $('#err')
  if (!user || !password) { err.textContent = 'Enter your username and password.'; return }
  err.textContent = ''
  $('#go').disabled = true; $('#go').textContent = 'Signing in…'; $('#logo').classList.add('busy')
  try {
    const r = await fetch('/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-homelab': '1' },
      body: JSON.stringify({ user, password, remember: $('#remember').checked }),
    })
    const b = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(b.detail || `Couldn't sign in (HTTP ${r.status})`)
    try { localStorage.setItem('homelab-user', user) } catch {}
    location.replace(next)
  } catch (x) {
    err.textContent = x.message === 'Failed to fetch' ? 'Can’t reach the server.' : x.message
    $('#f').classList.remove('shake'); void $('#f').offsetWidth; $('#f').classList.add('shake')
    $('#pass').select()
    $('#go').disabled = false; $('#go').textContent = 'Sign in'; $('#logo').classList.remove('busy')
  }
})
