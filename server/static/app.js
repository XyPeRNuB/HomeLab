// Home Lab web page. Plain JavaScript, no build step: pages are views switched by the URL hash.
'use strict'
const REPO = 'XyPeRNuB/HomeLab'
const $ = (s, r = document) => r.querySelector(s)
const $$ = (s, r = document) => [...r.querySelectorAll(s)]
const H = { 'x-homelab': '1' } // changes must carry this header (see main.py)

// ------------------------------------------------------------ helpers ----
const fmtBytes = (b, d = 1) => {
  if (b == null || isNaN(b)) return '—'
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let i = 0
  while (Math.abs(b) >= 1024 && i < u.length - 1) { b /= 1024; i++ }
  return `${b.toFixed(i < 2 ? 0 : d)} ${u[i]}`
}
// speeds in bits per second (1 Mbps = 1,000,000 bits/s), the way hosting providers and ISPs quote them
const fmtBits = (bps, d = 1) => {
  if (bps == null || isNaN(bps)) return '—'
  const u = ['bps', 'Kbps', 'Mbps', 'Gbps', 'Tbps']
  let i = 0
  while (Math.abs(bps) >= 1000 && i < u.length - 1) { bps /= 1000; i++ }
  return `${bps.toFixed(i === 0 || bps >= 100 ? 0 : d)} ${u[i]}`
}
const fmtRate = (bytesPerSec) => fmtBits(bytesPerSec * 8)
const fmtDiskRate = (b) => `${fmtBytes(b)}/s` // disks are measured in bytes (MB/s)
const fmtUptime = (s) => {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60)
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`
}
const fmtPct = (v) => `${v.toFixed(v < 10 ? 1 : 0)}%`
const fmtCpu = (v) => `${v.toFixed(v < 1 ? 2 : v < 10 ? 1 : 0)}%`
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const clamp = (v, a = 0, b = 100) => Math.max(a, Math.min(b, v))
const icon = (name, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`
const hueOf = (s) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)
// an app's own logo when Home Lab has one (static/logos), otherwise a coloured icon
const avatar = (name, hue, logo, light) => logo && /^\/static\/logos\/[a-z0-9-]+\.(svg|png)$/.test(logo)
  ? `<span class="avatar logo${light ? ' light' : ''}" style="--h:${hue}" aria-hidden="true"><img src="${logo}" alt="" decoding="async"></span>`
  : `<span class="avatar" style="--h:${hue}" aria-hidden="true">${icon(name)}</span>`
const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim()
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const ago = (when) => {
  const s = (Date.now() - (typeof when === 'number' ? when * 1000 : new Date(when))) / 1000
  return s < 90 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`
}
const dateStr = (ts) => new Date(ts * 1000).toLocaleDateString([], { dateStyle: 'medium' })
const ICON_NAMES = new Set($$('svg symbol[id^="i-"]').map((s) => s.id.slice(2)))
const APP_ICON = { jellyfin: 'film', plex: 'film', emby: 'film', navidrome: 'music', qbittorrent: 'down', transmission: 'down',
  sonarr: 'tv', radarr: 'film', prowlarr: 'search', bazarr: 'captions', ssh: 'shield', tailscale: 'network', docker: 'package' }
const appIcon = (id, named) => (named && ICON_NAMES.has(named) ? named : APP_ICON[id] || 'package')
// URLs from the server use {host}: this page's own address, so they work at home and over Tailscale
const appUrl = (u) => (u ? u.replace('{host}', location.hostname.includes(':') ? `[${location.hostname}]` : location.hostname) : u)

const toast = (msg, bad = false) => {
  const t = $('#toast')
  $('span', t).textContent = msg
  $('use', t).setAttribute('href', bad ? '#i-alert' : '#i-check')
  t.className = 'toast'
  void t.offsetWidth
  t.className = `toast show${bad ? ' bad' : ''}`
  clearTimeout(toast.timer)
  toast.timer = setTimeout(() => (t.className = 'toast'), 4200)
}
// a browser whose sign-in ran out goes back to the sign-in page (the apps sign in by themselves)
const IN_APP = /HomeLab(Android|Desktop)\//.test(navigator.userAgent)
const signedOut = (r) => {
  if (r.status !== 401 || IN_APP) return false
  location.replace(`/login?next=${encodeURIComponent(location.pathname + location.hash)}`)
  return true
}
const getJSON = async (url) => {
  const r = await fetch(url, { cache: 'no-store' })
  if (signedOut(r)) throw new Error('Signed out')
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || `HTTP ${r.status}`)
  return r.json()
}
const post = async (url, body) => {
  const r = await fetch(url, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })
  if (signedOut(r)) throw new Error('Signed out')
  const b = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(b.detail || `HTTP ${r.status}`)
  return b
}
const safe = (fn) => Promise.resolve().then(fn).catch((e) => console.warn(e))
const setSub = (sel, html) => { const el = typeof sel === 'string' ? $(sel) : sel; if (el && el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html } }
const badge = (cls, text) => `<span class="badge ${cls}"><i></i>${esc(text)}</span>`
const meterBar = (pct, cls = '', color = '') => `<div class="meter ${cls}"><i style="width:${clamp(pct).toFixed(1)}%${color ? `;--c:${color}` : ''}"></i></div>`
const level = (v, warn, bad) => (v >= bad ? 'bad' : v >= warn ? 'warn' : '')

// Meter: a slim bar under the value (replaces the old ring gauges). Built once per element; later calls
// only move the fill, which CSS animates. pct is 0–100, null for "no reading".
function gauge(el, pct, color) {
  if (!el) return
  let bar = el.querySelector(':scope > .g-bar')
  if (!bar) {
    el.insertAdjacentHTML('beforeend', '<div class="g-bar" aria-hidden="true"><i></i></div>')
    bar = el.lastElementChild
  }
  const p = pct == null || Number.isNaN(pct) ? 0 : clamp(pct)
  if (color) el.style.setProperty('--g', color)
  el.classList.toggle('empty', pct == null)
  bar.firstElementChild.style.width = `${p.toFixed(1)}%`
}
// Memory & storage: one row per item (name, detail, percent, bar). Kept in place so the bars animate.
function gaugeGrid(box, items) {
  const keys = items.map((it) => it.key).join('|')
  if (box.dataset.keys !== keys) {
    box.dataset.keys = keys
    box.innerHTML = items.map(() => '<div class="mg"><div class="mg-row"><span class="mg-t"></span><span class="mg-s"></span><span class="g-v"></span></div><div class="gauge sm"></div></div>').join('')
  }
  items.forEach((it, i) => {
    const m = box.children[i]
    gauge($('.gauge', m), it.pct, it.color)
    $('.g-v', m).innerHTML = it.pct == null ? '–' : `${it.pct.toFixed(0)}<small>%</small>`
    $('.mg-t', m).textContent = it.label
    $('.mg-s', m).textContent = it.sub
    m.title = it.title || ''
  })
}
// How a total splits into download and upload: one bar, two colours
const splitRing = ([rx, tx]) => {
  const all = rx + tx, a = all ? (rx / all) * 100 : 0
  return `<div class="split" title="${all ? `${a.toFixed(0)}% download · ${(100 - a).toFixed(0)}% upload` : 'nothing yet'}">` +
    `<div class="split-bar">${all ? `<i class="s-rx" style="width:${a.toFixed(1)}%"></i><i class="s-tx" style="width:${(100 - a).toFixed(1)}%"></i>` : ''}</div>` +
    `<span>${all ? `${a.toFixed(0)}% down · ${(100 - a).toFixed(0)}% up` : 'No traffic yet'}</span></div>`
}
const gStats = (rows) => rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')
const levelColor = (v, warn, bad, base) => cssVar(v >= bad ? '--bad' : v >= warn ? '--warn' : base)
const copyText = async (text) => {
  try { await navigator.clipboard.writeText(text); toast('Copied') } catch { toast('Couldn’t copy: select it and copy by hand', true) }
}

// A styled replacement for confirm(): resolves true when confirmed. Optional "type this word" guard.
function confirmBox({ title, text, word = '', button = 'Confirm', danger = true, ic = 'alert' }) {
  const d = $('#confirm-dlg')
  $('#cf-title').textContent = title
  $('#cf-text').textContent = text
  $('use', $('#cf-ic')).setAttribute('href', `#i-${ic}`)
  $('#cf-ic').className = `modal-ic ${danger ? 'bad' : ''}`
  $('#cf-type-wrap').hidden = !word
  $('#cf-word-show').textContent = word
  $('#cf-word').value = ''
  const go = $('#cf-go')
  go.textContent = button
  go.className = `btn ${danger ? 'danger solid' : 'primary'}`
  go.disabled = !!word
  $('#cf-word').oninput = () => (go.disabled = $('#cf-word').value.trim().toLowerCase() !== word)
  d.returnValue = ''
  d.showModal()
  ;(word ? $('#cf-word') : go).focus()
  return new Promise((res) => d.addEventListener('close', () => res(d.returnValue === 'go'), { once: true }))
}

// ------------------------------------------------------------- charts ----
let histHours = 24
let hist = []
const live = []
const series = () => {
  const lastT = hist.length ? hist[hist.length - 1].t : 0
  return hist.concat(live.filter((p) => p.t > lastT))
}

function bucket(pts, key, t0, t1, n) {
  const out = new Array(n).fill(null)
  const dt = (t1 - t0) / n
  const maxGap = Math.max(150, dt * 1.5)
  let j = 0, prev = null
  while (j < pts.length && pts[j].t < t0) { if (pts[j][key] != null) prev = { t: pts[j].t, v: pts[j][key] }; j++ }
  for (let i = 0; i < n; i++) {
    const a = t0 + i * dt, b = a + dt
    let sum = 0, cnt = 0
    while (j < pts.length && pts[j].t < b) {
      const v = pts[j][key]
      if (v != null) { sum += v; cnt++; prev = { t: pts[j].t, v } }
      j++
    }
    if (cnt) out[i] = sum / cnt
    else if (prev && a - prev.t <= maxGap) out[i] = prev.v
  }
  return out
}

function prepCanvas(c) {
  const r = c.getBoundingClientRect()
  const dpr = window.devicePixelRatio || 1
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr)
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h }
  const ctx = c.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, r.width, r.height)
  return { ctx, w: r.width, h: r.height }
}
const rgba = (hex, a) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return `rgba(${r},${g},${b},${a})`
}
function tracePath(ctx, xs, ys, close = null) {
  let open = false, start = 0
  const finish = (end) => { if (close != null) { ctx.lineTo(xs[end], close); ctx.lineTo(xs[start], close); ctx.closePath() } }
  for (let i = 0; i < ys.length; i++) {
    if (ys[i] == null) { if (open) finish(i - 1); open = false; continue }
    if (!open) { ctx.moveTo(xs[i], ys[i]); open = true; start = i; continue }
    const mx = (xs[i - 1] + xs[i]) / 2
    ctx.bezierCurveTo(mx, ys[i - 1], mx, ys[i], xs[i], ys[i])
  }
  if (open) finish(ys.length - 1)
}

const TIME_STEP = { 1: 15 * 60, 6: 3600, 24: 4 * 3600 }
const charts = {}

function yAxis(ctx, st, L, T, pw, ph) {
  const grid = cssVar('--grid'), ink3 = cssVar('--text-3')
  ctx.textBaseline = 'middle'; ctx.textAlign = 'right'
  for (let v = 0; v <= st.top + 1e-9; v += st.step) {
    const y = Math.round(T + ph * (1 - v / st.top)) + 0.5
    ctx.fillStyle = grid
    ctx.fillRect(L, y, pw, 1)
    ctx.fillStyle = ink3
    ctx.fillText(st.fmtAxis(v), L - 10, y)
  }
}
function axisWidth(ctx, st) {
  let L = 0
  for (let v = 0; v <= st.top + 1e-9; v += st.step) L = Math.max(L, ctx.measureText(st.fmtAxis(v)).width + 14)
  return L
}

function drawChart(id, hover = charts[id]?.hover ?? null) {
  const st = charts[id]
  if (!st) return
  const el = document.getElementById(id)
  if (!el || !el.offsetParent) return
  const { ctx, w, h } = prepCanvas($('canvas', el))
  ctx.font = `11px ${cssVar('--mono')}`
  const L = axisWidth(ctx, st), R = 6, T = 10, B = 24
  const pw = w - L - R, ph = h - T - B
  const n = st.n
  const xs = Array.from({ length: n }, (_, i) => L + ((i + 0.5) * pw) / n)
  const yOf = (v) => (v == null ? null : T + ph * (1 - clamp(v / st.top, 0, 1)))
  yAxis(ctx, st, L, T, pw, ph)
  ctx.fillStyle = cssVar('--text-3'); ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'
  const tz = new Date().getTimezoneOffset() * 60
  let step = st.tstep || TIME_STEP[histHours] || 3600
  const tf = { hour: '2-digit', minute: '2-digit', ...(step < 60 ? { second: '2-digit' } : {}) }
  const lw = ctx.measureText(step < 60 ? '00:00:00 AM' : '00:00 AM').width + 18
  while ((step / (st.t1 - st.t0)) * pw < lw) step = step < 60 && step * 2 > 60 ? 60 : step * 2
  if (step >= 60) delete tf.second
  for (let t = Math.ceil((st.t0 - tz) / step) * step + tz; t < st.t1; t += step) {
    const x = L + ((t - st.t0) / (st.t1 - st.t0)) * pw
    if (x < L + lw / 2 || x > w - lw / 2) continue
    ctx.fillText(new Date(t * 1000).toLocaleTimeString([], tf), x, h - 6)
  }
  for (const s of st.series) {
    const ys = s.cols.map(yOf)
    const g = ctx.createLinearGradient(0, T, 0, T + ph)
    g.addColorStop(0, rgba(s.color, 0.12)); g.addColorStop(1, rgba(s.color, 0))
    ctx.beginPath(); tracePath(ctx, xs, ys, T + ph); ctx.fillStyle = g; ctx.fill()
  }
  for (const s of st.series) {
    const ys = s.cols.map(yOf)
    glowLine(ctx, xs, ys, s.color, 2)
    if (hover == null) endDot(ctx, xs, ys, s.color, 3.5)
  }
  if (hover != null) {
    const x = Math.round(xs[hover]) + 0.5
    ctx.fillStyle = 'rgba(255,255,255,.28)'
    ctx.fillRect(x - 0.5, T, 1, ph)
    for (const s of st.series) {
      const y = yOf(s.cols[hover])
      if (y == null) continue
      ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2)
      ctx.fillStyle = s.color; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = cssVar('--card'); ctx.stroke()
    }
  }
  st.geom = { L, pw, n, xs }
}

// Grouped bars per day (Network page): download and upload side by side.
function drawBars(id, hover = charts[id]?.hover ?? null) {
  const st = charts[id]
  if (!st) return
  const el = document.getElementById(id)
  if (!el || !el.offsetParent) return
  const { ctx, w, h } = prepCanvas($('canvas', el))
  ctx.font = `11px ${cssVar('--mono')}`
  const L = axisWidth(ctx, st), R = 6, T = 10, B = 24
  const pw = w - L - R, ph = h - T - B
  const n = st.days.length
  const slot = pw / n
  const bw = Math.max(2, Math.min(14, (slot - 4) / 2))
  yAxis(ctx, st, L, T, pw, ph)
  const xs = []
  st.days.forEach((d, i) => {
    const cx = L + (i + 0.5) * slot
    xs.push(cx)
    if (hover === i) { ctx.fillStyle = 'rgba(255,255,255,.05)'; ctx.fillRect(L + i * slot, T, slot, ph) }
    ;[[d.rx, st.colors[0], cx - bw - 1], [d.tx, st.colors[1], cx + 1]].forEach(([v, color, x]) => {
      const bh = Math.max(v > 0 ? 2 : 0, (v / st.top) * ph)
      ctx.fillStyle = color
      const r = Math.min(3, bw / 2, bh)
      ctx.beginPath()
      ctx.moveTo(x, T + ph); ctx.lineTo(x, T + ph - bh + r); ctx.quadraticCurveTo(x, T + ph - bh, x + r, T + ph - bh)
      ctx.lineTo(x + bw - r, T + ph - bh); ctx.quadraticCurveTo(x + bw, T + ph - bh, x + bw, T + ph - bh + r); ctx.lineTo(x + bw, T + ph)
      ctx.fill()
    })
  })
  ctx.fillStyle = cssVar('--text-3'); ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'
  const every = Math.max(1, Math.ceil(70 / slot))
  st.days.forEach((d, i) => {
    if ((n - 1 - i) % every) return
    ctx.fillText(new Date(d.date + 'T12:00:00').toLocaleDateString([], { month: 'short', day: 'numeric' }), xs[i], h - 6)
  })
  st.geom = { L, pw, n, xs }
}

