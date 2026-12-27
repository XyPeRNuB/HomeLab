// render.js FILE.raw COLS ROWS OUT.png: what a terminal shows after these bytes (xterm.js in Chromium)
const { chromium } = require('playwright'), fs = require('fs')
;(async () => {
  const b = await chromium.launch()
  const [, , ...a] = process.argv
  for (let i = 0; i + 3 < a.length + 0; i += 4) {
    const [f, cols, rows, out] = a.slice(i, i + 4)
    const p = await b.newPage({ viewport: { width: 1600, height: 2400 }, deviceScaleFactor: 2 })
    await p.setContent('<body style="margin:0;background:#0f1011"><div id="t" style="display:inline-block;padding:20px 24px"></div>')
    await p.addStyleTag({ path: 'node_modules/@xterm/xterm/css/xterm.css' }); await p.addScriptTag({ path: 'node_modules/@xterm/xterm/lib/xterm.js' })
    await p.evaluate(async ([d, c, r]) => {
      const t = new Terminal({ cols: +c, rows: +r, fontSize: 15, lineHeight: 1.1, fontFamily: '"DejaVu Sans Mono", monospace', theme: { background: '#0f1011', foreground: '#ececee' }, allowProposedApi: true, cursorStyle: 'bar', scrollback: 0 })
      t.open(document.getElementById('t')); const s = atob(d), u = Uint8Array.from(s, (x) => x.charCodeAt(0)); await new Promise((k) => t.write(u, k)); await new Promise((k) => setTimeout(k, 400))
    }, [fs.readFileSync(f).toString('base64'), cols, rows])
    await (await p.$('#t')).screenshot({ path: out }); await p.close()
  }
  await b.close()
})()
