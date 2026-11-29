BULK UPLOAD - ek saath 250 products (photos ke saath)
======================================================

Admin panel mein ab left menu mein "Bulk upload" naam ka naya option hai
(Products page par bhi "Bulk upload" button hai).

PEHLE ZAROORI: Vercel Blob connect hona chahiye
  Agar aap ne README-FIX.txt ka STEP 1 (Blob) abhi tak nahi kiya to pehle wo karein.
  Warna 250 photos Redis mein jayengi aur wo dobara full ho jayega.
  Bulk upload page ke upar hara message "Vercel Blob is connected" dikhna chahiye.
  Laal message dikhe to Blob connect karein, phir page reload karein.

FILES (same naam wali file par replace, bulk.js nayi hai)
  server.js          -> server.js
  admin/admin.js     -> admin/admin.js
  admin/index.html   -> admin/index.html
  admin/admin.css    -> admin/admin.css
  admin/bulk.js      -> admin/bulk.js        (NAYI FILE, admin.js ke saath hi rakhein)
  Phir GitHub par push karein, Vercel redeploy ho jayega.
  (Baqi sab files wahi hain jo README-FIX.txt mein thin: public/product.html, public/js/ep-catalog.js,
   migrate-images-to-blob.js. Agar wo pehle copy kar chuke hain to dobara zaroorat nahi.)

ISTEMAAL (2 tareeqe)

  TAREEQA A - sirf photos (sab se tez)
    1. Bulk upload > "Choose photos" ya "Choose a folder" (ya photos drag & drop karein).
       Har photo ek product ban jati hai, naam file ke naam se (dior-sauvage-edp-100ml.jpg -> Dior Sauvage Edp 100ml).
    2. "Same for all products" mein price / old price / stock / category daal kar "Apply to all" dabayein.
    3. Table mein jis product ka naam ya price alag ho wahan seedha likh dein.
    4. "Upload products" dabayein. Progress bar chalta hai. 250 photos mein lagbhag 1-2 minute lagte hain.

  TAREEQA B - list ke saath (har product ki apni price, category, notes, photos)
    1. "Download CSV template" dabayein, Excel mein kholein, har product ki ek row bharein.
       Columns: name, brand, price, was (purani price), category (men/women/unisex), stock, label (chhote notes),
                description, sku, photo, best (yes/no), luxury (yes/no)
       "photo" column mein photo ki file ka naam likhein (extension likhna zaroori nahi).
       Ek product ki kai photos ho to | se alag karein:   bottle-1.jpg|bottle-2.jpg
    2. Excel se rows copy karke "Paste from Excel" mein paste karein, ya file CSV save karke "Upload CSV file" karein.
    3. Photos choose karein (ya pehle photos, phir list - dono tarah chalta hai). Photo ka naam list se match hota hai.
    4. Table check karein (peela "Photo not found" ya "No photo" dikhe to naam theek karein), phir "Upload products".

KAUN SI BAATEIN KHUD HOTI HAIN
  - Photo 1000 px tak chhoti ho jati hai (site tez rahe).
  - Brand khud pehchana jata hai (Dior, YSL, Creed, Tom Ford, MFK... aap ki list ke saare 36 brands). Galat ho to table mein badal dein.
  - Jo product ka naam pehle se site par maujood ho wo "Already exists" ban kar SKIP hota hai (duplicate nahi banta).
    Isliye ghalti se dobara dabane par bhi kuch double nahi hota.
  - Koi photo fail ho (net slow) to 3 baar khud koshish hoti hai. Phir bhi fail ho to wo product table mein laal rehta hai,
    baqi sab add ho jate hain. Fix karke "Retry failed" dabayein. Jo photos ho chuki hain wo dobara upload nahi hoti.
  - "Stop" dabane par ruk jata hai. Dobara "Upload products" dabayein to wahin se agay chalta hai.
  - "After upload, show products on the website" mein "Hidden" chunein to pehle sab check kar sakte hain,
    phir Products page se publish karein.

LIMIT
  Ek baar mein 300 products. Zyada hon to 2 baar karein. Photo JPG, PNG ya WebP honi chahiye (iPhone HEIC nahi chalti).
  Ek product ki zyada se zyada 8 photos.

DHYAN
  Upload ke dauran ye page/tab band na karein (browser warning dega).
