#!/usr/bin/env node
/*
 * English Perfume - move product photos OUT of Redis and INTO Vercel Blob
 * ----------------------------------------------------------------------
 * Why: the photos uploaded from the admin panel were stored inside Redis, which is only 30 MB. They filled it up.
 * Blob is made for photos. Redis then only keeps orders and the product list (tiny).
 *
 *   node migrate-images-to-blob.js            -> only COUNTS things. Changes nothing. Run this first.
 *   node migrate-images-to-blob.js --backup   -> also saves every photo from Redis into the folder  photos-backup/
 *   node migrate-images-to-blob.js --move     -> backup, upload to Blob, switch the products to the new photo addresses,
 *                                                then delete the photos from Redis (this frees the space)
 *
 * Needs two secrets, set as environment variables (copy them from Vercel > Project > Settings > Environment Variables):
 *   REDIS_URL               (your Redis Cloud address)
 *   BLOB_READ_WRITE_TOKEN   (only for --move; appears after you connect a Blob store to the project)
 *
 * One-time install in the project folder:   npm i redis @vercel/blob
 * Your products are never deleted. Only the photo links change. Safe order of work: backup first (photos + the full product list),
 * delete photos from Redis only after EVERY photo has been uploaded successfully.
 */
const fs = require('fs');
const path = require('path');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const mb = n => (n / 1048576).toFixed(1) + ' MB';

async function keysMatching(client, pattern) {
  const out = [];
  for await (const k of client.scanIterator({ MATCH: pattern, COUNT: 200 })) (Array.isArray(k) ? k : [k]).forEach(x => out.push(x));
  return [...new Set(out)];
}
function unwrapCatalog(v) {                       // the product list may sit directly in the value or one level inside it
  if (v && Array.isArray(v.products)) return v;
  if (v && typeof v === 'object') for (const k of Object.keys(v)) if (v[k] && Array.isArray(v[k].products)) return v[k];
  return null;
}