function showTip(id, i) {
  const st = charts[id]
  const el = document.getElementById(id)
  let tip = $('.chart-tip', el)
  if (!tip) { tip = document.createElement('div'); tip.className = 'chart-tip'; tip.setAttribute('aria-hidden', 'true'); el.append(tip) }
  tip.replaceChildren()
  const head = document.createElement('div')
  head.className = 't'
  let rows
  if (st.days) {
    const d = st.days[i]
    head.textContent = new Date(d.date + 'T12:00:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
    rows = [['Download', d.rx, st.colors[0]], ['Upload', d.tx, st.colors[1]]].map(([l, v, c]) => ({ label: l, value: fmtBytes(v), color: c }))
  } else {
    const t = st.t0 + ((i + 0.5) * (st.t1 - st.t0)) / st.n
    const secs = Math.round(st.t1 - t), short = st.t1 - st.t0 <= 900, ago_ = Math.round(secs / 60)
    head.textContent = `${new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(short ? { second: '2-digit' } : {}) })} · ${
      short ? (secs < 5 ? 'now' : secs < 90 ? `${secs} s ago` : `${ago_} min ago`) : ago_ < 1 ? 'now' : ago_ < 120 ? `${ago_} min ago` : `${Math.round(ago_ / 60)} h ago`}`
    rows = st.series.map((s) => ({ label: s.label, value: s.cols[i] == null ? '–' : st.fmt(s.cols[i]), color: s.color }))
  }
  tip.append(head)
  for (const r of rows) {
    const row = document.createElement('div'); row.className = 'r'
    const k = document.createElement('i'); k.style.background = r.color
    const v = document.createElement('b'); v.textContent = r.value
    const l = document.createElement('span'); l.textContent = r.label
    row.append(k, v, l); tip.append(row)
  }
  el.classList.add('hov')
  const x = st.geom.xs[i], tw = tip.offsetWidth, w = el.clientWidth
  tip.style.left = `${x + 14 + tw > w ? Math.max(0, x - 14 - tw) : x + 14}px`
}

function attachHover(id) {
  const el = document.getElementById(id)
  const draw = (i) => (charts[id]?.days ? drawBars(id, i) : drawChart(id, i))
  el.addEventListener('pointermove', (e) => {
    const st = charts[id]
    if (!st?.geom) return
    const x = e.clientX - el.getBoundingClientRect().left
    const i = clamp(Math.floor(((x - st.geom.L) / st.geom.pw) * st.geom.n), 0, st.geom.n - 1)
    st.hover = i
    draw(i); showTip(id, i)
  })
  el.addEventListener('pointerleave', () => {
    if (!charts[id]) return
    charts[id].hover = null
    el.classList.remove('hov'); draw(null)
  })
}

const PCT_TOPS = [[10, 2.5], [20, 5], [40, 10], [60, 15], [80, 20], [100, 25]]
function bytesTop(peak, min = 4096) {
  const m = [1, 2, 4, 8, 10, 20, 40, 80, 100, 200, 400, 800]
  let unit = 1
  while (peak / unit >= 1000 && unit < 1024 ** 4) unit *= 1024
  return Math.max((m.find((x) => x * unit >= peak * 1.1) ?? 1000) * unit, min)
}
// a round top for a speed axis in bits per second: 1, 2, 4 or 8 × a power of ten, so quarters stay round
function bitsTop(peak, min = 8000) {
  const want = Math.max(peak * 1.1, min)
  const p = 10 ** Math.floor(Math.log10(want))
  return ([1, 2, 4, 8, 10].find((m) => m * p >= want) ?? 10) * p
}
const fmtAxisBytes = (v) => (v === 0 ? '0' : fmtBytes(v, v >= 1024 ** 2 && v % 1024 ** 2 ? 1 : 0))
const peakOf = (...arrs) => Math.max(0, ...arrs.flat().filter((v) => v != null))

const OVERVIEW_CHARTS = {
  'ch-sys': (t0, t1, n) => {
    const cpu = bucket(series(), 'cpu', t0, t1, n), mem = bucket(series(), 'mem', t0, t1, n)
    const [top, step] = PCT_TOPS.find(([t]) => t >= peakOf(cpu, mem) * 1.1) ?? [100, 25]
    return { top, step, fmt: fmtPct, fmtAxis: (v) => `${+v.toFixed(1)}%`,
      series: [{ label: 'CPU', color: cssVar('--s-cpu'), cols: cpu }, { label: 'Memory', color: cssVar('--s-mem'), cols: mem }] }
  },
  'ch-net': (t0, t1, n) => {
    const rx = bucket(series(), 'rx', t0, t1, n), tx = bucket(series(), 'tx', t0, t1, n)
    const top = bitsTop(peakOf(rx, tx) * 8) / 8
    return { top, step: top / 4, fmt: fmtRate, fmtAxis: (v) => (v === 0 ? '0' : fmtBits(v * 8, 1).replace('.0 ', ' ')),
      series: [{ label: 'Download', color: cssVar('--s-down'), cols: rx }, { label: 'Upload', color: cssVar('--s-up'), cols: tx }] }
  },
}

// A line with a soft fill, ending in a dot at the latest value; `more` adds extra lines on the same scale.
function drawSpark(c, st) {
  if (!c || !c.offsetParent) return
  const { ctx, w, h } = prepCanvas(c)
  const yOf = (v) => (v == null ? null : 8 + (h - 10) * (1 - clamp((v - st.lo) / (st.top - st.lo || 1), 0, 1)))
  for (const [i, line] of [{ cols: st.cols, color: st.color }, ...(st.more || [])].entries()) {
    const n = line.cols.length
    const xs = Array.from({ length: n }, (_, k) => 3 + (k * (w - 10)) / Math.max(1, n - 1))
    const ys = line.cols.map(yOf)
    const g = ctx.createLinearGradient(0, 0, 0, h)
    g.addColorStop(0, rgba(line.color, i ? 0.08 : 0.18)); g.addColorStop(1, rgba(line.color, 0))
    ctx.beginPath(); tracePath(ctx, xs, ys, h); ctx.fillStyle = g; ctx.fill()
    glowLine(ctx, xs, ys, line.color, 1.8)
    endDot(ctx, xs, ys, line.color, 3)
  }
}
function glowLine(ctx, xs, ys, color, width) {
  ctx.save()
  ctx.beginPath(); tracePath(ctx, xs, ys); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke()
  ctx.restore()
}
function endDot(ctx, xs, ys, color, r) {
  let i = ys.length - 1
  while (i >= 0 && ys[i] == null) i--
  if (i < 0) return
  ctx.save()
  ctx.beginPath(); ctx.arc(xs[i], ys[i], r + 2, 0, Math.PI * 2); ctx.fillStyle = cssVar('--card'); ctx.fill()
  ctx.beginPath(); ctx.arc(xs[i], ys[i], r, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill()
  ctx.restore()
}

function drawOverview() {
  const t1 = Date.now() / 1000, t0 = t1 - histHours * 3600
  for (const [id, build] of Object.entries(OVERVIEW_CHARTS)) {
    const el = document.getElementById(id)
    if (!el.offsetParent) continue
    const n = clamp(Math.floor((el.clientWidth - 58) / 4), 30, 360)
    charts[id] = { ...build(t0, t1, n), t0, t1, n, hover: charts[id]?.hover ?? null }
    drawChart(id)
    if (charts[id].hover != null && el.classList.contains('hov')) showTip(id, Math.min(charts[id].hover, n - 1))
  }
  const s1 = t1 - 3600
  for (const [id, key, color, auto] of [['sp-cpu', 'cpu', '--s-cpu'], ['sp-mem', 'mem', '--s-mem'], ['sp-temp', 'temp', '--s-temp', true]]) {
    const c = document.getElementById(id)
    const n = clamp(Math.floor(c.clientWidth / 5), 20, 120)
    const cols = bucket(series(), key, s1, t1, n)
    const vals = cols.filter((v) => v != null)
    const mx = vals.length ? Math.max(...vals) : 1, mn = vals.length ? Math.min(...vals) : 0
    drawSpark(c, { cols, color: cssVar(color), lo: auto ? Math.max(0, mn - 4) : 0, top: auto ? mx + 3 : Math.max(mx * 1.25, 5) })
  }
  const nc = document.getElementById('sp-net')
  const nn = clamp(Math.floor(nc.clientWidth / 5), 20, 120)
  const rxs = bucket(series(), 'rx', s1, t1, nn), txs = bucket(series(), 'tx', s1, t1, nn)
  drawSpark(nc, { cols: rxs, color: cssVar('--s-down'), lo: 0, top: Math.max(peakOf(rxs, txs) * 1.15, 1024),
    more: [{ cols: txs, color: cssVar('--s-up') }] })
}

let drawQueued = false
const redraw = () => {
  if (drawQueued) return
  drawQueued = true
  requestAnimationFrame(() => {
    drawQueued = false
    try {
      if (view === 'app') drawAppCharts()
      else if (view === 'overview') drawOverview()
      else if (view === 'network') drawNetwork()
    } catch (e) { console.error(e) }
  })
}
new ResizeObserver(redraw).observe($('.main'))

// ------------------------------------------------------------- system ----
let sys = null
let online = true

async function loadSystem() {
  const s = await getJSON('/api/system')
  sys = s
  const m = s.memory
  const memPct = (m.used / m.total) * 100
  const swapPct = m.swapTotal ? (m.swapUsed / m.swapTotal) * 100 : 0
  const net = Object.entries(s.net || {}).filter(([k]) => !/^(tailscale|wg|tun|zt)/.test(k))
  const rx = net.reduce((a, [, v]) => a + v.rx, 0), tx = net.reduce((a, [, v]) => a + v.tx, 0)

  $('#host-name').textContent = s.host
  $('#host-os').textContent = s.os
  $('#host-kernel').textContent = s.kernel
  $('#host-kernel').title = s.kernel
  $('#host-uptime').textContent = fmtUptime(s.uptime)
  $('#foot-txt').textContent = `${features.name}${features.version ? ` ${features.version}` : ''} · ${s.host} · ${s.os}`

  const recent = series().filter((p) => p.t >= Date.now() / 1000 - histHours * 3600)
  const peak = (k) => { const v = recent.map((p) => p[k]).filter((x) => x != null); return v.length ? Math.max(...v) : null }
  const avg = (k) => { const v = recent.map((p) => p[k]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null }
  const hrs = `${histHours} h`
  gauge($('#g-cpu'), s.cpu, levelColor(s.cpu, 60, 85, '--s-cpu'))
  $('#t-cpu').innerHTML = `${s.cpu.toFixed(0)}<small>%</small>`
  $('#t-cpu-cap').textContent = 'in use'
  $('#t-cpu-badge').innerHTML = s.cpu >= 85 ? badge('bad', 'Busy') : s.cpu >= 60 ? badge('warn', 'High') : badge('good', 'Normal')
  const cpuPeak = peak('cpu')
  $('#t-cpu-stats').innerHTML = gStats([['Load', s.load[0].toFixed(2)], ['Threads', s.cores], [`Peak ${hrs}`, cpuPeak == null ? '–' : `${cpuPeak.toFixed(0)}%`]])
  gauge($('#g-mem'), memPct, levelColor(memPct, 75, 90, '--s-mem'))
  $('#t-mem').innerHTML = `${(m.used / 1024 ** 3).toFixed(1)}<small>GB</small>`
  $('#t-mem-cap').textContent = `${memPct.toFixed(0)}% used`
  $('#t-mem-badge').innerHTML = memPct >= 90 ? badge('bad', 'Full') : memPct >= 75 ? badge('warn', 'High') : badge('good', 'Normal')
  $('#t-mem-stats').innerHTML = gStats([['Free', esc(fmtBytes(m.available))], ['Total', esc(fmtBytes(m.total))], ['Swap', m.swapTotal ? `${swapPct.toFixed(0)}%` : 'none']])
  if (s.temp != null) {
    // the scale runs 20–100 °C, so a cool idle processor still shows a little arc
    gauge($('#g-temp'), ((s.temp - 20) / 80) * 100, levelColor(s.temp, 70, 85, '--s-temp'))
    $('#t-temp').innerHTML = `${s.temp.toFixed(0)}<small>°C</small>`
    $('#t-temp-cap').textContent = 'processor'
    $('#t-temp-badge').innerHTML = s.temp >= 85 ? badge('bad', 'Hot') : s.temp >= 70 ? badge('warn', 'Warm') : badge('good', 'Cool')
    const tp = peak('temp'), ta = avg('temp'), tl = recent.map((p) => p.temp).filter((v) => v != null)
    $('#t-temp-stats').innerHTML = gStats([[`Peak ${hrs}`, tp == null ? '–' : `${tp.toFixed(0)}°C`], ['Average', ta == null ? '–' : `${ta.toFixed(0)}°C`],
      ['Lowest', tl.length ? `${Math.min(...tl).toFixed(0)}°C` : '–']])
  } else {
    gauge($('#g-temp'), null)
    $('#t-temp').textContent = 'n/a'
    $('#t-temp-cap').textContent = 'no sensor'
    $('#t-temp-stats').innerHTML = gStats([['Sensor', 'not found']])
  }
  $('#t-rx').textContent = fmtRate(rx)
  $('#t-tx').textContent = fmtRate(tx)
  for (const id of ['t-rx', 't-tx']) $(`#${id}`).classList.remove('skel')
  if (netSummary) $('#t-net-sub').textContent = `This month ↓ ${fmtBytes(netSummary.month[0])} · ↑ ${fmtBytes(netSummary.month[1])}`
  else $('#t-net-sub').textContent = net.map(([k]) => k).join(' · ') || 'no network'

  $('#cpu-model').textContent = (s.cpuModel || '').replace(/\(R\)|\(TM\)|CPU /g, '').replace(/\s+/g, ' ').trim()
  const cores = s.cpus || []
  const cpuColor = cssVar('--s-cpu')
  $('#cores').innerHTML =
    `<div class="bar-row"><span class="k">Total</span>${meterBar(s.cpu, level(s.cpu, 60, 85), cpuColor)}<span class="v">${s.cpu.toFixed(0)}%</span></div>` +
    `<div class="cores-grid${cores.length > 8 ? ' many' : ''}">${cores.map((v, i) => `<div class="bar-row"><span class="k">C${i}</span>${meterBar(v, level(v, 60, 85), cpuColor)}<span class="v">${v.toFixed(0)}%</span></div>`).join('')}</div>`
  $('#load').innerHTML = ['1 min', '5 min', '15 min'].map((k, i) => `<div class="pill"><small>Load · ${k}</small><b>${s.load[i].toFixed(2)}</b></div>`).join('') +
    `<div class="pill"><small>Threads</small><b>${s.cores}</b></div>`
  $('#mem-total').textContent = `${fmtBytes(m.total)} RAM`
  gaugeGrid($('#storage'), [
    { key: 'mem', label: 'Memory', pct: memPct, color: levelColor(memPct, 75, 90, '--s-mem'), sub: `${fmtBytes(m.used)} of ${fmtBytes(m.total)}`,
      title: `${fmtBytes(m.available)} available of ${fmtBytes(m.total)}` },
    { key: 'swap', label: 'Swap', pct: m.swapTotal ? swapPct : null, color: levelColor(swapPct, 60, 85, '--s-up'),
      sub: m.swapTotal ? `${fmtBytes(m.swapUsed)} of ${fmtBytes(m.swapTotal)}` : 'no swap' },
    ...s.disks.map((d) => {
      const pct = (d.used / d.total) * 100
      return { key: `disk:${d.path}`, label: d.label, pct, color: levelColor(pct, 80, 90, '--accent'), sub: `${fmtBytes(d.total - d.used)} free`,
        title: `${d.path}: ${fmtBytes(d.used)} of ${fmtBytes(d.total)} used` }
    }),
  ])

  live.push({ t: Date.now() / 1000, cpu: s.cpu, mem: memPct, temp: s.temp, rx, tx })
  while (live.length && live[0].t < Date.now() / 1000 - 7200) live.shift()
  if (view === 'overview') redraw()
  setHeader(); renderChips()
}

function setConn(ok) {
  online = ok
  for (const [sel, txt] of [['#conn', ok ? 'Live' : 'Offline · retrying'], ['#conn-m', ok ? 'Live' : 'Offline']]) {
    $(sel).classList.toggle('off', !ok)
    $('span', $(sel)).textContent = txt
  }
  setHeader()
}
async function pollSystem() {
  try { await loadSystem(); setConn(true) } catch { setConn(false) }
}

function renderChips() {
  if (view !== 'overview') return setSub('#chips', '')
  const out = []
  if (apps.length) {
    const running = apps.filter((a) => a.state === 'active').length
    const failed = apps.filter((a) => a.state === 'failed').length
    if (failed) out.push(`<a class="chip bad" href="#apps">${icon('alert')}<b>${failed}</b> failed</a>`)
    out.push(`<a class="chip good" href="#apps">${icon('check')}<b>${running}</b> of ${apps.length} apps running</a>`)
  } else {
    out.push(`<a class="chip" href="#store">${icon('grid')}Install your first app</a>`)
  }
  if (sys) {
    const full = sys.disks.map((d) => [d, (d.used / d.total) * 100]).filter(([, p]) => p >= 85)
    if (full.length) for (const [d, p] of full) out.push(`<a class="chip ${p >= 95 ? 'bad' : 'warn'}" href="#overview" data-jump="storage-card">${icon('drive')}${esc(d.label)} disk <b>${p.toFixed(0)}%</b> full</a>`)
    else out.push(`<span class="chip good">${icon('drive')}Disk space OK</span>`)
    if (sys.temp != null && sys.temp >= 75) out.push(`<span class="chip ${sys.temp >= 85 ? 'bad' : 'warn'}">${icon('temp')}<b>${sys.temp.toFixed(0)}°C</b> hot</span>`)
    out.push(`<span class="chip">${icon('clock')}Up <b>${fmtUptime(sys.uptime)}</b></span>`)
  }
  // no Docker at all is a choice (installed with --no-docker), not a problem; only warn when it's installed but down
  if (features.docker === false && features.dockerInstalled) out.push(`<a class="chip warn" href="#settings">${icon('package')}Docker isn't running</a>`)
  if (netSummary) out.push(`<a class="chip" href="#network">${icon('activity')}This month <b>${fmtBytes(netSummary.month[0] + netSummary.month[1])}</b></a>`)
  setSub('#chips', out.join(''))
}

// --------------------------------------------------------------- header ----
const PAGES = {
  overview: ['Overview', ''], apps: ['Apps', ''], store: ['App Store', ''], actions: ['Actions', 'Services, tasks and power for the server'],
  network: ['Network', 'Live speed, and how much went through today, this month and since Home Lab was installed'],
  logs: ['Logs', 'What the server and its services have been saying'], settings: ['Settings', 'Logins, app folders, power and security'],
}
function setHeader() {
  if (view === 'app') return
  const [title, sub] = PAGES[view] || ['', '']
  let t = title, s = sub
  if (view === 'overview') {
    t = sys?.host || 'Overview'
    if (!online) s = '<span class="bad">Can’t reach the server.</span> Retrying every few seconds…'
    else if (apps.length) {
      const failed = apps.filter((a) => a.state === 'failed').length
      s = (failed ? `<span class="bad">${failed} app${failed > 1 ? 's' : ''} failed</span> · ` : '<span class="ok-dot"></span>All systems operational') +
        (failed ? `${apps.filter((a) => a.state === 'active').length} of ${apps.length} apps running` : '')
    } else s = sys ? '<span class="ok-dot"></span>All systems operational · no apps yet: try the App Store' : ''
  }
  if (view === 'apps') s = apps.length ? `${apps.length} app${apps.length > 1 ? 's' : ''} · ${apps.filter((a) => a.state === 'active').length} running` : 'Nothing installed yet'
  if (view === 'store') {
    const nApps = storeData ? storeData.apps.filter((a) => a.kind !== 'tool').length : 0
    const nTools = storeData ? storeData.apps.length - nApps : 0
    s = storeData ? `${nApps} apps${nTools ? ` and ${nTools} media tools` : ''} you can install with one click · ${storeData.apps.filter((a) => a.installed).length} installed` : 'Loading…'
  }
  $('#page-title').textContent = t
  setSub('#page-sub', s)
}

// ----------------------------------------------------------------- apps ----
let apps = []
let filter = 'all'
let query = ''
const busy = new Set()
const STATE = {
  active: ['good', 'Running'], inactive: ['', 'Stopped'], failed: ['bad', 'Failed'],
  activating: ['warn busy', 'Starting'], deactivating: ['warn busy', 'Stopping'], missing: ['', 'Not found'],
}
const STATE_RANK = { failed: 0, active: 1, activating: 2, deactivating: 3, inactive: 4, missing: 5 }
let sortBy = { key: '', desc: false }
try { sortBy = { ...sortBy, ...JSON.parse(localStorage.getItem('homelab.sort') || '{}') } } catch {}
function sortApps(list) {
  if (!sortBy.key) return list
  const now = Date.now() / 1000
  const val = { name: (a) => a.name.toLowerCase(), state: (a) => STATE_RANK[a.state] ?? 9,
    up: (a) => (a.state === 'active' && a.sinceTs ? now - a.sinceTs : -1), mem: (a) => a.memory || 0 }[sortBy.key]
  const out = [...list].sort((x, y) => { const a = val(x), b = val(y); return a < b ? -1 : a > b ? 1 : 0 })
  return sortBy.desc ? out.reverse() : out
}
const sortBtn = (key, label) => {
  const on = sortBy.key === key
  return `<span><button data-sort="${key}" class="${on ? 'on' : ''}${on && sortBy.desc ? ' desc' : ''}" aria-label="Sort by ${label.toLowerCase()}">${label}${icon('up')}</button></span>`
}

function renderApps() {
  const running = apps.filter((a) => a.state === 'active').length
  const failed = apps.filter((a) => a.state === 'failed').length
  const nav = $('#nav-apps')
  nav.textContent = apps.length ? (failed ? `${failed} failed` : `${running}/${apps.length}`) : ''
  nav.classList.toggle('bad', !!failed)
  if (view !== 'app') document.title = failed ? `${features.name} · ${failed} failed` : features.name
  setHeader(); renderChips(); renderNavApps()
  if (view === 'app') { const a = apps.find((x) => x.id === viewApp); if (a) renderAppHead({ ...a, ...(avLast || {}), state: a.state, memory: a.memory }) }
  const q = query.trim().toLowerCase()
  const list = sortApps(apps.filter((a) => (filter === 'all' || (filter === 'active' ? a.state === 'active' : a.state !== 'active')) &&
    (!q || `${a.name} ${a.about}`.toLowerCase().includes(q))))
  if (!apps.length) {
    setSub('#apps-list', `<div class="empty-big">${avatar('grid', 250)}<h3>No apps yet</h3><p class="muted">Install Jellyfin, qBittorrent, Nextcloud and 60+ more in one click.</p><a class="btn primary" href="#store">${icon('grid', 'sm')}Open the App Store</a></div>`)
    return
  }
  const maxMem = Math.max(1, ...apps.map((a) => a.memory || 0))
  const now = Date.now() / 1000
  const rows = list.map((a) => {
    const on = a.state === 'active'
    const b = busy.has(a.id)
    const up = on && a.sinceTs ? fmtUptime(Math.max(0, now - a.sinceTs)) : ''
    const [cls, label] = b ? ['warn busy', 'Working'] : STATE[a.state] || ['', a.state]
    const dis = b ? 'disabled' : ''
    const acts = []
    if (a.url && on) acts.push(`<a class="btn" href="${esc(appUrl(a.url))}" target="_blank" rel="noopener" data-win="${esc(a.id)}">${icon('external', 'sm')}Open</a>`)
    if (a.state !== 'missing') {
      if (on) {
        acts.push(`<button class="ibtn" data-act="restart" data-id="${esc(a.id)}" ${dis} aria-label="Restart ${esc(a.name)}" data-tip="Restart">${icon('restart')}</button>`)
        acts.push(a.noStop ? '<span class="ibtn-gap"></span>' : `<button class="ibtn danger" data-act="stop" data-id="${esc(a.id)}" ${dis} aria-label="Stop ${esc(a.name)}" data-tip="Stop">${icon('stop')}</button>`)
      } else {
        acts.push(`<button class="btn" data-act="start" data-id="${esc(a.id)}" ${dis}>${icon('play', 'sm')}Start</button>`)
      }
      acts.push(`<button class="ibtn" data-logs="${esc(a.id)}" aria-label="Logs for ${esc(a.name)}" data-tip="Logs">${icon('logs')}</button>`)
    }
    const kind = a.store ? 'App Store' : a.kind === 'docker' ? 'Docker' : 'Service'
    return `<div class="app${on ? '' : ' off'}${a.state === 'failed' ? ' failed' : ''}" data-app="${esc(a.id)}" tabindex="0" aria-label="${esc(a.name)} details">
      ${avatar(appIcon(a.id, a.icon), hueOf(a.id), a.logo, a.logoLight)}
      <div class="app-name"><b title="${esc(a.name)}">${esc(a.name)}</b><small title="${esc(a.about)}">${a.enabled === 'disabled' && a.state !== 'missing' ? '<span class="offboot">off at boot</span> ' : ''}${esc(a.about)}</small></div>
      <span class="st">${badge(cls, label)}</span>
      <span class="kind">${kind}</span>
      <span class="up">${up || '<span class="dim-dash">—</span>'}</span>
      <div class="memc">${a.memory ? `<span>${esc(fmtBytes(a.memory))}</span>${meterBar((a.memory / maxMem) * 100)}` : '<span class="dim-dash">—</span>'}</div>
      <span class="meta-m">${kind}${up ? ` · up ${up}` : ''}${a.memory ? ` · ${esc(fmtBytes(a.memory))}` : ''}</span>
      <div class="acts">${acts.join('')}</div>
    </div>`
  })
  setSub('#apps-list', rows.length
    ? `<div class="app head"><span></span>${sortBtn('name', 'App')}${sortBtn('state', 'Status')}<span class="kind">Type</span>${sortBtn('up', 'Uptime')}${sortBtn('mem', 'Memory')}<span></span></div>${rows.join('')}`
    : `<p class="empty">No apps match “${esc(query)}”.</p>`)
}

async function loadApps() {
  apps = await getJSON('/api/apps')
  renderApps()
  if (pendingApp) { const id = pendingApp; pendingApp = null; openApp(id) }
}

async function act(id, action) {
  const a = apps.find((x) => x.id === id)
  if (action === 'stop' && !(await confirmBox({ title: `Stop ${a.name}?`, text: 'It stays stopped until you start it again (or the server restarts, if it starts at boot).', button: 'Stop', ic: 'stop' }))) return
  busy.add(id)
  renderApps()
  try {
    await post(`/api/apps/${encodeURIComponent(id)}/${action}`)
    toast(`${a.name} ${action === 'start' ? 'started' : action === 'stop' ? 'stopped' : 'restarted'}`)
  } catch (e) {
    toast(`${a.name}: ${e.message}`, true)
  } finally {
    busy.delete(id)
    safe(loadApps)
    if (viewApp === id) { avSamples.length = 0; loadDetail(); loadAvLogs() }
  }
}

let logsFor = null
async function showLogs(id) {
  logsFor = id
  const a = apps.find((x) => x.id === id)
  $('#logs-title').textContent = `${a ? a.name : id} logs`
  const pre = $('#logs-body')
  pre.textContent = 'Loading…'
  if (!$('#logs').open) $('#logs').showModal()
  try {
    pre.textContent = (await getJSON(`/api/apps/${encodeURIComponent(id)}/logs?lines=300`)).lines.join('\n') || '(no log lines)'
  } catch (e) { pre.textContent = `Couldn’t load logs: ${e.message}` }
  pre.scrollTop = pre.scrollHeight
}
$('#logs-close').onclick = () => $('#logs').close()
$('#logs-refresh').onclick = () => logsFor && showLogs(logsFor)
$('#app-search').addEventListener('input', (e) => { query = e.target.value; renderApps() })

// ------------------------------------------------------------- app page ----
let viewApp = null, pendingApp = null, avTimer = null, avLogsTimer = null, avLast = null, avLoading = false
const avSamples = []

function openApp(id) {
  if (!apps.length) { pendingApp = id; return }
  const a = apps.find((x) => x.id === id)
  if (!a) { toast('That app isn’t installed', true); location.hash = 'apps'; return }
  if (viewApp !== id) {
    avSamples.length = 0; avLast = null
    $('#av-logs').textContent = 'Loading…'; $('#av-logs').dataset.text = ''
    for (const k of ['cpu', 'mem', 'io', 'pids']) $(`#av-${k}`).textContent = '–'
    $('#av-facts').innerHTML = ''; $('#av-membars').innerHTML = ''; $('#av-extra').hidden = true
  }
  viewApp = id
  showView('app')
  document.title = `${a.name} · ${features.name}`
  renderAppHead(a)
  loadDetail(); loadAvLogs()
  clearInterval(avTimer); avTimer = setInterval(() => document.hidden || loadDetail(), 3000)
  clearInterval(avLogsTimer); avLogsTimer = setInterval(() => document.hidden || !$('#av-follow').checked || loadAvLogs(), 5000)
}
function leaveApp() {
  viewApp = null
  clearInterval(avTimer); clearInterval(avLogsTimer)
}

function renderAppHead(a) {
  const on = a.state === 'active'
  const b = busy.has(a.id)
  const [cls, label] = b ? ['warn busy', 'Working'] : STATE[a.state] || ['', a.state]
  const dis = b ? 'disabled' : ''
  const acts = []
  if (a.url && on) acts.push(`<a class="btn primary" href="${esc(appUrl(a.url))}" target="_blank" rel="noopener" data-win="${esc(a.id)}">${icon('external', 'sm')}Open</a>`)
  if (a.state !== 'missing') {
    if (on) {
      acts.push(`<button class="btn" data-act="restart" data-id="${esc(a.id)}" ${dis}>${icon('restart', 'sm')}Restart</button>`)
      if (!a.noStop) acts.push(`<button class="btn danger" data-act="stop" data-id="${esc(a.id)}" ${dis}>${icon('stop', 'sm')}Stop</button>`)
    } else acts.push(`<button class="btn primary" data-act="start" data-id="${esc(a.id)}" ${dis}>${icon('play', 'sm')}Start</button>`)
  }
  if (a.store) acts.push(`<button class="btn ghost" data-store-open="${esc(a.id)}">${icon('grid', 'sm')}Update</button>`)
  if (!a.noStop) acts.push(`<button class="btn ghost danger" data-uninstall="${esc(a.id)}">${icon('trash', 'sm')}Uninstall</button>`)
  const tags = [badge(cls, label), `<span class="badge plain">${a.store ? 'App Store' : a.kind === 'docker' ? 'Docker' : 'Service'}</span>`]
  const health = a.info?.health
  if (health) tags.push(badge(health === 'healthy' ? 'good' : health === 'starting' ? 'warn' : 'bad', `Health: ${health}`))
  if (a.noStop) tags.push('<span class="badge plain">can’t be stopped from here</span>')
  const html = `${avatar(appIcon(a.id, a.icon), hueOf(a.id), a.logo, a.logoLight)}
    <div class="av-title"><h1>${esc(a.name)}</h1><p>${esc(a.about)}</p><div class="tagline">${tags.join('')}</div></div>
    <div class="av-acts">${acts.join('')}</div>`
  const head = $('#av-head')
  head.style.setProperty('--h', hueOf(a.id))
  setSub(head, html)
  $('#av-crumb').textContent = a.name
}

async function loadDetail() {
  const id = viewApp
  if (!id || avLoading) return
  avLoading = true
  try {
    const d = await getJSON(`/api/apps/${encodeURIComponent(id)}/detail`)
    if (id !== viewApp) return
    avLast = d
    if (d.usage) {
      const t = Date.now() / 1000
      avSamples.push({ t, cpu: d.usage.cpu, mem: d.usage.mem, io: d.usage.readRate == null ? null : d.usage.readRate + d.usage.writeRate })
      while (avSamples.length && avSamples[0].t < t - 600) avSamples.shift()
    }
    renderAppView(d)
  } catch (e) {
    if (id === viewApp) $('#av-live-note').textContent = `Couldn’t load details: ${e.message}`
  } finally { avLoading = false }
}

const fact = (k, v, mono = false) => (v == null || v === '' ? '' : `<div><dt>${k}</dt><dd${mono ? ' class="mono"' : ''}>${v}</dd></div>`)
const when = (ts) => `${esc(new Date(ts * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))} <span class="muted">(${fmtUptime(Math.max(0, Date.now() / 1000 - ts))} ago)</span>`

function renderAppView(d) {
  const listApp = apps.find((x) => x.id === d.id) || {}
  renderAppHead({ ...listApp, ...d })
  const u = d.usage, info = d.info || {}, on = d.state === 'active'
  $('#av-live-note').textContent = u ? 'Sampled every 3 seconds while this page is open' : on ? 'Usage isn’t available for this app' : 'Start the app to see live usage'
  if (u) {
    gauge($('#g-av-cpu'), u.cpu, cssVar('--s-cpu'))
    $('#av-cpu').textContent = fmtCpu(u.cpu)
    $('#av-cpu-sub').textContent = `${u.cpuCores.toFixed(2)} of ${d.cores} cores`
    const [num, unit] = fmtBytes(u.mem).split(' ')
    const memShare = (u.mem / d.totalMem) * 100
    gauge($('#g-av-mem'), memShare, cssVar('--s-mem'))
    $('#av-mem').innerHTML = `${esc(num)}<small>${esc(unit)}</small>`
    $('#av-mem-cap').textContent = `${memShare.toFixed(1)}% of RAM`
    $('#av-mem-sub').textContent = u.peak ? `peak ${fmtBytes(u.peak)}` : 'memory in use'
    $('#av-io').innerHTML = u.readRate == null ? '—' : `<span class="nv" title="read">${icon('down', 'sm')}${esc(fmtDiskRate(u.readRate))}</span><span class="nv" title="written">${icon('up', 'sm')}${esc(fmtDiskRate(u.writeRate))}</span>`
    $('#av-io-sub').textContent = `${fmtBytes(u.rd)} read · ${fmtBytes(u.wr)} written`
    $('#av-pids').textContent = u.pids ?? '–'
    $('#av-pids-sub').textContent = info.mainPid ? `main PID ${info.mainPid}` : info.restarts != null ? `${info.restarts} restart${info.restarts === 1 ? '' : 's'}` : 'running'
  } else {
    for (const k of ['cpu', 'mem', 'io', 'pids']) { $(`#av-${k}`).textContent = '—'; $(`#av-${k}-sub`).textContent = on ? 'not available' : 'not running' }
    gauge($('#g-av-cpu'), null); gauge($('#g-av-mem'), null); $('#av-mem-cap').textContent = ''
  }
  $('#av-up').innerHTML = on && d.sinceTs ? `Up <b>${fmtUptime(Math.max(0, Date.now() / 1000 - d.sinceTs))}</b>` : 'Not running'
  // store apps: generated passwords, first-run notes, folders
  const ex = []
  if (info.notes) ex.push(`<div class="msg info">${icon('info')}<span>${esc(info.notes)}</span></div>`)
  if (info.login) ex.push(loginRows(info.login, true))
  for (const [k, v] of Object.entries(info.secrets || {})) {
    ex.push(`<div class="secret"><span class="muted">${esc(k)}</span><code>${esc(v)}</code><button class="btn ghost sm-btn" data-copy="${esc(v)}">${icon('logs', 'sm')}Copy</button></div>`)
  }
  setSub($('#av-extra'), ex.join(''))
  $('#av-extra').hidden = !ex.length
  const docker = d.kind === 'docker'
  $('#av-facts').innerHTML = [
    fact('Type', d.store ? 'App Store app (Docker)' : docker ? 'Docker container' : 'System service'),
    fact(docker ? 'Container' : 'Service', esc(info.target), true),
    fact('Description', !docker && info.description ? esc(info.description) : null),
    fact('Image', docker ? esc(info.image) : null, true),
    fact('Ports', (info.ports || []).length ? info.ports.map((p) => `${p.host} → ${p.container}/${p.proto}`).join(', ') : null, true),
    fact('Network', docker && info.network ? esc(info.network) : null, true),
    fact('Runs as', !docker ? esc(info.user) : null, true),
    fact('Main PID', info.mainPid, true),
    fact('Started', on && d.sinceTs ? when(d.sinceTs) : on ? null : 'Not running'),
    fact('Created', docker && info.createdTs ? when(info.createdTs) : null),
    fact('Starts at boot', d.enabled === 'enabled' ? 'Yes' : d.enabled ? 'No' : null),
    fact('Restarts', info.restarts),
    fact('Settings folder', (info.folders || []).length ? info.folders.map(esc).join('<br>') : null, true),
    fact('Data folder', info.dataMount ? esc(info.dataMount) : null, true),
    fact('Unit file', info.unitFile ? esc(info.unitFile) : null, true),
    fact('Web address', d.url ? `<a href="${esc(appUrl(d.url))}" target="_blank" rel="noopener">${esc(appUrl(d.url))}</a>` : null, true),
  ].join('')
  if (u) {
    const rows = [['In use', u.mem, 'what the app uses now'], ['Program', u.anon, 'the app’s own memory'],
      ['File cache', u.file, 'files kept in RAM for speed, freed when needed'], ['Peak', u.peak, 'the most since it started']].filter(([, v]) => v != null)
    const top = Math.max(1, ...rows.map(([, v]) => v))
    $('#av-membars').innerHTML = rows.map(([k, v, note]) => `<div class="bar-row"><span class="k">${k}</span>${meterBar((v / top) * 100, '', cssVar('--s-mem'))}<span class="v">${esc(fmtBytes(v))}</span><span class="note">${note}</span></div>`).join('') +
      `<div class="bar-row"><span class="k">Of total</span>${meterBar((u.mem / d.totalMem) * 100, '', cssVar('--accent'))}<span class="v">${((u.mem / d.totalMem) * 100).toFixed(1)}%</span><span class="note">share of the server’s ${esc(fmtBytes(d.totalMem))} RAM</span></div>`
  } else $('#av-membars').innerHTML = `<p class="av-off">${on ? 'No memory figures for this app.' : 'Not running, so it isn’t using any memory.'}</p>`
  drawAppCharts()
}

const APP_PCT_TOPS = [[1, 0.25], [2, 0.5], [4, 1], [10, 2.5], [20, 5], [40, 10], [60, 15], [80, 20], [100, 25]]
function drawAppCharts() {
  if (!viewApp) return
  const t1 = Date.now() / 1000
  const t0 = Math.max(t1 - 600, Math.min(t1 - 15, avSamples.length ? avSamples[0].t - 1.5 : t1 - 15))
  const n = clamp(Math.round((t1 - t0) / 3), 6, 200)
  const tstep = t1 - t0 <= 45 ? 5 : t1 - t0 <= 180 ? 15 : 60
  const cpu = bucket(avSamples, 'cpu', t0, t1, n), mem = bucket(avSamples, 'mem', t0, t1, n)
  const [top, step] = APP_PCT_TOPS.find(([t]) => t >= peakOf(cpu) * 1.1) ?? [100, 25]
  const mtop = bytesTop(peakOf(mem) || 1024 ** 2, 1024)
  const keep = (id) => charts[id]?.hover ?? null
  charts['ch-app-cpu'] = { t0, t1, n, tstep, top, step, fmt: fmtCpu, fmtAxis: (v) => `${+v.toFixed(2)}%`, hover: keep('ch-app-cpu'), series: [{ label: 'CPU', color: cssVar('--s-cpu'), cols: cpu }] }
  charts['ch-app-mem'] = { t0, t1, n, tstep, top: mtop, step: mtop / 4, fmt: (v) => fmtBytes(v), fmtAxis: fmtAxisBytes, hover: keep('ch-app-mem'), series: [{ label: 'RAM', color: cssVar('--s-mem'), cols: mem }] }
  for (const id of ['ch-app-cpu', 'ch-app-mem']) {
    drawChart(id)
    if (charts[id].hover != null && document.getElementById(id).classList.contains('hov')) showTip(id, Math.min(charts[id].hover, n - 1))
  }
  for (const [id, key, color] of [['av-sp-cpu', 'cpu', '--s-cpu'], ['av-sp-mem', 'mem', '--s-mem'], ['av-sp-io', 'io', '--s-down']]) {
    const cols = bucket(avSamples, key, t0, t1, 60)
    const vals = cols.filter((v) => v != null)
    drawSpark(document.getElementById(id), { cols, color: cssVar(color), lo: 0, top: Math.max((vals.length ? Math.max(...vals) : 1) * 1.25, key === 'cpu' ? 0.5 : 1024) })
  }
}

async function loadAvLogs() {
  const id = viewApp
  if (!id) return
  const pre = $('#av-logs')
  try {
    const body = await getJSON(`/api/apps/${encodeURIComponent(id)}/logs?lines=200`)
    if (id !== viewApp) return
    const text = body.lines.join('\n') || '(no log lines)'
    if (pre.dataset.text === text) return
    const atBottom = !pre.dataset.text || pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30
    pre.textContent = text
    pre.dataset.text = text
    if (atBottom) pre.scrollTop = pre.scrollHeight
  } catch (e) { if (id === viewApp) pre.textContent = `Couldn’t load logs: ${e.message}` }
}
$('#av-logs-refresh').addEventListener('click', () => loadAvLogs())
$('#av-follow').addEventListener('change', (e) => e.target.checked && loadAvLogs())

// ------------------------------------------------------------ app store ----
let storeData = null
let storeCat = 'All', storeQuery = '', storeFilter = 'all'
let jobs = []
const jobSeen = new Map()

async function loadStore() {
  storeData = await getJSON('/api/store')
  $('#nav-store-n').textContent = storeData.apps.length
  renderStore(); setHeader()
  if ($('#store-dlg').open) renderStoreDialog()
}
function renderStore() {
  if (!storeData) return
  const dk = $('#store-docker')
  dk.hidden = storeData.docker
  if (!storeData.docker) {
    // not installed is a choice; installed but stopped is a problem
    const installed = features.dockerInstalled !== false
    dk.className = `banner ${installed ? 'bad' : 'info'}`
    dk.querySelector('div').innerHTML = installed
      ? "<b>Docker isn't running on the server.</b> Start it with <code>sudo systemctl start docker</code>, then reload this page."
      : '<b>The App Store needs Docker, which isn’t installed yet.</b> Add it with <code>sudo homelab install-docker</code>, then reload this page. Apps you install get their own ports, so give each a strong password.'
  }
  const cats = ['All', ...[...new Set(storeData.apps.map((a) => a.category))].sort()]
  const counts = Object.fromEntries(cats.map((c) => [c, c === 'All' ? storeData.apps.length : storeData.apps.filter((a) => a.category === c).length]))
  setSub('#store-cats', cats.map((c) => `<button class="cat${c === storeCat ? ' on' : ''}" data-cat="${esc(c)}">${esc(c)}<small>${counts[c]}</small></button>`).join(''))
  const q = storeQuery.trim().toLowerCase()
  const list = storeData.apps.filter((a) => (storeCat === 'All' || a.category === storeCat) && (storeFilter === 'all' || a.installed) &&
    (!q || `${a.name} ${a.description} ${a.category} ${a.id}`.toLowerCase().includes(q)))
  setSub('#store-grid', list.map((a) => {
    const job = jobs.find((j) => j.app === a.id && j.state === 'running')
    const st = job ? `<span class="badge warn busy"><i></i>${job.action === 'extras' ? 'Applying' : JOB_VERB[job.action] || 'Working'}</span>`
      : a.installed ? badge('good', 'Installed') : a.kind === 'tool' && !a.available ? '<span class="badge plain">Not available</span>' : a.hasData ? '<span class="badge plain">Settings kept</span>' : ''
    return `<button class="card scard" data-store-open="${esc(a.id)}">
      <span class="scard-top">${avatar(appIcon(a.id, a.icon), hueOf(a.id), a.logo, a.logoLight)}<span class="scard-t"><b>${esc(a.name)}</b><small>${esc(a.category)}</small></span>${st}</span>
      <span class="scard-d">${esc(a.description)}</span>
    </button>`
  }).join('') || `<p class="empty">No apps match “${esc(storeQuery)}”.</p>`)
}
$('#store-search').addEventListener('input', (e) => { storeQuery = e.target.value; renderStore() })
document.addEventListener('click', (e) => {
  const c = e.target.closest('[data-cat]')
  if (c) { storeCat = c.dataset.cat; renderStore(); return }
  const f = e.target.closest('[data-sfilter]')
  if (f) { storeFilter = f.dataset.sfilter; $$('[data-sfilter]').forEach((x) => x.classList.toggle('on', x === f)); renderStore() }
})

// Username / Password rows with Copy buttons; or why there's nothing to show yet
function loginRows(lg, installed) {
  if (!lg) return ''
  if (lg.kept) return `<div class="msg info">${icon('key')}<span>Your earlier settings were kept, so log in${lg.user ? ` as <b>${esc(lg.user)}</b>` : ''} with the password you used before.</span></div>`
  if (lg.later && !installed) return `<div class="msg info">${icon('key')}<span>Home Lab makes a strong password for it${lg.user ? ` (user <b>${esc(lg.user)}</b>)` : ''} and shows it here after installing.</span></div>`
  const row = (k, v) => `<div class="secret"><span class="muted">${k}</span><code>${esc(v)}</code><button class="btn ghost sm-btn" data-copy="${esc(v)}">${icon('logs', 'sm')}Copy</button></div>`
  const rows = []
  if (lg.user) rows.push(row('Username', lg.user))
  if (lg.password) rows.push(row(lg.default ? 'Default password' : 'Password', lg.password))
  if (!rows.length) return ''
  return `<div class="login-box"><b>${icon('key', 'sm')}Login</b>${rows.join('')}${lg.default ? '<small class="muted">This is the app’s own default: change it after you log in.</small>' : ''}</div>`
}

// choose your own login before installing (empty password = a strong generated one)
const storeLogin = {}
function loginFields(a) {
  const lg = a.login
  storeLogin[a.id] ||= { user: '', password: '' }
  return `<div class="login-box login-set"><b>${icon('key', 'sm')}Login</b>
    ${lg.userEditable ? `<label class="lbl">Username<input class="field" data-login="user" placeholder="${esc(lg.user || 'admin')}" autocomplete="off" autocapitalize="off" spellcheck="false"></label>`
      : lg.user ? `<div class="secret"><span class="muted">Username</span><code>${esc(lg.user)}</code></div>` : ''}
    <label class="lbl">Password<input class="field" data-login="password" type="password" placeholder="Empty = a strong one is made for you" autocomplete="new-password"></label>
    <small class="muted"><span class="bad-t" id="sd-pw-short" hidden>At least 8 characters. </span>It’s shown here and on the app’s page after installing.</small>
  </div>`
}
// what was typed lives outside the rendered HTML, so the window's refreshes never reset a field mid-typing
function fillLoginFields(id) {
  const d = storeLogin[id]
  if (!d) return
  for (const el of $$('#sd-body [data-login]')) if (el.value !== d[el.dataset.login]) el.value = d[el.dataset.login]
  const short = $('#sd-pw-short'); if (short) short.hidden = !(d.password && d.password.length < 8)
}
document.addEventListener('input', (e) => {
  const f = e.target.dataset?.login
  if (!f || !storeOpen) return
  ;(storeLogin[storeOpen] ||= { user: '', password: '' })[f] = e.target.value
  fillLoginFields(storeOpen)
})

// versions of an app's image, from its registry (loaded when its window opens)
const storeVersions = {}, storeVersionPick = {}
async function loadVersions(id) {
  if (storeVersions[id]) return
  storeVersions[id] = { loading: true }
  try { storeVersions[id] = await getJSON(`/api/store/${encodeURIComponent(id)}/versions`) } catch (e) { storeVersions[id] = { error: e.message, versions: [] } }
  if (storeOpen === id && $('#store-dlg').open) renderStoreDialog()
}
function versionPicker(a, disabled) {
  const v = storeVersions[a.id] || { loading: true }
  const cur = a.installed ? (a.version === a.defaultVersion ? '' : a.version) : ''
  const pick = storeVersionPick[a.id] ?? cur
  const opts = [`<option value="">${esc(a.defaultVersion === 'latest' ? 'Latest' : a.defaultVersion)} (recommended)</option>`]
  const tags = (v.versions || []).map((x) => x.tag)
  if (cur && !tags.includes(cur)) opts.push(`<option value="${esc(cur)}">${esc(cur)}</option>`)
  for (const x of v.versions || []) opts.push(`<option value="${esc(x.tag)}">${esc(x.label)}${x.tag !== x.label ? ` (${esc(x.tag)})` : ''}</option>`)
  const sel = opts.map((o) => o.replace(`value="${esc(pick)}"`, `value="${esc(pick)}" selected`)).join('')
  const hint = v.loading ? 'Loading versions…' : v.error ? esc(v.error) : !(v.versions || []).length ? 'This app only publishes its newest version.'
    : a.installed ? `Now: ${esc(a.version)}` : 'Pick an older version if the newest has a problem.'
  return `<label class="lbl sd-version">Version<select class="field" id="sd-version" ${disabled || v.loading ? 'disabled' : ''}>${sel}</select><small class="muted">${hint}</small></label>`
}
document.addEventListener('change', (e) => {
  if (e.target.id !== 'sd-version') return
  storeVersionPick[storeOpen] = e.target.value
  renderStoreDialog()
})

// ---- themes and plugins offered with an app (Jellyfin): toggle bars in its store window ----
const JOB_VERB = { install: 'Installing', update: 'Updating', remove: 'Removing', extras: 'Applying themes and plugins', uninstall: 'Uninstalling' }
const storeExtras = {}, extrasPick = {}
const pickOf = (sel) => ({ theme: sel?.theme || '', variant: sel?.variant || '', addons: new Set(sel?.addons || []), plugins: new Set(sel?.plugins || []) })
async function loadExtras(id) {
  if (!storeExtras[id]) {
    try { storeExtras[id] = await getJSON(`/api/store/${encodeURIComponent(id)}/extras`) } catch (e) { storeExtras[id] = { error: e.message }; return }
  }
  const x = storeExtras[id], a = storeData.apps.find((y) => y.id === id)
  if (x.error) return
  // a new install starts with the recommended set; an installed app with what it has
  extrasPick[id] = pickOf(a?.installed ? x.current : x.recommended)
  if (storeOpen === id && $('#store-dlg').open) renderStoreDialog()
}
function extrasBody(id) {
  const p = extrasPick[id]
  return { theme: p.theme, variant: p.variant, addons: [...p.addons].sort(), plugins: [...p.plugins].sort() }
}
function extrasChanged(id) {
  const x = storeExtras[id]
  if (!x || x.error || !extrasPick[id]) return false
  const c = x.current || {}, b = extrasBody(id)
  const theme = x.themes.find((t) => t.id === b.theme)
  const v = (sel) => sel.theme ? (sel.variant || theme?.variants[0].id) : ''
  return b.theme !== (c.theme || '') || v(b) !== v(c) || b.addons.join() !== [...(c.addons || [])].sort().join() || b.plugins.join() !== [...(c.plugins || [])].sort().join()
}
function extrasPanel(a, busy) {
  const x = storeExtras[a.id], p = extrasPick[a.id]
  if (!x || !p) return `<section class="ext"><div class="ext-h"><div><h4>${icon('layers', 'sm')}Themes &amp; plugins</h4><small class="muted">Loading…</small></div></div></section>`
  if (x.error) return `<section class="ext"><div class="msg warn">${icon('alert')}<span>Couldn’t load the themes and plugins: ${esc(x.error)}</span></div></section>`
  const dis = busy ? 'disabled' : ''
  const theme = x.themes.find((t) => t.id === p.theme)
  const variant = theme && (theme.variants.find((v) => v.id === p.variant) || theme.variants[0])
  const card = (id, name, by, img, on) => `<button type="button" class="tcard${on ? ' on' : ''}" data-ext-theme="${esc(id)}" role="radio" aria-checked="${on}" ${dis}>
      <span class="tshot">${img ? `<img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" decoding="async">` : '<i class="tdefault"></i>'}${on ? `<span class="tcheck">${icon('check', 'sm')}</span>` : ''}</span>
      <span class="tname">${esc(name)}</span><span class="tby">${esc(by)}</span></button>`
  const cards = [card('', 'Jellyfin default', 'no theme', '', !p.theme), ...x.themes.map((t) => card(t.id, t.name, `by ${t.author}`, t.preview, p.theme === t.id))]
  const bar = (kind, item, on, extra = '') => `<label class="xbar${on ? ' on' : ''}">
      <span class="xb-t"><b>${esc(item.name)}</b><small>${esc(item.description)}</small>${extra}</span>
      <a class="xb-link" href="${esc(item.website)}" target="_blank" rel="noopener" aria-label="${esc(item.name)} on GitHub" data-tip="Project page">${icon('external', 'sm')}</a>
      <span class="switch"><input type="checkbox" data-ext-${kind}="${esc(item.id)}" ${on ? 'checked' : ''} ${dis}><span class="tr"></span></span></label>`
  const groups = x.groups.map((g) => {
    const items = x.plugins.filter((pl) => pl.group === g.id)
    if (!items.length) return ''
    const n = items.filter((pl) => p.plugins.has(pl.id)).length
    return `<div class="ext-sec"><div class="ext-lbl">${esc(g.name)}${n ? `<span class="ext-n">${n} on</span>` : ''}</div><div class="xbars">${items.map((pl) => {
      const notes = [pl.needs?.length ? `<em>Brings ${esc(pl.needs.join(' + '))} along</em>` : '', pl.note && p.plugins.has(pl.id) ? `<em class="warn">${esc(pl.note)}</em>` : ''].filter(Boolean).join('')
      return bar('plugin', pl, p.plugins.has(pl.id), notes)
    }).join('')}</div></div>`
  }).join('')
  const count = p.plugins.size
  const isRec = !extrasDiffers(p, x.recommended)
  const summary = `${theme ? `<b>${esc(theme.name)}${variant && theme.variants.length > 1 ? ` · ${esc(variant.name)}` : ''}</b>` : '<b>Default look</b>'}${p.addons.size ? ` + ${p.addons.size} icon pack${p.addons.size > 1 ? 's' : ''}` : ''} · <b>${count}</b> plugin${count === 1 ? '' : 's'}`
  return `<section class="ext">
    <div class="ext-h"><div><h4>${icon('layers', 'sm')}Themes &amp; plugins</h4><small class="muted">Hand-picked from awesome-jellyfin and checked on Jellyfin 12. Switch on what you like; Home Lab sets it all up.</small></div>
      <div class="ext-quick"><button type="button" class="btn sm${isRec ? ' primary' : ''}" data-ext-preset="recommended" ${dis}>${icon('star', 'sm')}Recommended</button><button type="button" class="btn ghost sm" data-ext-preset="none" ${dis}>Clear</button></div></div>
    <div class="ext-sec"><div class="ext-lbl">Theme</div>
      <div class="tcards" role="radiogroup" aria-label="Theme">${cards.join('')}</div>
      ${theme ? `<p class="ext-desc">${esc(theme.description)} <a href="${esc(theme.website)}" target="_blank" rel="noopener">More screenshots</a></p>` : '<p class="ext-desc">Jellyfin’s own look, unchanged.</p>'}
      ${theme && theme.variants.length > 1 ? `<div class="ext-chips" role="radiogroup" aria-label="Style">${theme.variants.map((v) => `<button type="button" class="xchip${v.id === variant.id ? ' on' : ''}" data-ext-variant="${esc(v.id)}" role="radio" aria-checked="${v.id === variant.id}" ${dis}>${esc(v.name)}</button>`).join('')}</div>` : ''}
    </div>
    ${x.addons.length ? `<div class="ext-sec"><div class="ext-lbl">Icons</div><div class="xbars">${x.addons.map((ad) => bar('addon', ad, p.addons.has(ad.id))).join('')}</div></div>` : ''}
    ${groups}
    <div class="ext-sum">${icon('info', 'sm')}<span>${summary}. Plugins download from their makers’ own repositories${a.installed ? '' : ' while it installs'}, and keep updating inside Jellyfin.</span></div>
  </section>`
}
function extrasDiffers(p, sel) {
  const q = pickOf(sel)
  return p.theme !== q.theme || (p.theme && (p.variant || '') !== (q.variant || '')) || [...p.addons].sort().join() !== [...q.addons].sort().join() || [...p.plugins].sort().join() !== [...q.plugins].sort().join()
}
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-ext-theme], [data-ext-variant], [data-ext-preset]')
  if (!t || !storeOpen || !extrasPick[storeOpen]) return
  const p = extrasPick[storeOpen], x = storeExtras[storeOpen]
  if (t.dataset.extTheme !== undefined) {
    p.theme = t.dataset.extTheme
    const th = x.themes.find((y) => y.id === p.theme)
    p.variant = th ? th.variants[0].id : ''
  } else if (t.dataset.extVariant) p.variant = t.dataset.extVariant
  else extrasPick[storeOpen] = pickOf(t.dataset.extPreset === 'recommended' ? x.recommended : null)
  renderStoreDialog()
})
document.addEventListener('change', (e) => {
  const el = e.target
  if (!storeOpen || !extrasPick[storeOpen] || !(el.dataset.extPlugin || el.dataset.extAddon)) return
  const set = el.dataset.extPlugin ? extrasPick[storeOpen].plugins : extrasPick[storeOpen].addons
  const id = el.dataset.extPlugin || el.dataset.extAddon
  if (el.checked) set.add(id); else set.delete(id)
  renderStoreDialog()
})

// ---- uninstall any app: just the app (settings kept) or clean (every trace), from its page or the store ----
let unOpen = null, unPlan = null, unMode = 'keep', unJob = null
async function openUninstall(id) {
  unOpen = id; unPlan = null; unMode = 'keep'; unJob = null
  renderUninstall()
  if (!$('#un-dlg').open) $('#un-dlg').showModal()
  try { unPlan = await getJSON(`/api/apps/${encodeURIComponent(id)}/uninstall`) } catch (e) { unPlan = { refuse: e.message } }
  if (unOpen === id) renderUninstall()
}
const PKG_TOOL = { debian: 'apt', arch: 'pacman', fedora: 'dnf', rhel: 'dnf', suse: 'zypper' }
function renderUninstall() {
  const p = unPlan, name = p?.app?.name || unOpen
  $('#un-title').textContent = `Uninstall ${name}`
  const job = unJob && jobs.find((j) => j.id === unJob)
  const out = []
  if (!p) out.push(`<p class="muted un-load"><span class="spin" aria-hidden="true"></span> Checking what ${esc(name)} left on the server…</p>`)
  else if (p.refuse) out.push(`<div class="msg warn">${icon('alert')}<span>${esc(p.refuse)}</span></div>`)
  else {
    const facts = []
    if (p.kind === 'systemd') {
      $('#un-sub').textContent = p.package ? `Installed with ${PKG_TOOL[p.family] || 'the package manager'}` : 'Service set up by hand'
      if (p.package) facts.push(['Package', `<code>${esc(p.package)}</code>${p.version ? ` <span class="muted">${esc(p.version)}</span>` : ''}`])
      const others = (p.packages || []).filter((x) => x !== p.package), libs = others.filter((x) => /^lib|-common$|^ocl-/.test(x)), main = others.filter((x) => !libs.includes(x))
      if (others.length) facts.push(['Also removes', main.map((x) => `<code>${esc(x)}</code>`).join(' ') + (libs.length ? ` <span class="muted" title="${esc(libs.join(', '))}">${main.length ? '+ ' : ''}${libs.length} ${libs.length === 1 ? 'library' : 'libraries'} nothing else uses</span>` : '')])
      facts.push(['Service', `<code>${esc(p.unit)}</code>`])
    } else if (p.kind === 'docker') {
      $('#un-sub').textContent = 'Docker container'
      facts.push(['Container', `<code>${esc(p.container)}</code>`])
      if (p.image) facts.push(['Image', `<code>${esc(p.image)}</code>`])
      if (p.compose) facts.push(['Started by', `Docker Compose <code>${esc(p.compose)}</code>`])
    } else {
      $('#un-sub').textContent = 'Installed from the App Store'
    }
    if (facts.length) out.push(`<dl class="un-facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>`)
    const keepText = p.kind === 'systemd' ? 'Removes the program. Its settings and data stay on the server, so installing it again picks up where you left off.'
      : p.kind === 'docker' ? 'Removes the container. Its settings folders, volumes and image stay, so running it again picks up where you left off.'
      : 'Removes the app. Its settings stay, so installing it again from the App Store picks up where you left off.'
    const traces = []
    if (p.kind === 'systemd') {
      for (const x of p.paths || []) traces.push(`<li><code>${esc(x.path)}</code>${x.size != null ? `<span>${esc(fmtBytes(x.size))}</span>` : ''}</li>`)
      if (p.user) traces.push(`<li>System user <code>${esc(p.user)}</code></li>`)
    } else if (p.kind === 'docker') {
      for (const b of (p.binds || []).filter((b) => b.own)) traces.push(`<li><code>${esc(b.path)}</code><span>${esc(b.dest)}</span></li>`)
      for (const v of p.volumes || []) traces.push(`<li>Volume <code>${esc(v)}</code></li>`)
      if (p.image) traces.push(`<li>Image <code>${esc(p.image)}</code></li>`)
    } else for (const x of p.paths || []) traces.push(`<li><code>${esc(x.path)}</code></li>`)
    const kept = (p.binds || []).filter((b) => !b.own)
    const opt = (mode, title, text, extra = '') => `<label class="un-opt${unMode === mode ? ' on' : ''}${mode === 'clean' ? ' danger' : ''}">
      <input type="radio" name="un-mode" value="${mode}" ${unMode === mode ? 'checked' : ''} ${job ? 'disabled' : ''}>
      <span class="un-radio" aria-hidden="true"></span><span class="un-t"><b>${title}</b><small>${text}</small>${extra}</span></label>`
    out.push(`<div class="un-opts">${opt('keep', 'Uninstall the app', esc(keepText))}${opt('clean', 'Clean uninstall',
      'Removes the app and every trace it left: settings, data, cache and logs. This can’t be undone.',
      traces.length ? `<ul class="un-list">${traces.join('')}</ul>` : '<em>Nothing else of it was found on the server.</em>')}</div>`)
    out.push(`<p class="un-note">${icon('shield', 'sm')}<span>Your media and shared folders are never touched${kept.length ? `; this also leaves ${kept.map((b) => `<code>${esc(b.path)}</code>`).join(', ')} alone` : ''}.</span></p>`)
    if (unMode === 'clean' && !job) out.push(`<label class="lbl un-type"><span>Type <b>${esc(name)}</b> to confirm</span><input class="field" id="un-word" autocomplete="off" spellcheck="false"></label>`)
  }
  if (job) {
    const st = job.state === 'running' ? '<span class="spin" aria-hidden="true"></span>' : job.state === 'done' ? icon('check') : icon('alert')
    out.push(`<div class="job ${job.state}"><div class="job-h">${st}<b>${job.state === 'running' ? 'Uninstalling…' : job.state === 'done' ? 'Done' : 'Failed'}</b></div><pre class="job-log">${esc(job.log.join('\n'))}</pre></div>`)
  }
  const typed = $('#un-word')?.value || ''
  setSub('#un-body', out.join(''))
  if ($('#un-word') && typed) $('#un-word').value = typed
  const pre = $('#un-body .job-log'); if (pre) pre.scrollTop = pre.scrollHeight
  const btns = []
  if (job && job.state !== 'running') btns.push(`<button class="btn primary" data-un="done">${job.state === 'done' ? 'Done' : 'Close'}</button>`)
  else if (!job) {
    btns.push('<button class="btn ghost" data-un="cancel">Cancel</button>')
    if (p && !p.refuse) btns.push(`<button class="btn danger solid" data-un="go">${icon('trash', 'sm')}${unMode === 'clean' ? 'Clean uninstall' : 'Uninstall'}</button>`)
  }
  setSub('#un-foot', btns.join(''))
}
document.addEventListener('change', (e) => {
  if (e.target.name !== 'un-mode') return
  unMode = e.target.value
  renderUninstall()
  $('#un-word')?.focus()
})
document.addEventListener('click', async (e) => {
  const open = e.target.closest('[data-uninstall]')
  if (open) return openUninstall(open.dataset.uninstall)
  const b = e.target.closest('[data-un]')
  if (!b) return
  if (b.dataset.un === 'cancel') return $('#un-dlg').close()
  if (b.dataset.un === 'done') {
    const ok = jobs.find((j) => j.id === unJob)?.state === 'done'
    $('#un-dlg').close()
    if (ok) { safe(loadApps); safe(loadStore); location.hash = 'apps' }
    return
  }
  const name = unPlan?.app?.name || unOpen
  if (unMode === 'clean' && ($('#un-word')?.value || '').trim().toLowerCase() !== name.toLowerCase()) {
    $('#un-word')?.focus()
    return toast(`Type ${name} to confirm the clean uninstall`, true)
  }
  try {
    b.disabled = true
    const r = await post(`/api/apps/${encodeURIComponent(unOpen)}/uninstall`, { mode: unMode })
    unJob = r.job
    jobSeen.set(r.job, 'shown')
    await loadJobs()
  } catch (er) { b.disabled = false; toast(er.message, true) }
})
$('#un-close').addEventListener('click', () => $('#un-dlg').close())


// ---- app windows: apps open inside Home Lab, in windows you can move, resize, minimize and close ----
const wins = new Map() // id -> { el, state: 'open' | 'min' | 'max', z }
let winZ = 50
const phoneLayout = () => matchMedia('(max-width: 960px)').matches
const winGeo = (id) => { try { return JSON.parse(localStorage.getItem(`homelab.win.${id}`) || 'null') } catch { return null } }
const saveGeo = (id, el) => {
  if (phoneLayout()) return
  const r = el.getBoundingClientRect()
  try { localStorage.setItem(`homelab.win.${id}`, JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height })) } catch {}
}
function frameFor(a) {
  const host = location.hostname.includes(':') ? `[${location.hostname}]` : location.hostname
  const fill = (u) => u && u.replace('{host}', host)
  if (a.frame) return { url: fill(a.frame.url), check: fill(a.frame.check), relay: a.frame.relay }
  return null
}
async function reachable(url) {
  if (!url) return true
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 5000)
  try { await fetch(url, { mode: 'no-cors', cache: 'no-store', signal: ctl.signal }); return true } catch { return false } finally { clearTimeout(t) }
}
function focusWin(id) {
  const w = wins.get(id)
  if (!w) return
  w.el.style.zIndex = String(++winZ)
  for (const [k, o] of wins) o.el.classList.toggle('front', k === id)
  if (phoneLayout()) for (const [k, o] of wins) if (k !== id && o.state !== 'min') setWinState(k, 'min')
}
function setWinState(id, state) {
  const w = wins.get(id)
  if (!w) return
  w.state = state
  w.el.classList.toggle('min', state === 'min')
  w.el.classList.toggle('max', state === 'max')
  w.el.setAttribute('aria-hidden', String(state === 'min'))
  if (state !== 'min') focusWin(id)
  renderDock()
}
function closeWin(id) {
  const w = wins.get(id)
  if (!w) return
  w.el.remove()
  wins.delete(id)
  renderDock()
}
function renderDock() {
  const dock = $('#win-dock')
  document.body.classList.toggle('has-dock', wins.size > 0)
  dock.hidden = !wins.size
  setSub(dock, [...wins.entries()].map(([id, w]) => {
    const a = apps.find((x) => x.id === id) || { id, name: id }
    return `<button type="button" class="dock-chip${w.state === 'min' ? ' min' : ''}${w.el.classList.contains('front') && w.state !== 'min' ? ' on' : ''}" data-dock="${esc(id)}" title="${esc(a.name)}">
      ${avatar(appIcon(a.id, a.icon), hueOf(a.id), a.logo, a.logoLight)}<span>${esc(a.name)}</span>
      <i class="dock-x" data-dock-close="${esc(id)}" role="button" aria-label="Close ${esc(a.name)}">${icon('x', 'sm')}</i></button>`
  }).join(''))
}
async function openWindow(id) {
  const a = apps.find((x) => x.id === id)
  if (!a) return
  if (wins.has(id)) { setWinState(id, wins.get(id).state === 'max' ? 'max' : 'open'); return }
  const fr = frameFor(a)
  const tabUrl = appUrl(a.url)
  const el = document.createElement('section')
  el.className = 'win'
  el.dataset.winId = id
  el.setAttribute('role', 'dialog')
  el.setAttribute('aria-label', a.name)
  const g = winGeo(id)
  if (g && !phoneLayout()) {
    const W = innerWidth, Hh = innerHeight
    const w = Math.min(Math.max(g.w, 360), W - 16), h = Math.min(Math.max(g.h, 260), Hh - 16)
    Object.assign(el.style, { left: `${Math.min(Math.max(g.x, 8), W - w - 8)}px`, top: `${Math.min(Math.max(g.y, 8), Hh - h - 8)}px`, width: `${w}px`, height: `${h}px` })
  } else if (!phoneLayout()) {
    const n = wins.size
    Object.assign(el.style, { left: `${Math.max(16, (innerWidth - 1100) / 2) + n * 28}px`, top: `${48 + n * 28}px`,
      width: `${Math.min(1100, innerWidth - 32)}px`, height: `${Math.min(720, innerHeight - 96)}px` })
  }
  el.innerHTML = `<header class="win-h">
      ${avatar(appIcon(a.id, a.icon), hueOf(a.id), a.logo, a.logoLight)}
      <div class="win-t"><b>${esc(a.name)}</b><small>${esc((fr?.url || tabUrl || '').replace(/^https?:\/\//, '').replace(/\/$/, ''))}</small></div>
      <div class="win-btns">
        <button type="button" class="ibtn" data-win-act="reload" aria-label="Reload" data-tip="Reload">${icon('restart', 'sm')}</button>
        <a class="ibtn" href="${esc(tabUrl)}" target="_blank" rel="noopener" aria-label="Open in a new tab" data-tip="New tab">${icon('external', 'sm')}</a>
        <button type="button" class="ibtn" data-win-act="min" aria-label="Minimize" data-tip="Minimize"><svg class="ic sm" viewBox="0 0 24 24"><path d="M5 12h14"/></svg></button>
        <button type="button" class="ibtn win-maxbtn" data-win-act="max" aria-label="Maximize" data-tip="Maximize"><svg class="ic sm" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="2"/></svg></button>
        <button type="button" class="ibtn win-close" data-win-act="close" aria-label="Close" data-tip="Close">${icon('x', 'sm')}</button>
      </div></header>
    <div class="win-b"><div class="win-msg"><span class="spin" aria-hidden="true"></span><span>Opening ${esc(a.name)}…</span></div></div>
    <i class="win-grip" aria-hidden="true"></i>`
  document.body.appendChild(el)
  wins.set(id, { el, state: phoneLayout() ? 'max' : 'open' })
  setWinState(id, wins.get(id).state)
  const body = $('.win-b', el)
  const fail = (title, text) => {
    body.innerHTML = `<div class="win-msg big">${icon('alert')}<b>${esc(title)}</b><p>${text}</p>
      <div class="win-msg-acts">${fr?.check ? `<a class="btn" href="${esc(fr.check)}" target="_blank" rel="noopener">${icon('lock', 'sm')}Allow this browser</a>` : ''}
      <a class="btn primary" href="${esc(tabUrl)}" target="_blank" rel="noopener">${icon('external', 'sm')}Open in a new tab</a></div></div>`
  }
  if (!fr) return fail(`${a.name} can't open in a window`, 'Its web page is on a plain http:// address Home Lab can’t pass through. It opens fine in a new tab.')
  if (fr.relay && !(await reachable(fr.check))) {
    if (!wins.has(id)) return
    const port = (fr.check.match(/:(\d+)\//) || [])[1]
    return fail('This window can’t reach the app yet',
      `It goes through port <b>${esc(port)}</b> of your server. If a firewall is on, allow ports 8444–8499 (for example <code>sudo ufw allow 8444:8499/tcp</code>). In Firefox, press <b>Allow this browser</b> once to accept Home Lab’s certificate on that port.`)
  }
  if (!wins.has(id)) return
  body.innerHTML = `<iframe src="${esc(fr.url)}" title="${esc(a.name)}" allow="fullscreen; autoplay; encrypted-media; picture-in-picture; clipboard-read; clipboard-write" allowfullscreen referrerpolicy="no-referrer"></iframe>`
}
document.addEventListener('click', (e) => {
  const open = e.target.closest('a[data-win]')
  if (open) {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return // a new tab, as usual
    if (!apps.find((x) => x.id === open.dataset.win)) return // not in the list yet (just installed): a new tab
    e.preventDefault()
    if ($('#store-dlg').open) $('#store-dlg').close()
    return openWindow(open.dataset.win)
  }
  const x = e.target.closest('[data-dock-close]')
  if (x) { e.stopPropagation(); return closeWin(x.dataset.dockClose) }
  const chip = e.target.closest('[data-dock]')
  if (chip) {
    const w = wins.get(chip.dataset.dock)
    if (!w) return
    const front = w.el.classList.contains('front') && w.state !== 'min'
    return setWinState(chip.dataset.dock, front ? 'min' : phoneLayout() ? 'max' : w.prev || 'open')
  }
  const act = e.target.closest('[data-win-act]')
  if (act) {
    const id = act.closest('.win').dataset.winId, w = wins.get(id)
    if (act.dataset.winAct === 'close') return closeWin(id)
    if (act.dataset.winAct === 'min') { w.prev = w.state; return setWinState(id, 'min') }
    if (act.dataset.winAct === 'max') return setWinState(id, w.state === 'max' ? 'open' : 'max')
    if (act.dataset.winAct === 'reload') { const f = $('iframe', w.el); if (f) f.src = f.src; return }
  }
  const win = e.target.closest('.win')
  if (win) focusWin(win.dataset.winId)
})
document.addEventListener('dblclick', (e) => {
  const h = e.target.closest('.win-h')
  if (!h || e.target.closest('.win-btns') || phoneLayout()) return
  const id = h.closest('.win').dataset.winId
  setWinState(id, wins.get(id).state === 'max' ? 'open' : 'max')
})
// drag by the title bar, resize from the corner (desktop); iframes ignore the pointer meanwhile
document.addEventListener('pointerdown', (e) => {
  if (phoneLayout() || e.button !== 0) return
  const grip = e.target.closest('.win-grip'), head = e.target.closest('.win-h')
  if (!grip && (!head || e.target.closest('.win-btns'))) return
  const el = (grip || head).closest('.win'), id = el.dataset.winId, w = wins.get(id)
  if (w.state === 'max' && !grip) return
  e.preventDefault()
  focusWin(id)
  const r = el.getBoundingClientRect(), sx = e.clientX, sy = e.clientY
  document.body.classList.add('win-moving')
  const move = (ev) => {
    if (grip) {
      el.style.width = `${Math.max(360, Math.min(innerWidth - r.left - 4, r.width + ev.clientX - sx))}px`
      el.style.height = `${Math.max(260, Math.min(innerHeight - r.top - 4, r.height + ev.clientY - sy))}px`
    } else {
      el.style.left = `${Math.min(Math.max(-r.width + 120, r.left + ev.clientX - sx), innerWidth - 120)}px`
      el.style.top = `${Math.min(Math.max(0, r.top + ev.clientY - sy), innerHeight - 44)}px`
    }
  }
  const up = () => {
    document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up)
    document.body.classList.remove('win-moving')
    saveGeo(id, el)
  }
  document.addEventListener('pointermove', move); document.addEventListener('pointerup', up)
})

let storeOpen = null
function openStoreApp(id) {
  storeOpen = id
  if (!storeData) { safe(loadStore).then(() => openStoreApp(id)); return }
  const a = storeData.apps.find((x) => x.id === id)
  delete storeVersionPick[id]
  if (a && a.kind !== 'tool') loadVersions(id)
  if (a && a.extras) loadExtras(id)
  renderStoreDialog()
  if (!$('#store-dlg').open) $('#store-dlg').showModal()
}
function renderStoreDialog() {
  const a = storeData?.apps.find((x) => x.id === storeOpen)
  if (!a) return
  $('#sd-icon').innerHTML = avatar(appIcon(a.id, a.icon), hueOf(a.id), a.logo, a.logoLight)
  $('#sd-title').textContent = a.name
  $('#sd-cat').textContent = a.category
  const job = jobs.find((j) => j.app === a.id && (j.state === 'running' || (j.finished && Date.now() / 1000 - j.finished < 600 && jobSeen.get(j.id) === 'shown')))
  const parts = [`<p class="sd-desc">${esc(a.description)}</p>`]
  const facts = []
  facts.push(`<li>${icon('globe', 'sm')}<a href="${esc(a.website)}" target="_blank" rel="noopener">${esc(a.website.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</a></li>`)
  if (a.kind === 'tool') return renderToolDialog(a, job, parts, facts)
  const webPort = a.network === 'host' ? a.web : (a.ports.find((p) => p.container === a.web && p.proto === 'tcp') || a.ports.find((p) => p.proto === 'tcp') || {}).host
  if (a.web) facts.push(`<li>${icon('external', 'sm')}<span>Web page on port <b>${webPort || a.web}</b>${a.installed ? '' : ' (or the next free one)'}</span></li>`)
  const other = a.ports.filter((p) => p.container !== a.web)
  if (other.length) facts.push(`<li>${icon('network', 'sm')}<span>Also uses ${other.map((p) => `${p.host}/${p.proto}`).join(', ')}</span></li>`)
  if (a.data && storeData.dataDir) facts.push(`<li>${icon('folder', 'sm')}<span>Your data folder <code>${esc(storeData.dataDir)}</code> is <code>${esc(a.data)}</code> inside the app${/^(jellyfin|plex|emby)$/.test(a.id) ? `: add libraries like <code>${esc(a.data)}/movies</code>` : ''}</span></li>`)
  facts.push(`<li>${icon('package', 'sm')}<code>${esc(a.installed && a.version ? a.image.replace(/:[^:/]+$/, '') + ':' + a.version : a.image)}</code></li>`)
  parts.push(`<ul class="sd-facts">${facts.join('')}</ul>`)
  if (a.dockerSocket) parts.push(`<div class="msg warn">${icon('alert')}<span>This app can see and control all Docker containers on the server.</span></div>`)
  if (a.network === 'host') parts.push(`<div class="msg info">${icon('info')}<span>Uses the server’s own network (needed for discovery), so its ports aren’t moved if they’re busy.</span></div>`)
  if (a.notes) parts.push(`<div class="msg info">${icon('info')}<span>${esc(a.notes)}</span></div>`)
  parts.push(!a.installed && !job && a.login?.custom ? loginFields(a) : loginRows(a.login, a.installed))
  const busyJob = job && job.state === 'running'
  parts.push(versionPicker(a, busyJob))
  if (!a.installed && !job && (a.inputs || []).length) {
    parts.push('<div class="sd-inputs">' + a.inputs.map((i) => i.type === 'accept'
      ? `<label class="check-row"><input type="checkbox" data-input="${esc(i.env)}"> <span>${esc(i.label)}</span></label>`
      : `<label class="lbl">${esc(i.label)}${i.required ? '' : ' <small class="muted">(optional)</small>'}<input class="field" data-input="${esc(i.env)}" ${i.secret ? 'type="password"' : ''} autocomplete="off"></label>`).join('') + '</div>')
  }
  if (job) {
    const st = job.state === 'running' ? '<span class="spin" aria-hidden="true"></span>' : job.state === 'done' ? icon('check') : icon('alert')
    parts.push(`<div class="job ${job.state}"><div class="job-h">${st}<b>${job.state === 'running' ? `${JOB_VERB[job.action] || 'Working'}…` : job.state === 'done' ? 'Done' : 'Failed'}</b></div><pre class="job-log">${esc(job.log.join('\n'))}</pre></div>`)
  }
  setSub('#sd-body', parts.join(''))
  setSub('#sd-ext', a.extras ? extrasPanel(a, busyJob) : '')
  fillLoginFields(a.id)
  const pre = $('#sd-body .job-log'); if (pre) pre.scrollTop = pre.scrollHeight
  const btns = []
  const busyNow = job && job.state === 'running'
  if (a.installed) {
    if (a.url) btns.push(`<a class="btn primary" href="${esc(appUrl(a.url))}" target="_blank" rel="noopener" data-win="${esc(a.id)}">${icon('external', 'sm')}Open</a>`)
    btns.push(`<a class="btn" href="#app-${esc(a.id)}" data-close-store>${icon('chart', 'sm')}App page</a>`)
    const cur = a.version === a.defaultVersion ? '' : a.version
    const switching = (storeVersionPick[a.id] ?? cur) !== cur
    if (a.extras && extrasChanged(a.id)) btns.push(`<button class="btn primary" data-store="extras" ${busyNow ? 'disabled' : ''}>${icon('zap', 'sm')}Apply themes &amp; plugins</button>`)
    btns.push(`<button class="btn${switching ? ' primary' : ''}" data-store="update" ${busyNow ? 'disabled' : ''}>${icon('restart', 'sm')}${switching ? 'Switch version' : 'Update'}</button>`)
    btns.push(`<button class="btn danger" data-store="remove" ${busyNow ? 'disabled' : ''}>${icon('trash', 'sm')}Remove</button>`)
  } else {
    btns.push(`<button class="btn primary" data-store="install" ${busyNow || !storeData.docker ? 'disabled' : ''}>${icon('down', 'sm')}${busyNow ? 'Installing…' : 'Install'}</button>`)
  }
  setSub('#sd-foot', btns.join(''))
}
$('#sd-close').addEventListener('click', () => $('#store-dlg').close())
$('#store-dlg').addEventListener('click', (e) => { if (e.target === $('#store-dlg')) $('#store-dlg').close() })

// a command-line tool: installed on the server itself with its package manager (no Docker)
function renderToolDialog(a, job, parts, facts) {
  facts.push(`<li>${icon('terminal', 'sm')}<span>Command-line tool · ${esc(a.via)}</span></li>`)
  if (a.installed) {
    facts.push(`<li>${icon('check', 'sm')}<span>Installed at <code>${esc(a.path)}</code></span></li>`)
    if (a.version) facts.push(`<li>${icon('info', 'sm')}<span>${esc(a.version)}</span></li>`)
  }
  parts.push(`<ul class="sd-facts">${facts.join('')}</ul>`)
  if (a.usage) parts.push(`<div class="sd-usage"><small>Try it in a terminal on the server</small><code>${esc(a.usage)}</code></div>`)
  if (a.installed && !a.managed) parts.push(`<div class="msg info">${icon('info')}<span>Installed outside Home Lab (by your system), so it updates with your system’s own updates and Home Lab won’t remove it.</span></div>`)
  if (!a.available && !a.installed) parts.push(`<div class="msg warn">${icon('alert')}<span>Home Lab can’t install ${esc(a.name)} on this Linux: ${esc(a.via.toLowerCase())}.</span></div>`)
  if (a.notes) parts.push(`<div class="msg info">${icon('info')}<span>${esc(a.notes)}</span></div>`)
  if (job) {
    const st = job.state === 'running' ? '<span class="spin" aria-hidden="true"></span>' : job.state === 'done' ? icon('check') : icon('alert')
    parts.push(`<div class="job ${job.state}"><div class="job-h">${st}<b>${job.state === 'running' ? `${JOB_VERB[job.action] || 'Working'}…` : job.state === 'done' ? 'Done' : 'Failed'}</b></div><pre class="job-log">${esc(job.log.join('\n'))}</pre></div>`)
  }
  setSub('#sd-body', parts.join(''))
  setSub('#sd-ext', '')
  const pre = $('#sd-body .job-log'); if (pre) pre.scrollTop = pre.scrollHeight
  const busyNow = job && job.state === 'running'
  const btns = []
  if (a.installed && a.managed) {
    btns.push(`<button class="btn" data-store="update" ${busyNow ? 'disabled' : ''}>${icon('restart', 'sm')}Update</button>`)
    btns.push(`<button class="btn danger" data-store="remove" ${busyNow ? 'disabled' : ''}>${icon('trash', 'sm')}Remove</button>`)
  } else if (!a.installed) {
    btns.push(`<button class="btn primary" data-store="install" ${busyNow || !a.available ? 'disabled' : ''}>${icon('down', 'sm')}${busyNow ? 'Installing…' : 'Install'}</button>`)
  }
  setSub('#sd-foot', btns.join(''))
}

async function storeAction(action) {
  const a = storeData.apps.find((x) => x.id === storeOpen)
  const body = {}
  if (action === 'install') {
    body.inputs = {}
    for (const el of $$('#sd-body [data-input]')) body.inputs[el.dataset.input] = el.type === 'checkbox' ? (el.checked ? 'yes' : '') : el.value.trim()
    const missing = (a.inputs || []).find((i) => i.required && !body.inputs[i.env])
    if (missing) return toast(i18nRequired(missing.label), true)
    if (storeVersionPick[a.id]) body.version = storeVersionPick[a.id]
    const lg = storeLogin[a.id]
    if (a.login?.custom && lg && (lg.user.trim() || lg.password)) {
      if (lg.password && lg.password.length < 8) return toast('Password: at least 8 characters, or leave it empty', true)
      if (lg.user.trim() && !/^[A-Za-z0-9._@-]{1,64}$/.test(lg.user.trim())) return toast('Username: use letters, digits and . _ @ - only', true)
      body.login = { user: lg.user.trim(), password: lg.password }
    }
  }
  if (action === 'update' && a.kind !== 'tool') {
    const cur = a.version === a.defaultVersion ? '' : a.version
    const pick = storeVersionPick[a.id] ?? cur
    if (pick !== cur) {
      const label = pick || a.defaultVersion
      const ok = await confirmBox({ title: `Switch ${a.name} to ${label}?`, text: `${a.name} restarts with version ${label}. Going back to an older version can break its settings if a newer one already upgraded them; if it doesn’t start, Home Lab puts back the one you had.`, button: 'Switch', ic: 'restart' })
      if (!ok) return
      body.version = pick || a.defaultVersion
    }
  }
  if (action === 'install' && a.extras && extrasPick[a.id]) body.extras = extrasBody(a.id)
  if (action === 'extras') {
    const ok = await confirmBox({ title: `Apply to ${a.name}?`, text: `${a.name} stops for about half a minute while the theme and plugins are put in place, then starts again. Anyone watching gets interrupted. Plugins you turned off are removed; ones you added yourself in ${a.name} are left alone.`, button: 'Apply', ic: 'zap' })
    if (!ok) return
    body.extras = extrasBody(a.id)
  }
  if (action === 'remove' && a.kind === 'tool') {
    const ok = await confirmBox({ title: `Remove ${a.name}?`, text: `The ${a.name} program is removed from the server. Files you made with it aren’t touched, and you can install it again any time.`, button: 'Remove', ic: 'trash' })
    if (!ok) return
  } else if (action === 'remove') {
    $('#store-dlg').close()
    return openUninstall(a.id)
  }
  try {
    const r = await post(`/api/store/${encodeURIComponent(a.id)}/${action}`, body)
    jobSeen.set(r.job, 'shown')
    delete storeVersionPick[a.id]
    if (action === 'install') delete storeLogin[a.id]
    if (action === 'extras' && storeExtras[a.id]) storeExtras[a.id].current = body.extras
    await loadJobs()
    renderStoreDialog(); renderStore()
  } catch (e) { toast(e.message, true) }
}
const i18nRequired = (label) => `Please fill in: ${label}`

async function loadJobs() {
  jobs = await getJSON('/api/jobs')
  const running = jobs.filter((j) => j.state === 'running')
  $('#jobs-pill').hidden = !running.length
  for (const j of jobs) {
    const prev = jobSeen.get(`${j.id}:state`)
    if (prev === 'running' && j.state !== 'running') {
      const a = storeData?.apps.find((x) => x.id === j.app)
      const name = a ? a.name : j.app
      toast(j.state === 'done' ? `${name}: ${{ install: 'installed', update: 'update finished', extras: 'themes and plugins applied', uninstall: 'uninstalled' }[j.action] || 'removed'}` : `${name}: ${j.action === 'extras' ? 'themes and plugins' : j.action} failed`, j.state !== 'done')
      safe(loadStore); safe(loadApps)
    }
    jobSeen.set(`${j.id}:state`, j.state)
  }
  if ($('#store-dlg').open) renderStoreDialog()
  if ($('#un-dlg').open) renderUninstall()
  if (view === 'store') renderStore()
  setTimeout(() => safe(loadJobs), running.length ? 1500 : 10000)
}

// -------------------------------------------------------------- actions ----
let services = []
let svcFilter = 'active', svcQuery = ''
const CRITICAL = /^(ssh|sshd|tailscaled|NetworkManager|networking|wpa_supplicant|docker|homelab)$/
async function loadServices() {
  services = await getJSON('/api/services')
  renderServices()
  const sel = $('#lg-unit')
  if (sel.options.length <= 1) {
    for (const s of services.filter((x) => x.active === 'active' || x.active === 'failed')) sel.add(new Option(s.unit, s.unit))
  }
}
function renderServices() {
  const q = svcQuery.trim().toLowerCase()
  const list = services.filter((s) => (svcFilter === 'all' || (svcFilter === 'failed' ? s.active === 'failed' : s.active === 'active')) &&
    (!q || `${s.unit} ${s.description}`.toLowerCase().includes(q)))
  setSub('#svc-list', list.slice(0, 400).map((s) => {
    const on = s.active === 'active'
    const dot = on ? 'good' : s.active === 'failed' ? 'bad' : s.active === 'activating' ? 'warn' : ''
    const locked = s.protected
    const can = (x) => (locked || (s.self && x !== 'restart') ? 'disabled' : '')
    const bootable = s.enabled === 'enabled' || s.enabled === 'disabled'
    return `<div class="svc" data-unit="${esc(s.unit)}">
      <i class="sdot ${dot}"></i>
      <div class="svc-n"><b>${esc(s.unit)}</b><small>${esc(s.description || s.sub)}</small></div>
      <span class="svc-s">${esc(s.sub)}</span>
      <label class="switch mini" title="${bootable ? 'Start at boot' : 'This service can’t be switched on or off for boot'}"><input type="checkbox" data-boot ${s.enabled === 'enabled' ? 'checked' : ''} ${!bootable || locked || s.self ? 'disabled' : ''} aria-label="Start ${esc(s.unit)} at boot"><span class="tr"></span><span class="sm">Boot</span></label>
      <div class="acts">
        ${locked ? `<span class="ibtn lockd" data-tip="Part of the system">${icon('lock')}</span>` : '<span class="ibtn-gap"></span>'}
        ${on ? `<button class="ibtn" data-svc-act="restart" ${can('restart')} aria-label="Restart" data-tip="Restart">${icon('restart')}</button>
                <button class="ibtn danger" data-svc-act="stop" ${can('stop')} aria-label="Stop" data-tip="Stop">${icon('stop')}</button>`
             : `<button class="ibtn" data-svc-act="start" ${can('start')} aria-label="Start" data-tip="Start">${icon('play')}</button><span class="ibtn-gap"></span>`}
        <button class="ibtn${s.pinned ? ' on' : ''}" data-pin aria-label="${s.pinned ? 'Hide from' : 'Show in'} Apps" data-tip="${s.pinned ? 'Shown in Apps' : 'Show in Apps'}">${icon('star')}</button>
        <button class="ibtn" data-svc-logs aria-label="Logs" data-tip="Logs">${icon('logs')}</button>
      </div></div>`
  }).join('') || `<p class="empty">${q ? `No services match “${esc(svcQuery)}”.` : 'Nothing here.'}</p>`)
}
$('#svc-search').addEventListener('input', (e) => { svcQuery = e.target.value; renderServices() })
async function serviceAction(unit, action) {
  if ((action === 'stop' || action === 'disable') && CRITICAL.test(unit)) {
    const ok = await confirmBox({ title: `${action === 'stop' ? 'Stop' : 'Turn off'} ${unit}?`, word: unit.toLowerCase(),
      text: `${unit} may be how you reach this server (or how Home Lab runs its apps). If you're not at the server, you could lock yourself out.`, button: action === 'stop' ? 'Stop' : 'Turn off' })
    if (!ok) return
  } else if (action === 'stop' && !(await confirmBox({ title: `Stop ${unit}?`, text: 'It stays stopped until you start it again.', button: 'Stop', ic: 'stop' }))) return
  try {
    await post(`/api/services/${encodeURIComponent(unit)}/${action}`)
    toast(`${unit}: ${{ start: 'started', stop: 'stopped', restart: 'restarted', enable: 'starts at boot', disable: 'won’t start at boot' }[action]}`)
  } catch (e) { toast(`${unit}: ${e.message}`, true) }
  safe(loadServices); safe(loadApps)
}
document.addEventListener('click', async (e) => {
  const row = e.target.closest('.svc[data-unit]')
  if (!row) return
  const unit = row.dataset.unit
  const b = e.target.closest('[data-svc-act]')
  if (b) return serviceAction(unit, b.dataset.svcAct)
  if (e.target.closest('[data-pin]')) {
    const s = services.find((x) => x.unit === unit)
    try { await post('/api/settings/pin', { unit, pinned: !s.pinned }); toast(s.pinned ? `${unit} hidden from Apps` : `${unit} added to Apps`) } catch (er) { toast(er.message, true) }
    safe(loadServices); safe(loadApps)
    return
  }
  if (e.target.closest('[data-svc-logs]')) { $('#lg-unit').value = unit; if (!$('#lg-unit').value) $('#lg-unit').add(new Option(unit, unit, true, true)); location.hash = 'logs' }
})
document.addEventListener('change', (e) => {
  const t = e.target.closest('[data-boot]')
  if (t) serviceAction(t.closest('.svc').dataset.unit, t.checked ? 'enable' : 'disable')
})

async function loadTasks() {
  const list = await getJSON('/api/tasks')
  setSub('#tasks-list', list.length ? list.map((t) => `<div class="qa">${avatar(ICON_NAMES.has(t.icon) ? t.icon : 'zap', hueOf(t.id))}<div><b>${esc(t.name)}</b><small>${t.state === 'active' || t.state === 'activating' ? '<span class="run">● Running…</span>' : esc(t.about || 'Runs a job on the server')}</small></div>
    <button class="btn" data-task="${esc(t.id)}" ${t.state === 'active' || t.state === 'activating' ? 'disabled' : ''}>${icon('play', 'sm')}Run</button></div>`).join('')
    : `<div class="hint-box"><p>Tasks are buttons for your own jobs: a backup, a cleanup, a sync. Each one starts a systemd service.</p><p class="muted">Add them to <code>/etc/homelab/config.json</code> with <code>sudo homelab edit</code>:</p><pre class="code">"tasks": [{"id": "backup", "name": "Back up now", "unit": "my-backup.service"}]</pre></div>`)
}
function renderPower() {
  const p = features.power || {}
  setSub('#power-list', `
    <div class="qa">${avatar('restart', 210)}<div><b>Restart the server</b><small>Everything goes offline for a minute or two.</small></div><button class="btn" data-power="reboot" ${p.reboot ? '' : 'disabled title="Turned off in Settings"'}>${icon('restart', 'sm')}Restart</button></div>
    <div class="qa">${avatar('power', 0)}<div><b>Shut down</b><small>Someone has to switch it back on by hand.</small></div><button class="btn danger" data-power="poweroff" ${p.shutdown ? '' : 'disabled title="Turned off in Settings"'}>${icon('power', 'sm')}Shut down</button></div>`)
}
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-task]')
  if (t) {
    try { toast((await post(`/api/tasks/${encodeURIComponent(t.dataset.task)}`)).message) } catch (er) { toast(er.message, true) }
    setTimeout(() => safe(loadTasks), 800)
    return
  }
  const p = e.target.closest('[data-power]')
  if (p) {
    const action = p.dataset.power
    const ok = await confirmBox(action === 'reboot'
      ? { title: 'Restart the server?', text: 'All apps and this page go offline for a minute or two.', word: 'reboot', button: 'Restart', ic: 'restart' }
      : { title: 'Shut down the server?', text: 'Everything goes offline until someone switches the server back on.', word: 'poweroff', button: 'Shut down', ic: 'power' })
    if (!ok) return
    try { toast((await post(`/api/power/${action}`, { confirm: action })).message) } catch (er) { toast(er.message, true) }
  }
})

