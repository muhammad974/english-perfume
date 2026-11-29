REDIS 30 MB FULL - FIX (photos ab Redis mein nahi, Vercel Blob mein jayengi)
==========================================================================

PROBLEM
  Admin se upload hui har photo Redis ke andar save ho rahi thi (text ban kar). 60 products ki photos se 30 MB bhar gaye.
  Redis full hone par naye order aur product changes bhi save nahi hote, isliye ye jaldi theek karein.

FIX
  Photos Vercel Blob mein jayengi (free, photos ke liye bana hai). Redis mein sirf orders aur product list rahegi (bahut chhoti).

STEP 1  Blob banayein (2 minute)
  Vercel > apna project > Storage > Create > Blob > access: PUBLIC > project se Connect.
  Isse BLOB_READ_WRITE_TOKEN variable apne aap ban jata hai.

STEP 2  Files copy karein (same naam wali file par replace) aur ek package jodein
  server.js                 -> server.js
  admin/admin.js            -> admin/admin.js
  admin/index.html          -> admin/index.html
  admin/admin.css           -> admin/admin.css
  public/product.html       -> public/product.html
  public/js/ep-catalog.js   -> public/js/ep-catalog.js
  migrate-images-to-blob.js -> project ke main folder mein (server.js ke saath)
  Terminal mein:   npm i @vercel/blob     phir GitHub par push (Vercel redeploy ho jayega).
  Check: https://aapka-domain/api/health  mein  BLOB_READ_WRITE_TOKEN: true aana chahiye.
  (catalog.json, store.js, whatsapp-notify.js aur baaki pages ko mat chhuyein.)

STEP 3  Purani photos Redis se Blob mein le jayein (apne computer par, project folder ke terminal mein)
  Pehle:   npm i redis @vercel/blob
  Vercel > Settings > Environment Variables se 2 value copy karein: REDIS_URL aur BLOB_READ_WRITE_TOKEN (Show dabayein).
  PowerShell (Windows):
     $env:REDIS_URL="yahan REDIS_URL"
     $env:BLOB_READ_WRITE_TOKEN="yahan token"
     node migrate-images-to-blob.js            (sirf ginti batata hai, kuch badalta nahi)
     node migrate-images-to-blob.js --move     (asli kaam)
  Aapke products DELETE NAHI hote. Sirf photo ki jagah badalti hai (Redis se Blob) aur product mein photo ka link badal jata hai.
  --move ye karta hai: (1) sab photos + products ki poori list (catalog-backup.json) ka backup  photos-backup/  folder mein  (2) Blob par upload
  (3) sirf tab jab SAB upload ho jayein: Redis se photos delete  (4) products ko nayi photo address de deta hai.
  Koi upload fail ho to Redis ko haath nahi lagata. Phir se chala sakte hain.
  Ye value (token, REDIS_URL) secret hain: kisi ko mat bhejein.

STEP 4  Aakhri variable
  --move ke aakhir mein script ek line print karega:   BLOB_PUBLIC_BASE = https://....public.blob.vercel-storage.com
  Ye Vercel > Environment Variables mein add karein aur Redeploy karein.
  (Isse purane orders mein jo purani photo address hain wo bhi chalte rahenge.)

STEP 5  Check
  - Redis Cloud dashboard: memory ab bahut kam honi chahiye.
  - Website par products ki photos dikh rahi hain.
  - Admin > Products > Add product: nayi photo upload karke dekhein. Ab bacha hua 190 products upload kar sakte hain.

NAYI PHOTOS: admin ab photo chhoti banata hai (1000 px, lagbhag 80-150 KB), taake site tez rahe.
Is package mein pichla "Update Order Details" merge bhi shamil hai (order details, SEO, best seller/luxury sab).
