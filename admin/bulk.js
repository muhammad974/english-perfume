/* ===================================================================
   BULK UPLOAD  (admin > Bulk upload)
   Add up to 300 products in one go, with photos.
   1) choose photos (or a whole folder)   2) optional: a CSV / Excel-paste list
   3) check the table, press Upload.  Photos go to the same place as normal
   product photos (Vercel Blob), then products are saved in batches.
   =================================================================== */
(function () {
  'use strict';
  const MAX_ROWS = 300, BATCH = 40, CONC = 4, MAX_PHOTOS = 8;

  /* ---- brands (used to fill the Brand column automatically; you can edit it in the table) ---- */
  const BRANDS = [
    ['Terre d’Hermès', ['terre d hermes', 'terre dhermes']],
    ['Yves Saint Laurent', ['yves saint laurent', 'ysl']], ['Valentino', ['valentino']],
    ['Victoria’s Secret', ['victorias secret', 'victoria secret']], ['Versace', ['versace']], ['Tom Ford', ['tom ford']],
    ['Amouage', ['amouage']], ['Ariana Grande', ['ariana grande']], ['Armaf', ['armaf']], ['Burberry', ['burberry']],
    ['Bvlgari', ['bvlgari', 'bulgari']], ['Calvin Klein', ['calvin klein', 'ck']], ['Carolina Herrera', ['carolina herrera']],
    ['Chanel', ['chanel']], ['Celine', ['celine']], ['Chloé', ['chloe']], ['Coach', ['coach']], ['Creed', ['creed']],
    ['Davidoff', ['davidoff']], ['Dior', ['dior']], ['Dolce & Gabbana', ['dolce gabbana', 'dolce and gabbana']],
    ['Giorgio Armani', ['giorgio armani', 'armani']], ['Gucci', ['gucci']], ['Hermès', ['hermes']], ['Hugo Boss', ['hugo boss']],
    ['Issey Miyake', ['issey miyake']], ['Jo Malone', ['jo malone']], ['Lancôme', ['lancome']],
    ['Maison Francis Kurkdjian', ['maison francis kurkdjian', 'mfk', 'baccarat rouge']], ['Moschino', ['moschino']],
    ['Montblanc', ['montblanc', 'mont blanc']], ['Narciso Rodriguez', ['narciso rodriguez']], ['Paco Rabanne', ['paco rabanne']],
    ['Prada', ['prada']], ['Penhaligon’s', ['penhaligons']], ['Ralph Lauren', ['ralph lauren']]
  ];
  const plain = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  function detectBrand(name) {
    const n = ' ' + plain(name) + ' ';
    for (const [label, aliases] of BRANDS) if (aliases.some(a => n.includes(' ' + a + ' '))) return label;
    return '';
  }

  /* ---- state ---- */
  const B = { rows: [], files: new Map(), csv: false, busy: false, cancel: false, blob: null, uid: 0 };
  const $$ = s => document.querySelector(s);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const num = v => { const n = parseFloat(String(v ?? '').replace(/[^0-9.]/g, '')); return Number.isFinite(n) ? n : 0; };
  const priceOk = v => { const s = String(v ?? '').replace(/[^0-9.]/g, ''); return s !== '' && Number.isFinite(parseFloat(s)); };
  const isImg = f => /^image\/(jpeg|png|webp)$/.test(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name);
  const fkey = f => (f.webkitRelativePath || f.name) + '|' + f.size + '|' + f.lastModified;
  const baseKey = s => String(s || '').toLowerCase().replace(/\.(jpe?g|png|webp)$/i, '').replace(/[^a-z0-9]+/g, '');
  const normCat = v => {
    const s = String(v || '').toLowerCase().trim();
    if (/^(men|man|male|mens|him|for him|gents|boys?)/.test(s)) return 'men';
    if (/^(women|woman|female|womens|her|for her|ladies|lady|girls?)/.test(s)) return 'women';
    return 'unisex';
  };
  const yes = v => /^(1|y|yes|true|x|✓|✔|on)$/i.test(String(v || '').trim());
  const bulkId = () => ++B.uid;

  function niceName(fn) {
    let b = fn.replace(/\.[a-z0-9]+$/i, '').replace(/\s*\(\d+\)$/, '').replace(/[-_+.]+/g, ' ').replace(/\s+/g, ' ').trim();
    return b.split(' ').map(w => {
      if (/^(edp|edt|edc|mfk|ysl|ck|ii|iii|iv)$/i.test(w)) return w.toUpperCase();
      if (/^\d+ml$/i.test(w)) return w.toLowerCase();
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    }).join(' ');
  }
  function newRow(o) {
    return Object.assign({ id: bulkId(), name: '', brand: '', price: '', was: '', cat: 'unisex', stock: '', label: '', description: '', sku: '',
      best: false, luxury: false, active: null, photoNames: [], files: [], missing: [], fromCsv: false, thumb: '', status: 'ready', msg: '', urls: [] }, o || {});
  }
  function rowFromFile(f) {
    const name = niceName(f.name);
    return newRow({ name, brand: detectBrand(name), files: [f] });
  }

  /* ---- reading a CSV / pasted Excel table ---- */
  function parseTable(text) {
    text = String(text || '').replace(/^\uFEFF/, '');
    const first = text.split(/\r?\n/, 1)[0] || '';
    const cnt = ch => first.split(ch).length;
    const d = cnt('\t') > cnt(',') && cnt('\t') >= cnt(';') ? '\t' : (cnt(';') > cnt(',') ? ';' : ',');
    const rows = []; let row = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
      else if (c === '"') q = true;
      else if (c === d) { row.push(cur); cur = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; rows.push(row); row = []; }
      else cur += c;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows.filter(r => r.some(x => String(x).trim() !== ''));
  }
  const HEAD = {
    name: ['name', 'productname', 'product', 'title', 'producttitle'],
    brand: ['brand'],
    price: ['price', 'sellingprice', 'saleprice', 'rm', 'priceRM'.toLowerCase()],
    was: ['was', 'oldprice', 'compareatprice', 'compareprice', 'originalprice', 'mrp', 'regularprice', 'strikeprice'],
    cat: ['category', 'cat', 'gender', 'for', 'type'],
    stock: ['stock', 'quantity', 'qty', 'inventory'],
    sku: ['sku', 'code', 'productcode'],
    label: ['label', 'notes', 'scentnotes', 'shortdescription', 'tagline', 'fragrancenotes'],
    description: ['description', 'about', 'details', 'aboutthisproduct'],
    photo: ['photo', 'photos', 'image', 'images', 'filename', 'file', 'picture', 'pictures', 'imagename'],
    best: ['best', 'bestseller', 'bestsellers'],
    luxury: ['luxury', 'luxurycollection'],
    active: ['active', 'published', 'visible', 'visibility', 'status']
  };
  function importTable(text) {
    const t = parseTable(text);
    if (t.length < 2) { toast('The list is empty. Use the template: first row = column names.'); return; }
    const head = t[0].map(h => String(h).toLowerCase().replace(/[^a-z0-9]/g, ''));
    const col = {}; for (const k in HEAD) { const i = head.findIndex(h => HEAD[k].includes(h)); if (i >= 0) col[k] = i; }
    if (col.name === undefined) { toast('Could not find a "name" column. Download the template to see the columns.'); return; }
    if (col.price === undefined) toast('No "price" column found. You can set one price for all rows below.');
    if (B.rows.some(r => r.status !== 'done') && !confirm('Replace the products currently in the table with this list?')) return;
    const g = (r, k) => col[k] === undefined ? '' : String(r[col[k]] ?? '').trim();
    const out = [];
    for (const r of t.slice(1)) {
      const name = g(r, 'name'); if (!name) continue;
      const act = g(r, 'active');
      out.push(newRow({
        fromCsv: true, name, brand: g(r, 'brand') || detectBrand(name), price: g(r, 'price'), was: g(r, 'was'),
        cat: normCat(g(r, 'cat')), stock: g(r, 'stock'), label: g(r, 'label'), description: g(r, 'description'), sku: g(r, 'sku'),
        photoNames: g(r, 'photo').split(/[|;]/).map(s => s.trim()).filter(Boolean),
        best: yes(g(r, 'best')), luxury: yes(g(r, 'luxury')),
        active: act === '' ? null : !/^(0|n|no|false|hidden|draft|off|inactive)$/i.test(act)
      }));
      if (out.length >= MAX_ROWS) break;
    }
    if (!out.length) { toast('No products found in the list.'); return; }
    B.rows = out; B.csv = true; attach(); renderTable();
    toast(out.length + ' products read from your list' + (B.files.size ? '. Photos matched by file name.' : '. Now choose the photos.'));
  }

  /* ---- matching photos to rows (by file name) ---- */
  function attach() {
    const byName = new Map(), byBase = new Map();
    for (const f of B.files.values()) { const n = f.name.toLowerCase(); if (!byName.has(n)) byName.set(n, f); const k = baseKey(f.name); if (!byBase.has(k)) byBase.set(k, f); }
    for (const r of B.rows) {
      if (!r.fromCsv) continue;
      r.files = []; r.missing = [];
      for (const t of r.photoNames) {
        const f = byName.get(t.toLowerCase()) || byBase.get(baseKey(t));
        if (f) { if (!r.files.includes(f)) r.files.push(f); } else r.missing.push(t);
      }
      if (r.files.length > MAX_PHOTOS) r.files = r.files.slice(0, MAX_PHOTOS);
      r.urls = []; r.thumb = '';
    }
  }
  const leftover = () => { const used = new Set(); B.rows.forEach(r => r.files.forEach(f => used.add(f))); return [...B.files.values()].filter(f => !used.has(f)); };

  function addFiles(list) {
    const imgs = [], bad = [];
    for (const f of list) { if (isImg(f)) imgs.push(f); else if (f.name && !/^\./.test(f.name)) bad.push(f); }
    imgs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    let added = 0, over = 0;
    for (const f of imgs) {
      const k = fkey(f); if (B.files.has(k)) continue;
      if (!B.csv && B.rows.length >= MAX_ROWS) { over++; continue; }
      B.files.set(k, f); added++;
      if (!B.csv) B.rows.push(rowFromFile(f));
    }
    if (B.csv) attach();
    renderTable();
    const parts = [];
    if (added) parts.push(added + ' photo' + (added > 1 ? 's' : '') + ' added');
    if (bad.length) parts.push(bad.length + ' file' + (bad.length > 1 ? 's' : '') + ' skipped (use JPG, PNG or WebP)');
    if (over) parts.push(over + ' not added (limit ' + MAX_ROWS + ' per upload)');
    if (parts.length) toast(parts.join(' · '));
  }
  async function filesFromDrop(dt) {
    const items = [...(dt.items || [])];
    const ents = items.map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    const direct = [...(dt.files || [])];
    if (!ents.length) return direct;
    const out = [];
    const walk = async en => {
      if (en.isFile) out.push(await new Promise((res, rej) => en.file(res, rej)));
      else if (en.isDirectory) {
        const rd = en.createReader(); let batch;
        do { batch = await new Promise((res, rej) => rd.readEntries(res, rej)); for (const c of batch) await walk(c); } while (batch.length);
      }
    };
    for (const e of ents) await walk(e);
    return out;
  }

  /* ---- small thumbnails (so 250 big photos do not freeze the page) ---- */
  let thumbRun = 0;
  async function makeThumb(file) {
    try {
      const bm = await createImageBitmap(file, { resizeWidth: 96, resizeQuality: 'low' });
      const c = document.createElement('canvas'); c.width = bm.width; c.height = bm.height; c.getContext('2d').drawImage(bm, 0, 0);
      if (bm.close) bm.close(); return c.toDataURL('image/jpeg', .6);
    } catch (e) {
      return new Promise(res => {
        const u = URL.createObjectURL(file), im = new Image();
        im.onload = () => { const k = 96 / Math.max(im.width, im.height, 96), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(im.width * k)); c.height = Math.max(1, Math.round(im.height * k)); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(u); res(c.toDataURL('image/jpeg', .6)); };
        im.onerror = () => { URL.revokeObjectURL(u); res(''); }; im.src = u;
      });
    }
  }
  async function runThumbs() {
    const my = ++thumbRun;
    const todo = B.rows.filter(r => !r.thumb && r.files[0]);
    let i = 0;
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (i < todo.length && my === thumbRun) {
        const r = todo[i++]; r.thumb = await makeThumb(r.files[0]) || 'x';
        const im = $$('img[data-th="' + r.id + '"]'); if (im && r.thumb !== 'x') im.src = r.thumb;
      }
    }));
  }

  /* ---- page ---- */
  function bulkPage() {
    $$('#content').innerHTML = `
<div class="panel bk" id="bkWrap">
  <div class="panel-head"><div><h3>Bulk upload</h3><small>Add up to ${MAX_ROWS} products at once, with their photos.</small></div>
    <button class="btn small" id="bkTemplate" type="button">Download CSV template</button></div>
  <div id="bkWarn"></div>
  <div class="bk-steps">
    <div class="bk-step"><span class="bk-n">1</span><div><b>Choose the photos</b><small>JPG, PNG or WebP. Big photos are made smaller automatically.</small>
      <div class="bk-drop" id="bkDrop"><div>Drag &amp; drop photos or a folder here</div>
        <div class="bk-btns"><button class="btn small" type="button" id="bkPick">Choose photos</button><button class="btn small" type="button" id="bkPickDir">Choose a folder</button></div></div>
      <input type="file" id="bkFiles" accept="image/png,image/jpeg,image/webp" multiple hidden><input type="file" id="bkDir" webkitdirectory directory multiple hidden></div></div>
    <div class="bk-step"><span class="bk-n">2</span><div><b>Product list <em>(optional)</em></b><small>Without a list, every photo becomes one product named from its file name. With a list (CSV or pasted from Excel) you can give each product its own price, category, notes and photos.</small>
      <div class="bk-btns"><button class="btn small" type="button" id="bkCsvBtn">Upload CSV file</button><button class="btn small" type="button" id="bkPasteBtn">Paste from Excel</button></div>
      <input type="file" id="bkCsv" accept=".csv,.tsv,.txt,text/csv,text/plain" hidden>
      <div class="bk-paste hidden" id="bkPasteBox"><textarea id="bkPasteTxt" rows="5" placeholder="Copy the rows in Excel (first row = column names) and paste here"></textarea><div><button class="btn small primary" type="button" id="bkPasteGo">Use this list</button></div></div></div></div>
  </div>
  <div class="bk-defaults"><b>Same for all products</b><small>Fill only what you want to set, then press Apply.</small>
    <div class="bk-def-row">
      <label>Price (RM)<input id="dfPrice" type="number" min="0" step="1"></label>
      <label>Old price (RM)<input id="dfWas" type="number" min="0" step="1"></label>
      <label>Stock<input id="dfStock" type="number" min="0" step="1"></label>
      <label>Category<select id="dfCat"><option value="">— keep —</option><option value="men">Men</option><option value="women">Women</option><option value="unisex">Unisex</option></select></label>
      <label class="chk"><input type="checkbox" id="dfBest"> 🔥 Best seller</label>
      <label class="chk"><input type="checkbox" id="dfLux"> 👑 Luxury</label>
      <button class="btn small" type="button" id="dfApply">Apply to all</button>
    </div></div>
  <div id="bkSummary" class="bk-summary"></div>
  <div id="bkLeft"></div>
  <div class="table-wrap bk-table" id="bkTable"></div>
  <div class="bk-foot">
    <label class="bk-pub">After upload, show products on the website: <select id="bkActive"><option value="true">Published</option><option value="false">Hidden (I will publish later)</option></select></label>
    <div class="bk-actions"><button class="btn small danger" type="button" id="bkClear">Clear all</button><button class="btn small" type="button" id="bkRetry">Retry failed</button><button class="btn small" type="button" id="bkStop" disabled>Stop</button><button class="btn primary" type="button" id="bkGo">Upload products</button></div>
  </div>
  <div class="bk-progress hidden" id="bkProg"><div class="bk-bar"><i id="bkBarI"></i></div><div id="bkStat"></div></div>
  <div id="bkResult"></div>
</div>`;
    const wire = (id, ev, fn) => { const el = $$('#' + id); if (el) el['on' + ev] = fn; };
    wire('bkTemplate', 'click', downloadTemplate);
    wire('bkPick', 'click', () => $$('#bkFiles').click());
    wire('bkPickDir', 'click', () => $$('#bkDir').click());
    wire('bkFiles', 'change', e => { const l = [...e.target.files]; e.target.value = ''; addFiles(l); });
    wire('bkDir', 'change', e => { const l = [...e.target.files]; e.target.value = ''; addFiles(l); });
    wire('bkCsvBtn', 'click', () => $$('#bkCsv').click());
    wire('bkCsv', 'change', async e => { const f = e.target.files[0]; e.target.value = ''; if (f) importTable(await f.text()); });
    wire('bkPasteBtn', 'click', () => $$('#bkPasteBox').classList.toggle('hidden'));
    wire('bkPasteGo', 'click', () => { importTable($$('#bkPasteTxt').value); $$('#bkPasteBox').classList.add('hidden'); });
    wire('dfApply', 'click', applyDefaults);
    wire('bkClear', 'click', clearAll);
    wire('bkGo', 'click', () => startUpload());
    wire('bkRetry', 'click', () => startUpload());
    wire('bkStop', 'click', () => { B.cancel = true; $$('#bkStop').disabled = true; });
    const drop = $$('#bkDrop');
    ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', async e => {
      e.preventDefault(); const dt = e.dataTransfer;
      const ents = [...(dt.items || [])].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean), direct = [...(dt.files || [])];
      try { addFiles(ents.length ? await filesFromDrop({ items: ents.map(en => ({ webkitGetAsEntry: () => en })), files: direct }) : direct); } catch (err) { addFiles(direct); }
    });
    const tb = $$('#bkTable');
    tb.addEventListener('input', e => {
      const el = e.target, tr = el.closest('tr[data-r]'); if (!tr || !el.dataset.f) return;
      const r = B.rows.find(x => String(x.id) === tr.dataset.r); if (!r) return;
      r[el.dataset.f] = el.type === 'checkbox' ? el.checked : el.value;
      if (r.status === 'error') { r.status = 'ready'; r.msg = ''; setStatus(r); }
      summary();
    });
    tb.addEventListener('click', e => {
      const b = e.target.closest('[data-rm]'); if (!b || B.busy) return;
      const id = Number(b.dataset.rm), r = B.rows.find(x => x.id === id); B.rows = B.rows.filter(x => x.id !== id);
      if (r && !B.csv) r.files.forEach(f => { for (const [k, v] of B.files) if (v === f) B.files.delete(k); });
      renderTable();
    });
    renderTable(); checkBlob(); lock(B.busy);
  }
  window.bulkPage = bulkPage;

  async function checkBlob() {
    const box = $$('#bkWarn'); if (!box) return;
    try {
      const h = await (await fetch('/api/health', { cache: 'no-store' })).json();
      const ok = h && h.variables && h.variables.BLOB_READ_WRITE_TOKEN;
      B.blob = !!ok;
      const b2 = $$('#bkWarn'); if (!b2) return;
      b2.innerHTML = ok
        ? '<div class="bk-note ok">✓ Photo storage (Vercel Blob) is connected. Photos will not fill your database.</div>'
        : '<div class="bk-note bad"><b>Vercel Blob is not connected yet.</b> Without it, every photo is saved inside Redis and ' + MAX_ROWS + ' photos can fill it completely. Connect Blob first (README-FIX.txt, step 1), then come back.</div>';
    } catch (e) { /* health page not reachable: do not block */ }
  }

  function downloadTemplate() {
    const csv = 'name,brand,price,was,category,stock,label,description,sku,photo,best,luxury\r\n' +
      '"Dior Sauvage EDP For Men 100ml",Dior,115,550,men,20,"Fresh Spicy · Citrus · Amber","A fresh and powerful fragrance for men.",DS100,dior-sauvage.jpg,yes,no\r\n' +
      '"MFK Baccarat Rouge 540 EDP 70ml",Maison Francis Kurkdjian,120,440,unisex,15,"Amber · Floral · Woody",,baccarat-rouge-540.jpg|baccarat-2.jpg,yes,yes\r\n';
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv' }));
    a.download = 'bulk-upload-template.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function applyDefaults() {
    if (!B.rows.length) { toast('Add photos or a list first'); return; }
    const v = id => ($$('#' + id) || {}).value || '';
    const price = v('dfPrice'), was = v('dfWas'), stock = v('dfStock'), cat = v('dfCat'), best = $$('#dfBest').checked, lux = $$('#dfLux').checked;
    if (price === '' && was === '' && stock === '' && !cat && !best && !lux) { toast('Fill at least one box first'); return; }
    for (const r of B.rows) {
      if (r.status === 'done') continue;
      if (price !== '') r.price = price; if (was !== '') r.was = was; if (stock !== '') r.stock = stock; if (cat) r.cat = cat;
      if (best) r.best = true; if (lux) r.luxury = true;
    }
    renderTable(); toast('Applied to all products');
  }
  function clearAll() {
    if (B.busy) return;
    if (B.rows.length && !confirm('Remove everything from this list? (Products already added stay on your website.)')) return;
    B.rows = []; B.files.clear(); B.csv = false; thumbRun++; renderTable(); const r = $$('#bkResult'); if (r) r.innerHTML = '';
  }

  /* ---- table ---- */
  const catOpt = c => ['men', 'women', 'unisex'].map(x => `<option value="${x}"${x === c ? ' selected' : ''}>${x[0].toUpperCase() + x.slice(1)}</option>`).join('');
  function statusHtml(r) {
    if (r.status === 'done') return '<span class="bk-s ok">✓ Added</span>';
    if (r.status === 'skipped') return '<span class="bk-s warn" title="Same name already in your catalogue">Already exists</span>';
    if (r.status === 'error') return '<span class="bk-s bad">' + esc(r.msg || 'Failed') + '</span>';
    if (r.status === 'photo') return '<span class="bk-s">Uploading photo…</span>';
    if (r.status === 'creating') return '<span class="bk-s">Saving…</span>';
    if (r.missing && r.missing.length) return '<span class="bk-s warn" title="' + esc(r.missing.join(', ')) + '">Photo not found: ' + esc(r.missing[0]) + (r.missing.length > 1 ? ' +' + (r.missing.length - 1) : '') + '</span>';
    if (!r.files.length) return '<span class="bk-s warn">No photo</span>';
    return '<span class="bk-s">Ready</span>';
  }
  function setStatus(r) { const td = $$('tr[data-r="' + r.id + '"] .st'); if (td) td.innerHTML = statusHtml(r); }
  function rowHtml(r, i) {
    const dis = r.status === 'done' || r.status === 'skipped' ? ' disabled' : '';
    const th = r.thumb && r.thumb !== 'x' ? `<img data-th="${r.id}" src="${r.thumb}" alt="">` : (r.files[0] ? `<img data-th="${r.id}" alt="">` : '<span class="bk-nophoto">—</span>');
    return `<tr data-r="${r.id}" class="${r.status}"><td class="c">${i + 1}</td><td class="th">${th}${r.files.length > 1 ? `<small>+${r.files.length - 1}</small>` : ''}</td>
<td><input data-f="name" value="${esc(r.name)}" maxlength="120"${dis}></td><td><input data-f="brand" value="${esc(r.brand)}" maxlength="60"${dis}></td>
<td><input data-f="price" type="number" min="0" step="1" value="${esc(r.price)}"${dis}></td><td><input data-f="was" type="number" min="0" step="1" value="${esc(r.was)}"${dis}></td>
<td><select data-f="cat"${dis}>${catOpt(r.cat)}</select></td><td><input data-f="stock" type="number" min="0" step="1" value="${esc(r.stock)}"${dis}></td>
<td><input data-f="label" value="${esc(r.label)}" maxlength="100"${dis}></td>
<td class="c"><input data-f="best" type="checkbox"${r.best ? ' checked' : ''}${dis}></td><td class="c"><input data-f="luxury" type="checkbox"${r.luxury ? ' checked' : ''}${dis}></td>
<td class="st">${statusHtml(r)}</td><td class="c"><button class="bk-x" data-rm="${r.id}" title="Remove" type="button">✕</button></td></tr>`;
  }
  function renderTable() {
    const box = $$('#bkTable'); if (!box) return;
    if (!B.rows.length) {
      box.innerHTML = '<div class="empty">No products yet.<br>Choose photos (step 1) and/or a product list (step 2).</div>';
    } else {
      box.innerHTML = '<table class="bk-grid"><thead><tr><th>#</th><th>Photo</th><th>Name *</th><th>Brand</th><th>Price *</th><th>Old price</th><th>Category</th><th>Stock</th><th>Short notes</th><th title="Best seller">🔥</th><th title="Luxury">👑</th><th>Status</th><th></th></tr></thead><tbody>' + B.rows.map(rowHtml).join('') + '</tbody></table>';
    }
    const left = leftover(), lb = $$('#bkLeft');
    if (lb) lb.innerHTML = B.csv && left.length && B.rows.length < MAX_ROWS
      ? `<div class="bk-note warn">${left.length} photo${left.length > 1 ? 's are' : ' is'} not used by your list. <button class="btn small" type="button" id="bkLeftBtn">Add them as new products</button></div>` : '';
    const lbtn = $$('#bkLeftBtn'); if (lbtn) lbtn.onclick = () => { left.slice(0, MAX_ROWS - B.rows.length).forEach(f => B.rows.push(rowFromFile(f))); renderTable(); };
    summary(); runThumbs();
  }
  function summary() {
    const el = $$('#bkSummary'); if (!el) return;
    const todo = B.rows.filter(r => r.status !== 'done' && r.status !== 'skipped');
    if (!B.rows.length) { el.textContent = ''; return; }
    const noPhoto = todo.filter(r => !r.files.length).length, bad = todo.filter(r => String(r.name).trim().length < 2 || !priceOk(r.price)).length;
    el.innerHTML = `<b>${todo.length}</b> product${todo.length === 1 ? '' : 's'} ready to upload` + (noPhoto ? ` · <span class="warn">${noPhoto} without photo</span>` : '') + (bad ? ` · <span class="bad">${bad} need a name or price</span>` : '');
  }
  function lock(on) {
    const w = $$('#bkWrap'); if (!w) return; w.classList.toggle('busy', on);
    ['bkGo', 'bkRetry', 'bkClear', 'bkPick', 'bkPickDir', 'bkCsvBtn', 'bkPasteBtn', 'dfApply'].forEach(id => { const b = $$('#' + id); if (b) b.disabled = on; });
    const s = $$('#bkStop'); if (s) s.disabled = !on;
    $$('#bkProg') && $$('#bkProg').classList.toggle('hidden', !on && !B.showProg);
  }

  /* ---- upload ---- */
  async function pool(items, n, fn) {
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length && !B.cancel) await fn(items[i++]); }));
  }
  async function uploadWithRetry(file) {
    let err;
    for (let a = 0; a < 3; a++) {
      try { return await uploadImage(file); }
      catch (e) { err = e; if (/under 15 MB|Invalid image|Use PNG|Could not read/i.test(e.message)) break; await sleep(800 * (a + 1)); }
    }
    throw err;
  }
  function prog(txt, pct) {
    B.showProg = true;
    const p = $$('#bkProg'); if (p) p.classList.remove('hidden');
    const i = $$('#bkBarI'); if (i) i.style.width = Math.max(0, Math.min(100, pct)) + '%';
    const s = $$('#bkStat'); if (s) s.textContent = txt;
  }

  async function startUpload() {
    if (B.busy) return;
    const rows = B.rows.filter(r => r.status !== 'done' && r.status !== 'skipped');
    if (!rows.length) { toast('Nothing to upload'); return; }
    const invalid = rows.filter(r => String(r.name).trim().length < 2 || !priceOk(r.price));
    invalid.forEach(r => { r.status = 'error'; r.msg = 'Add a name and a price'; setStatus(r); });
    const good = rows.filter(r => !invalid.includes(r));
    if (!good.length) { toast('Please add a name and price to the products first (or use "Same for all products").'); summary(); return; }
    if (B.blob === false && good.some(r => r.files.length) &&
        !confirm('Vercel Blob is NOT connected.\n\nThe photos would be saved inside Redis and can fill it up (your 30 MB problem).\n\nPress Cancel, connect Blob first (README-FIX.txt, step 1).\nPress OK only if you really want to continue.')) return;
    B.busy = true; B.cancel = false; B.showProg = true; lock(true);
    const resBox = $$('#bkResult'); if (resBox) resBox.innerHTML = '';
    window.onbeforeunload = () => 'Upload in progress';
    const activeDefault = (($$('#bkActive') || {}).value) !== 'false';
    let added = 0, skipped = 0, failed = invalid.length, photoFail = 0;
    try {
      /* 1. photos */
      const tasks = [];
      good.forEach(r => { r.urls = r.urls || []; r.err = ''; r.files.slice(0, MAX_PHOTOS).forEach((f, i) => { if (!r.urls[i]) tasks.push({ r, f, i }); }); });
      let done = 0; const total = tasks.length;
      prog('Photos 0 / ' + total, 0);
      await pool(tasks, CONC, async t => {
        t.r.status = 'photo'; setStatus(t.r);
        try { t.r.urls[t.i] = await uploadWithRetry(t.f); } catch (e) { t.r.err = e.message || 'upload error'; photoFail++; }
        done++; prog('Photos ' + done + ' / ' + total + (photoFail ? ' · ' + photoFail + ' failed' : ''), total ? done / total * 70 : 70);
      });
      if (B.cancel) throw new Error('stopped');
      const photosOk = r => r.files.slice(0, MAX_PHOTOS).every((f, i) => r.urls && r.urls[i]);
      good.forEach(r => { if (!photosOk(r)) { r.status = 'error'; r.msg = 'Photo failed: ' + (r.err || 'upload error'); failed++; setStatus(r); } else { r.status = 'creating'; setStatus(r); } });
      /* 2. products, in batches */
      const ready = good.filter(photosOk), byId = new Map(ready.map(r => [r.id, r]));
      for (let i = 0; i < ready.length && !B.cancel; i += BATCH) {
        const chunk = ready.slice(i, i + BATCH);
        const items = chunk.map(r => ({
          ref: r.id, name: String(r.name).trim(), brand: String(r.brand || '').trim(), price: num(r.price), was: num(r.was), stock: Math.floor(num(r.stock)),
          cat: r.cat, label: String(r.label || '').trim(), description: String(r.description || '').trim(), sku: String(r.sku || '').trim(),
          best: !!r.best, luxury: !!r.luxury, active: r.active === null ? activeDefault : !!r.active, images: (r.urls || []).filter(Boolean)
        }));
        try {
          const out = await api('/products/bulk', { method: 'POST', body: JSON.stringify({ items, skipDuplicates: true }) });
          (out.results || []).forEach(x => {
            const r = byId.get(x.ref); if (!r) return;
            if (x.status === 'added') { r.status = 'done'; added++; } else if (x.status === 'skipped') { r.status = 'skipped'; skipped++; } else { r.status = 'error'; r.msg = x.error || 'Not saved'; failed++; }
            setStatus(r);
          });
        } catch (e) { chunk.forEach(r => { r.status = 'error'; r.msg = e.message || 'Could not save'; failed++; setStatus(r); }); }
        prog('Saving products ' + Math.min(i + BATCH, ready.length) + ' / ' + ready.length, 70 + Math.min(i + BATCH, ready.length) / Math.max(1, ready.length) * 30);
      }
      if (B.cancel) throw new Error('stopped');
      prog('Finished', 100);
    } catch (e) {
      if (e.message !== 'stopped') { toast(e.message); }
      else B.rows.forEach(r => { if (r.status === 'photo' || r.status === 'creating') { r.status = 'ready'; setStatus(r); } });
    } finally {
      const stopped = B.cancel;
      B.busy = false; window.onbeforeunload = null; lock(false); summary();
      try { const p = await api('/products'); products = p.products || products; } catch (e) { /* ignore */ }
      const box = $$('#bkResult');
      if (box) box.innerHTML = `<div class="bk-result"><b>${stopped ? 'Stopped.' : 'Upload finished.'}</b> <span class="ok">✓ ${added} added</span>` + (skipped ? ` · <span class="warn">${skipped} already existed (skipped)</span>` : '') +
        (failed ? ` · <span class="bad">${failed} failed (still in the table: fix them and press "Retry failed")</span>` : '') +
        (stopped ? '<br><small>Photos that were already uploaded will not be uploaded again.</small>' : '') + `<br><button class="btn small" type="button" id="bkSeeProducts">See products</button></div>`;
      const sp = $$('#bkSeeProducts'); if (sp) sp.onclick = () => { page = 'products'; render(); };
      toast(stopped ? 'Stopped' : added + ' products added' + (failed ? ', ' + failed + ' need attention' : ''));
    }
  }
})();