// -------------------------------------------------------------- network ----
let netSummary = null
const netLive = []
async function loadNetwork() {
  const d = await getJSON('/api/network')
  netSummary = d
  netLive.push({ t: Date.now() / 1000, rx: d.now.rx, tx: d.now.tx })
  while (netLive.length && netLive[0].t < Date.now() / 1000 - 180) netLive.shift()
  if (view !== 'network') return
  const mins = Math.max(1, Math.round((netLive.at(-1).t - netLive[0].t) / 60))
  for (const [k, i, color] of [['rx', 0, '--s-down'], ['tx', 1, '--s-up']]) {
    // bar on a log scale of bits per second: 1 Kbps at the start, 1 Gbps (gigabit Ethernet) at the end
    const v = d.now[k], bits = v * 8
    gauge($(`#g-nw-${k}`), bits > 1000 ? ((Math.log10(bits) - 3) / 6) * 100 : 0, cssVar(color))
    $(`#nw-${k}`).innerHTML = speedHtml(v)
    const vals = netLive.map((p) => p[k])
    $(`#nw-${k}-stats`).innerHTML = gStats([[`Peak ${mins} min`, esc(fmtRate(Math.max(0, ...vals)))],
      [`Average ${mins} min`, esc(fmtRate(vals.reduce((a, b) => a + b, 0) / vals.length))], ['Today', esc(fmtBytes(d.today[i]))]])
  }
  const tot = (label, sub, pair, ic) => `<article class="card tot"><div class="tot-h">${icon(ic, 'sm')}<span>${label}</span></div>
    <div class="tot-row"><div><div class="tot-v">${esc(fmtBytes(pair[0] + pair[1]))}</div>
    <div class="tot-s"><span>${icon('down', 'sm')}${esc(fmtBytes(pair[0]))}</span><span>${icon('up', 'sm')}${esc(fmtBytes(pair[1]))}</span></div></div>${splitRing(pair)}</div>
    <small class="muted">${sub}</small></article>`
  const now = new Date()
  setSub('#nw-totals',
    tot('Today', now.toLocaleDateString([], { weekday: 'long' }), d.today, 'clock') +
    tot('This month', now.toLocaleDateString([], { month: 'long', year: 'numeric' }), d.month, 'calendar') +
    tot('Last month', new Date(now.getFullYear(), now.getMonth() - 1, 1).toLocaleDateString([], { month: 'long' }), d.lastMonth, 'calendar') +
    tot('Since install', `counting since ${dateStr(d.since)}`, d.total, 'activity'))
  setSub('#nw-months', `<div class="tr th"><span>Month</span><span>Download</span><span>Upload</span><span>Total</span></div>` +
    [...d.months].reverse().map((m) => `<div class="tr"><span>${esc(new Date(m.month + '-15').toLocaleDateString([], { month: 'long', year: 'numeric' }))}</span><span class="mono">${fmtBytes(m.rx)}</span><span class="mono">${fmtBytes(m.tx)}</span><span class="mono">${fmtBytes(m.rx + m.tx)}</span></div>`).join('') ||
    '<p class="empty">Counting starts now.</p>')
  setSub('#nw-ifaces', `<div class="tr th"><span>Interface</span><span>Now</span><span>Since boot</span><span></span></div>` +
    d.interfaces.map((i) => `<div class="tr"><span><b>${esc(i.name)}</b><small class="muted">${esc(i.addresses.join(', ') || 'no address')}</small></span>
      <span class="mono">↓ ${fmtRate(i.rx)}<br>↑ ${fmtRate(i.tx)}</span><span class="mono">↓ ${fmtBytes(i.rxTotal)}<br>↑ ${fmtBytes(i.txTotal)}</span>
      <span>${i.vpn ? '<span class="badge plain">VPN</span>' : i.counted ? badge('good', 'Counted') : '<span class="badge plain">Not counted</span>'}</span></div>`).join(''))
  drawNetwork()
}
const speedHtml = (v) => { const [n, u] = fmtRate(v).split(' '); return `${esc(n)}<small> ${esc(u)}</small>` }
function drawNetwork() {
  if (view !== 'network' || !netSummary) return
  // the window starts with the first sample since the page opened and grows to 3 minutes
  const t1 = Date.now() / 1000, t0 = Math.max(t1 - 180, Math.min(t1 - 10, netLive.length ? netLive[0].t : t1 - 10))
  for (const [id, key, color] of [['nw-sp-rx', 'rx', '--s-down'], ['nw-sp-tx', 'tx', '--s-up']]) {
    const cols = bucket(netLive, key, t0, t1, clamp(Math.round((t1 - t0) / 2), 5, 90))
    drawSpark(document.getElementById(id), { cols, color: cssVar(color), lo: 0, top: Math.max(1024, Math.max(0, ...cols.filter((v) => v != null)) * 1.2) })
  }
  const days = netSummary.days
  const top = bytesTop(Math.max(0, ...days.map((d) => Math.max(d.rx, d.tx))), 1024 * 1024)
  charts['ch-days'] = { days, top, step: top / 4, fmtAxis: fmtAxisBytes, colors: [cssVar('--s-down'), cssVar('--s-up')], hover: charts['ch-days']?.hover ?? null }
  drawBars('ch-days')
}

