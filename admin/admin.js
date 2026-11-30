const API='/api/admin';let formImages=[],products=[],orders=[],page='overview',filter='all',editId=null;
const $=s=>document.querySelector(s),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>'RM '+Number(n||0).toLocaleString('en-MY');const statusMap={new:'New',confirmed:'Confirmed',packed:'Packed',shipped:'Shipped',delivered:'Delivered',cancelled:'Cancelled'};
async function api(path,opt={}){const headers={...(opt.headers||{})};if(opt.body)headers['Content-Type']='application/json';if(opt.method&&opt.method!=='GET')headers['X-Requested-With']='ep-admin';const r=await fetch(API+path,{credentials:'same-origin',...opt,headers});let j={};try{j=await r.json()}catch{}if(!r.ok)throw Error(j.error||'Request failed');return j}
function toast(s){const t=$('#toast');t.textContent=s;t.classList.add('show');setTimeout(()=>t.classList.remove('show'),6000)}
function showLogin(){ $('#loginScreen').classList.remove('hidden');$('#app').classList.add('hidden') }function showApp(){ $('#loginScreen').classList.add('hidden');$('#app').classList.remove('hidden');refresh(); }
async function refresh(){try{const [o,p]=await Promise.all([api('/orders'),api('/products')]);orders=o.orders||[];products=p.products||[];render()}catch(e){toast(e.message);if(e.message.toLowerCase().includes('sign'))showLogin()}}
function nav(){document.querySelectorAll('[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===page));$('#pageTitle').textContent=page==='bulk'?'Bulk upload':page[0].toUpperCase()+page.slice(1)}
function render(){nav();if(page==='overview')overview();else if(page==='orders')orderPage();else if(page==='reviews')reviewsPage();else if(page==='bulk')bulkPage();else productsPage()}
function overview(){let today=new Date().toDateString(),todayOrders=orders.filter(o=>new Date(o.createdAt).toDateString()===today),sales=orders.filter(o=>o.status==='delivered').reduce((a,o)=>a+o.totals.total,0),waiting=orders.filter(o=>['new','confirmed'].includes(o.status)).length,open=orders.filter(o=>!['delivered','cancelled'].includes(o.status)).length;$('#content').innerHTML=`<section class="welcome"><div><h2>Welcome back</h2><p>Manage orders and products from one place. No demo records are shown.</p></div><button class="btn primary" onclick="page='products';render();openProduct()">＋ Add product</button></section><div class="cards"><div class="card"><div class="stat-label">Orders today</div><div class="stat">${todayOrders.length}</div><div class="stat-sub">Real customer orders</div></div><div class="card"><div class="stat-label">Today's order value</div><div class="stat">${money(todayOrders.reduce((a,o)=>a+o.totals.total,0))}</div><div class="stat-sub">Including current statuses</div></div><div class="card"><div class="stat-label">Pending action</div><div class="stat">${waiting}</div><div class="stat-sub">New or awaiting confirmation</div></div><div class="card"><div class="stat-label">Delivered sales</div><div class="stat">${money(sales)}</div><div class="stat-sub">Delivered orders total</div></div></div><div class="panel"><div class="panel-head"><h3>Recent orders</h3><button class="btn small" onclick="page='orders';render()">View all</button></div>${orderTable(orders.slice(0,6))}</div>`}
function orderTable(list){if(!list.length)return'<div class="empty">No orders yet.</div>';return`<div class="table-wrap"><table class="orders"><thead><tr><th>Order</th><th>Customer</th><th>Delivery address</th><th>Items</th><th>Total</th><th>Status</th><th>Placed</th><th>Actions</th></tr></thead><tbody>${list.map(o=>{const s=o.shipping||{};return`<tr><td><b>${esc(o.orderNo)}</b></td><td><b>${esc(o.customer.name)}</b><br><small>${esc(o.customer.phone)}</small><br><small>${esc(o.customer.email)}</small></td><td class="addr">${esc(s.address)}<br><small>${esc(s.city)}, ${esc(s.state)}</small>${o.notes?'<br><small class="note-flag">Customer left a note</small>':''}</td><td>${o.items.map(i=>esc(i.name)+' × '+i.qty).join('<br>')}</td><td>${money(o.totals.total)}</td><td><span class="status ${o.status}">${statusMap[o.status]||o.status}</span></td><td>${new Date(o.createdAt).toLocaleString()}</td><td><div class="order-actions"><button class="btn small" data-view-order="${esc(o.id)}">View details</button><select data-order-status="${esc(o.id)}">${Object.entries(statusMap).map(([k,v])=>`<option value="${k}" ${k===o.status?'selected':''}>${v}</option>`).join('')}</select><button class="btn small" data-save-status="${esc(o.id)}">Save</button></div></td></tr>`}).join('')}</tbody></table></div>`}
function orderPage(){let list=orders.filter(o=>filter==='all'||o.status===filter);$('#content').innerHTML=`<div class="panel"><div class="panel-head"><h3>Order management</h3><input class="search" id="orderSearch" placeholder="Search order, name, phone or address"></div><div class="filters">${[['all','All'],...Object.entries(statusMap)].map(([k,v])=>`<button class="${filter===k?'selected':''}" data-filter="${k}">${v}</button>`).join('')}</div><div id="orderList">${orderTable(list)}</div></div>`;$('#orderSearch').oninput=e=>{const q=e.target.value.toLowerCase();$('#orderList').innerHTML=orderTable(orders.filter(o=>(filter==='all'||o.status===filter)&&(`${o.orderNo} ${o.customer.name} ${o.customer.phone} ${o.customer.email} ${(o.shipping||{}).address} ${(o.shipping||{}).city} ${(o.shipping||{}).state}`).toLowerCase().includes(q)))} }
function productsPage(){const list=products;$('#content').innerHTML=`<div class="panel"><div class="panel-head"><div><h3>Products</h3><small>${list.length} products in your catalogue</small></div><div style="display:flex;gap:9px;flex-wrap:wrap"><button class="btn" data-export-csv>Export products as CSV</button><button class="btn" data-export-imgs>Export product images</button><button class="btn" onclick="page='bulk';render()">⇪ Bulk upload</button><button class="btn primary" onclick="openProduct()">＋ Add product</button></div></div><div class="product-grid">${list.map(p=>`<article class="card product"><div class="product-img">${p.img?`<img src="${esc(p.img)}" alt="${esc(p.name)}">`:'<span>Product photo</span>'}</div><div class="product-body"><h4>${esc(p.name)}</h4>${p.best||p.luxury?`<div style="margin:2px 0 6px;font-size:12px;font-weight:600;color:#744c63">${p.best?'🔥 Best seller':''}${p.best&&p.luxury?' · ':''}${p.luxury?'👑 Luxury':''}</div>`:''}<div class="product-meta"><b>${money(p.price)}</b><span>Stock: ${p.stock??'—'}</span></div><div class="product-meta" style="margin-top:7px"><span>${esc(p.cat||'unisex')} · ${p.active===false?'Hidden':'Published'}</span><span>${esc(p.sku||'')}</span></div><div class="product-actions"><button class="btn small" data-edit="${p.id}">Edit</button><button class="btn small" data-best="${p.id}">${p.best?'★ Unbest':'☆ Best'}</button><button class="btn small" data-toggle="${p.id}">${p.active===false?'Publish':'Hide'}</button><button class="btn small danger" data-delete="${p.id}">Delete</button></div></div></article>`).join('')}</div></div>`}
function openProduct(id){editId=id??null;const f=$('#productForm');f.reset();const p=products.find(x=>Number(x.id)===Number(id));$('#modalTitle').textContent=p?'Edit product':'Add product';if(p){f.elements.namedItem('name').value=p.name||'';f.elements.namedItem('brand').value=p.brand||'';f.elements.namedItem('description').value=(p.description&&p.description!==p.label)?p.description:'';f.elements.namedItem('price').value=p.price??'';f.elements.namedItem('was').value=p.was??0;f.elements.namedItem('stock').value=p.stock??0;f.elements.namedItem('cat').value=p.cat||'unisex';f.elements.namedItem('sku').value=p.sku||'';f.elements.namedItem('label').value=p.label||'';f.elements.namedItem('active').value=p.active===false?'false':'true';f.elements.namedItem('best').checked=!!p.best;f.elements.namedItem('luxury').checked=!!p.luxury;formImages=(Array.isArray(p.images)&&p.images.length?p.images:(p.img?[p.img]:[])).slice();}else formImages=[];drawImgs();$('#modalBack').classList.add('show')}
function drawImgs(){const L=$('#imgList');if(!L)return;L.innerHTML=formImages.map((u,i)=>`<div class="img-item ${i?'':'main'}"><img src="${esc(u)}" alt="">${i?'':'<span class="tag">Main</span>'}<button type="button" class="rm" data-imgrm="${i}" aria-label="Remove">✕</button><div class="mv"><button type="button" data-imgmv="${i}:-1" ${i?'':'disabled'}>◀</button><button type="button" data-imgmv="${i}:1" ${i<formImages.length-1?'':'disabled'}>▶</button></div></div>`).join('')}
document.addEventListener('click',e=>{const r=e.target.closest('[data-imgrm]');if(r){formImages.splice(+r.dataset.imgrm,1);drawImgs();return}const m=e.target.closest('[data-imgmv]');if(m){const[i,d]=m.dataset.imgmv.split(':').map(Number),j=i+d;if(j>=0&&j<formImages.length){[formImages[i],formImages[j]]=[formImages[j],formImages[i]];drawImgs()}}});
document.addEventListener('change',async e=>{if(!e.target.matches('#productForm input[name=image]'))return;const files=[...e.target.files];e.target.value='';if(!files.length)return;const room=8-formImages.length;if(files.length>room)toast('Maximum 8 photos per product');const h=$('#imageHint'),old=h.textContent;try{for(const [k,f] of files.slice(0,Math.max(0,room)).entries()){h.textContent='Uploading photo '+(k+1)+' of '+Math.min(files.length,room)+'…';formImages.push(await uploadImage(f));drawImgs()}}catch(err){toast(err.message)}h.textContent=old});
function shrinkImage(file){return new Promise((res,rej)=>{const fr=new FileReader();fr.onerror=rej;fr.onload=()=>{const im=new Image();im.onerror=()=>rej(Error('Could not read this image'));im.onload=()=>{const k=Math.min(1,1000/Math.max(im.width,im.height)),c=document.createElement('canvas');c.width=Math.round(im.width*k);c.height=Math.round(im.height*k);const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,c.width,c.height);x.drawImage(im,0,0,c.width,c.height);let q=.86,d=c.toDataURL('image/jpeg',q);while(d.length>900000&&q>.4){q-=.12;d=c.toDataURL('image/jpeg',q)}res(d)};im.src=fr.result};fr.readAsDataURL(file)})}
async function uploadImage(file){if(file.size>15*1024*1024)throw Error('Image must be under 15 MB');const data=await shrinkImage(file);return (await api('/product-image',{method:'POST',body:JSON.stringify({data,filename:file.name})})).url}
$('#productForm').onsubmit=async e=>{e.preventDefault();const f=e.target;try{const img=formImages[0]||'',images=formImages.slice();const body={name:f.elements.namedItem('name').value.trim(),brand:f.elements.namedItem('brand').value.trim(),price:Number(f.elements.namedItem('price').value),was:Number(f.elements.namedItem('was').value||0),stock:Number(f.elements.namedItem('stock').value),cat:f.elements.namedItem('cat').value,sku:f.elements.namedItem('sku').value.trim(),label:f.elements.namedItem('label').value.trim(),description:(f.elements.namedItem('description').value.trim()||f.elements.namedItem('label').value.trim()),active:f.elements.namedItem('active').value==='true',best:f.elements.namedItem('best').checked,luxury:f.elements.namedItem('luxury').checked,img,images};const out=editId?await api('/products/'+editId,{method:'PUT',body:JSON.stringify(body)}):await api('/products',{method:'POST',body:JSON.stringify(body)});$('#modalBack').classList.remove('show');toast(editId?'Product updated':'Product added');await refresh();}catch(err){toast(err.message)}};
$('#cancelProduct').onclick=()=>$('#modalBack').classList.remove('show');$('#modalBack').onclick=e=>{if(e.target.id==='modalBack')e.target.classList.remove('show')};
document.addEventListener('click',async e=>{const n=e.target.closest('[data-page]');if(n){page=n.dataset.page;render();return}const f=e.target.closest('[data-filter]');if(f){filter=f.dataset.filter;orderPage();return}const ed=e.target.closest('[data-edit]');if(ed){openProduct(ed.dataset.edit);return}const bs=e.target.closest('[data-best]');if(bs){const p=products.find(x=>String(x.id)===bs.dataset.best);try{await api('/products/'+p.id,{method:'PUT',body:JSON.stringify({best:!p.best})});await refresh();toast(p.best?'Added to Best sellers':'Removed from Best sellers')}catch(err){toast(err.message)}return}const tog=e.target.closest('[data-toggle]');if(tog){const p=products.find(x=>String(x.id)===tog.dataset.toggle);try{await api('/products/'+p.id+'/active',{method:'PATCH',body:JSON.stringify({active:p.active===false})});await refresh();toast('Visibility updated')}catch(err){toast(err.message)}return}const del=e.target.closest('[data-delete]');if(del){if(!confirm('Delete this product from the catalogue?'))return;try{await api('/products/'+del.dataset.delete,{method:'DELETE'});await refresh();toast('Product deleted')}catch(err){toast(err.message)}return}const sv=e.target.closest('[data-save-status]');if(sv){const id=sv.dataset.saveStatus,s=$(`[data-order-status="${id}"]`).value;try{await api('/orders/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify({status:s})});await refresh();toast('Order status updated')}catch(err){toast(err.message)}}});
$('#exportBtn').onclick=async()=>{try{const r=await fetch(API+'/orders.csv',{credentials:'same-origin'});if(!r.ok)throw Error('Export failed');const blob=await r.blob(),a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='english-perfume-orders.csv';a.click();URL.revokeObjectURL(a.href)}catch(e){toast(e.message)}};
$('#pwBtn').onclick=async()=>{const cur=prompt('Current password'),next=prompt('New password (minimum 8 characters)');if(cur===null||next===null)return;try{await api('/password',{method:'POST',body:JSON.stringify({current:cur,next})});toast('Password changed')}catch(e){toast(e.message)}};
$('#logoutBtn').onclick=async()=>{try{await api('/logout',{method:'POST',body:'{}'})}catch{}showLogin()};$('#loginForm').onsubmit=async e=>{e.preventDefault();try{await fetch('/api/admin/login',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({user:$('#username').value,password:$('#password').value})}).then(async r=>{const j=await r.json();if(!r.ok)throw Error(j.error||'Login failed')});showApp()}catch(err){toast(err.message)}};
(async()=>{try{await api('/me');showApp()}catch{showLogin()}})();

/* show/hide password + forgot password */
document.querySelectorAll('[data-eye]').forEach(b=>b.onclick=()=>{const i=b.parentElement.querySelector('input'),show=i.type==='password';i.type=show?'text':'password';b.classList.toggle('on',show);b.setAttribute('aria-label',show?'Hide password':'Show password');b.title=show?'Hide password':'Show password'});
function loginView(forgot){$('#loginForm').classList.toggle('hidden',forgot);$('#forgotForm').classList.toggle('hidden',!forgot);const m=$('#forgotMsg');if(!forgot||!m.classList.contains('ok')){m.textContent='';m.className='msg'}}
$('#forgotLink').onclick=()=>loginView(true);
$('#backLink').onclick=()=>loginView(false);
$('#forgotForm').onsubmit=async e=>{e.preventDefault();const m=$('#forgotMsg'),btn=e.target.querySelector('button[type=submit]');m.className='msg';m.textContent='';btn.disabled=true;
 try{const r=await fetch('/api/admin/reset',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({key:$('#recKey').value,next:$('#newPw').value})});const j=await r.json().catch(()=>({}));if(!r.ok)throw Error(j.error||'Could not reset the password');
  $('#recKey').value='';$('#newPw').value='';loginView(false);$('#password').value='';if(j.user)$('#username').value=j.user;$('#password').focus();toast('Password changed. Username: '+(j.user||'admin')+'. Now sign in.')}
 catch(err){m.textContent=err.message;m.className='msg err'}finally{btn.disabled=false}};


/* order details window: all customer info, delivery address, items, notes */
const waNum=p=>{let d=String(p||'').replace(/\D/g,'');if(d.startsWith('0'))d='6'+d;return d};
const fullAddr=o=>{const s=o.shipping||{};return [s.address,s.city,s.state,'Malaysia'].filter(Boolean).join(', ')};
function openOrder(id){const o=orders.find(x=>x.id===id);if(!o)return;const s=o.shipping||{},c=o.customer||{},t=o.totals||{},addr=fullAddr(o);
 $('#orderBody').innerHTML=`<div class="od-head"><div><h2>Order ${esc(o.orderNo)}</h2><small>Placed ${esc(new Date(o.createdAt).toLocaleString())}</small></div><span class="status ${o.status}">${statusMap[o.status]||o.status}</span></div>
 <div class="od-grid"><section><h4>Customer</h4><p><b>${esc(c.name)}</b></p><p>Phone: <a href="tel:${esc(c.phone)}">${esc(c.phone)}</a></p><p>Email: <a href="mailto:${esc(c.email)}">${esc(c.email)}</a></p><p class="od-links"><a class="btn small" target="_blank" rel="noopener" href="https://wa.me/${waNum(c.phone)}">WhatsApp customer</a></p></section>
 <section><h4>Delivery address</h4><p id="odAddr">${esc(s.address)}<br>${esc(s.city)}<br>${esc(s.state)}, Malaysia</p><p class="od-links"><button class="btn small" type="button" data-copy-addr="${esc(o.id)}">Copy address</button> <a class="btn small" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addr)}">Open in Maps</a></p></section></div>
 <section><h4>Customer note</h4><p>${o.notes?esc(o.notes):'<span class="muted">No note from the customer.</span>'}</p></section>
 <section><h4>Items</h4><table class="od-items"><thead><tr><th></th><th>Product</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead><tbody>${(o.items||[]).map(i=>`<tr><td>${i.img?`<img src="${esc(i.img)}" alt="">`:''}</td><td>${esc(i.name)}</td><td>${i.qty}</td><td>${money(i.unitPrice)}</td><td>${money(i.lineTotal)}</td></tr>`).join('')}</tbody></table>
 <div class="od-tot"><div><span>Subtotal</span><span>${money(t.subtotal)}</span></div><div><span>Delivery</span><span>${t.shipping?money(t.shipping):'Free'}</span></div><div class="g"><span>Total to collect (cash on delivery)</span><span>${money(t.total)}</span></div></div>
 <p class="muted">Payment: ${esc((o.payment||{}).method||'COD')} · ${(o.payment||{}).status==='paid'?'Paid':'Not paid yet'}</p></section>
 <section><h4>History</h4><ul class="od-hist">${(o.history||[]).map(h=>`<li><b>${esc(statusMap[h.status]||h.status)}</b> <small>${esc(new Date(h.at).toLocaleString())}${h.by?' · '+esc(h.by):''}</small></li>`).join('')}</ul></section>
 <section class="od-private"><h4>Your private note (customers never see this)</h4><textarea id="odNote" rows="2" maxlength="1000">${esc(o.adminNote||'')}</textarea></section>
 <div class="modal-foot od-private"><button class="btn" type="button" data-print-order>Print</button><button class="btn" type="button" data-save-note="${esc(o.id)}">Save note</button><button class="btn primary" type="button" data-close-order>Close</button></div>`;
 $('#orderModal').classList.add('show')}
document.addEventListener('click',async e=>{
 const v=e.target.closest('[data-view-order]');if(v){openOrder(v.dataset.viewOrder);return}
 if(e.target.closest('[data-close-order]')||e.target.id==='orderModal'){$('#orderModal').classList.remove('show');return}
 if(e.target.closest('[data-print-order]')){window.print();return}
 const cp=e.target.closest('[data-copy-addr]');if(cp){const o=orders.find(x=>x.id===cp.dataset.copyAddr),txt=o?`${o.customer.name}\n${o.customer.phone}\n${fullAddr(o)}`:'';try{await navigator.clipboard.writeText(txt);toast('Name, phone and address copied')}catch{toast('Could not copy. Select the text and copy it.')}return}
 const sv=e.target.closest('[data-save-note]');if(sv){try{const r=await api('/orders/'+sv.dataset.saveNote,{method:'PATCH',body:JSON.stringify({adminNote:$('#odNote').value})});const i=orders.findIndex(x=>x.id===sv.dataset.saveNote);if(i>=0&&r.order)orders[i]=r.order;toast('Note saved')}catch(err){toast(err.message)}}});
document.addEventListener('keydown',e=>{if(e.key==='Escape')$('#orderModal').classList.remove('show')});


/* ===== Reviews: customers write them, you approve them ===== */
let reviews=[];
async function reviewsPage(){
  $('#content').innerHTML='<div class="panel"><div class="empty">Loading reviews…</div></div>';
  try{const j=await api('/reviews');reviews=j.reviews||[]}catch(e){toast(e.message);return}
  drawReviews();
}
function drawReviews(){
  const pend=reviews.filter(r=>r.status==='pending').length;
  const stars=n=>'★'.repeat(n)+'☆'.repeat(5-n);
  const label={pending:'Waiting for approval',approved:'Shown on website',hidden:'Hidden'};
  const rows=reviews.map(r=>`<tr>
    <td><b>${esc(r.name)}</b><br><small class="muted">${esc(r.orderNo)} · ${new Date(r.createdAt).toLocaleDateString('en-MY')}</small></td>
    <td>${esc(r.productName)}</td>
    <td style="min-width:280px"><span style="color:#bd9b5b;letter-spacing:2px">${stars(r.rating)}</span>${r.title?'<br><b>'+esc(r.title)+'</b>':''}<br>${esc(r.text)}${r.reply?'<br><small class="muted">Your reply: '+esc(r.reply)+'</small>':''}</td>
    <td>${esc(label[r.status]||r.status)}</td>
    <td style="white-space:nowrap">
      ${r.status!=='approved'?`<button class="btn primary" data-rv-set="approved" data-rv="${esc(r.id)}">Approve</button> `:''}
      ${r.status!=='hidden'?`<button class="btn" data-rv-set="hidden" data-rv="${esc(r.id)}">Hide</button> `:''}
      <button class="btn" data-rv-reply="${esc(r.id)}">Reply</button>
      <button class="btn" data-rv-del="${esc(r.id)}">Delete</button>
    </td></tr>`).join('');
  $('#content').innerHTML=`<div class="panel"><div class="panel-head"><div><h3>Customer reviews</h3><small>${reviews.length} total · ${pend} waiting for approval. Only customers with a shipped or delivered order can submit a review.</small></div></div>
    ${reviews.length?`<div class="table-wrap"><table class="orders"><thead><tr><th>Customer</th><th>Product</th><th>Review</th><th>Status</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div>`:'<div class="empty">No reviews yet. Customers can write one from the product page after their order has shipped.</div>'}</div>`;
}
document.addEventListener('click',async e=>{
  const set=e.target.closest('[data-rv-set]'),rep=e.target.closest('[data-rv-reply]'),del=e.target.closest('[data-rv-del]');
  if(!set&&!rep&&!del)return;
  try{
    if(set){await api('/reviews/'+set.dataset.rv,{method:'PATCH',body:JSON.stringify({status:set.dataset.rvSet})});toast(set.dataset.rvSet==='approved'?'Review is now live on the product page.':'Review hidden.')}
    else if(rep){const r=reviews.find(x=>x.id===rep.dataset.rvReply),t=prompt('Reply shown under this review (leave empty to remove):',r&&r.reply||'');if(t===null)return;await api('/reviews/'+r.id,{method:'PATCH',body:JSON.stringify({reply:t})});toast('Reply saved.')}
    else if(del){if(!confirm('Delete this review permanently?'))return;await api('/reviews/'+del.dataset.rvDel,{method:'DELETE'});toast('Review deleted.')}
    const j=await api('/reviews');reviews=j.reviews||[];drawReviews();
  }catch(err){toast(err.message)}
});

/* ===== Export products as CSV (opens in Excel) + export all product images as one ZIP =====
   Runs entirely in the browser and only READS the catalogue. It never changes or deletes any product data. */
(function(){
 const crcT=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c>>>0}return t})();
 const crc32=u8=>{let c=0xFFFFFFFF;for(let i=0;i<u8.length;i++)c=crcT[(c^u8[i])&255]^(c>>>8);return(c^0xFFFFFFFF)>>>0};
 function makeZip(files){
  const enc=new TextEncoder(),parts=[],central=[];let offset=0;
  const d=new Date(),dosT=(d.getHours()<<11)|(d.getMinutes()<<5)|(d.getSeconds()>>1),dosD=((d.getFullYear()-1980)<<9)|((d.getMonth()+1)<<5)|d.getDate();
  for(const f of files){
   const nm=enc.encode(f.name),crc=crc32(f.data),sz=f.data.length;
   const lh=new DataView(new ArrayBuffer(30));
   lh.setUint32(0,0x04034b50,true);lh.setUint16(4,20,true);lh.setUint16(6,0x0800,true);lh.setUint16(8,0,true);lh.setUint16(10,dosT,true);lh.setUint16(12,dosD,true);lh.setUint32(14,crc,true);lh.setUint32(18,sz,true);lh.setUint32(22,sz,true);lh.setUint16(26,nm.length,true);lh.setUint16(28,0,true);
   parts.push(lh.buffer,nm,f.data);
   const ch=new DataView(new ArrayBuffer(46));
   ch.setUint32(0,0x02014b50,true);ch.setUint16(4,20,true);ch.setUint16(6,20,true);ch.setUint16(8,0x0800,true);ch.setUint16(10,0,true);ch.setUint16(12,dosT,true);ch.setUint16(14,dosD,true);ch.setUint32(16,crc,true);ch.setUint32(20,sz,true);ch.setUint32(24,sz,true);ch.setUint16(28,nm.length,true);ch.setUint32(42,offset,true);
   central.push(ch.buffer,nm);
   offset+=30+nm.length+sz;
  }
  let csize=0;for(const c of central)csize+=c.byteLength;
  const end=new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true);end.setUint16(8,files.length,true);end.setUint16(10,files.length,true);end.setUint32(12,csize,true);end.setUint32(16,offset,true);
  return new Blob([...parts,...central,end.buffer],{type:'application/zip'});
 }
 const save=(blob,name)=>{const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),4000)};
 const abs=u=>{u=String(u||'');if(!u)return'';if(u.startsWith('images/'))u='/'+u;try{return new URL(u,location.origin).href}catch{return u}};
 const imgsOf=p=>{const a=(Array.isArray(p.images)&&p.images.length?p.images:(p.img?[p.img]:[])).filter(Boolean);return [...new Set(a)]};
 const slug=s=>String(s||'').normalize('NFKD').replace(/[^\w\s-]/g,'').trim().replace(/\s+/g,'-').toLowerCase().slice(0,60)||'product';
 const today=()=>new Date().toISOString().slice(0,10);
 async function freshProducts(){try{const r=await api('/products');return r.products||[]}catch{return products||[]}}
 const cell=v=>{v=String(v??'');if(/^[=+\-@\t\r]/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"'};

 async function exportCsv(btn){
  const old=btn.textContent;btn.disabled=true;btn.textContent='Preparing…';
  try{
   const list=await freshProducts();
   if(!list.length){toast('No products to export');return}
   const head=['ID','Name','Brand','SKU','Category','Price (RM)','Compare-at price (RM)','Stock','Short description','About this product','Best seller','Luxury','Status','Main image URL','All image URLs'];
   const rows=list.map(p=>[p.id,p.name,p.brand,p.sku,p.cat,p.price,p.was||0,p.stock??'',p.label,p.description,p.best?'Yes':'No',p.luxury?'Yes':'No',p.active===false?'Hidden':'Published',abs(imgsOf(p)[0]||''),imgsOf(p).map(abs).join(' | ')].map(cell).join(','));
   const csv='\ufeff'+[head.map(cell).join(','),...rows].join('\r\n');
   save(new Blob([csv],{type:'text/csv;charset=utf-8'}),'english-perfume-products-'+today()+'.csv');
   toast(list.length+' products exported. Open the file in Excel.');
  }catch(e){toast(e.message||'Export failed')}
  finally{btn.disabled=false;btn.textContent=old}
 }

 async function exportImages(btn){
  const old=btn.textContent;btn.disabled=true;
  try{
   const list=await freshProducts(),jobs=[];
   for(const p of list)imgsOf(p).forEach((u,i)=>jobs.push({p,u,i}));
   if(!jobs.length){toast('No product images to export');return}
   const files=[],used=new Set(),failed=[];
   for(let k=0;k<jobs.length;k++){
    const {p,u,i}=jobs[k];btn.textContent='Collecting images '+(k+1)+'/'+jobs.length+'…';
    try{
     const r=await fetch(abs(u),{credentials:'same-origin'});if(!r.ok)throw 0;
     const blob=await r.blob(),t=(blob.type||'').toLowerCase();
     const ext=t.includes('png')?'png':t.includes('webp')?'webp':t.includes('gif')?'gif':t.includes('jpeg')||t.includes('jpg')?'jpg':((u.split('?')[0].match(/\.(jpg|jpeg|png|webp|gif)$/i)||[])[1]||'jpg').toLowerCase().replace('jpeg','jpg');
     let name=p.id+'-'+slug(p.name)+'/'+slug(p.sku||p.name)+'-'+(i+1)+'.'+ext,n=2;
     while(used.has(name))name=name.replace(/(\.\w+)$/,'-'+(n++)+'$1');
     used.add(name);files.push({name,data:new Uint8Array(await blob.arrayBuffer())});
    }catch{failed.push(p.name+' (photo '+(i+1)+')')}
   }
   if(!files.length){toast('Could not download any images');return}
   btn.textContent='Creating ZIP…';
   save(makeZip(files),'english-perfume-product-images-'+today()+'.zip');
   toast(files.length+' images saved in one ZIP'+(failed.length?'. Skipped '+failed.length+' that could not be loaded.':'.'));
  }catch(e){toast(e.message||'Export failed')}
  finally{btn.disabled=false;btn.textContent=old}
 }

 document.addEventListener('click',e=>{
  const c=e.target.closest('[data-export-csv]');if(c){exportCsv(c);return}
  const m=e.target.closest('[data-export-imgs]');if(m){exportImages(m)}
 });
})();
