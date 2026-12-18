'use strict';
/**
 * PesanSuara deterministic order engine.
 * The LLM (when configured) only helps phrase replies; this engine is the
 * source of truth for menu, stock, quantities and totals — a hallucinated
 * price can never reach a caller.
 */
const MENU = {
  'nasi ayam':  { price: 15000, stock: 12, aliases: ['chicken rice', 'ayam'] },
  'nasi telur': { price: 12000, stock: 0,  aliases: ['egg rice', 'telur'] },
  'es teh':     { price: 5000,  stock: 30, aliases: ['iced tea', 'teh manis', 'teh'] },
  'kopi':       { price: 8000,  stock: 20, aliases: ['coffee'] },
  'mie goreng': { price: 14000, stock: 8,  aliases: ['fried noodles', 'mie'] },
  'ayam geprek':{ price: 16000, stock: 10, aliases: ['geprek'] },
};
const NUM = { satu:1, one:1, dua:2, two:2, tiga:3, three:3, empat:4, four:4, lima:5, five:5, enam:6, six:6 };
const rp = n => 'Rp' + n.toLocaleString('id-ID');

function findItems(text) {
  const hits = [];
  for (const [name, info] of Object.entries(MENU)) {
    for (const alias of [name, ...info.aliases]) {
      const re = new RegExp('\\b' + alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g');
      let m; while ((m = re.exec(text))) hits.push({ pos: m.index, name, len: alias.length });
    }
  }
  hits.sort((a, b) => a.pos - b.pos || b.len - a.len);
  const out = []; let coveredUntil = -1;
  for (const h of hits) { if (h.pos < coveredUntil) continue; coveredUntil = h.pos + h.len; out.push(h); }
  return out;
}
function qtyBefore(text, pos) {
  const before = text.slice(Math.max(0, pos - 22), pos).trim();
  const digit = before.match(/(\d+)\s*$/); if (digit) return parseInt(digit[1], 10);
  for (const [w, n] of Object.entries(NUM)) if (new RegExp('\\b' + w + '\\s*$').test(before)) return n;
  return 1;
}
function totalOf(cart) { return Object.entries(cart).reduce((s, [n, q]) => s + MENU[n].price * q, 0); }
function linesOf(cart) { return Object.entries(cart).map(([n, q]) => `${q} ${n}`); }

function newSession() { return { cart: {}, state: 'ordering', name: null, ticket: null }; }

/** Feed one caller utterance; returns { reply, done, ticket? }. Mutates session. */
function handleUtterance(session, raw) {
  const text = ' ' + String(raw || '').toLowerCase().trim() + ' ';
  if (/\b(batal|cancel|nggak jadi|tidak jadi)\b/.test(text)) {
    session.cart = {}; session.state = 'ordering';
    return { reply: 'Baik, pesanan dibatalkan. Mau pesan apa?', done: false };
  }
  if (session.state === 'confirming' && /\b(ya|iya|betul|benar|yes|ok|oke|confirm|setuju)\b/.test(text)) {
    // commit stock only now — never on a tentative cart
    for (const [n, q] of Object.entries(session.cart)) MENU[n].stock = Math.max(0, MENU[n].stock - q);
    session.ticket = 'PS-' + Math.random().toString(36).slice(2, 7).toUpperCase();
    session.state = 'done';
    return { reply: `Siap! Pesanan ${linesOf(session.cart).join(', ')} total ${rp(totalOf(session.cart))}. Nomor tiket ${session.ticket}. Sampai jumpa!`,
             done: true, ticket: session.ticket };
  }
  if (/\b(menu|ada apa|what do you have)\b/.test(text)) {
    const avail = Object.entries(MENU).filter(([, i]) => i.stock > 0)
      .map(([n, i]) => `${n} ${rp(i.price)}`).join(', ');
    return { reply: `Menu hari ini: ${avail}. Mau pesan apa?`, done: false };
  }
  const correction = /\b(eh|actually|wait|ganti|instead|jadi)\b/.test(text);
  const removal = /\b(hapus|remove|tanpa|no more|cancel the)\b/.test(text);
  const items = findItems(text);
  const notes = [];
  for (const { pos, name } of items) {
    const qty = qtyBefore(text, pos);
    if (removal) { delete session.cart[name]; continue; }
    if (MENU[name].stock === 0) { notes.push(`${name} habis hari ini`); continue; }
    if (qty > MENU[name].stock) { notes.push(`${name} tinggal ${MENU[name].stock}`); session.cart[name] = MENU[name].stock; continue; }
    if (correction && session.cart[name] !== undefined) session.cart[name] = qty; // change of mind replaces
    else session.cart[name] = (session.cart[name] || 0) + qty;
  }
  // Bare correction: "dua nasi ayam, eh satu aja, tambah es teh" — the new
  // quantity has no item after it, so it replaces the last item mentioned
  // before the correction marker.
  const marker = text.match(/\b(eh|actually|wait|ganti|instead|jadi)\b/);
  if (marker && items.length) {
    const tail = text.slice(marker.index + marker[0].length).split(/\b(tambah|add|plus|dan|and)\b/)[0];
    const bareQty = tail.match(/\b(satu|dua|tiga|empat|lima|enam|one|two|three|four|five|six|\d+)\s*(aja|saja|only)?\b/);
    const tailHasItem = findItems(tail).length > 0;
    const before = items.filter(i => i.pos < marker.index);
    if (bareQty && !tailHasItem && before.length) {
      const name = before[before.length - 1].name;
      const qty = NUM[bareQty[1]] || parseInt(bareQty[1], 10);
      if (MENU[name].stock > 0) session.cart[name] = Math.min(qty, MENU[name].stock);
    }
  }
  if (!items.length) {
    return { reply: 'Maaf, saya belum paham. Sebutkan menu, misalnya: dua nasi ayam dan satu es teh.', done: false };
  }
  session.state = 'confirming';
  let reply = session.cart && Object.keys(session.cart).length
    ? `Pesanan: ${linesOf(session.cart).join(', ')}. Total ${rp(totalOf(session.cart))}. Betul?`
    : 'Pesanan kosong. Mau pesan apa?';
  if (notes.length) reply = `Maaf, ${[...new Set(notes)].join(', ')}. ` + reply;
  return { reply, done: false };
}
module.exports = { MENU, rp, totalOf, linesOf, newSession, handleUtterance };