// ----------------------------------------------------------------- logs ----
let lgTimer = null
async function loadJournal() {
  if (view !== 'logs') return
  const unit = $('#lg-unit').value, prio = $('#lg-prio').value, grep = $('#lg-grep').value.trim()
  const pre = $('#lg-body')
  try {
    const d = await getJSON(`/api/journal?lines=400&priority=${prio}&unit=${encodeURIComponent(unit)}&grep=${encodeURIComponent(grep)}`)
    const text = d.lines.join('\n') || 'No log lines match.'
    if (pre.dataset.text === text) return
    const atBottom = !pre.dataset.text || pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30
    pre.textContent = text
    pre.dataset.text = text
    if (atBottom) pre.scrollTop = pre.scrollHeight
  } catch (e) { pre.textContent = `Couldn’t load logs: ${e.message}` }
}
for (const id of ['#lg-unit', '#lg-prio']) $(id).addEventListener('change', () => { $('#lg-body').dataset.text = ''; loadJournal() })
let grepT = null
$('#lg-grep').addEventListener('input', () => { clearTimeout(grepT); grepT = setTimeout(() => { $('#lg-body').dataset.text = ''; loadJournal() }, 400) })

// ------------------------------------------------------------- settings ----
async function loadSettings() {
  const s = await getJSON('/api/settings')
  const card = (title, ic, body, sub = '') => `<article class="card set"><div class="set-h"><span class="tile-ic" style="--s: var(--accent)">${icon(ic)}</span><div><h3>${title}</h3>${sub ? `<small class="muted">${sub}</small>` : ''}</div></div>${body}</article>`
  const row = (k, v) => `<div class="kv"><span>${k}</span><b>${v}</b></div>`
  const html = [
    card('General', 'home', `
      <label class="lbl">Server name<span class="inline"><input class="field" id="st-name" value="${esc(s.name)}" maxlength="40"><button class="btn" data-set="name" data-from="st-name">Save</button></span></label>
      ${row('Home Lab', esc(s.version))}${row('Server', esc(s.host))}${row('System', esc(s.os))}${row('Kernel', esc(s.kernel))}${row('Python', esc(s.python))}`),
    card('Logins', 'key', `
      <div class="users">${s.users.map((u) => `<div class="user"><span>${icon('key', 'sm')}<b>${esc(u)}</b>${u === s.user ? ' <span class="badge plain">you</span>' : ''}</span>${u === s.user ? '' : `<button class="ibtn danger" data-rm-user="${esc(u)}" aria-label="Remove ${esc(u)}" data-tip="Remove">${icon('trash')}</button>`}</div>`).join('')}</div>
      <div class="pw-form"><label class="lbl">Username<input class="field" id="pw-user" value="${esc(s.user || '')}" autocomplete="username"></label>
      <label class="lbl">New password<input class="field" id="pw-pass" type="password" autocomplete="new-password" placeholder="at least 8 characters"></label>
      <button class="btn primary" id="pw-save">Save login</button></div>
      <small class="muted">Enter a new username to add another login, or your own to change its password. Changing a password signs that login out of every other browser.</small>
      ${s.session ? `<div class="sign-out"><button class="btn" data-logout>${icon('power', 'sm')}Sign out</button><button class="btn ghost" data-logout="everywhere">Sign out everywhere</button></div>` : ''}`, 'Who can open Home Lab'),
    card('App Store', 'grid', `
      <label class="lbl">Shared data folder <small class="muted">mounted into media, download and file apps</small><span class="inline"><input class="field mono" id="st-data" value="${esc(s.store.dataDir)}"><button class="btn" data-set="store.dataDir" data-from="st-data">Save</button></span></label>
      <div class="row3"><label class="lbl">User ID (PUID)<span class="inline"><input class="field mono" id="st-puid" value="${s.store.puid}" inputmode="numeric"><button class="btn" data-set="store.puid" data-from="st-puid" data-num>Save</button></span></label>
      <label class="lbl">Group ID (PGID)<span class="inline"><input class="field mono" id="st-pgid" value="${s.store.pgid}" inputmode="numeric"><button class="btn" data-set="store.pgid" data-from="st-pgid" data-num>Save</button></span></label></div>
      <label class="lbl">Time zone<span class="inline"><input class="field mono" id="st-tz" value="${esc(s.store.tz)}" placeholder="Europe/London"><button class="btn" data-set="store.tz" data-from="st-tz">Save</button></span></label>
      <small class="muted">Changes apply to apps you install or update from now on.</small>`, 'Folders and owner for installed apps'),
    card('Power', 'power', `
      <label class="switch"><input type="checkbox" data-set-bool="power.reboot" ${s.power.reboot ? 'checked' : ''}><span class="tr"></span><span>Allow restarting the server from Home Lab</span></label>
      <label class="switch"><input type="checkbox" data-set-bool="power.shutdown" ${s.power.shutdown ? 'checked' : ''}><span class="tr"></span><span>Allow shutting it down from Home Lab</span></label>`),
    card('Security', 'lock', `
      ${row('Address', `https://${esc(location.hostname)}:${s.port}`)}
      <div class="kv col"><span>Certificate fingerprint (SHA-256)</span><code class="fp">${esc(s.fingerprint || 'unknown')}</code></div>
      <small class="muted">Home Lab made its own certificate. Browsers warn about it once; the apps show this fingerprint the first time so you can check it's really your server.</small>
      ${s.fingerprint ? `<button class="btn ghost" data-copy="${esc(s.fingerprint)}">${icon('logs', 'sm')}Copy fingerprint</button>` : ''}`),
    card('Docker', 'package', `
      ${row('Status', s.docker.running ? badge('good', 'Running') : s.docker.installed ? badge('bad', 'Installed, not running') : badge('bad', 'Not installed'))}
      ${s.docker.version ? row('Version', esc(s.docker.version)) : ''}
      ${s.docker.running ? '<small class="muted">The App Store uses Docker to install apps.</small>' : '<small class="muted">The App Store needs Docker. On the server run:</small><pre class="code">sudo homelab install-docker</pre>'}`),
    card('About', 'info', `
      ${row('Version', esc(s.version))}
      <p class="muted">Home Lab is open source (MIT). Update it on the server with <code>sudo homelab update</code>.</p>
      <a class="btn ghost" href="https://github.com/${REPO}" target="_blank" rel="noopener">${icon('external', 'sm')}Project on GitHub</a>`),
  ]
  setSub('#set-grid', html.join(''))
}
document.addEventListener('click', async (e) => {
  const lo = e.target.closest('[data-logout]')
  if (lo) {
    try { await post('/api/logout', { everywhere: lo.dataset.logout === 'everywhere' }) } catch (x) { return toast(x.message, true) }
    location.replace('/login')
    return
  }
  const b = e.target.closest('[data-set]')
  if (b) {
    let value = $(`#${b.dataset.from}`).value.trim()
    if ('num' in b.dataset) value = Number(value)
    try { await post('/api/settings/set', { key: b.dataset.set, value }); toast('Saved'); safe(loadSettings); safe(loadFeatures) } catch (er) { toast(er.message, true) }
    return
  }
  const rm = e.target.closest('[data-rm-user]')
  if (rm) {
    if (!(await confirmBox({ title: `Remove the login ${rm.dataset.rmUser}?`, text: 'They won’t be able to open Home Lab any more.', button: 'Remove', ic: 'trash' }))) return
    try { await post('/api/settings/remove-user', { user: rm.dataset.rmUser }); toast('Login removed') } catch (er) { toast(er.message, true) }
    safe(loadSettings)
    return
  }
  if (e.target.closest('#pw-save')) {
    try {
      await post('/api/settings/password', { user: $('#pw-user').value.trim(), password: $('#pw-pass').value })
      toast('Login saved'); $('#pw-pass').value = ''; safe(loadSettings)
    } catch (er) { toast(er.message, true) }
    return
  }
  const cp = e.target.closest('[data-copy]')
  if (cp) copyText(cp.dataset.copy)
})
document.addEventListener('change', async (e) => {
  const t = e.target.closest('[data-set-bool]')
  if (!t) return
  try { await post('/api/settings/set', { key: t.dataset.setBool, value: t.checked }); toast('Saved'); safe(loadFeatures) } catch (er) { toast(er.message, true); t.checked = !t.checked }
})

