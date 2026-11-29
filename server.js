'use strict';
/**
 * English Perfume – backend
 * - Serves the website from /public
 * - POST /api/orders          (public)  receives customer orders
 * - /api/admin/*              (login)   used by the admin panel at /admin
 * Orders are stored in data/orders.json (back this file up regularly).
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { notifyNewOrder: sendWhatsApp } = require('./whatsapp-notify');

/* ---------- tiny .env loader ---------- */
try {
  fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/).forEach(l => {
    const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
} catch { /* no .env file – that's fine */ }

const PORT = Number(process.env.PORT) || 3000;
const SESSION_MS = 12 * 60 * 60 * 1000;
const STATUSES = ['new', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled'];
const store = require('./store'); // Upstash Redis on Vercel, a local JSON file on your own computer

/* ---------- catalogue (lives in the store; seeded from catalog.json the first time) ---------- */
let CATALOG = null, catAt = 0, deliveryFee = 0, freeShippingOver = 0;
const PRODUCTS = new Map();
function applyCatalog(c) {
  CATALOG = c; catAt = Date.now();
  PRODUCTS.clear(); c.products.forEach(p => PRODUCTS.set(Number(p.id), p));
  deliveryFee = Number(c.config.deliveryFee) || 0; freeShippingOver = Number(c.config.freeShippingOver) || 0;
}
async function loadCatalog(fresh) {
  if (!fresh && CATALOG && Date.now() - catAt < 10000) return CATALOG; // public pages reuse it for 10 s
  let c = await store.get('catalog');
  const file = require('./catalog.json');
  if (!c) { c = JSON.parse(JSON.stringify(file)); await store.set('catalog', c); }
  else if ((Number(c.version) || 1) < (Number(file.version) || 1)) {
    // One-time sync: products added to catalog.json in a newer version are appended once (never overwriting or re-adding by name/photo).
    let next = Math.max(0, ...c.products.map(p => Number(p.id) || 0)) + 1;
    for (const p of file.products) {
      if (c.products.some(x => Number(x.id) === Number(p.id) && x.name === p.name || x.name === p.name || (p.img && x.img === p.img))) continue;
      c.products.push({ ...JSON.parse(JSON.stringify(p)), id: next++ });
    }
    for (const p of file.products) { // also fill in the brand of products that were saved without one (used for Google product data)
      const x = c.products.find(q => q.name === p.name); if (x && !x.brand && p.brand) x.brand = p.brand;
    }
    c.version = file.version; await store.set('catalog', c);
  }
  applyCatalog(c); return c;
}
async function persistCatalog() { await store.set('catalog', CATALOG); applyCatalog(CATALOG); }

/* ---------- orders (one record per order, so they scale and never overwrite each other) ---------- */
const DB = { orders: [] };
async function loadOrders() {
  const list = await store.hall('orders');
  list.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  DB.orders = list;
}
async function saveOrder(o) { await store.hset('orders', o.id, o); await store.hset('byno', o.orderNo, o.id); }
async function removeOrder(o) { await store.hdel('orders', o.id); await store.hdel('byno', o.orderNo); }

/* ---------- admin account ---------- */
const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
const checkPw = (pw, stored) => {
  const [salt, h] = stored.split(':');
  const a = crypto.scryptSync(String(pw), salt, 64), b = Buffer.from(h, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
let ADMIN = null;
// Reads the account from the store every time, so a password change works on every server instance.
// If none exists yet it is created from ADMIN_USER / ADMIN_PASSWORD (or interactively when run on your computer).
async function getAdmin(interactive) {
  let a = await store.get('admin');
  if (!a && (process.env.ADMIN_PASSWORD || interactive)) a = await createAdmin();
  ADMIN = a; return a;
}
const ask = q => new Promise(resolve => {
  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  rl.question(q, a => { rl.close(); resolve(a.trim()); });
});
async function createAdmin() {
  const user = process.env.ADMIN_USER || 'admin';
  let pw = process.env.ADMIN_PASSWORD, how = 'env';
  if (!pw && process.stdin.isTTY && process.stdout.isTTY) {
    console.log('\n  First start: let\'s create your admin login.');
    console.log('  Username will be:', user);
    for (;;) {
      const a = await ask('  Choose a password (at least 8 characters), or just press Enter for a random one: ');
      if (!a) break;
      if (a.length >= 8) { pw = a; how = 'chosen'; break; }
      console.log('  That is too short. Please use at least 8 characters.');
    }
  }
  if (!pw) { pw = crypto.randomBytes(6).toString('base64url'); how = 'random'; }
  const a = { user, hash: hashPw(pw) };
  await store.set('admin', a);
  console.log('\n  ==============================================');
  console.log('   ADMIN LOGIN');
  console.log('   Username :', user);
  console.log('   Password :', how === 'env' ? '(the ADMIN_PASSWORD from your .env file)' : pw);
  console.log('  ==============================================');
  if (how !== 'env') console.log('  Write this down. Forgot it later? Run reset-admin-password.bat (or: npm run reset-admin).');
  return a;
}

/* ---------- rate limiting + sessions ---------- */
// Counters live in the store, so they work across Vercel's many short-lived server instances.
async function limit(key, max, windowMs) {
  try { return (await store.hit(key, windowMs)) <= max; } catch { return true; }
}
const getCookie = (req, n) => {
  const m = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(n + '='));
  return m ? decodeURIComponent(m.slice(n.length + 1)) : null;
};
// The login cookie is signed (HMAC) instead of being kept in server memory, so it works on serverless.
// The signing key includes the password hash, so changing the password signs everyone else out.
const sessKey = A => (process.env.SESSION_SECRET || '') + ':' + A.hash;
const sign = (payload, A) => crypto.createHmac('sha256', sessKey(A)).update(payload).digest('base64url');
function setSession(req, res, A) {
  const payload = Buffer.from(JSON.stringify({ u: A.user, exp: Date.now() + SESSION_MS })).toString('base64url');
  res.cookie('ep_admin', payload + '.' + sign(payload, A), {
    httpOnly: true, sameSite: 'strict', path: '/', maxAge: SESSION_MS,
    secure: process.env.COOKIE_SECURE === '1' || req.headers['x-forwarded-proto'] === 'https'
  });
}
async function auth(req, res, next) {
  const t = getCookie(req, 'ep_admin');
  const A = t ? await getAdmin() : null;
  let s = null;
  if (A) {
    const [p, sig] = t.split('.');
    if (p && sig) {
      const x = Buffer.from(sig), y = Buffer.from(sign(p, A));
      if (x.length === y.length && crypto.timingSafeEqual(x, y)) { try { s = JSON.parse(Buffer.from(p, 'base64url').toString()); } catch { /* bad cookie */ } }
    }
  }
  if (!s || !(s.exp > Date.now()) || s.u !== A.user) return res.status(401).json({ error: 'Please sign in' });
  if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'ep-admin') return res.status(403).json({ error: 'Bad request' });
  if (s.exp - Date.now() < SESSION_MS / 2) setSession(req, res, A); // keep an active admin signed in
  req.session = { user: s.u }; req.token = t; next();
}

/* ---------- helpers ---------- */
const str = (v, max) => (typeof v === 'string' ? v.trim().replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, max) : '');
const round2 = n => Math.round(n * 100) / 100;
const counts = () => {
  const c = { all: DB.orders.length };
  STATUSES.forEach(s => (c[s] = 0));
  DB.orders.forEach(o => { c[o.status] = (c[o.status] || 0) + 1; });
  return c;
};
function stats() {
  const now = new Date(), day = now.toDateString();
  let today = 0, todaySales = 0, monthSales = 0, open = 0;
  for (const o of DB.orders) {
    const d = new Date(o.createdAt);
    if (['new', 'confirmed', 'packed'].includes(o.status)) open++;
    if (o.status === 'cancelled') continue;
    if (d.toDateString() === day) { today++; todaySales += o.totals.total; }
    if (d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear()) monthSales += o.totals.total;
  }
  return { today, todaySales: round2(todaySales), monthSales: round2(monthSales), open };
}
async function notifyTelegram(o) {
  const t = process.env.TELEGRAM_BOT_TOKEN, c = process.env.TELEGRAM_CHAT_ID;
  if (!t || !c) return;
  const a = o.shipping || {};
  const text = `New order ${o.orderNo}\nName: ${o.customer.name}\nPhone: ${o.customer.phone}\nEmail: ${o.customer.email}\nAddress: ${a.address}, ${a.city}, ${a.state}\n` +
    (o.notes ? `Customer note: ${o.notes}\n` : '') + '\n' +
    o.items.map(i => `${i.qty} x ${i.name}`).join('\n') + `\nTotal: RM ${o.totals.total} (cash on delivery)`;
  try {
    await fetch(`https://api.telegram.org/bot${t}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: c, text })
    });
  } catch (e) { console.error('Telegram notification failed:', e.message); }
}
// WhatsApp alert to the owner (CallMeBot or WhatsApp Cloud API). Only runs when WA_OWNER_NUMBER is set in .env
async function notifyWhatsApp(o) {
  if (!process.env.WA_OWNER_NUMBER) return;
  try { await sendWhatsApp(o); }
  catch (e) { console.error('WhatsApp notification failed:', e.message); }
}
// Never breaks the customer's order (failures are caught above). On Vercel it has to finish before we reply.
const notify = o => Promise.allSettled([notifyTelegram(o), notifyWhatsApp(o)]);

/* ---------- app ---------- */
const app = express();
// Express 4 does not catch errors thrown inside async handlers; this forwards them to the error handler below.
for (const m of ['get', 'post', 'put', 'patch', 'delete', 'use']) {
  const orig = app[m].bind(app);
  app[m] = (...a) => orig(...a.map(f => (typeof f === 'function' && f.constructor.name === 'AsyncFunction'
    ? (req, res, next) => f(req, res, next).catch(next) : f)));
}
if (process.env.TRUST_PROXY || process.env.VERCEL) app.set('trust proxy', Number(process.env.TRUST_PROXY) > 1 ? Number(process.env.TRUST_PROXY) : 1); // so req.ip is the real visitor, not Vercel
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' });
  if (req.path.startsWith('/admin') || req.path.startsWith('/api/admin')) res.set({ 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store' });
  next();
});
app.use('/api/admin/product-image', express.json({ limit: '8mb' })); // photo uploads only
app.use('/api/admin/products/bulk', express.json({ limit: '1mb' })); // bulk product upload (up to 100 products per request)
app.use(express.json({ limit: '20kb' }));

// Only needed if the website is hosted on a different domain than this server
app.use('/api/orders', (req, res, next) => {
  const origin = process.env.ALLOWED_ORIGIN;
  if (origin) {
    res.set({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST,OPTIONS' });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  }
  next();
});

/* ===== PUBLIC: current product catalogue ===== */
app.get('/api/catalog', async (req,res)=>{ await loadCatalog(); res.set('Cache-Control','no-store').json({products:CATALOG.products,config:CATALOG.config}); });

/* ===== PUBLIC: customer reviews (only customers with a shipped/delivered order can write one; you approve each review in the admin panel) ===== */
const shortName = n => { const w = String(n || '').trim().split(/\s+/).filter(Boolean); return w.length > 1 ? w[0] + ' ' + w[w.length - 1].charAt(0).toUpperCase() + '.' : (w[0] || 'Customer'); };
const tailDigits = v => String(v || '').replace(/\D/g, '').slice(-8);

app.get('/api/reviews', async (req, res) => {
  const id = Number(req.query.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'bad id' });
  const all = (await store.hall('reviews')).filter(r => r.productId === id && r.status === 'approved')
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const count = all.length;
  const avg = count ? Math.round(all.reduce((t, r) => t + r.rating, 0) / count * 10) / 10 : 0;
  const dist = [5, 4, 3, 2, 1].map(s => all.filter(r => r.rating === s).length);
  res.set('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=60').json({
    count, avg, dist,
    reviews: all.slice(0, 50).map(r => ({ id: r.id, name: shortName(r.name), rating: r.rating, title: r.title, text: r.text, createdAt: r.createdAt, reply: r.reply || '' }))
  });
});

app.post('/api/reviews', async (req, res) => {
  const b = req.body || {};
  if (b.website) return res.status(201).json({ ok: true });                                   // bot trap
  if (!(await limit('review:' + req.ip, 6, 3600e3))) return res.status(429).json({ error: 'Too many attempts. Please try again later.' });
  await loadCatalog();
  const productId = Number(b.productId), rating = Math.round(Number(b.rating));
  const name = str(b.name, 60), title = str(b.title, 80), text = str(b.text, 1000);
  const raw = str(b.orderNo, 20).toUpperCase().replace(/\s+/g, '');
  const orderNo = /^\d+$/.test(raw) ? 'EP-' + raw : raw;
  const digits = str(b.phone, 25).replace(/\D/g, '');
  if (!PRODUCTS.has(productId)) return res.status(400).json({ error: 'This product is not available.' });
  if (name.length < 2) return res.status(400).json({ error: 'Please enter your name.' });
  if (!(rating >= 1 && rating <= 5)) return res.status(400).json({ error: 'Please choose a star rating.' });
  if (text.length < 10) return res.status(400).json({ error: 'Please write at least a short sentence about the fragrance.' });
  const notFound = () => res.status(404).json({ error: "We couldn't match that order. Check the order number and the phone number you used at checkout." });
  if (!/^EP-\d{1,8}$/.test(orderNo) || digits.length < 8) return notFound();
  const oid = await store.hget('byno', orderNo);
  const o = oid ? await store.hget('orders', oid) : null;
  if (!o || tailDigits(o.customer && o.customer.phone) !== tailDigits(digits)) return notFound();
  if (!(o.items || []).some(i => Number(i.productId) === productId)) return res.status(400).json({ error: 'This order does not include this product.' });
  if (o.status !== 'shipped' && o.status !== 'delivered') return res.status(400).json({ error: 'You can write a review once your order has been shipped or delivered.' });
  const existing = (await store.hall('reviews')).some(r => r.orderNo === orderNo && r.productId === productId);
  if (existing) return res.status(409).json({ error: 'You have already reviewed this product for this order. Thank you!' });
  const rv = { id: crypto.randomUUID(), productId, orderNo, name, rating, title, text, status: 'pending', createdAt: new Date().toISOString(), reply: '' };
  await store.hset('reviews', rv.id, rv);
  res.status(201).json({ ok: true });
});

app.get('/api/admin/reviews', auth, async (req, res) => {
  await loadCatalog();
  const list = (await store.hall('reviews')).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .map(r => ({ ...r, productName: (PRODUCTS.get(r.productId) || {}).name || ('Product ' + r.productId) }));
  res.json({ reviews: list });
});
app.patch('/api/admin/reviews/:id', auth, async (req, res) => {
  const r = await store.hget('reviews', req.params.id);
  if (!r) return res.status(404).json({ error: 'Review not found.' });
  const b = req.body || {};
  if (b.status !== undefined) {
    if (!['pending', 'approved', 'hidden'].includes(b.status)) return res.status(400).json({ error: 'Bad status.' });
    r.status = b.status;
  }
  if (b.reply !== undefined) r.reply = str(b.reply, 500);
  await store.hset('reviews', r.id, r);
  res.json({ ok: true, review: r });
});
app.delete('/api/admin/reviews/:id', auth, async (req, res) => {
  await store.hdel('reviews', req.params.id);
  res.json({ ok: true });
});

/* ===== PUBLIC: place an order ===== */
app.post('/api/orders', async (req, res) => {
  // generous cap on raw attempts (typos, retries); the stricter cap below counts only real orders
  if (!(await limit('try:' + req.ip, 60, 3600e3))) return res.status(429).json({ error: 'Too many attempts. Please try again later or message us on WhatsApp.' });
  const b = req.body || {};
  if (b.website) return res.status(201).json({ ok: true, order: { orderNo: 'EP-0000', shipping: {}, items: [], totals: { total: 0 } } }); // bot trap

  await loadCatalog();
  const c = b.customer || {}, s = b.shipping || {};
  const customer = { name: str(c.name, 80), phone: str(c.phone, 20), email: str(c.email, 120) };
  const shipping = { state: str(s.state, 40), city: str(s.city, 60), address: str(s.address, 300) };
  const notes = str(b.notes, 500);

  const errors = [];
  if (customer.name.length < 2) errors.push('Please enter your full name.');
  if (!/^\+?[0-9][0-9 \-]{7,15}$/.test(customer.phone)) errors.push('Please enter a valid phone number.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) errors.push('Please enter a valid email address.');
  if (!shipping.state) errors.push('Please select your state.');
  if (shipping.city.length < 2) errors.push('Please enter your city.');
  if (shipping.address.length < 8) errors.push('Please enter your complete delivery address.');

  const merged = new Map();
  if (!Array.isArray(b.items) || b.items.length === 0 || b.items.length > 30) errors.push('Your cart is empty.');
  else for (const it of b.items) {
    const id = Number(it && it.productId), qty = Math.floor(Number(it && it.qty));
    if (!PRODUCTS.has(id) || PRODUCTS.get(id).active === false || !(qty >= 1 && qty <= 20)) { errors.push('One of the items in your cart is no longer available.'); break; }
    merged.set(id, Math.min(20, (merged.get(id) || 0) + qty));
  }
  if (errors.length) return res.status(400).json({ error: errors[0], errors });

  if (!(await limit('order:' + req.ip, 15, 3600e3))) return res.status(429).json({ error: 'Too many orders from this connection. Please try again later or message us on WhatsApp.' });

  const items = [...merged].map(([id, qty]) => {
    const p = PRODUCTS.get(id);
    return { productId: id, name: p.name, qty, unitPrice: p.price, lineTotal: round2(p.price * qty), img: p.img || '' };
  });
  const subtotal = round2(items.reduce((t, i) => t + i.lineTotal, 0));
  const ship = subtotal >= freeShippingOver ? 0 : deliveryFee;
  const now = new Date().toISOString();
  const order = {
    id: crypto.randomUUID(), orderNo: 'EP-' + (1000 + await store.incr('counter')), createdAt: now, status: 'new',
    customer, shipping, notes, items, payment: { method: 'COD', status: 'unpaid' },
    totals: { subtotal, shipping: ship, total: round2(subtotal + ship) }, currency: 'MYR',
    adminNote: '', history: [{ status: 'new', at: now, by: 'customer' }]
  };
  await saveOrder(order);
  await notify(order);
  res.status(201).json({ ok: true, order: {
    orderNo: order.orderNo, createdAt: now, shipping: { city: shipping.city, state: shipping.state },
    items: items.map(i => ({ name: i.name, qty: i.qty })), totals: order.totals
  } });
});


/* ===== PUBLIC: customer order tracking (order number + phone number) ===== */
app.post('/api/track', async (req, res) => {
  if (!(await limit('track:' + req.ip, 20, 3600e3))) return res.status(429).json({ error: 'Too many lookups. Please try again in a while or message us on WhatsApp.' });
  const b = req.body || {};
  const raw = str(b.orderNo, 20).toUpperCase().replace(/\s+/g, '');
  const orderNo = /^\d+$/.test(raw) ? 'EP-' + raw : raw;
  const digits = str(b.phone, 25).replace(/\D/g, '');
  const notFound = () => res.status(404).json({ error: "We couldn't find an order with those details. Check the order number and the phone number you used at checkout." });
  if (!/^EP-\d{1,8}$/.test(orderNo) || digits.length < 8) return notFound();
  const tail = v => String(v || '').replace(/\D/g, '').slice(-8);
  const oid = await store.hget('byno', orderNo);
  const o = oid ? await store.hget('orders', oid) : null;
  if (!o || tail(o.customer && o.customer.phone) !== tail(digits)) return notFound();
  // only share what the customer needs: no email, no full address, no admin notes
  res.set('Cache-Control', 'no-store').json({ order: {
    orderNo: o.orderNo, createdAt: o.createdAt, status: o.status,
    history: (o.history || []).map(h => ({ status: h.status, at: h.at })),
    items: o.items.map(i => ({ name: i.name, qty: i.qty })),
    totals: o.totals,
    shipping: { city: o.shipping.city, state: o.shipping.state },
    payment: { method: o.payment.method, status: o.payment.status }
  } });
});

/* ===== ADMIN PRODUCT MANAGEMENT (authenticated) ===== */
const cleanImgs=a=>Array.isArray(a)?a.map(u=>str(u,2000)).filter(u=>/^(\/|https?:\/\/|images\/)/.test(u)).slice(0,8):[];

app.get('/api/admin/products', auth, async (req,res)=>{ await loadCatalog(true); res.json({products:CATALOG.products, config:CATALOG.config}); });
app.post('/api/admin/products', auth, async (req,res)=>{await loadCatalog(true);
  const b=req.body||{}; const name=str(b.name,120); const price=Number(b.price), id=Math.max(0,...CATALOG.products.map(p=>Number(p.id)||0))+1;
  if(name.length<2 || !Number.isFinite(price) || price<0) return res.status(400).json({error:'Product name and valid price are required.'});
  const p={id,name,price,cat:['men','women','unisex'].includes(b.cat)?b.cat:'unisex',brand:str(b.brand,60),label:str(b.label,100),img:str(b.img,2000),was:Number(b.was)||0,active:b.active!==false,stock:Math.max(0,Math.floor(Number(b.stock)||0)),sku:str(b.sku,40),description:str(b.description,1000),best:!!b.best,luxury:!!b.luxury};
  { const im=cleanImgs(b.images); if(im.length){p.images=im;p.img=im[0];} }
  CATALOG.products.push(p); await persistCatalog(); res.status(201).json({product:p});
});
/* Bulk upload: the admin sends products in batches (photos are already uploaded one by one, so only their web addresses arrive here).
   Every product gets a new id, the catalogue is saved ONCE per batch, and a product whose name already exists is skipped (so pressing the button twice never makes duplicates). */
app.post('/api/admin/products/bulk', auth, async (req,res)=>{ await loadCatalog(true);
  const items = Array.isArray(req.body && req.body.items) ? req.body.items.slice(0, 100) : [];
  if (!items.length) return res.status(400).json({ error: 'No products to add.' });
  const skipDup = !(req.body && req.body.skipDuplicates === false);
  const key = n => String(n || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const seen = new Set(CATALOG.products.map(p => key(p.name)));
  let id = Math.max(0, ...CATALOG.products.map(p => Number(p.id) || 0));
  const results = [], added = [];
  for (const b0 of items) {
    const b = b0 || {}, ref = b.ref;
    const name = str(b.name, 120), price = Number(b.price);
    if (name.length < 2 || !Number.isFinite(price) || price < 0) { results.push({ ref, status: 'invalid', error: 'Name and a valid price are required' }); continue; }
    if (skipDup && seen.has(key(name))) { results.push({ ref, status: 'skipped', error: 'A product with this name already exists' }); continue; }
    seen.add(key(name));
    const images = cleanImgs(b.images);
    const p = { id: ++id, name, price, cat: ['men','women','unisex'].includes(b.cat) ? b.cat : 'unisex', brand: str(b.brand, 60), label: str(b.label, 100),
      img: images[0] || '', images, was: Math.max(0, Number(b.was) || 0), active: b.active !== false, stock: Math.max(0, Math.floor(Number(b.stock) || 0)),
      sku: str(b.sku, 40), description: str(b.description, 1000) || str(b.label, 100), best: !!b.best, luxury: !!b.luxury };
    added.push(p); results.push({ ref, status: 'added', id: p.id });
  }
  if (added.length) { CATALOG.products.push(...added); await persistCatalog(); }
  res.status(201).json({ added: added.length, results });
});
app.put('/api/admin/products/:id', auth, async (req,res)=>{await loadCatalog(true);
  const p=PRODUCTS.get(Number(req.params.id)); if(!p) return res.status(404).json({error:'Product not found'}); const b=req.body||{};
  if(b.name!==undefined){const n=str(b.name,120); if(n.length<2)return res.status(400).json({error:'Name is required'});p.name=n;}
  if(b.price!==undefined){const v=Number(b.price);if(!Number.isFinite(v)||v<0)return res.status(400).json({error:'Invalid price'});p.price=v;}
  if(b.cat!==undefined)p.cat=['men','women','unisex'].includes(b.cat)?b.cat:'unisex';
  if(b.was!==undefined)p.was=Math.max(0,Number(b.was)||0);
  for(const k of ['label','img','sku','description','brand'])if(b[k]!==undefined)p[k]=str(b[k], k==='img'?2000:k==='description'?1000:120);
  if(b.active!==undefined)p.active=!!b.active;if(b.images!==undefined){const im=cleanImgs(b.images); if(im.length){p.images=im;p.img=im[0];} else {delete p.images;p.img='';}} if(b.best!==undefined)p.best=!!b.best;if(b.luxury!==undefined)p.luxury=!!b.luxury;if(b.stock!==undefined)p.stock=Math.max(0,Math.floor(Number(b.stock)||0));
  await persistCatalog();res.json({product:p});
});
app.delete('/api/admin/products/:id', auth, async (req,res)=>{await loadCatalog(true);const id=Number(req.params.id);if(!PRODUCTS.has(id))return res.status(404).json({error:'Product not found'});CATALOG.products=CATALOG.products.filter(p=>Number(p.id)!==id);await persistCatalog();res.json({ok:true});});
app.patch('/api/admin/products/:id/stock', auth, async (req,res)=>{await loadCatalog(true);const p=PRODUCTS.get(Number(req.params.id));if(!p)return res.status(404).json({error:'Product not found'});p.stock=Math.max(0,Math.floor(Number(req.body.stock)||0));await persistCatalog();res.json({product:p});});
app.patch('/api/admin/products/:id/active', auth, async (req,res)=>{await loadCatalog(true);const p=PRODUCTS.get(Number(req.params.id));if(!p)return res.status(404).json({error:'Product not found'});p.active=!!req.body.active;await persistCatalog();res.json({product:p});});
app.post('/api/admin/product-image', auth, async (req,res)=>{
 const {data,filename}=req.body||{}; if(typeof data!=='string'||!data.startsWith('data:image/'))return res.status(400).json({error:'Invalid image'});
 const m=data.match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);if(!m)return res.status(400).json({error:'Use PNG, JPEG, or WebP images'});
 const ext=m[1]==='jpeg'?'jpg':m[1], buf=Buffer.from(m[2],'base64');if(buf.length>700*1024)return res.status(400).json({error:'Image must be under 700 KB. Use a smaller photo.'});
 const safe=(String(filename||'product').replace(/\.[a-z0-9]+$/i,'').replace(/[^a-z0-9_-]/gi,'').slice(0,40)||'product')+'-'+crypto.randomBytes(4).toString('hex')+'.'+ext;
 // Photos are big. When Vercel Blob is connected they are saved THERE (free, no 30 MB limit) and only the short web address is kept in the database.
 if(process.env.BLOB_READ_WRITE_TOKEN){
  try{ const { put }=require('@vercel/blob');
   const blob=await put('products/'+safe,buf,{access:'public',contentType:'image/'+m[1],addRandomSuffix:false,allowOverwrite:true});
   return res.json({url:blob.url});
  }catch(e){ console.error('Photo upload (Blob) failed:',e.message); return res.status(502).json({error:'Photo storage problem: '+String(e.message||'upload failed').slice(0,160)}); }
 }
 await store.set('img:'+safe,{t:'image/'+m[1],d:m[2]});res.json({url:'/images/products/'+safe}); // fallback: no Blob connected (keeps the photo in the database)
});

/* ===== ADMIN ===== */
app.post('/api/admin/login', async (req, res) => {
  if (!(await limit('login:' + req.ip, 6, 15 * 60e3))) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const { user, password } = req.body || {};
  const A = await getAdmin();
  if (!A) return res.status(503).json({ error: 'Admin is not set up yet. Add ADMIN_PASSWORD in the Vercel environment variables and redeploy.' });
  const pwOk = checkPw(typeof password === 'string' ? password : '', A.hash);
  const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  if (!(typeof user === 'string' && same(user, A.user) && pwOk)) return res.status(401).json({ error: 'Wrong username or password.' });
  setSession(req, res, A);
  res.json({ ok: true, user });
});
app.post('/api/admin/logout', auth, (req, res) => { res.clearCookie('ep_admin', { path: '/' }); res.json({ ok: true }); });
app.get('/api/admin/me', auth, (req, res) => res.json({ user: req.session.user }));

// Forgot password: the owner types the recovery key (ADMIN_RECOVERY_KEY, set in the Vercel environment variables) plus a new password
app.post('/api/admin/reset', async (req, res) => {
  if (!(await limit('reset:' + req.ip, 5, 15 * 60e3))) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const rk = process.env.ADMIN_RECOVERY_KEY;
  if (!rk) return res.status(503).json({ error: 'Password recovery is not set up. Add ADMIN_RECOVERY_KEY in the Vercel environment variables and redeploy.' });
  const { key, next } = req.body || {};
  const h = v => crypto.createHash('sha256').update(String(v)).digest();
  if (typeof key !== 'string' || !crypto.timingSafeEqual(h(key), h(rk))) return res.status(401).json({ error: 'Wrong recovery key.' });
  if (typeof next !== 'string' || next.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  const A = (await getAdmin()) || { user: 'admin' };
  if (process.env.ADMIN_USER && process.env.ADMIN_USER.trim()) A.user = process.env.ADMIN_USER.trim();
  A.hash = hashPw(next);
  await store.set('admin', A); // old login cookies stop working automatically
  res.json({ ok: true, user: A.user });
});

app.get('/api/admin/orders', auth, async (req, res) => {
  await loadOrders();
  let list = DB.orders;
  const { status, q } = req.query;
  if (status && STATUSES.includes(status)) list = list.filter(o => o.status === status);
  if (q) {
    const s = String(q).toLowerCase().slice(0, 80);
    list = list.filter(o => `${o.orderNo} ${o.customer.name} ${o.customer.phone} ${o.customer.email} ${o.shipping.address} ${o.shipping.city} ${o.shipping.state}`.toLowerCase().includes(s));
  }
  res.json({ orders: list.slice(0, 500), counts: counts(), stats: stats() });
});

app.patch('/api/admin/orders/:id', auth, async (req, res) => {
  await loadOrders();
  const o = DB.orders.find(x => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'Order not found' });
  const { status, adminNote } = req.body || {};
  if (status !== undefined) {
    if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });
    if (status !== o.status) {
      o.status = status;
      o.history.push({ status, at: new Date().toISOString(), by: 'admin' });
      o.payment.status = status === 'delivered' ? 'paid' : 'unpaid';
    }
  }
  if (typeof adminNote === 'string') o.adminNote = adminNote.slice(0, 1000);
  o.updatedAt = new Date().toISOString();
  await saveOrder(o);
  res.json({ order: o, counts: counts(), stats: stats() });
});

app.delete('/api/admin/orders/:id', auth, async (req, res) => {
  await loadOrders();
  const i = DB.orders.findIndex(x => x.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: 'Order not found' });
  if (DB.orders[i].status !== 'cancelled') return res.status(400).json({ error: 'Only cancelled orders can be deleted.' });
  const [gone] = DB.orders.splice(i, 1); await removeOrder(gone);
  res.json({ ok: true, counts: counts(), stats: stats() });
});

app.get('/api/admin/orders.csv', auth, async (req, res) => {
  await loadOrders();
  const cell = v => { v = String(v ?? ''); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
  const head = ['Order No', 'Date', 'Status', 'Name', 'Phone', 'Email', 'State', 'City', 'Address', 'Items', 'Subtotal', 'Delivery', 'Total', 'Payment', 'Customer notes', 'Admin note'];
  const rows = DB.orders.map(o => [o.orderNo, o.createdAt, o.status, o.customer.name, o.customer.phone, o.customer.email, o.shipping.state, o.shipping.city, o.shipping.address,
    o.items.map(i => `${i.qty} x ${i.name}`).join('; '), o.totals.subtotal, o.totals.shipping, o.totals.total, o.payment.status, o.notes, o.adminNote].map(cell).join(','));
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="orders-' + new Date().toISOString().slice(0, 10) + '.csv"' });
  res.send('\ufeff' + [head.map(cell).join(','), ...rows].join('\r\n'));
});

app.post('/api/admin/password', auth, async (req, res) => {
  const { current, next } = req.body || {};
  const A = await getAdmin();
  if (!checkPw(typeof current === 'string' ? current : '', A.hash)) return res.status(400).json({ error: 'Current password is wrong.' });
  if (typeof next !== 'string' || next.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  A.hash = hashPw(next);
  await store.set('admin', A);
  setSession(req, res, A); // everyone else is signed out; this browser stays signed in
  res.json({ ok: true });
});

/* ===== static files ===== */
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'admin', 'index.html')));
app.use('/admin', express.static(path.join(__dirname, 'admin'), { index: false })); // admin.css + admin.js
/* ===================== SEO: sitemap, robots, product pages ===================== */
const SEO_PAGES = [['/', 1], ['/shop.html', 0.9], ['/men.html', 0.8], ['/women.html', 0.8], ['/bestsellers.html', 0.8],
  ['/customer-support.html', 0.5], ['/shipping-policy.html', 0.4], ['/policies.html', 0.3]];
const CAT_PAGE = { men: ["Men's Perfumes", '/men.html'], women: ["Women's Perfumes", '/women.html'], unisex: ['Unisex Fragrances', '/shop.html?f=unisex'] };
const he = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ld = o => JSON.stringify(o).replace(/</g, '\\u003c');
const money = n => (Number.isInteger(Number(n)) ? String(Number(n)) : Number(n).toFixed(2));
const slugify = v => String(v || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'perfume';   // same rule as js/ep-catalog.js
const productPath = p => '/' + slugify(p.name) + '-p' + p.id;
function siteUrl(req) {
  const env = (process.env.SITE_URL || '').trim().replace(/\/+$/, '');
  if (env) return env;
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0];
  return proto + '://' + (req.headers['x-forwarded-host'] || req.headers.host || 'localhost');
}
const absUrl = (site, u) => (/^https?:\/\//i.test(u) ? u : site + (String(u).startsWith('/') ? '' : '/') + u);
const productImages = p => (p.images && p.images.length ? p.images : [p.img]).filter(Boolean);
function cut(text, n) { const t = String(text).replace(/\s+/g, ' ').trim(); if (t.length <= n) return t; const c = t.slice(0, n - 1); return c.slice(0, c.lastIndexOf(' ') > 80 ? c.lastIndexOf(' ') : c.length).replace(/[,;:.\- ]+$/, '') + '…'; }

app.get('/robots.txt', (req, res) => {
  res.type('text/plain').set('Cache-Control', 'public, max-age=0, s-maxage=3600').send(
    ['User-agent: *', 'Allow: /', 'Disallow: /admin', 'Disallow: /api/admin/', 'Disallow: /api/orders', 'Disallow: /api/track',
      'Disallow: /checkout.html', 'Disallow: /track.html', '', 'Sitemap: ' + siteUrl(req) + '/sitemap.xml', ''].join('\n'));
});
app.get('/sitemap.xml', async (req, res) => {
  await loadCatalog();
  const site = siteUrl(req);
  const urls = SEO_PAGES.map(([u, pr]) => `<url><loc>${he(site + u)}</loc><changefreq>weekly</changefreq><priority>${pr}</priority></url>`);
  for (const p of CATALOG.products.filter(x => x.active !== false)) {
    const imgs = productImages(p).map(i => `<image:image><image:loc>${he(absUrl(site, i))}</image:loc><image:title>${he(p.name)}</image:title></image:image>`).join('');
    urls.push(`<url><loc>${he(site + productPath(p))}</loc><changefreq>weekly</changefreq><priority>0.7</priority>${imgs}</url>`);
  }
  res.type('application/xml').set('Cache-Control', 'public, max-age=0, s-maxage=900').send(
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n' + urls.join('\n') + '\n</urlset>\n');
});

let tplCache = { at: 0, html: '' };
async function productTemplate(req) {
  if (tplCache.html && Date.now() - tplCache.at < 600e3) return tplCache.html;
  let html = null;
  try { html = fs.readFileSync(path.join(__dirname, 'public', 'product.html'), 'utf8'); } catch { /* not bundled: fetch it below */ }
  if (!html) {
    const host = req.headers['x-forwarded-host'] || req.headers.host, proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0];
    const r = await fetch(proto + '://' + host + '/product.html');
    if (!r.ok) throw new Error('Product template not found');
    html = await r.text();
  }
  tplCache = { at: Date.now(), html }; return html;
}
function productSeo(req, p) {
  const site = siteUrl(req), url = site + productPath(p), brand = p.brand || 'English Perfume';
  const imgs = productImages(p).map(i => absUrl(site, i));
  const about = (p.description || p.label || '').replace(/\s+/g, ' ').trim();
  const title = cut(p.name + ' | English Perfume Malaysia', 62);
  const aboutText = about && about.toLowerCase().startsWith(String(p.name).toLowerCase()) ? about.slice(String(p.name).length).replace(/^[\s:,.\-–]+/, '') : about;
  const desc = cut(`Buy ${p.name} online in Malaysia for RM ${money(p.price)}${p.was > p.price ? ' (was RM ' + money(p.was) + ')' : ''}. Cash on delivery.${aboutText ? ' ' + aboutText : ''}`, 158);
  const inStock = !(p.stock !== undefined && p.stock !== null && Number(p.stock) <= 0 && p.stock !== '');
  const cat = CAT_PAGE[p.cat] || CAT_PAGE.unisex;
  const product = {
    '@context': 'https://schema.org', '@type': 'Product', '@id': url + '#product', name: p.name, image: imgs, description: desc,
    sku: p.sku || 'EP-' + p.id, brand: { '@type': 'Brand', name: brand }, category: cat[0],
    offers: {
      '@type': 'Offer', url, priceCurrency: 'MYR', price: Number(p.price).toFixed(2),
      priceValidUntil: new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10),
      availability: 'https://schema.org/' + (inStock ? 'InStock' : 'OutOfStock'), itemCondition: 'https://schema.org/NewCondition',
      seller: { '@type': 'Organization', name: 'English Perfume' },
      shippingDetails: {
        '@type': 'OfferShippingDetails',
        shippingRate: { '@type': 'MonetaryAmount', value: Number(p.price) >= freeShippingOver ? 0 : deliveryFee, currency: 'MYR' },
        shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'MY' },
        deliveryTime: { '@type': 'ShippingDeliveryTime', transitTime: { '@type': 'QuantitativeValue', minValue: 2, maxValue: 5, unitCode: 'DAY' } }
      }
    }
  };
  const crumbs = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Home', item: site + '/' },
    { '@type': 'ListItem', position: 2, name: cat[0], item: site + cat[1] },
    { '@type': 'ListItem', position: 3, name: p.name, item: url }] };
  return `<!--SEO-START-->
<title>${he(title)}</title>
<meta name="description" content="${he(desc)}">
<meta name="robots" content="index,follow,max-image-preview:large">
<link rel="canonical" href="${he(url)}">
<meta property="og:type" content="product">
<meta property="og:site_name" content="English Perfume">
<meta property="og:locale" content="en_MY">
<meta property="og:title" content="${he(title)}">
<meta property="og:description" content="${he(desc)}">
<meta property="og:url" content="${he(url)}">
${imgs[0] ? `<meta property="og:image" content="${he(imgs[0])}">\n<meta property="og:image:alt" content="${he(p.name)}">` : ''}
<meta property="product:price:amount" content="${Number(p.price).toFixed(2)}">
<meta property="product:price:currency" content="MYR">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${he(title)}">
<meta name="twitter:description" content="${he(desc)}">
${imgs[0] ? `<link rel="preload" as="image" href="${he(imgs[0])}" fetchpriority="high">` : ''}
<script type="application/ld+json">${ld(product)}</script>
<script type="application/ld+json">${ld(crumbs)}</script>
<!--SEO-END-->`;
}
const notFoundPage = () => '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Page not found | English Perfume</title></head><body style="font-family:Georgia,serif;text-align:center;padding:12vh 20px;color:#2b2220;background:#faf8f5"><h1 style="font-weight:400">This page could not be found</h1><p><a href="/" style="color:#5b2c3f">Go to the English Perfume home page</a> or <a href="/shop.html" style="color:#5b2c3f">browse all perfumes</a>.</p></body></html>';

// Clean product address, e.g. /dior-sauvage-edp-for-men-100ml-p11 (any old or wrong slug is redirected to the right one)
app.get(/^\/([a-z0-9-]+)-p(\d+)$/, async (req, res) => {
  await loadCatalog();
  const p = PRODUCTS.get(Number(req.params[1]));
  if (!p || p.active === false) return res.status(404).set('X-Robots-Tag', 'noindex').type('html').send(notFoundPage());
  if (req.path !== productPath(p)) return res.redirect(301, productPath(p));
  let html = await productTemplate(req);
  html = html.replace(/<!--SEO-START-->[\s\S]*?<!--SEO-END-->/g, '').replace(/<title>[\s\S]*?<\/title>/i, '')
    .replace(/<meta name="description"[^>]*>/i, '').replace(/<meta name="robots"[^>]*>/i, '')
    .replace('</head>', () => productSeo(req, p) + '\n</head>');   // function form: a "$&" or "$'" inside a product name can never garble the page
  res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=0, s-maxage=300, stale-while-revalidate=600' }).send(html);
});

// product photos uploaded from the admin panel are kept in the store (the others are plain files in /images/products)
app.get('/images/products/:name', async (req, res, next) => {
  if (!/^[a-z0-9_-]+\.(jpg|png|webp)$/i.test(req.params.name)) return next();
  const im = await store.get('img:' + req.params.name);
  if (!im || !im.d) {
    // photo was moved to Vercel Blob (migrate-images-to-blob.js): old addresses, e.g. inside past orders, still show the picture
    const base = (process.env.BLOB_PUBLIC_BASE || '').trim().replace(/\/+$/, '');
    if (base && !fs.existsSync(path.join(__dirname, 'public', 'images', 'products', req.params.name))) return res.redirect(302, base + '/products/' + req.params.name);
    return next();
  }
  res.set({ 'Content-Type': im.t, 'Cache-Control': 'public, max-age=31536000, immutable' });
  res.send(Buffer.from(im.d, 'base64'));
});
// Open /api/health to see what is wrong (shows only yes/no, never any secret)
app.get('/api/health', async (req, res) => {
  const has = n => !!process.env[n];
  const out = {
    store: store.mode,
    variables: {
      KV_or_UPSTASH_url: has('KV_REST_API_URL') || has('UPSTASH_REDIS_REST_URL'),
      KV_or_UPSTASH_token: has('KV_REST_API_TOKEN') || has('UPSTASH_REDIS_REST_TOKEN'),
      REDIS_URL: has('REDIS_URL'),
      ADMIN_PASSWORD: has('ADMIN_PASSWORD'), ADMIN_USER: has('ADMIN_USER'),
      SESSION_SECRET: has('SESSION_SECRET'), ADMIN_RECOVERY_KEY: has('ADMIN_RECOVERY_KEY'),
      BLOB_READ_WRITE_TOKEN: has('BLOB_READ_WRITE_TOKEN'), BLOB_PUBLIC_BASE: has('BLOB_PUBLIC_BASE')
    }
  };
  try { await store.set('health', { at: new Date().toISOString() }); out.database = 'working'; out.adminAccountCreated = !!(await store.get('admin')); const ol = await store.hall('orders'); out.ordersInDatabase = ol.length; out.lastOrderNo = ol.map(o => o.orderNo).sort().pop() || null; }
  catch (e) { out.database = 'NOT working: ' + store.safeMsg(e); }
  res.set('Cache-Control', 'no-store').json(out);
});
// Vercel Cron calls this once a day so the free database never goes idle
app.get('/api/keepalive', async (req, res) => {
  if (process.env.CRON_SECRET && req.headers.authorization !== 'Bearer ' + process.env.CRON_SECRET) return res.status(401).json({ error: 'Unauthorized' });
  await store.set('keepalive', { at: new Date().toISOString() });
  res.json({ ok: true });
});
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err.type !== 'entity.parse.failed' && err.type !== 'entity.too.large') console.error(err);
  if (err.code === 'NO_DB') return res.status(503).json({ error: err.message });
  if (/^Redis:/.test(err.message || '') || err.cause) return res.status(503).json({ error: 'Database problem: ' + store.safeMsg(err) + '. Check the database variables in Vercel and Redeploy.' });
  res.status(err.status && err.status < 500 ? err.status : 500).json({ error: err.status && err.status < 500 ? 'Invalid request' : 'Server error' });
});

// On your own computer: `npm start`. On Vercel the file is imported by api/index.js and `app` handles each request.
if (require.main === module) {
  (async () => {
    const A = await getAdmin(true);
    app.listen(PORT, () => {
      console.log(`\n  English Perfume is running`);
      console.log(`  Website : http://localhost:${PORT}`);
      console.log(`  Admin   : http://localhost:${PORT}/admin`);
      console.log(`  Login   : username "${A.user}". Forgot the password? Close this window and run reset-admin-password.bat\n`);
    });
  })();
}
module.exports = app;
