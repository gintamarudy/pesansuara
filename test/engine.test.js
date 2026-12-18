'use strict';
const test = require('node:test'); const assert = require('node:assert');
const e = require('../order-engine');

test('change of mind replaces, code-switching works', () => {
  const s = e.newSession();
  const r = e.handleUtterance(s, 'dua nasi ayam, eh nasi ayam satu aja, tambah es teh please');
  assert.deepStrictEqual(s.cart, { 'nasi ayam': 1, 'es teh': 1 });
  assert.match(r.reply, /Rp20\.000/);
});
test('bare correction replaces last item (demo script)', () => {
  const s = e.newSession();
  const r = e.handleUtterance(s, 'Hai, pesan dua nasi ayam, eh satu aja, tambah es teh');
  assert.deepStrictEqual(s.cart, { 'nasi ayam': 1, 'es teh': 1 });
  assert.match(r.reply, /Rp20\.000/);
});
test('out of stock is refused politely', () => {
  const s = e.newSession();
  const r = e.handleUtterance(s, 'one kopi and nasi telur');
  assert.strictEqual(s.cart['nasi telur'], undefined);
  assert.match(r.reply, /habis/);
});
test('confirm commits ticket and stock', () => {
  const s = e.newSession(); const before = e.MENU['kopi'].stock;
  e.handleUtterance(s, 'two coffee'); const r = e.handleUtterance(s, 'ya betul');
  assert.strictEqual(r.done, true); assert.match(r.ticket, /^PS-/);
  assert.strictEqual(e.MENU['kopi'].stock, before - 2);
});
test('removal and cancel', () => {
  const s = e.newSession(); e.handleUtterance(s, 'satu mie goreng dan satu kopi');
  e.handleUtterance(s, 'hapus kopi'); assert.deepStrictEqual(s.cart, { 'mie goreng': 1 });
  e.handleUtterance(s, 'batal'); assert.deepStrictEqual(s.cart, {});
});
test('menu and gibberish', () => {
  const s = e.newSession();
  assert.match(e.handleUtterance(s, 'menu apa saja?').reply, /nasi ayam/);
  assert.match(e.handleUtterance(s, 'blablabla').reply, /belum paham/);
});