// ------------------------------------------------------------- clicks ----
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-act]')
  if (a) return act(a.dataset.id, a.dataset.act)
  const lg = e.target.closest('[data-logs]')
  if (lg) return showLogs(lg.dataset.logs)
  const f = e.target.closest('[data-filter]')
  if (f) { filter = f.dataset.filter; $$('[data-filter]').forEach((c) => c.classList.toggle('on', c === f)); return renderApps() }
  const sv = e.target.closest('[data-svc]')
  if (sv) { svcFilter = sv.dataset.svc; $$('[data-svc]').forEach((c) => c.classList.toggle('on', c === sv)); return renderServices() }
  const so = e.target.closest('[data-store-open]')
  if (so) return openStoreApp(so.dataset.storeOpen)
  const sa = e.target.closest('[data-store]')
  if (sa) return storeAction(sa.dataset.store)
  if (e.target.closest('[data-close-store]')) $('#store-dlg').close()
  const s = e.target.closest('[data-sort]')
  if (s) {
    const key = s.dataset.sort, firstDesc = key === 'up' || key === 'mem'
    if (sortBy.key !== key) sortBy = { key, desc: firstDesc }
    else if (sortBy.desc === firstDesc) sortBy = { key, desc: !firstDesc }
    else sortBy = { key: '', desc: false }
    try { localStorage.setItem('homelab.sort', JSON.stringify(sortBy)) } catch {}
    return renderApps()
  }
  const row = e.target.closest('#apps-list .app[data-app]')
  if (row && !e.target.closest('a, button')) location.hash = `app-${row.dataset.app}`
  const j = e.target.closest('[data-jump]')
  if (j && !e.target.closest('.nav')) { e.preventDefault(); jumpTo(j.dataset.jump) }
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches?.('#apps-list .app[data-app]')) location.hash = `app-${e.target.dataset.app}`
})
$('#hist-range').addEventListener('click', (e) => {
  const c = e.target.closest('[data-hours]')
  if (!c) return
  histHours = +c.dataset.hours
  $$('#hist-range button').forEach((x) => x.classList.toggle('on', x === c))
  safe(loadHistory)
})
async function loadHistory() {
  hist = await getJSON(`/api/history?hours=${histHours}`)
  redraw()
}

