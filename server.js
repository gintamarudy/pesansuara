'use strict';
/**
 * PesanSuara — Twilio Conversation Relay voice ordering hotline.
 * Zero-framework Node server: TwiML webhook, Conversation Relay WebSocket,
 * kitchen dashboard, and a /simulate endpoint so judges can try the exact
 * same dialogue engine without a phone.
 *
 * Env: PORT, PUBLIC_HOST (host[:port] Twilio reaches), TWILIO_AUTH_TOKEN
 * (signature validation), TWILIO_ACCOUNT_SID + TWILIO_FROM (optional SMS
 * receipt), OPENAI_API_KEY + OPENAI_BASE_URL + OPENAI_MODEL (optional LLM
 * phrasing; deterministic engine stays source of truth).
 */
const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const engine = require('./order-engine');

const PORT = process.env.PORT || 8080;
const orders = [];           // completed tickets for the dashboard
const sessions = new Map();  // callSid -> session

function esc(s) { return String(s).replace(/[<>&"']/g, c => ({ '<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;' }[c])); }

/** Twilio request signature: HMAC-SHA1(authToken, url + sorted params). */
function validSignature(req, params) {
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token) return true; // local dev / simulate mode
  const sig = req.headers['x-twilio-signature'];
  if (!sig) return false;
  const host = process.env.PUBLIC_HOST || req.headers.host;
  const url = `https://${host}${req.url}`;
  let data = url;
  for (const k of Object.keys(params).sort()) data += k + params[k];
  const expected = crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf-8')).digest('base64');
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig));
}

function twiml(req) {
  const host = process.env.PUBLIC_HOST || req.headers.host;
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response><Connect><ConversationRelay url="wss://${esc(host)}/ws"
  welcomeGreeting="Halo, selamat datang di PesanSuara! Mau pesan apa hari ini? You can order in Indonesian or English."
  language="id-ID" interruptible="any" dtmfDetection="true"
  hints="nasi ayam, nasi telur, es teh, kopi, mie goreng, ayam geprek, chicken rice, iced tea" /></Connect></Response>`;
}

async function sendSms(to, body) {
  const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: token, TWILIO_FROM: from } = process.env;
  if (!sid || !token || !from || !to) return false;
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'),
               'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ To: to, From: from, Body: body }),
  });
  return res.ok;
}

/** Optional LLM: rephrase the deterministic reply, never invent facts. */
async function phrase(reply) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return reply;
  try {
    const res = await fetch(`${process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1'}/chat/completions`, {
      method: 'POST', signal: AbortSignal.timeout(2500),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: process.env.OPENAI_MODEL || 'gpt-4o-mini', temperature: 0.4,
        messages: [{ role: 'system', content: 'Rephrase this warung phone reply warmly in the same language mix. Keep every item, quantity, price and ticket number EXACTLY. One or two short spoken sentences, no markdown.' },
                   { role: 'user', content: reply }] }),
    });
    if (!res.ok) return reply;
    const out = (await res.json()).choices?.[0]?.message?.content?.trim();
    // guardrail: all numbers from the engine must survive rephrasing
    const nums = reply.match(/[\d.]+/g) || [];
    return out && nums.every(n => out.includes(n)) ? out : reply;
  } catch { return reply; }
}

async function handleTurn(session, text, from) {
  const r = engine.handleUtterance(session, text);
  if (r.done) {
    const order = { ticket: r.ticket, items: { ...session.cart },
      total: engine.totalOf(session.cart), from: from || 'simulate', at: new Date().toISOString() };
    orders.unshift(order);
    sendSms(from, `PesanSuara ${r.ticket}: ${engine.linesOf(session.cart).join(', ')}. Total ${engine.rp(order.total)}. Terima kasih!`).catch(() => {});
  }
  return { ...r, reply: await phrase(r.reply) };
}