async function run(client, put, opts = {}) {
  const log = opts.log || console.log, dir = opts.dir || path.join(process.cwd(), 'photos-backup');
  const out = { photos: 0, bytes: 0, uploaded: 0, deleted: 0, replaced: 0, base: '', problems: [] };

  /* 1. find the photos stored in Redis */
  const photos = [];
  for (const key of await keysMatching(client, '*img:*')) {
    if ((await client.type(key)) !== 'string') { out.problems.push('skipped (not a text value): ' + key); continue; }
    let v; try { v = JSON.parse(await client.get(key)); } catch { out.problems.push('skipped (unreadable): ' + key); continue; }
    if (!v || typeof v.d !== 'string' || !v.d) continue;                       // already moved / empty
    const buf = Buffer.from(v.d, 'base64');
    photos.push({ key, name: key.slice(key.lastIndexOf('img:') + 4), type: v.t || 'image/jpeg', buf });
    out.bytes += buf.length;
  }
  out.photos = photos.length;

  /* 2. find the product list */
  let catKey = null, catRaw = null, catObj = null, catalog = null;
  for (const key of await keysMatching(client, '*catalog')) {
    if ((await client.type(key)) !== 'string') continue;
    try { const raw = await client.get(key), obj = JSON.parse(raw), c = unwrapCatalog(obj); if (c) { catKey = key; catRaw = raw; catObj = obj; catalog = c; break; } } catch { /* not it */ }
  }
  const refs = catalog ? catalog.products.reduce((n, p) => n + [p.img, ...(p.images || [])].filter(u => /\/images\/products\//.test(u || '') && photos.some(f => String(u).endsWith('/' + f.name))).length, 0) : 0;
  log(`Photos stored in Redis : ${photos.length}  (${mb(out.bytes)})`);
  log(`Products in catalogue  : ${catalog ? catalog.products.length : 'NOT FOUND'}  (${refs} photo links point at photos in Redis)`);
  if (out.problems.length) log('Notes: ' + out.problems.join('; '));
  if (!opts.backup && !opts.move) { log('\nNothing was changed. Run again with --move to move the photos.'); return out; }

  /* 3. backup to disk */
  fs.mkdirSync(dir, { recursive: true });
  for (const f of photos) fs.writeFileSync(path.join(dir, f.name), f.buf);
  if (catRaw) fs.writeFileSync(path.join(dir, 'catalog-backup.json'), catRaw);     // your whole product list, exactly as it is now
  log(`Backup saved in ${dir}: ${photos.length} photos${catRaw ? ' + catalog-backup.json (all your products)' : ''}`);
  if (!opts.move) return out;

  /* 4. upload to Blob (nothing is deleted unless ALL uploads work) */
  const map = {};
  for (const f of photos) {
    let ok = false, lastErr;
    for (let t = 1; t <= 3 && !ok; t++) {
      try { const b = await put('products/' + f.name, f.buf, { access: 'public', contentType: f.type, addRandomSuffix: false, allowOverwrite: true }); map[f.name] = b.url; ok = true; }
      catch (e) { lastErr = e; await sleep(600 * t); }
    }
    if (!ok) { out.problems.push('UPLOAD FAILED for ' + f.name + ': ' + (lastErr && lastErr.message)); break; }
    out.uploaded++; if (out.uploaded % 10 === 0) log(`  uploaded ${out.uploaded}/${photos.length}`);
    await sleep(opts.pause == null ? 90 : opts.pause);                         // stay under Blob's rate limit
  }
  if (out.uploaded !== photos.length) { log('\nSTOPPED: not every photo could be uploaded. Redis was NOT touched. Run again.'); return out; }
  const first = photos[0]; if (first) out.base = map[first.name].slice(0, map[first.name].length - ('/products/' + first.name).length);
  fs.writeFileSync(path.join(dir, 'url-map.json'), JSON.stringify(map, null, 2));
  log(`Uploaded all ${out.uploaded} photos to Blob.`);

  /* 5. free the space first (DEL is always allowed, even when Redis is full) */
  for (let i = 0; i < photos.length; i += 100) out.deleted += await client.del(photos.slice(i, i + 100).map(f => f.key));
  log(`Deleted ${out.deleted} photos from Redis.`);

  /* 6. point the products at the new photo addresses */
  if (catalog) {
    const swap = u => { const f = photos.find(x => String(u || '').endsWith('/images/products/' + x.name)); return f ? map[f.name] : u; };
    for (const p of catalog.products) {
      const before = JSON.stringify([p.img, p.images]);
      if (p.img) p.img = swap(p.img);
      if (Array.isArray(p.images)) p.images = p.images.map(swap);
      if (before !== JSON.stringify([p.img, p.images])) out.replaced++;
    }
    await client.set(catKey, JSON.stringify(catObj));
    log(`Updated ${out.replaced} products to use the new photo addresses.`);
  } else out.problems.push('Catalogue not found, so the products were not updated (see photos-backup/url-map.json).');
  log('\nDONE. Last step: in Vercel add this variable and Redeploy:\n   BLOB_PUBLIC_BASE = ' + out.base);
  return out;
}

module.exports = { run };

if (require.main === module) {
  (async () => {
    const a = process.argv.slice(2), move = a.includes('--move'), backup = a.includes('--backup');
    if (!process.env.REDIS_URL) { console.error('REDIS_URL is not set.'); process.exit(1); }
    if (move && !process.env.BLOB_READ_WRITE_TOKEN) { console.error('BLOB_READ_WRITE_TOKEN is not set (needed for --move).'); process.exit(1); }
    const { createClient } = require('redis');
    const client = createClient({ url: process.env.REDIS_URL });
    client.on('error', e => console.error('Redis:', e.message));
    await client.connect();
    const put = move ? require('@vercel/blob').put : null;
    try { await run(client, put, { move, backup }); } finally { await client.quit().catch(() => {}); }
  })().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
}