// ----------------------------------------------------------- navigation ----
const VIEWS = ['overview', 'apps', 'store', 'actions', 'network', 'logs', 'settings']
const NAV_OF = { overview: 'overview', apps: 'apps', store: 'apps', app: 'apps', actions: 'actions', network: 'network', logs: 'logs', settings: 'settings' }
let view = 'overview'

let openGroups
try { openGroups = new Set(JSON.parse(localStorage.getItem('homelab.nav') || '["apps"]')) } catch { openGroups = new Set(['apps']) }
function setGroup(id, open) {
  const g = $(`.grp[data-grp="${id}"]`)
  if (!g) return
  open ? openGroups.add(id) : openGroups.delete(id)
  g.classList.toggle('open', open)
  $('.grp-h', g).setAttribute('aria-expanded', String(open))
  $('.sub', g).inert = !open
  try { localStorage.setItem('homelab.nav', JSON.stringify([...openGroups])) } catch {}
}
;['overview', 'apps', 'actions'].forEach((id) => setGroup(id, openGroups.has(id)))

function renderNavApps() {
  const dot = (a) => (a.state === 'active' ? 'good' : a.state === 'failed' ? 'bad' : a.state === 'activating' || a.state === 'deactivating' ? 'warn' : '')
  setSub('#nav-app-list', apps.map((a) => `<a href="#app-${esc(a.id)}" data-app="${esc(a.id)}"${a.id === viewApp ? ' class="on"' : ''}><i class="sdot ${dot(a)}"></i><span>${esc(a.name)}</span>${a.memory ? `<small>${esc(fmtBytes(a.memory, 0))}</small>` : ''}</a>`).join(''))
}
function markNav() {
  const cur = NAV_OF[view]
  $$('.grp-h').forEach((h) => h.classList.toggle('on', h.dataset.nav === cur))
  $$('#nav-app-list a').forEach((a) => a.classList.toggle('on', view === 'app' && a.dataset.app === viewApp))
  $('.sub-store').classList.toggle('on', view === 'store')
  const tab = view === 'app' ? 'apps' : ['overview', 'apps', 'store', 'network'].includes(view) ? view : 'more'
  document.querySelectorAll('.tabbar [data-tab]').forEach((t) => t.classList.toggle('on', t.dataset.tab === tab))
}
document.getElementById('tab-more').addEventListener('click', () => openDrawer())