const dashboard = `<!doctype html><meta charset="utf-8"><title>PesanSuara — Kitchen</title>
<style>body{font-family:system-ui;background:#111;color:#eee;max-width:760px;margin:2rem auto;padding:0 1rem}
.card{background:#1d1d1d;border-radius:12px;padding:1rem;margin:.6rem 0}b{color:#ffb347}
input,button{font-size:1rem;padding:.6rem;border-radius:8px;border:0}button{background:#ffb347;cursor:pointer}</style>
<h1>🍜 PesanSuara kitchen dashboard</h1><p>Live tickets from phone orders. Try the dialogue:
<input id=q size=44 placeholder="dua nasi ayam, eh satu aja, tambah es teh"> <button onclick=sim()>Send</button></p>
<p id=reply></p><div id=orders></div>
<script>
let sid='web-'+Math.random().toString(36).slice(2);
async function sim(){let r=await fetch('/simulate',{method:'POST',headers:{'Content-Type':'application/json'},
body:JSON.stringify({session:sid,text:document.getElementById('q').value})});let j=await r.json();
document.getElementById('reply').textContent='🤖 '+j.reply;load();}
async function load(){let j=await (await fetch('/api/orders')).json();
document.getElementById('orders').innerHTML=j.map(o=>'<div class=card><b>'+o.ticket+'</b> '+
Object.entries(o.items).map(([n,q])=>q+'× '+n).join(', ')+' — Rp'+o.total.toLocaleString('id-ID')+
'<br><small>'+o.at+' · '+o.from+'</small></div>').join('')||'<p>No orders yet.</p>';}
load();setInterval(load,4000);
</script>`;

const server = http.createServer((req, res) => {
  const readBody = cb => { let b = ''; req.on('data', c => b += c); req.on('end', () => cb(b)); };
  if (req.url === '/health') { res.end(JSON.stringify({ ok: true, orders: orders.length })); }
  else if (req.url === '/' ) { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(dashboard); }
  else if (req.url === '/api/orders') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(orders)); }
  else if (req.url === '/twiml' && req.method === 'POST') readBody(b => {
    const params = Object.fromEntries(new URLSearchParams(b));
    if (!validSignature(req, params)) { res.writeHead(403); return res.end('bad signature'); }
    res.writeHead(200, { 'Content-Type': 'text/xml' }); res.end(twiml(req));
  });
  else if (req.url === '/simulate' && req.method === 'POST') readBody(async b => {
    const { session: id = 'web', text = '' } = JSON.parse(b || '{}');
    if (!sessions.has(id)) sessions.set(id, engine.newSession());
    const r = await handleTurn(sessions.get(id), text, null);
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r));
  });
  else { res.writeHead(404); res.end('not found'); }
});

const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws, req) => {
  let callSid = 'call-' + Math.random().toString(36).slice(2), from = null, speaking = false;
  ws.on('message', async raw => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'setup') {
      callSid = msg.callSid || callSid; from = msg.from || null;
      sessions.set(callSid, engine.newSession());
    } else if (msg.type === 'prompt' && msg.last !== false) {
      if (!sessions.has(callSid)) sessions.set(callSid, engine.newSession());
      const r = await handleTurn(sessions.get(callSid), msg.voicePrompt, from);
      speaking = true;
      ws.send(JSON.stringify({ type: 'text', token: r.reply, last: true, interruptible: true }));
      if (r.done) setTimeout(() => ws.send(JSON.stringify({ type: 'end' })), 4000);
    } else if (msg.type === 'interrupt') {
      speaking = false; // caller barged in; next prompt carries the correction
    } else if (msg.type === 'dtmf' && msg.digit === '0') {
      ws.send(JSON.stringify({ type: 'text', token: 'Baik, saya ulang menu. ' +
        (await handleTurn(sessions.get(callSid) || engine.newSession(), 'menu', from)).reply, last: true }));
    }
  });
  ws.on('close', () => sessions.delete(callSid));
});

if (require.main === module) server.listen(PORT, () => console.log(`PesanSuara on :${PORT}`));
module.exports = { server, orders, twiml, validSignature };
