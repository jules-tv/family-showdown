// Shared by all three pages.
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json()).catch(() => ({ ok: false }));

// Live connection that heals itself if the Wi-Fi blips or a phone goes to sleep.
function connect(query, onState, onFx, onStatus) {
  let es, last, stopped = false;
  const beat = () => { last = Date.now(); onStatus && onStatus(true); };
  const start = () => {
    if (es) es.close();
    last = Date.now();
    es = new EventSource('/events?' + new URLSearchParams(query));
    es.addEventListener('state', e => { beat(); onState(JSON.parse(e.data)); });
    es.addEventListener('fx', e => { beat(); onFx && onFx(JSON.parse(e.data)); });
    es.addEventListener('ping', beat);
    es.onerror = () => onStatus && onStatus(false);
  };
  const check = () => { if (!stopped && (Date.now() - last > 10000 || es.readyState === 2)) start(); };
  const timer = setInterval(check, 2000);
  document.addEventListener('visibilitychange', check);
  start();
  return () => { stopped = true; clearInterval(timer); es.close(); };
}

function qrSvg(text) {
  const q = qrcode(0, 'M');
  q.addData(text); q.make();
  return q.createSvgTag({ cellSize: 6, margin: 12, scalable: true });
}