let viewTimer = null
function showView(v) {
  if (v !== 'app') leaveApp()
  view = v
  for (const s of $$('.view')) s.hidden = s.dataset.view !== v
  $('#app-view').hidden = v !== 'app'
  $('.top').hidden = v === 'app'
  markNav(); setHeader(); renderChips(); closeDrawer()
  scrollTo({ top: 0 })
  clearInterval(viewTimer)
  const every = (fn, ms) => { safe(fn); viewTimer = setInterval(() => document.hidden || safe(fn), ms) }
  if (v === 'overview') redraw()
  if (v === 'apps') renderApps()
  if (v === 'store') { safe(loadStore); renderStore() }
  if (v === 'actions') { renderPower(); safe(loadTasks); every(loadServices, 8000) }
  if (v === 'network') every(loadNetwork, 2000)
  if (v === 'logs') { safe(loadServices); every(() => ($('#lg-live').checked ? loadJournal() : null), 4000); $('#lg-body').dataset.text = ''; loadJournal() }
  if (v === 'settings') safe(loadSettings)
  redraw()
}

function route() {
  const h = decodeURIComponent(location.hash.slice(1)) || 'overview'
  if (h.startsWith('app-')) return openApp(h.slice(4))
  showView(VIEWS.includes(h) ? h : 'overview')
}
addEventListener('hashchange', route)

function jumpTo(id) {
  const target = document.getElementById(id)
  if (!target) return
  const v = target.closest('.view')?.dataset.view
  if (v && v !== view) { history.replaceState(null, '', `#${v}`); showView(v) }
  requestAnimationFrame(() => {
    target.scrollIntoView({ behavior: still() ? 'auto' : 'smooth', block: 'center' })
    target.classList.remove('hl'); void target.offsetWidth; target.classList.add('hl')
  })
}

$('.nav').addEventListener('click', (e) => {
  const h = e.target.closest('.grp-h')
  if (h) {
    const id = h.dataset.nav
    if (h.classList.contains('solo')) { closeDrawer(); return } // plain link
    e.preventDefault()
    const open = h.closest('.grp').classList.contains('open')
    // closed: open it and go there · open but elsewhere: go there · open and here: fold it
    if (!open) { setGroup(id, true); location.hash = id } else if (h.classList.contains('on') && view !== 'app' && view !== 'store') setGroup(id, false)
    else location.hash = id
    return
  }
  const a = e.target.closest('.sub a')
  if (!a) return
  closeDrawer()
  if (a.dataset.jump) { e.preventDefault(); jumpTo(a.dataset.jump) }
})

function openDrawer() { document.body.classList.add('drawer'); $('#menu-open').setAttribute('aria-expanded', 'true'); $('.grp-h').focus({ preventScroll: true }) }
function closeDrawer() { if (!document.body.classList.contains('drawer')) return; document.body.classList.remove('drawer'); $('#menu-open').setAttribute('aria-expanded', 'false') }
$('#menu-open').addEventListener('click', openDrawer)
$('#scrim').addEventListener('click', closeDrawer)
matchMedia('(min-width: 961px)').addEventListener('change', closeDrawer)

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.classList.contains('drawer')) return closeDrawer()
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#palette').open ? $('#palette').close() : openPalette(); return }
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, textarea, select, [contenteditable]') || $('dialog[open]')) return
  if (e.key === 'Escape' && view === 'app') { location.hash = 'apps'; return }
  const i = '123456'.indexOf(e.key)
  if (i >= 0) location.hash = ['overview', 'apps', 'actions', 'network', 'logs', 'settings'][i]
  if (e.key === '/') { e.preventDefault(); location.hash = 'store'; setTimeout(() => $('#store-search').focus(), 50) }
})

// --------------------------------------------------------- quick search ----
const pal = { items: [], shown: [], i: 0 }
function paletteItems() {
  const go = (label, ic, hash) => ({ grp: 'Go to', label, ic, run: () => (location.hash = hash) })
  const items = [go('Overview', 'dashboard', 'overview'), go('Apps', 'package', 'apps'), go('App Store', 'grid', 'store'),
    go('Services', 'server', 'actions'), go('Network', 'activity', 'network'), go('Logs', 'terminal', 'logs'), go('Settings', 'settings', 'settings')]
  for (const a of apps) items.push({ grp: 'Your apps', label: a.name, av: [appIcon(a.id, a.icon), hueOf(a.id), a.logo, a.logoLight], sub: STATE[a.state]?.[1] || a.state, run: () => (location.hash = `app-${a.id}`) })
  for (const a of storeData?.apps || []) items.push({ grp: 'App Store', label: a.name, av: [appIcon(a.id, a.icon), hueOf(a.id), a.logo, a.logoLight], sub: a.installed ? 'installed' : a.category, run: () => { location.hash = 'store'; openStoreApp(a.id) } })
  const act = (label, ic, run) => ({ grp: 'Actions', label, ic, run })
  for (const t of features.tasks || []) items.push(act(t.name, 'zap', () => post(`/api/tasks/${encodeURIComponent(t.id)}`).then((r) => toast(r.message), (e) => toast(e.message, true))))
  if (features.power?.reboot) items.push(act('Restart the server', 'restart', () => { location.hash = 'actions'; setTimeout(() => $('[data-power="reboot"]')?.click(), 100) }))
  items.push(act(document.body.classList.contains('rail') ? 'Expand the sidebar' : 'Collapse the sidebar', 'sidebar', () => toggleRail()))
  if (window.HomeLabApp) items.push(act('App settings', 'settings', () => window.HomeLabApp.openSettings()))
  return items
}
function score(label, q) {
  const l = label.toLowerCase()
  if (l.startsWith(q)) return 4
  if (l.split(/[\s&.-]+/).some((w) => w.startsWith(q))) return 3
  if (l.includes(q)) return 2
  let j = 0
  for (const ch of l) if (ch === q[j]) j++
  return j === q.length ? 1 : 0
}
function markText(label, q) {
  const i = q ? label.toLowerCase().indexOf(q) : -1
  return i < 0 ? esc(label) : `${esc(label.slice(0, i))}<mark>${esc(label.slice(i, i + q.length))}</mark>${esc(label.slice(i + q.length))}`
}
const GROUPS = ['Go to', 'Your apps', 'Actions', 'App Store']
function renderPalette() {
  const q = $('#pal-q').value.trim().toLowerCase()
  let shown = q ? pal.items.map((it) => ({ it, s: score(it.label, q) })).filter((x) => x.s).sort((a, b) => b.s - a.s).map((x) => x.it).slice(0, 40)
    : [...pal.items].filter((it) => it.grp !== 'App Store').sort((a, b) => GROUPS.indexOf(a.grp) - GROUPS.indexOf(b.grp))
  pal.shown = shown
  pal.i = clamp(pal.i, 0, Math.max(0, shown.length - 1))
  if (!shown.length) { $('#pal-list').innerHTML = `<p class="pal-empty">Nothing matches “${esc(q)}”.</p>`; return }
  let html = '', last = ''
  shown.forEach((it, k) => {
    if (!q && it.grp !== last) { html += `<div class="pal-grp">${it.grp}</div>`; last = it.grp }
    const lead = it.av ? avatar(it.av[0], it.av[1], it.av[2], it.av[3]) : `<span class="pi-ic">${icon(it.ic, 'sm')}</span>`
    html += `<div class="pal-item${k === pal.i ? ' on' : ''}" id="pal-${k}" role="option" aria-selected="${k === pal.i}" data-k="${k}">${lead}<span class="pi-t"><b>${markText(it.label, q)}</b>${it.sub ? `<small>${esc(it.sub)}</small>` : ''}${q ? `<small>${it.grp}</small>` : ''}</span><span class="pi-k">${icon('enter', 'sm')}</span></div>`
  })
  $('#pal-list').innerHTML = html
  $('#pal-q').setAttribute('aria-activedescendant', `pal-${pal.i}`)
  $(`#pal-${pal.i}`)?.scrollIntoView({ block: 'nearest' })
}
function openPalette() {
  if ($('#palette').open) return
  closeDrawer()
  if (!storeData) safe(loadStore)
  pal.items = paletteItems(); pal.i = 0
  $('#pal-q').value = ''
  renderPalette()
  $('#palette').showModal()
  $('#pal-q').focus()
}
function runPalette(k) { const it = pal.shown[k]; if (!it) return; $('#palette').close(); it.run() }
$('#pal-q').addEventListener('input', () => { pal.i = 0; renderPalette() })
$('#pal-q').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    const n = pal.shown.length
    if (n) pal.i = (pal.i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n
    renderPalette()
  } else if (e.key === 'Enter') { e.preventDefault(); runPalette(pal.i) }
})
$('#pal-list').addEventListener('click', (e) => { const it = e.target.closest('[data-k]'); if (it) runPalette(+it.dataset.k) })
$('#pal-list').addEventListener('mousemove', (e) => {
  const it = e.target.closest('[data-k]')
  if (it && +it.dataset.k !== pal.i) { pal.i = +it.dataset.k; $$('.pal-item').forEach((x) => x.classList.toggle('on', x === it)) }
})
$('#palette').addEventListener('click', (e) => { if (e.target === $('#palette')) $('#palette').close() })
document.addEventListener('click', (e) => { if (e.target.closest('[data-palette]')) openPalette() })

// ------------------------------------------------------- sidebar rail ----
function toggleRail(force) {
  const on = typeof force === 'boolean' ? force : !document.body.classList.contains('rail')
  document.body.classList.toggle('rail', on)
  const b = $('#rail-toggle')
  b.setAttribute('aria-label', on ? 'Expand the sidebar' : 'Collapse the sidebar')
  b.dataset.tip = on ? 'Expand' : 'Collapse'
  $$('.grp-h').forEach((h) => (on ? h.setAttribute('title', h.querySelector('span').textContent) : h.removeAttribute('title')))
  try { localStorage.setItem('homelab.rail', on ? '1' : '') } catch {}
  setTimeout(redraw, 300)
}
$('#rail-toggle').addEventListener('click', () => toggleRail())
try { if (localStorage.getItem('homelab.rail')) toggleRail(true) } catch {}

// --------------------------------------------- Windows / Linux / Android app ----
if (window.HomeLabApp) {
  const nat = window.HomeLabApp
  document.body.classList.add('in-app')
  $('#native-box').hidden = false
  const showRoute = () => {
    let r = ''
    try { r = nat.route() } catch {}
    const el = $('#native-route')
    el.classList.toggle('ts', r === 'tailscale')
    $('span', el).textContent = r === 'tailscale' ? 'Via Tailscale' : r === 'home' ? 'On home network' : 'Connected'
    $('use', el).setAttribute('href', r === 'tailscale' ? '#i-network' : '#i-wifi')
  }
  showRoute()
  setInterval(showRoute, 10000)
  $('#native-settings').addEventListener('click', () => nat.openSettings())
}

// ---------------------------------------------------------------- start ----
let features = { name: 'Home Lab', version: '', docker: null, power: {}, tasks: [] }
async function loadFeatures() {
  features = await getJSON('/api/features')
  $$('.brand-txt b').forEach((b) => (b.textContent = features.name))
  if (view !== 'app') document.title = features.name
  if (view === 'actions') renderPower()
  if (view === 'store') renderStore()
  renderChips()
}
const tickClock = () => ($('#clock').textContent = new Date().toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }))
route()
// the views have ids matching their hash, so the browser jumps to them on first load; start at the top
addEventListener('load', () => scrollTo({ top: 0 }))
safe(loadFeatures); pollSystem(); safe(loadApps); safe(loadHistory); safe(loadNetwork); safe(loadJobs); tickClock()
setInterval(() => document.hidden || pollSystem(), 3000)
setInterval(() => document.hidden || safe(loadApps), 8000)
setInterval(() => document.hidden || safe(loadFeatures), 60000)
setInterval(() => document.hidden || safe(loadHistory), 60000)
setInterval(() => document.hidden || view === 'network' || safe(loadNetwork), 30000)
setInterval(tickClock, 1000)
