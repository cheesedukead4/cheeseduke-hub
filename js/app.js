/*
 * 倉儲 IT 整合中心｜全部畫面
 * ---------------------------------------------------------------
 * 頁面：入口（首頁）、總覽、行事曆（像 Google 日曆：日／週／月檢視、拖曳改時間）、專案、進度看板、工程師討論（有委外專案才顯示）、操作指南、管理（人員與權限、備份，只有管理員）。
 *       網址 #portal #overview #calendar #projects #board #vendor #guide #users。
 * 資料（WIStore，見 cloud-store.js），每一筆都有 id：
 *   projects  { id, code, name, category: wh|it|gn, status: plan|active|hold|done, priority: high|mid|low,
 *               start, end (YYYY-MM-DD), owner, folder, url (系統網址，入口頁用), desc, progress (0-100，沒有任務時才用), createdAt, updatedAt, updatedBy }
 *             沒填 url 時，用說明裡的「App：網址」或「入口網址：網址」。
 *             vendor＝委外工程師負責：留言由 Claude 整理成給工程師的討論重點（brief），不直接修改；有「工程師討論清單」可列印／複製。
 *             委外事項的狀態：open 待整理 → review 已整理，待你確認 → approved 待跟工程師討論 → dev 工程師處理中 → accept 待驗收 → done 已驗收結案。
 *             驗收清單＝討論重點裡「【驗收標準】」的每一條（沒有的話用「【希望的結果】」）；勾選結果存在 acceptChecks，驗收通過記 acceptedAt／acceptedBy，
 *             驗收不通過要寫原因（存成一則回覆），退回 dev 工程師處理中。
 *   links     入口頁的常用連結（不是專案的系統，例如夥伴交接看板）{ id, title, url, category: wh|it|gn, note }
 *   guides    「操作指南」頁的各系統操作說明書，一章一筆 { id, order, title, md (Markdown), docTitle, importedAt, importedBy }
 *             管理員按「匯入說明書」，選從 Claude 文件匯出的 Markdown（每個「## 標題」是一章），整份取代。存在雲端，登入才看得到。
 *   tasks     { id, title, projectId, status: todo|doing|review|done, priority, due, assignee, note, progress (0-100，任務自己的執行進度), doneAt, ... }
 *   events    { id, title, type: inbound|outbound|inventory|it|meeting|other, date, start, end (HH:MM), projectId, location, note, ... }
 *             從夥伴交接看板自動同步來的（後端 syncHandover，每 15 分鐘）：id = hb-任務編號，src:'handover'，hbSync:true，
 *             title、date、note、hbDone、hbFrom、hbUrl 以看板為準（這裡不能改）；type、start、end、projectId、location、memo（我的備註）是這裡自己的。
 *   requests  給 Claude 的留言 { id, projectId, taskId?, taskTitle?, text, status: open|review|approved|done|closed, replies: [{ id, by, text, at }], createdAt, createdBy }
 *             有 taskId 的是針對某個任務的留言（在任務視窗下方留言），專案詳情也會列出並標「任務：…」。
 *             open 待處理 → Claude 改好、給 demo 後回覆並改成 review 待你確認 → 你按「核准上線」改成 approved → Claude 上線後改成 done。
 *             Claude 端：「倉儲 IT 整合中心」的 Claude 對話每 30 秒檢查一次（開發工具/claude-hub.mjs watch），直接轉給那個專案的 Claude 對話，
 *             用雲端後端的 autoReply 回覆；轉送沒在運作時，打開專案資料夾的 hook 也會讀到留言。
 * 專案的資料夾（folder，或說明裡的「資料夾：路徑」）用來對應 Claude 打開的資料夾。
 * 任務進度＝任務自己的 progress（已完成一律 100%）；專案進度＝所有任務進度的平均；沒有任務時用專案的 progress。
 * 權限：WIAuth.can('edit') 可以新增、修改、刪除；管理員全部都有。這是畫面權限，雲端後端只擋「不在名單的人」。
 */
(function(){
'use strict';

/* ================= constants ================= */
const WD=['日','一','二','三','四','五','六'];
const VIEWS=['portal','overview','calendar','projects','board','vendor','guide','users'];
const COLL={event:'events',task:'tasks',project:'projects',link:'links'};
const CAT={wh:'倉儲',it:'IT',gn:'綜合'};
const PSTATUS={plan:['規劃中',''],active:['進行中','info'],hold:['暫停','warn'],done:['已完成','ok']};
const PORDER={active:0,plan:1,hold:2,done:3};
const TSTATUS=[['todo','待辦'],['doing','進行中'],['review','待驗收'],['done','已完成']];
const TLABEL=Object.fromEntries(TSTATUS);
const PRIO={high:'高',mid:'中',low:'低'};
const PRANK={high:0,mid:1,low:2};
const ETYPE={inbound:['進貨','wh'],outbound:['出貨','wh'],inventory:['盤點','wh'],it:['IT 維運','it'],meeting:['會議','gn'],other:['其他','gn']};
const REQ={open:['待處理','info'],review:['待你確認','warn'],approved:['已核准上線','ok'],done:['已上線','ok'],closed:['已取消','']};
const PERMS=[{id:'edit',label:'新增與修改',desc:'可以新增、修改、刪除專案、任務與行程；沒勾的人只能查看'}];
const PERM_LABEL=Object.fromEntries(PERMS.map(p=>[p.id,p.label]));
const LS_PREF='wi_prefs';
const BACKUP_APP='wi-hub';

/* ================= helpers ================= */
const $=(s,el=document)=>el.querySelector(s);
const E=o=>Object.entries(o||{});
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad=n=>String(n).padStart(2,'0');
const ds=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const pd=s=>{if(!s||typeof s!=='string')return null;const a=s.split('-').map(Number);if(!a[0]||!a[1]||!a[2])return null;return new Date(a[0],a[1]-1,a[2]);};
const TODAY=()=>ds(new Date());
const dayDiff=(a,b)=>Math.round((pd(b)-pd(a))/86400000);
const addDays=(s,n)=>{const d=pd(s);d.setDate(d.getDate()+n);return ds(d);};
const mdw=s=>{const d=pd(s);return d?`${d.getMonth()+1}/${d.getDate()}（${WD[d.getDay()]}）`:'';};
const fmtD=s=>{const d=pd(s);if(!d)return '—';return (d.getFullYear()!==new Date().getFullYear()?d.getFullYear()+'/':'')+(d.getMonth()+1)+'/'+d.getDate();};
const nowHM=()=>{const d=new Date();return pad(d.getHours())+':'+pad(d.getMinutes());};
const uid=p=>p+Date.now().toString(36)+Math.random().toString(36).slice(2,8);
function isoWeek(d){const t=new Date(Date.UTC(d.getFullYear(),d.getMonth(),d.getDate()));const n=t.getUTCDay()||7;t.setUTCDate(t.getUTCDate()+4-n);const y0=new Date(Date.UTC(t.getUTCFullYear(),0,1));return Math.ceil(((t-y0)/86400000+1)/7);}
function rel(s){const n=dayDiff(TODAY(),s);if(n===0)return '今天';if(n===1)return '明天';if(n===-1)return '昨天';return n>0?`${n} 天後`:`${-n} 天前`;}

/* ================= login & store ================= */
const AU=window.WIAuth, ST=window.WIStore;
const isAdmin=()=>!!(AU&&AU.isAdmin());
const canEdit=()=>!!(AU&&AU.can('edit'));
const myName=()=>(AU&&AU.name())||'';

/* ================= state ================= */
const S={
  projects:{},tasks:{},events:{},requests:{},links:{},guides:{},
  guideCh:'',guideQ:'',guideLastQ:'',
  view:'portal',cat:'all',
  calMonth:TODAY().slice(0,7),selDay:TODAY(),
  boardProject:'all',projStatus:'all',showAllDone:false,vlFilter:'open',
  openProject:null,loaded:false
};
Object.defineProperty(S,'canWrite',{get:canEdit});
try{const p=JSON.parse(localStorage.getItem(LS_PREF)||'{}');if(['all','wh','it'].includes(p.cat))S.cat=p.cat;}catch(e){}
const savePref=()=>{try{localStorage.setItem(LS_PREF,JSON.stringify({cat:S.cat}));}catch(e){}};
const LS_GUIDE='wi_guide_ch';   // 操作指南上次看的章（只記在這台裝置）
try{S.guideCh=localStorage.getItem(LS_GUIDE)||'';}catch(e){}

let calDrag=null,calClickBlock=0,ckDown=false;   // 行事曆拖曳中的行程、拖曳後短暫擋掉點擊
const P=id=>id?S.projects[id]:null;
const catP=p=>p&&CAT[p.category]?p.category:'gn';
const catT=t=>{const p=P(t.projectId);return p?catP(p):'gn';};
// 交接看板來的行程；isLinked＝連動中（標題、日期、內容以看板為準）
const isHb=e=>!!e&&e.src==='handover';
const isLinked=e=>isHb(e)&&e.hbSync===true;
const catE=e=>{const p=P(e.projectId);return p?catP(p):(ETYPE[e.type]?ETYPE[e.type][1]:'gn');};
const inCat=c=>S.cat==='all'||S.cat===c;

function pullFromStore(){
  const m=kind=>{const o={};for(const r of ST.list(kind))if(r&&r.id!=null)o[r.id]=r;return o;};
  S.projects=m('projects');S.tasks=m('tasks');S.events=m('events');S.requests=m('requests');S.links=m('links');S.guides=m('guides');
}
async function put(coll,id,data){
  if(!canEdit()){toast('你目前只有檢視權限，無法修改資料');return false;}
  try{
    const rec=Object.assign({},data,{id,updatedBy:myName()});
    if(!rec.createdBy)rec.createdBy=myName();
    ST.save(coll,rec);return true;
  }catch(e){toast('儲存失敗：'+e.message);return false;}
}
async function drop(coll,id){
  if(!canEdit()){toast('你目前只有檢視權限，無法修改資料');return false;}
  try{ST.remove(coll,id);return true;}catch(e){toast('刪除失敗：'+e.message);return false;}
}

/* ================= derived ================= */
// 任務自己的執行進度：已完成一律 100%，其他用任務的 progress
const tpct=t=>t.status==='done'?100:Math.max(0,Math.min(100,Math.round(+t.progress||0)));
function prog(id){
  const p=P(id);const ts=Object.values(S.tasks).filter(t=>t.projectId===id);
  const done=ts.filter(t=>t.status==='done').length;
  const pct=ts.length?Math.round(ts.reduce((s,t)=>s+tpct(t),0)/ts.length):(p.status==='done'?100:Math.max(0,Math.min(100,Math.round(+p.progress||0))));
  let tpos=null;const s=pd(p.start),e=pd(p.end),now=pd(TODAY());
  if(s&&e&&e>s)tpos=Math.max(0,Math.min(100,Math.round((now-s)/(e-s)*100)));
  let health=null;
  if(p.status==='done')health=['ok','已完成'];
  else if(p.status==='hold')health=['warn','暫停中'];
  else if(p.end&&p.end<TODAY())health=['bad','已逾期'];
  else if(p.status==='active'&&tpos!==null&&pct+15<tpos)health=['warn','進度落後'];
  else if(p.status==='active')health=['ok','進度正常'];
  else health=['','尚未開始'];
  return {pct,done,total:ts.length,tpos,health};
}
function endLabel(p){
  if(!p.end)return '未設截止日';
  if(p.status==='done')return fmtD(p.end)+' 截止';
  const n=dayDiff(TODAY(),p.end);
  return n<0?`逾期 ${-n} 天`:n===0?'今天截止':`剩 ${n} 天`;
}
function dueInfo(t){
  if(!t.due)return null;
  if(t.status==='done')return ['',fmtD(t.due)];
  const n=dayDiff(TODAY(),t.due);
  if(n<0)return ['bad',`逾期 ${-n} 天`];
  if(n===0)return ['warn','今天到期'];
  if(n<=2)return ['warn',n===1?'明天到期':`${n} 天後到期`];
  return ['',fmtD(t.due)+' 到期'];
}
function dayIndex(){
  const idx={};const g=k=>idx[k]||(idx[k]={ev:[],ts:[],ps:[]});
  for(const x of E(S.events))if(x[1].date&&inCat(catE(x[1])))g(x[1].date).ev.push(x);
  for(const x of E(S.tasks))if(x[1].due&&inCat(catT(x[1])))g(x[1].due).ts.push(x);
  for(const x of E(S.projects))if(x[1].end&&x[1].status!=='done'&&inCat(catP(x[1])))g(x[1].end).ps.push(x);
  for(const k in idx){
    idx[k].ev.sort((a,b)=>(a[1].start||'').localeCompare(b[1].start||''));
    idx[k].ts.sort((a,b)=>(a[1].status==='done')-(b[1].status==='done'));
  }
  return idx;
}
function nextCode(cat){
  const pre={wh:'WH',it:'IT',gn:'GN'}[cat]||'GN';let max=0;
  for(const p of Object.values(S.projects)){const m=/^([A-Z]+)-(\d+)$/.exec(p.code||'');if(m&&m[1]===pre)max=Math.max(max,+m[2]);}
  return `${pre}-${String(max+1).padStart(3,'0')}`;
}

/* ================= small renderers ================= */
const codeTag=p=>p?`<span class="code c-${catP(p)}">${esc(p.code||'—')}</span>`:'';
const smp=o=>o&&o.sample?'<span class="smp">範例</span>':'';
const barHTML=(cat,pct,tpos)=>`<div class="bar c-${cat}" role="img" aria-label="完成 ${pct}%${tpos!==null?`，時程已過 ${tpos}%`:''}"><i style="width:${pct}%"></i>${tpos!==null?`<b style="left:${tpos}%" title="依時程，今天應該到達的位置"></b>`:''}</div>`;
// 任務的小進度條（可以放在按鈕裡，所以用 span）
const miniBar=(cat,pct)=>`<span class="tbar c-${cat}" role="img" aria-label="執行進度 ${pct}%"><i style="width:${pct}%"></i></span>`;
const statusPill=p=>{const s=PSTATUS[p.status]||PSTATUS.plan;return `<span class="pill ${s[1]}">${s[0]}</span>`;};
const ckBtn=(id,t)=>`<button type="button" class="ck w-only" data-act="toggle" data-id="${esc(id)}" aria-pressed="${t.status==='done'}" aria-label="${t.status==='done'?'標記為未完成':'標記為完成'}：${esc(t.title)}"></button>`;
// 交接任務的狀態：[樣式, 文字]
function hbState(e){
  if(!isLinked(e))return null;
  if(e.hbDone)return ['ok','已完成'];
  const n=dayDiff(TODAY(),e.date);
  return n<0?['bad',`逾期 ${-n} 天`]:n===0?['warn','今天到期']:n<=3?['warn',`${n} 天後到期`]:['info','進行中'];
}
// 行程有沒有完成：連動中的交接任務看看板（hbDone），其他行程看自己的 done
const evDone=e=>isLinked(e)?!!e.hbDone:!!(e.done!=null?e.done:e.hbDone);
const evOn=(id,e)=>HB.tick[id]!=null?HB.tick[id]:evDone(e);   // 正在寫回看板的先顯示成要改的樣子
// 行程的打勾框：能修改的人才有；連動中的交接任務只有管理員能勾（會寫回看板）。沒有框的人，完成的顯示 ✓
function evCk(id,e){
  const lk=isLinked(e),on=evOn(id,e);
  if(!S.canWrite||(lk&&!isAdmin()))return '';
  const arm=lk&&HB.arm===id,tip=arm?'再按一次就完成，看板會通知交辦人':on?'改回未完成':lk?'標記完成，會寫回交接看板':'標記完成';
  return `<button type="button" class="ck eck${arm?' arm':''}${HB.tick[id]!=null?' wait':''}" data-act="ev-done" data-id="${esc(id)}" aria-pressed="${on}" aria-label="${tip}：${esc(e.title)}" title="${tip}"></button>`;
}
const hbTag=(e,ck)=>isHb(e)?`<i class="hbt">${!ck&&evDone(e)?'✓':'交'}</i>`:!ck&&evDone(e)?'<i class="hbt">✓</i>':'';
function evMeta(e){
  const p=P(e.projectId);const bits=[ETYPE[e.type]?ETYPE[e.type][0]:'其他'];
  if(p)bits.push(esc(p.code));if(e.location)bits.push(esc(e.location));
  if(isHb(e)){bits.unshift('交接看板');const h=hbState(e);if(h)bits.push(h[1]);}
  if(!isLinked(e)&&evDone(e))bits.push('已完成');
  return bits.join(' · ');
}
function taskMeta(t){
  const p=P(t.projectId);const bits=[];
  if(p)bits.push(esc(p.code)+' '+esc(p.name));
  if(t.assignee)bits.push(esc(t.assignee));
  bits.push(TLABEL[t.status]||'待辦');
  return bits.join(' · ');
}

function projFolder(p){if(!p)return '';if(p.folder)return String(p.folder);const m=/資料夾：([^\n]+)/.exec(p.desc||'');return m?m[1].trim():'';}
// 系統網址：只接受 http(s)，避免 javascript: 之類的連結
const okUrl=u=>/^https?:\/\/[^\s<>"'`]+$/i.test(String(u||'').trim());
function projUrl(p){
  if(!p)return '';
  if(p.url&&okUrl(p.url))return String(p.url).trim();
  const m=/(?:App|入口網址|網址)：\s*(\S+)/.exec(p.desc||'');
  return m&&okUrl(m[1])?m[1]:'';
}
const isSelf=u=>{try{const x=new URL(u,location.href),q=s=>s.replace(/index\.html$/,'');return x.origin===location.origin&&q(x.pathname)===q(location.pathname);}catch(e){return false;}};
const siteOf=u=>{try{const x=new URL(u),path=x.pathname.replace(/\/$/,'');
  if(x.hostname==='script.google.com')return 'Google Apps Script';
  if(/\.github\.io$/.test(x.hostname))return 'GitHub · '+(path.slice(1)||x.hostname);
  return x.hostname+path;}catch(e){return u;}};
// 說明的第一行（跳過「App：」「資料夾：」這類設定行）
const descLine=p=>{for(const l of String(p.desc||'').split('\n')){const t=l.trim();if(t&&!/^(App|資料夾|入口網址|網址)：/.test(t))return t;}return '';};
const whenTxt=iso=>iso?new Date(iso).toLocaleString('zh-TW',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';
// 留言清單只顯示還沒完成的；已完成（已上線／已討論）預設收起來，按「顯示已完成的 N 則留言」才列出；已取消一律不顯示
const byNewest=(a,b)=>(b[1].createdAt||'').localeCompare(a[1].createdAt||'');
const liveReqs=pid=>E(S.requests).filter(x=>x[1].projectId===pid&&x[1].status!=='closed'&&x[1].status!=='done').sort(byNewest);
const doneReqsOfProject=pid=>E(S.requests).filter(x=>x[1].projectId===pid&&x[1].status==='done').sort(byNewest);
const doneReqsOfTask=tid=>E(S.requests).filter(x=>x[1].taskId===tid&&x[1].status==='done').sort(byNewest);
const SHOW_DONE=new Set();   // 這次開著網站時，哪些留言區有打開「已完成」（p:專案 id、t:任務 id）
function doneReqsHTML(key,list,showTask){
  if(!list.length)return '';
  const open=SHOW_DONE.has(key);
  return `<button type="button" class="linkbtn rq-done-toggle" data-act="req-done-toggle" data-key="${esc(key)}" aria-expanded="${open}">${open?'收起已完成的留言':`顯示已完成的 ${list.length} 則留言`}</button>${open?`<div class="rq-done-list">${list.map(x=>reqHTML(x,showTask)).join('')}</div>`:''}`;
}
// 留言回覆的 demo 截圖：登入後向雲端讀（reqImg），讀過的留在記憶體
const IMGS={},imgLoading=new Set();
const imgTag=im=>`<button type="button" class="rq-img" data-act="req-img" data-id="${esc(im.id)}" aria-label="放大截圖 ${esc(im.name||'')}"><img data-img="${esc(im.id)}" alt="${esc(im.name||'demo 截圖')}"${IMGS[im.id]?` src="${IMGS[im.id]}"`:''}></button>`;
function loadImgs(){
  document.querySelectorAll('img[data-img]:not([src])').forEach(el=>{
    const id=el.dataset.img;
    if(IMGS[id]){el.src=IMGS[id];return;}
    if(imgLoading.has(id)||!AU||!AU.user())return;
    imgLoading.add(id);
    AU.api('reqImg',{id}).then(j=>{IMGS[id]='data:'+j.mime+';base64,'+j.data;document.querySelectorAll('img[data-img="'+id+'"]').forEach(x=>{x.src=IMGS[id];});})
      .catch(()=>{document.querySelectorAll('img[data-img="'+id+'"]').forEach(x=>{x.alt='截圖讀取失敗，請按右上角同步後再試';});})
      .finally(()=>imgLoading.delete(id));
  });
}
function openImg(id,title){
  if(!IMGS[id])return;
  title=title||'demo 截圖';
  M={kind:'img',id,opener:document.activeElement};
  $('#sheet').classList.add('wide');
  $('#sheet').innerHTML=`<h2 id="m-title">${esc(title)}</h2><img class="rq-big" src="${IMGS[id]}" alt="${esc(title)}"><div class="m-foot"><span class="sp"></span><button type="button" class="btn" data-act="close-modal">關閉</button></div>`;
  $('#modal').hidden=false;lockScroll();
}
// 留言是針對哪個任務（任務被改名時用目前的名稱）
const reqTask=r=>r.taskId?((S.tasks[r.taskId]||{}).title||r.taskTitle||'（任務已刪除）'):'';
const taskReqs=tid=>E(S.requests).filter(x=>x[1].taskId===tid&&x[1].status!=='closed'&&x[1].status!=='done').sort(byNewest);
// 委外工程師負責的專案（vendor）：留言由 Claude 整理成「給工程師的討論重點」，不直接修改
const VREQ={open:['待整理','info'],review:['已整理，待你確認','warn'],approved:['待跟工程師討論','ok'],dev:['工程師處理中','info'],accept:['待驗收','warn'],done:['已驗收，結案','ok'],closed:['已取消','']};
const isVendorReq=r=>!!(r.vendor||(P(r.projectId)||{}).vendor);
const reqLabel=r=>(isVendorReq(r)?VREQ:REQ)[r.status]||REQ.open;
const imgsHTML=list=>list&&list.length?`<div class="rq-imgs">${list.map(imgTag).join('')}</div>`:'';
// showTask：在專案詳情裡標出「任務：…」；在任務自己的視窗裡不用標
function reqHTML([id,r],showTask){
  const st=reqLabel(r),vend=isVendorReq(r);
  const tk=showTask===true&&r.taskId?`<span class="rq-task">任務：${esc(reqTask(r))}</span>`:'';
  const replies=(r.replies||[]).map(c=>`<div class="rq-reply${c.by==='Claude'?' ai':''}"><div class="rq-who"><b>${esc(c.by||'')}</b> <span class="muted">${whenTxt(c.at)}</span></div>${c.text?`<p>${esc(c.text)}</p>`:''}${imgsHTML(c.images)}</div>`).join('');
  const brief=r.brief?`<div class="rq-brief"><div class="rq-brief-h"><b>給工程師的討論重點</b><span class="muted">Claude 整理 · ${whenTxt(r.briefAt)}</span></div><p>${esc(r.brief)}</p></div>`:'';
  let acts='';
  if(r.status==='review')acts=`<button type="button" class="btn primary" data-act="req-approve" data-id="${esc(id)}">${vend?'確認，列入討論清單':'核准上線'}</button><button type="button" class="btn" data-act="req-revise" data-id="${esc(id)}">還要修改</button>`;
  else if(r.status==='open')acts=`<button type="button" class="btn ghost" data-act="req-cancel" data-id="${esc(id)}">取消留言</button>`;
  else if(vend&&r.status==='approved')acts=`<button type="button" class="btn primary" data-act="req-discussed" data-id="${esc(id)}">已跟工程師討論</button><button type="button" class="btn" data-act="req-revise" data-id="${esc(id)}">還要修改</button>`;
  else if(vend&&(r.status==='dev'||r.status==='accept'))acts=accActs(id,r);
  // 還沒有 Claude 的回覆：顯示等待中（轉送收到後會先回覆「已交給 Claude 的…處理」）
  const rs=r.replies||[],lastBy=rs.length?rs[rs.length-1].by:'';
  let wait='';
  if(r.status==='open'&&lastBy!=='Claude')wait=vend?'等待 Claude 整理成給工程師的討論重點…（通常幾分鐘內）':'等待 Claude 收到…（通常 1 分鐘內會在這裡回覆）';
  else if(r.status==='approved'&&!vend&&lastBy!=='Claude')wait='已核准，等待 Claude 收到後上線…';
  return `<div class="rq"><div class="rq-h"><span class="pill ${st[1]}">${st[0]}</span>${tk}<span class="muted">${esc(r.createdBy||'')} · ${whenTxt(r.createdAt)}</span></div>${r.text?`<p class="rq-t">${esc(r.text)}</p>`:''}${imgsHTML(r.images)}${brief}${vend?acceptHTML(id,r):''}${replies}${wait?`<p class="muted rq-wait">${wait}</p>`:''}${acts?`<div class="rq-a w-only">${acts}</div>`:''}</div>`;
}

/* ---------- Demo 做好、等你確認（留言狀態 review）：進度條亮紅色提醒 ---------- */
const reviewReqs=list=>list.filter(x=>x[1].status==='review');
const reviewOfTask=tid=>reviewReqs(taskReqs(tid));
const reviewOfProject=pid=>reviewReqs(liveReqs(pid));
const reviewLabel=list=>list.length&&list.every(x=>isVendorReq(x[1]))?`${list.length} 則已整理，待你確認`:`${list.length} 個 Demo 待你確認`;
const alertPill=list=>list.length?`<span class="pill bad blink">${reviewLabel(list)}</span>`:'';

/* ---------- 留言的圖片：選檔或貼上截圖 → 縮小 → 上傳（imgUp）→ 送出時寫進留言 ---------- */
const PEND={},UPING={};   // 留言框 key（p:專案 id、t:任務 id、r:留言 id）→ 已上傳、還沒送出的圖片／上傳中張數
const IMG_LIMIT=4;
const pendOf=k=>PEND[k]||(PEND[k]=[]);
function pendHTML(k){
  const l=pendOf(k),n=UPING[k]||0;
  return l.map(im=>`<span class="pend-img"><img src="${IMGS[im.id]||''}" alt="${esc(im.name)}"><button type="button" data-act="img-remove" data-key="${esc(k)}" data-id="${esc(im.id)}" aria-label="移除圖片 ${esc(im.name)}">✕</button></span>`).join('')+(n?`<span class="pend-up">上傳中 ${n} 張…</span>`:'');
}
function refreshPend(k){document.querySelectorAll('.rq-new').forEach(el=>{if(el.dataset.key===k){const p=el.querySelector('.rq-pend');if(p)p.innerHTML=pendHTML(k);}});}
// 留言框（textarea＋圖片＋送出），任務視窗、專案詳情、還要修改共用
function composerHTML(k,taId,placeholder,sendBtn){
  return `<div class="rq-new w-only" data-key="${esc(k)}"><textarea id="${taId}" maxlength="2000" placeholder="${esc(placeholder)}"></textarea>
    <div class="rq-pend">${pendHTML(k)}</div>
    <div class="rq-tools"><button type="button" class="btn" data-act="img-pick" data-key="${esc(k)}">＋ 加入圖片</button><span class="muted">也可以直接在留言框貼上截圖（Ctrl+V），最多 ${IMG_LIMIT} 張</span><span class="sp"></span>${sendBtn||''}</div></div>`;
}
// 縮小成最長邊 1600px 的 JPEG（手機照片、截圖都在 2MB 以內）
function shrinkImage(file){
  return new Promise((resolve,reject)=>{
    const url=URL.createObjectURL(file),img=new Image();
    img.onload=()=>{
      try{
        let max=1600,q=0.85,out='';
        for(let i=0;i<4;i++){
          const s=Math.min(1,max/Math.max(img.naturalWidth,img.naturalHeight));
          const c=document.createElement('canvas');c.width=Math.max(1,Math.round(img.naturalWidth*s));c.height=Math.max(1,Math.round(img.naturalHeight*s));
          const g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);g.drawImage(img,0,0,c.width,c.height);
          out=c.toDataURL('image/jpeg',q);
          if(out.length<2600000)break;
          max=Math.round(max*0.75);q=0.75;
        }
        URL.revokeObjectURL(url);resolve(out);
      }catch(e){URL.revokeObjectURL(url);reject(e);}
    };
    img.onerror=()=>{URL.revokeObjectURL(url);reject(new Error('讀不到這張圖片'));};
    img.src=url;
  });
}
async function addImages(k,files){
  const list=[...(files||[])].filter(f=>f&&/^image\//.test(f.type));
  if(!list.length)return;
  if(!canEdit()){toast('需要「新增與修改」權限才能加入圖片');return;}
  for(const f of list){
    if(pendOf(k).length+(UPING[k]||0)>=IMG_LIMIT){toast(`一則留言最多 ${IMG_LIMIT} 張圖片`);break;}
    UPING[k]=(UPING[k]||0)+1;refreshPend(k);
    try{
      const url=await shrinkImage(f);
      const name=(f.name&&f.name!=='image.png'?f.name.replace(/\.[^.]+$/,''):'截圖-'+nowHM().replace(':',''))+'.jpg';
      const j=await AU.api('imgUp',{image:{mime:'image/jpeg',name,data:url.split(',')[1]}});
      if(!j||!j.ok||!j.image)throw new Error((j&&j.message)||'上傳失敗');
      IMGS[j.image.id]=url;pendOf(k).push({id:j.image.id,name:j.image.name});
    }catch(e){toast('圖片上傳失敗：'+(e.message||e));}
    UPING[k]=Math.max(0,(UPING[k]||0)-1);refreshPend(k);
  }
}
// 送出時取出這個留言框的圖片；還在上傳就先不送
function takePend(k){
  if(UPING[k]){toast('圖片還在上傳，請稍等一下再送出');return null;}
  const l=pendOf(k).map(im=>({id:im.id,name:im.name}));PEND[k]=[];return l;
}

// 任務視窗下方：這個任務給 Claude 的留言
const taskReqList=tid=>{const l=taskReqs(tid),d=doneReqsOfTask(tid);return (l.length?l.map(x=>reqHTML(x,false)).join(''):`<p class="muted" style="font-size:12.5px">${d.length?'這個任務沒有進行中的留言。':'這個任務還沒有留言。'}</p>`)+doneReqsHTML('t:'+tid,d,false);};
const VENDOR_HINT='這個專案是委外工程師負責：Claude 會把留言和圖片整理成「給工程師的討論重點」（不會直接修改系統），你確認後列入「工程師討論清單」，可以列印或複製給工程師。';
function taskReqSection(tid){
  const t=S.tasks[tid]||{},vend=!!(P(t.projectId)||{}).vendor;
  return `<section class="t-rq" aria-label="這個任務的留言">
    <h3>${vend?'跟委外工程師討論的事項（這個任務）':'給 Claude 的留言（這個任務）'}</h3>
    <p class="muted rq-hint">${vend?VENDOR_HINT:'只針對這個任務。送出後會直接交給 Claude 處理，不用打開專案；Claude 收到後會在這裡回覆，改好會先附 demo 截圖，你按「核准上線」才會上線。'}</p>
    <div id="t-rq-list">${taskReqList(tid)}</div>
    ${composerHTML('t:'+tid,'trq-text',vend?'例如：倉管駕駛艙的出貨數和實際不一樣（附截圖）':'例如：這一頁的表格加上日期篩選',`<button type="button" class="btn primary" data-act="req-send-task" data-id="${esc(tid)}">送出留言</button>`)}
  </section>`;
}

/* ================= views ================= */
function loadingHTML(){
  const st=ST.status();
  const msg=(st.state==='offline'||st.state==='error')&&st.detail?st.detail:'正在讀取雲端的專案、任務與行程…';
  return `<div class="loading">${st.state==='error'||st.state==='offline'?'':'<div class="spin" aria-hidden="true"></div>'}<p>${esc(msg)}</p>${st.state==='error'?'<button type="button" class="btn" data-act="sync">重試</button>':''}</div>`;
}
function statusBanner(){
  const st=ST.status(),b=[];
  if(st.state==='error')b.push(`<div class="banner bad"><p>${esc(st.detail||'無法連線到雲端')}</p><button class="btn" type="button" data-act="sync">重試</button></div>`);
  else if(st.state==='offline')b.push(`<div class="banner warn"><p>${esc(st.detail||'目前離線')}。修改會先存在這台裝置，恢復網路後自動上傳。</p></div>`);
  if(AU&&AU.user()&&!canEdit())b.push('<div class="banner"><p>你目前只能查看資料。需要新增或修改專案、任務、行程的話，請找管理員開權限。</p></div>');
  return b.join('');
}
/* ---------- 入口：所有系統的連結（首頁） ---------- */
function vPortal(){
  const ps=E(S.projects).filter(x=>inCat(catP(x[1]))).sort((a,b)=>(a[1].code||'').localeCompare(b[1].code||''));
  const withUrl=ps.filter(x=>projUrl(x[1])&&!isSelf(projUrl(x[1])));
  const noUrl=ps.filter(x=>!projUrl(x[1]));
  const lcat=l=>CAT[l.category]?l.category:'gn';
  const links=E(S.links).filter(x=>okUrl(x[1].url)&&inCat(lcat(x[1]))).sort((a,b)=>(a[1].title||'').localeCompare(b[1].title||'','zh-Hant'));
  const ext=u=>`href="${esc(u)}" target="_blank" rel="noopener"`;
  const gBtn=name=>{const g=guideFor(name);return g?`<button type="button" class="linkbtn" data-act="g-open" data-id="${esc(g.id)}">操作說明</button>`:'';};
  const goLine=u=>`<span class="pt-go"><span class="pt-site">${esc(siteOf(u))}</span><span class="pt-arrow" aria-hidden="true">開啟 ↗</span></span>`;
  const pTiles=withUrl.map(([id,p])=>{
    const c=catP(p),u=projUrl(p),n=reviewOfProject(id).length,dl=descLine(p);
    return `<article class="ptile c-${c}${n?' has-alert':''}">
      <a class="pt-main" ${ext(u)} aria-label="在新分頁開啟 ${esc(p.code||'')} ${esc(p.name)}">
        <span class="pt-top">${codeTag(p)}<span class="tag c-${c}">${CAT[c]}</span>${p.status!=='active'?statusPill(p):''}</span>
        <b class="pt-name">${esc(p.name)}</b>
        ${dl?`<span class="pt-desc">${esc(dl)}</span>`:''}
        ${goLine(u)}
      </a>
      <div class="pt-foot"><button type="button" class="linkbtn" data-act="open-project" data-id="${esc(id)}">專案詳情</button>${gBtn(p.name)}${alertPill(reviewOfProject(id))}</div>
    </article>`;
  }).join('');
  const lTiles=links.map(([id,l])=>{
    const c=lcat(l);
    return `<article class="ptile c-${c}">
      <a class="pt-main" ${ext(l.url)} aria-label="在新分頁開啟 ${esc(l.title)}">
        <span class="pt-top"><span class="tag c-${c}">${CAT[c]}</span><span class="pt-kind">常用連結</span></span>
        <b class="pt-name">${esc(l.title)}</b>
        ${l.note?`<span class="pt-desc">${esc(l.note)}</span>`:''}
        ${goLine(l.url)}
      </a>
      <div class="pt-foot${gBtn(l.title)?'':' w-only'}">${gBtn(l.title)}<button type="button" class="linkbtn w-only" data-act="edit" data-kind="link" data-id="${esc(id)}">編輯連結</button></div>
    </article>`;
  }).join('');
  const sec=(t,sub,body)=>`<section class="psec" aria-label="${t}"><div class="psec-h"><h2>${t}</h2>${sub?`<span class="muted">${sub}</span>`:''}</div>${body}</section>`;
  const head=`<section class="vhead"><div><p class="eyebrow">系統入口</p><h1>所有系統，一鍵進入<small>${withUrl.length+links.length} 個系統</small></h1></div><div class="vtools w-only"><button type="button" class="btn primary" data-act="new" data-kind="link">＋ 新增連結</button></div></section>`;
  let out=head+statusBanner();
  out+=sec('專案系統','在新分頁開啟',withUrl.length?`<div class="ptiles">${pTiles}</div>`:`<div class="panel"><p class="empty">還沒有設定網址的專案。到專案按「編輯專案」填上「系統網址」，就會出現在這裡。</p></div>`);
  out+=sec('常用連結','不是專案、但常用的系統',links.length?`<div class="ptiles">${lTiles}</div>`:`<div class="panel"><p class="empty">還沒有常用連結。${S.canWrite?'按「＋ 新增連結」加入，例如夥伴交接看板、共用試算表。':''}</p></div>`);
  if(noUrl.length)out+=sec('尚未設定網址',`${noUrl.length} 個專案`,`<div class="panel nurl-list">${noUrl.map(([id,p])=>`<div class="nurl"><button type="button" class="amain c-${catP(p)}" data-act="open-project" data-id="${esc(id)}"><b>${esc(p.code||'')} ${esc(p.name)}</b><small>${esc(descLine(p)||'沒有說明')}</small></button><button type="button" class="btn w-only" data-act="edit" data-kind="project" data-id="${esc(id)}">設定網址</button></div>`).join('')}</div>`);
  return out;
}

function vOverview(){
  const t=TODAY(),d=new Date();
  const head=`<section class="vhead"><div><p class="eyebrow">第 ${isoWeek(d)} 週 · ${d.getFullYear()}</p><h1>${d.getMonth()+1}月${d.getDate()}日 星期${WD[d.getDay()]}</h1></div></section>`;
  const total=Object.keys(S.projects).length+Object.keys(S.tasks).length+Object.keys(S.events).length;
  if(!total)return head+statusBanner()+welcomeHTML();
  const projects=E(S.projects).filter(x=>inCat(catP(x[1])));
  const activeP=projects.filter(x=>x[1].status==='active');
  const tasks=E(S.tasks).filter(x=>inCat(catT(x[1])));
  const open=tasks.filter(x=>x[1].status!=='done');
  const overdue=open.filter(x=>x[1].due&&x[1].due<t).sort((a,b)=>a[1].due.localeCompare(b[1].due));
  const wkEnd=addDays(t,6);
  const dueWeek=open.filter(x=>x[1].due&&x[1].due>=t&&x[1].due<=wkEnd);
  const evToday=E(S.events).filter(x=>x[1].date===t&&inCat(catE(x[1]))).sort((a,b)=>(a[1].start||'').localeCompare(b[1].start||''));
  const nowT=nowHM();const nextEv=evToday.find(x=>x[1].start&&x[1].start>=nowT&&!evDone(x[1]));
  const kpis=`<section class="kpis" aria-label="今日摘要">
    <div class="kpi"><span class="kl">進行中專案</span><b class="kn">${activeP.length}</b><span class="ks">共 ${projects.length} 個專案</span></div>
    <div class="kpi"><span class="kl">未完成任務</span><b class="kn">${open.length}</b><span class="ks">7 天內到期 ${dueWeek.length} 筆</span></div>
    <div class="kpi"><span class="kl">今日行程</span><b class="kn">${evToday.length}</b><span class="ks">${nextEv?`下一個 ${esc(nextEv[1].start)} ${esc(nextEv[1].title)}`:(evToday.length?'今天的行程都已開始':'今天沒有排行程')}</span></div>
    <div class="kpi${overdue.length?' alert':''}"><span class="kl">逾期任務</span><b class="kn">${overdue.length}</b><span class="ks">${overdue.length?'需要優先處理':'目前沒有逾期'}</span></div>
  </section>`;
  const idx=dayIndex();let ag='';
  for(let i=0;i<7;i++){
    const k=addDays(t,i);const it=idx[k];if(!it||(!it.ev.length&&!it.ts.length))continue;
    ag+=`<div class="aday"><h4>${mdw(k)} <span class="${i===0?'now':''}">${rel(k)}</span></h4>`+
      it.ev.map(agEv).join('')+it.ts.map(agTk).join('')+
      `</div>`;
  }
  const agenda=`<section class="panel"><div class="ph"><h3>接下來 7 天</h3><button type="button" class="btn ghost" data-act="nav" data-view="calendar">開啟行事曆 →</button></div>${ag||'<p class="empty">未來 7 天沒有行程或到期任務。</p>'}</section>`;
  const review=open.filter(x=>x[1].status==='review');
  const att=[...overdue,...review.filter(x=>!overdue.includes(x))];
  const attention=`<section class="panel"><div class="ph"><h3>需要注意</h3><span class="muted">逾期 ${overdue.length} · 待驗收 ${review.length}</span></div>${att.length?`<div class="aday">`+att.map(([id,x])=>{const di=dueInfo(x);return `<div class="arow"><span class="atime">${ckBtn(id,x)}</span><button type="button" class="amain c-${catT(x)}" data-act="edit" data-kind="task" data-id="${esc(id)}"><b>${esc(x.title)} ${smp(x)}</b><small>${di?`<span class="due ${di[0]}">${di[1]}</span> · `:''}${taskMeta(x)}</small></button></div>`;}).join('')+`</div>`:'<p class="empty">沒有逾期或等待驗收的任務。</p>'}</section>`;
  const plist=projects.filter(x=>x[1].status!=='done').sort(projSort);
  const projPanel=`<section class="panel"><div class="ph"><h3>專案進度</h3><button type="button" class="btn ghost" data-act="nav" data-view="projects">全部專案 →</button></div>
    ${plist.length?`<div class="plist">${plist.map(projRow).join('')}</div><p class="legend-note"><i></i>直線標記：依照起訖日期，今天應該完成到的位置</p>`:'<p class="empty">沒有進行中的專案。</p>'}</section>`;
  const rqs=E(S.requests).filter(x=>['open','review','approved'].includes(x[1].status)&&inCat(catP(P(x[1].projectId)))).sort((a,b)=>(a[1].status==='review'?0:1)-(b[1].status==='review'?0:1)||(b[1].updatedAt||'').localeCompare(a[1].updatedAt||''));
  const reqPanel=rqs.length?`<section class="panel"><div class="ph"><h3>給 Claude 的留言</h3><span class="muted">待你確認 ${rqs.filter(x=>x[1].status==='review').length}</span></div><div class="plist">${rqs.map(([id,r])=>{const p=P(r.projectId),st=reqLabel(r);return `<button type="button" class="prow" data-act="open-project" data-id="${esc(r.projectId)}"><span class="prow-top">${codeTag(p)}<span class="pill ${st[1]}">${st[0]}</span></span><span class="rq-line">${r.taskId?`〔${esc(reqTask(r))}〕`:''}${esc(r.text)}</span></button>`;}).join('')}</div></section>`:'';
  return head+statusBanner()+kpis+`<div class="ov-grid"><div class="ov-col">${agenda}${attention}</div><div class="ov-col">${reqPanel}${projPanel}</div></div>`;
}
function projSort(a,b){
  const s=(PORDER[a[1].status]??9)-(PORDER[b[1].status]??9);if(s)return s;
  return (a[1].end||'9999').localeCompare(b[1].end||'9999');
}
function projRow([id,p]){
  const g=prog(id),c=catP(p),rv=reviewOfProject(id);
  return `<button type="button" class="prow${rv.length?' has-alert':''}" data-act="open-project" data-id="${esc(id)}">
    <span class="prow-top">${codeTag(p)}<span class="prow-name">${esc(p.name)}</span>${smp(p)}${alertPill(rv)}</span>
    ${barHTML(rv.length?'alert':c,g.pct,g.tpos)}
    <span class="prow-meta"><span class="pct">${g.pct}%</span>${g.total?`<span class="muted">${g.done}/${g.total} 任務</span>`:''}<span class="pill ${g.health[0]}">${g.health[1]}</span><span class="end">${endLabel(p)}</span></span>
  </button>`;
}
function welcomeHTML(){
  return `<section class="panel welcome">
    <h2>從第一個專案開始</h2>
    <p>把手上的工作建成專案，例如「年終盤點」或「WMS 條碼導入」，再拆成任務、排進行事曆。任務完成多少，專案進度就會自動更新。${isAdmin()?'已經有舊資料的話，到「管理」頁匯入 JSON 備份。':''}</p>
    <ol class="steps">
      <li><b>STEP 1</b>建立專案，選倉儲或 IT，設定起訖日期</li>
      <li><b>STEP 2</b>把專案拆成任務，指定負責人與到期日</li>
      <li><b>STEP 3</b>把進貨、出貨、盤點、會議排進行事曆</li>
    </ol>
    <div class="actions w-only">
      <button type="button" class="btn primary" data-act="new" data-kind="project">＋ 新增專案</button>
      <button type="button" class="btn" data-act="new" data-kind="task">＋ 新增任務</button>
      <button type="button" class="btn" data-act="new" data-kind="event">＋ 新增行程</button>
    </div>
  </section>`;
}

/* ================= 行事曆（像 Google 日曆：日／週／月、左側迷你月曆與「我的日曆」） ================= */
// 週／日檢視：時間格，點空白處新增（帶入那個時間），拖曳行程改日期或時間、拖下緣改結束時間（滑鼠）。
// 月檢視：點日期數字看那天，點格子空白處新增。檢視和隱藏的日曆只記在這台裝置（wi_cal）。
// 一列一筆的清單（總覽「接下來 7 天」、行事曆右邊「今天／接下來兩週」共用）
const agEv=([id,e])=>`<div class="arow"><span class="atime">${evCk(id,e)}${e.start?esc(e.start):'全天'}</span><button type="button" class="amain c-${catE(e)}" data-act="edit" data-kind="event" data-id="${esc(id)}"><b class="${evOn(id,e)?'done-t':''}">${esc(e.title)} ${smp(e)}</b><small>${evMeta(e)}</small></button></div>`;
const agTk=([id,x])=>`<div class="arow"><span class="atime">${ckBtn(id,x)}截止</span><button type="button" class="amain c-${catT(x)}" data-act="edit" data-kind="task" data-id="${esc(id)}"><b class="${x.status==='done'?'done-t':''}">${esc(x.title)} ${smp(x)}</b><small>${taskMeta(x)}</small></button></div>`;
const agPj=([id,p])=>`<div class="arow"><span class="atime">截止</span><button type="button" class="amain pend" data-act="open-project" data-id="${esc(id)}"><b>▲ ${esc(p.code||'')} ${esc(p.name)}</b><small>專案截止日</small></button></div>`;
const LS_CAL='wi_cal';
const CAL_VIEWS=[['day','日'],['week','週'],['month','月']];
const HOUR_PX=48;
const CAL_KINDS=[['wh','倉儲'],['it','IT'],['gn','綜合'],['task','任務到期'],['proj','專案截止'],['hb','交接看板']];
(()=>{let o={};try{o=JSON.parse(localStorage.getItem(LS_CAL)||'{}');}catch(e){}
  S.calView=['day','week','month'].includes(o.view)?o.view:(window.innerWidth<=760?'day':'week');
  S.calHide=new Set(Array.isArray(o.hide)?o.hide.filter(k=>CAL_KINDS.some(x=>x[0]===k)):[]);
  S.calAg=o.ag!==false;S.agAll=false;   // 右邊清單要不要顯示（記在這台裝置）；兩週清單有沒有展開
  S.miniMonth=S.selDay.slice(0,7);})();
const saveCal=()=>{try{localStorage.setItem(LS_CAL,JSON.stringify({view:S.calView,hide:[...S.calHide],ag:S.calAg}));}catch(e){}};
const toMin=s=>{const m=/^(\d{1,2}):(\d{2})/.exec(s||'');return m?Math.min(1440,(+m[1])*60+(+m[2])):null;};
const fromMin=n=>pad(Math.floor(n/60))+':'+pad(n%60);
const hourLabel=h=>h===0?'':h<12?`上午${h}時`:h===12?'下午12時':`下午${h-12}時`;
function calIdx(){
  const idx=dayIndex(),H=S.calHide;
  for(const k in idx){const it=idx[k];
    it.ev=it.ev.filter(([,e])=>!H.has(isHb(e)?'hb':catE(e)));
    it.ts=H.has('task')?[]:it.ts.filter(([,t])=>!H.has(catT(t)));
    it.ps=H.has('proj')?[]:it.ps.filter(([,p])=>!H.has(catP(p)));
  }
  return idx;
}
function calRange(){
  const k=S.selDay;
  if(S.calView==='day')return [k];
  const s=addDays(k,-pd(k).getDay());return Array.from({length:7},(_,i)=>addDays(s,i));
}
function calTitle(){
  const d=pd(S.selDay),y=d.getFullYear(),m=d.getMonth()+1;
  if(S.calView==='month')return `${y}年${m}月`;
  if(S.calView==='day')return `${y}年${m}月${d.getDate()}日（${WD[d.getDay()]}）`;
  const r=calRange(),a=pd(r[0]),b=pd(r[6]);
  if(a.getFullYear()!==b.getFullYear())return `${a.getFullYear()}年${a.getMonth()+1}月${a.getDate()}日 – ${b.getFullYear()}年${b.getMonth()+1}月${b.getDate()}日`;
  return a.getMonth()===b.getMonth()?`${a.getFullYear()}年${a.getMonth()+1}月${a.getDate()} – ${b.getDate()}日`:`${a.getFullYear()}年${a.getMonth()+1}月${a.getDate()}日 – ${b.getMonth()+1}月${b.getDate()}日`;
}
const projChip=([id,p])=>`<button type="button" class="gchip pend" data-act="open-project" data-id="${esc(id)}" title="${esc(p.code||'')} ${esc(p.name)} 截止">▲ ${esc(p.code||'')} ${esc(p.name)}</button>`;
const taskChip=([id,t])=>`<span class="gchip tk c-${catT(t)}${t.status==='done'?' done':''}">${ckBtn(id,t)}<button type="button" data-act="edit" data-kind="task" data-id="${esc(id)}" title="任務到期：${esc(t.title)}">${esc(t.title)}</button></span>`;
const evChip=([id,e])=>{const ck=evCk(id,e);return `<span class="gchip evc${e.start?' ev-t':''} c-${catE(e)}${evOn(id,e)?' done':''}">${ck}<button type="button" data-act="edit" data-kind="event" data-id="${esc(id)}" title="${isHb(e)?'交接看板：':''}${e.start?esc(e.start)+' ':''}${esc(e.title)}">${e.start?`${ck?'':'<i class="gdot"></i>'}<b>${esc(e.start)}</b>`:''}${hbTag(e,ck)}<span>${esc(e.title)}</span></button></span>`;};
function vMonth(idx){
  const a=pd(S.selDay),y=a.getFullYear(),m=a.getMonth();
  const first=new Date(y,m,1),start=new Date(y,m,1-first.getDay());
  const weeks=Math.ceil((first.getDay()+new Date(y,m+1,0).getDate())/7),t=TODAY();
  let h=`<div class="gm" style="--rows:${weeks}">`+WD.map((w,i)=>`<div class="gm-wd${i%6===0?' we':''}">${w}</div>`).join('');
  for(let i=0;i<weeks*7;i++){
    const d=new Date(start.getFullYear(),start.getMonth(),start.getDate()+i),k=ds(d),it=idx[k]||{ev:[],ts:[],ps:[]};
    const items=[...it.ps.map(projChip),...it.ev.filter(x=>!x[1].start).map(evChip),...it.ts.map(taskChip),...it.ev.filter(x=>x[1].start).map(evChip)];
    const cls=['gm-cell'];if(d.getMonth()!==m)cls.push('out');if(k===t)cls.push('today');if(d.getDay()%6===0)cls.push('we');
    h+=`<div class="${cls.join(' ')}" data-act="cal-cell" data-day="${k}"><button type="button" class="gm-dn" data-act="cal-day" data-day="${k}" aria-label="${d.getMonth()+1}月${d.getDate()}日，${items.length} 個項目，看這一天">${d.getDate()===1?`${d.getMonth()+1}月1日`:d.getDate()}</button><div class="gm-items">${items.slice(0,3).join('')}${items.length>3?`<button type="button" class="gm-more" data-act="cal-day" data-day="${k}">還有 ${items.length-3} 項</button>`:''}</div></div>`;
  }
  return h+'</div>';
}
// 同一天重疊的行程分欄排（像 Google 日曆）
function layoutDay(evs){
  const items=evs.map(([id,e])=>{const s=toMin(e.start);let en=toMin(e.end);if(en==null||en<=s)en=Math.min(1440,s+60);return {id,e,s,en};}).sort((a,b)=>a.s-b.s||b.en-a.en);
  const out=[];let group=[],gEnd=-1;
  const flush=()=>{const cols=[];for(const it of group){let c=cols.findIndex(end=>end<=it.s);if(c<0){c=cols.length;cols.push(0);}cols[c]=it.en;it.col=c;}for(const it of group)it.ncol=cols.length;out.push(...group);group=[];};
  for(const it of items){if(group.length&&it.s>=gEnd){flush();gEnd=-1;}group.push(it);gEnd=Math.max(gEnd,it.en);}
  if(group.length)flush();
  return out;
}
function vTimeGrid(idx,days){
  const t=TODAY(),now=new Date(),nowMin=now.getHours()*60+now.getMinutes();
  const head=days.map(k=>{const d=pd(k);return `<button type="button" class="tg-dh${k===t?' today':''}${d.getDay()%6===0?' we':''}" data-act="cal-day" data-day="${k}" aria-label="${d.getMonth()+1}月${d.getDate()}日（${WD[d.getDay()]}），看這一天"><span class="tg-wd">${WD[d.getDay()]}</span><span class="tg-dn">${d.getDate()}</span></button>`;}).join('');
  const allday=days.map(k=>{const it=idx[k]||{ev:[],ts:[],ps:[]};
    const items=[...it.ps.map(projChip),...it.ev.filter(x=>toMin(x[1].start)==null).map(evChip),...it.ts.map(taskChip)];
    return `<div class="tg-ad" data-act="cal-new" data-day="${k}">${items.join('')}</div>`;}).join('');
  const hours=Array.from({length:24},(_,h)=>`<div class="tg-h"><span>${hourLabel(h)}</span></div>`).join('');
  const cols=days.map(k=>{const it=idx[k]||{ev:[]};
    const blocks=layoutDay(it.ev.filter(x=>toMin(x[1].start)!=null)).map(o=>{
      const top=o.s/60*HOUR_PX,hgt=Math.max(18,(o.en-o.s)/60*HOUR_PX-2);
      const ck=evCk(o.id,o.e);
      return `<div class="tg-ev c-${catE(o.e)}${hgt<38?' short':''}${evOn(o.id,o.e)?' done':''}" data-act="edit" data-kind="event" data-id="${esc(o.id)}" style="top:${top}px;height:${hgt}px;left:calc(${o.col} * 100% / ${o.ncol});width:calc(100% / ${o.ncol} - 3px)" title="${esc(o.e.title)}　${esc(o.e.start)}–${fromMin(o.en)}${o.e.location?'　'+esc(o.e.location):''}">${ck}<b role="button" tabindex="0" data-act="edit" data-kind="event" data-id="${esc(o.id)}">${hbTag(o.e,ck)}${esc(o.e.title)}</b><span class="tg-tm">${esc(o.e.start)}–${fromMin(o.en)}${o.e.location?' · '+esc(o.e.location):''}</span>${S.canWrite?'<i class="tg-rs" aria-hidden="true"></i>':''}</div>`;}).join('');
    return `<div class="tg-col${k===t?' today':''}" data-act="cal-slot" data-day="${k}">${blocks}${k===t?`<div class="tg-now" style="top:${nowMin/60*HOUR_PX}px"></div>`:''}</div>`;}).join('');
  return `<div class="tg" style="--cols:${days.length};--hour:${HOUR_PX}px">
    <div class="tg-head"><div class="tg-gut"></div>${head}</div>
    <div class="tg-allrow"><div class="tg-gut tg-gut-l">全天</div>${allday}</div>
    <div class="tg-scroll"><div class="tg-body" style="height:${24*HOUR_PX}px"><div class="tg-hours">${hours}</div>${cols}</div></div>
  </div>`;
}
function miniMonth(idx){
  const [y,m]=S.miniMonth.split('-').map(Number),first=new Date(y,m-1,1),start=new Date(y,m-1,1-first.getDay()),t=TODAY();
  const sel=S.calView==='month'?[]:calRange();
  let h='';
  for(let i=0;i<42;i++){
    const d=new Date(start.getFullYear(),start.getMonth(),start.getDate()+i),k=ds(d),it=idx[k];
    const cls=['mm-d'];if(d.getMonth()!==m-1)cls.push('out');if(sel.includes(k))cls.push('sel');if(k===t)cls.push('today');if(it&&(it.ev.length+it.ts.length+it.ps.length))cls.push('has');
    h+=`<button type="button" class="${cls.join(' ')}" data-act="cal-pick" data-day="${k}" aria-label="${d.getMonth()+1}月${d.getDate()}日">${d.getDate()}</button>`;
  }
  return `<div class="mm"><div class="mm-h"><b>${y}年${m}月</b><span><button type="button" class="btn icon sm" data-act="mm-nav" data-dir="-1" aria-label="上個月">‹</button><button type="button" class="btn icon sm" data-act="mm-nav" data-dir="1" aria-label="下個月">›</button></span></div><div class="mm-g">${WD.map(w=>`<span>${w}</span>`).join('')}${h}</div></div>`;
}
const calList=()=>`<div class="gcl"><p class="gcl-h">我的日曆</p>${CAL_KINDS.map(([k,l])=>`<label class="gcl-i${k==='task'?' tk':k==='proj'?' pj':k==='hb'?' hb':' c-'+k}"><input type="checkbox" data-act="cal-hide" data-k="${k}"${S.calHide.has(k)?'':' checked'}>${l}${k==='hb'?'<i class="hbt">交</i>':''}</label>`).join('')}${hbSide()}</div>`;
// 右邊的清單（比照採購工作看板）：今天＋接下來兩週；跟著「我的日曆」和分類篩選
const AG_DAYS=14,AG_MAX=12;
function calAgenda(idx){
  const t=TODAY(),none={ev:[],ts:[],ps:[]},size=it=>it.ev.length+it.ts.length+it.ps.length;
  const rows=it=>[...it.ps.map(agPj),...it.ev.map(agEv),...it.ts.map(agTk)];
  const now=idx[t]||none,days=[];let total=0,left=S.agAll?Infinity:AG_MAX;
  for(let i=1;i<=AG_DAYS;i++){
    const k=addDays(t,i),it=idx[k];if(!it||!size(it))continue;
    const all=rows(it),show=all.slice(0,left);total+=all.length;left-=show.length;
    if(show.length)days.push(`<div class="aday"><h4>${mdw(k)} <span>${rel(k)}</span></h4>${show.join('')}</div>`);
  }
  const more=total-AG_MAX;
  return `<aside class="gagd" aria-label="今天和接下來兩週">
    <section class="panel"><div class="ph"><h3>今天 <span class="muted">${mdw(t)}</span></h3><span class="ag-btns">${hbMay()?'<button type="button" class="btn sm" data-act="assign" title="交辦看板工作給其他夥伴" aria-label="交辦看板工作給其他夥伴">＋ 交辦</button>':''}<button type="button" class="btn sm w-only" data-act="new" data-kind="event" data-date="${t}" aria-label="新增今天的行程">＋ 新增</button></span></div>${size(now)?`<div class="aday">${rows(now).join('')}</div>`:'<p class="empty">今天沒有行程或到期任務。</p>'}</section>
    <section class="panel"><div class="ph"><h3>接下來兩週</h3><span class="muted">${total?`${total} 項`:`到 ${mdw(addDays(t,AG_DAYS))}`}</span></div>${days.join('')||'<p class="empty">接下來兩週沒有行程或到期任務。</p>'}${more>0?`<button type="button" class="btn ghost ag-more" data-act="ag-more" aria-expanded="${S.agAll}">${S.agAll?'收起':`再看 ${more} 項`}</button>`:''}</section>
  </aside>`;
}
function vCalendar(){
  const idx=calIdx();
  const seg=`<div class="seg" role="group" aria-label="檢視">${CAL_VIEWS.map(([v,l])=>`<button type="button" data-act="cal-view" data-v="${v}" aria-pressed="${S.calView===v}" title="${l}（快速鍵 ${({day:'D',week:'W',month:'M'})[v]}）">${l}</button>`).join('')}</div>`;
  const bar=`<div class="calbar"><div class="calnav"><button type="button" class="btn" data-act="cal" data-dir="0" title="今天（快速鍵 T）">今天</button><button type="button" class="btn icon" data-act="cal" data-dir="-1" aria-label="往前" title="往前（快速鍵 K）">‹</button><button type="button" class="btn icon" data-act="cal" data-dir="1" aria-label="往後" title="往後（快速鍵 J）">›</button><h2>${calTitle()}</h2></div><div class="calr"><button type="button" class="btn primary gnew-sm w-only" data-act="new" data-kind="event" data-date="${S.selDay}">＋ 建立</button>${seg}<button type="button" class="btn ag-tog" data-act="ag-tog" aria-pressed="${S.calAg}" title="顯示或收起右邊的「今天」和「接下來兩週」">清單</button></div></div>`;
  const main=S.calView==='month'?vMonth(idx):vTimeGrid(idx,calRange());
  return `<section class="vhead"><div><p class="eyebrow">行事曆</p><h1>進出貨・盤點・會議・維運</h1></div></section>
    ${statusBanner()}${hbBanner()}${bar}
    <div class="gcal${S.calAg?' has-ag':''}"><aside class="gside panel" aria-label="日曆">
      <button type="button" class="btn primary gnew w-only" data-act="new" data-kind="event" data-date="${S.selDay}">＋ 建立行程</button>
      ${miniMonth(idx)}${calList()}
      <p class="muted gkeys">快速鍵：D 日、W 週、M 月、T 今天、J／K 往後／往前${S.canWrite?'。週、日檢視可以拖曳行程改時間。':''}</p>
    </aside><div class="panel gmain gv-${S.calView}">${main}</div>${S.calAg?calAgenda(idx):''}</div>`;
}
function calNav(dir){
  if(dir===0)S.selDay=TODAY();
  else if(S.calView==='day')S.selDay=addDays(S.selDay,dir);
  else if(S.calView==='week')S.selDay=addDays(S.selDay,7*dir);
  else{const d=pd(S.selDay);S.selDay=ds(new Date(d.getFullYear(),d.getMonth()+dir,1));}
  S.miniMonth=S.selDay.slice(0,7);render();
}
function calSetView(v){if(!CAL_VIEWS.some(x=>x[0]===v))return;S.calView=v;saveCal();render();}
document.addEventListener('pointerdown',e=>{ckDown=!!(e.target.closest&&e.target.closest('.ck'));},true);
// 拖曳：只限滑鼠（手機點一下打開編輯）；放開時才存
document.addEventListener('pointerdown',e=>{
  if(e.pointerType!=='mouse'||e.button!==0||!S.canWrite||S.view!=='calendar')return;
  const ev=e.target.closest&&e.target.closest('.tg-ev');if(!ev||e.target.closest('.ck'))return;   // 按打勾框不是拖曳
  const rec=S.events[ev.dataset.id];if(!rec)return;
  const col=ev.closest('.tg-col'),cols=[...ev.closest('.tg-body').querySelectorAll('.tg-col')];
  const s0=toMin(rec.start);let e0=toMin(rec.end);if(e0==null||e0<=s0)e0=Math.min(1440,s0+60);
  calDrag={id:ev.dataset.id,rec,ev,col,cols,ci:cols.indexOf(col),mode:e.target.closest('.tg-rs')?'resize':'move',lock:isLinked(rec),x0:e.clientX,y0:e.clientY,s0,e0,s:s0,en:e0,di:0,moved:false};
  e.preventDefault();
});
document.addEventListener('pointermove',e=>{
  const g=calDrag;if(!g)return;
  const dx=e.clientX-g.x0,dy=e.clientY-g.y0;
  if(!g.moved&&Math.hypot(dx,dy)<5)return;
  g.moved=true;g.ev.classList.add('dragging');
  const dm=Math.round(dy/HOUR_PX*4)*15;
  if(g.mode==='resize'){g.en=Math.max(g.s0+15,Math.min(1440,g.e0+dm));g.ev.style.height=Math.max(18,(g.en-g.s0)/60*HOUR_PX-2)+'px';}
  else{const dur=g.e0-g.s0,w=g.col.getBoundingClientRect().width;g.di=g.lock?0:Math.max(-g.ci,Math.min(g.cols.length-1-g.ci,Math.round(dx/w)));g.s=Math.max(0,Math.min(1440-dur,g.s0+dm));g.en=g.s+dur;g.ev.style.top=(g.s/60*HOUR_PX)+'px';g.ev.style.transform=`translateX(${g.di*w}px)`;}
  const tm=g.ev.querySelector('.tg-tm');if(tm)tm.textContent=`${fromMin(g.s)}–${fromMin(g.en)}`;
});
function calDrop(cancel){
  const g=calDrag;if(!g)return;calDrag=null;
  if(!g.moved)return;
  calClickBlock=Date.now()+400;
  const date=g.cols[g.ci+g.di].dataset.day,start=fromMin(g.s),end=fromMin(g.en);
  if(cancel||(date===g.rec.date&&start===g.rec.start&&end===(g.rec.end||''))){render();return;}
  put('events',g.id,Object.assign({},g.rec,{date,start,end})).then(ok=>{if(ok)toast(`已改到 ${mdw(date)} ${start}–${end}`);});
  render();
}
document.addEventListener('pointerup',()=>calDrop(false));
document.addEventListener('pointercancel',()=>calDrop(true));

function vProjects(){
  const st=S.projStatus;
  const all=E(S.projects).filter(x=>inCat(catP(x[1])));
  const list=all.filter(x=>st==='all'||x[1].status===st).sort(projSort);
  const cnt=s=>all.filter(x=>x[1].status===s).length;
  const seg=`<div class="seg" role="group" aria-label="專案狀態">${[['all','全部',all.length],['active','進行中',cnt('active')],['plan','規劃中',cnt('plan')],['hold','暫停',cnt('hold')],['done','已完成',cnt('done')]].map(([k,l,n])=>`<button type="button" data-act="proj-status" data-status="${k}" aria-pressed="${st===k}">${l} ${n}</button>`).join('')}</div>`;
  const cards=list.map(([id,p])=>{
    const g=prog(id),c=catP(p),rv=reviewOfProject(id);
    return `<article class="pcard c-${c}${rv.length?' has-alert':''}" data-act="open-project" data-id="${esc(id)}" role="button" tabindex="0" aria-label="${esc(p.code)} ${esc(p.name)}，完成 ${g.pct}%${rv.length?'，'+reviewLabel(rv):''}">
      <div class="pc-top">${codeTag(p)}<span class="tag c-${c}">${CAT[c]}</span>${smp(p)}${alertPill(rv)}${statusPill(p)}</div>
      <h3>${esc(p.name)}</h3>
      <p class="pc-meta">${p.owner?esc(p.owner)+' · ':''}${fmtD(p.start)} → ${fmtD(p.end)}${p.priority==='high'?' · 高優先':''}</p>
      ${barHTML(rv.length?'alert':c,g.pct,g.tpos)}
      <div class="pc-foot"><span class="pct">${g.pct}%</span><span>${g.total?`${g.done}/${g.total} 任務完成`:'尚無任務'}</span><span class="pill ${g.health[0]}">${g.health[1]}</span><span class="end">${endLabel(p)}</span></div>
    </article>`;
  }).join('');
  return `<section class="vhead"><div><p class="eyebrow">專案</p><h1>專案管理<small>${all.length} 個專案</small></h1></div><div class="vtools">${seg}<button type="button" class="btn primary w-only" data-act="new" data-kind="project">＋ 新增專案</button></div></section>
    ${statusBanner()}${list.length?`<div class="pgrid">${cards}</div>`:`<section class="panel"><p class="empty">${all.length?'這個狀態下沒有專案。':'還沒有專案。按「新增專案」建立第一個，例如「年終盤點」。'}</p></section>`}`;
}

function vBoard(){
  const sel=S.boardProject;
  if(sel!=='all'&&sel!=='none'&&!P(sel))S.boardProject='all';
  const ts=E(S.tasks).filter(([,x])=>inCat(catT(x))&&(S.boardProject==='all'||(S.boardProject==='none'?!P(x.projectId):x.projectId===S.boardProject)));
  const opts=`<option value="all">全部專案</option><option value="none"${S.boardProject==='none'?' selected':''}>未指定專案</option>`+
    E(S.projects).filter(x=>inCat(catP(x[1]))).sort((a,b)=>(a[1].code||'').localeCompare(b[1].code||'')).map(([id,p])=>`<option value="${esc(id)}"${id===S.boardProject?' selected':''}>${esc(p.code)} ${esc(p.name)}</option>`).join('');
  const lanes=TSTATUS.map(([st,label],i)=>{
    let items=ts.filter(x=>(x[1].status||'todo')===st);
    if(st==='done')items.sort((a,b)=>(b[1].doneAt||'').localeCompare(a[1].doneAt||''));
    else items.sort((a,b)=>(a[1].due||'9999').localeCompare(b[1].due||'9999')||(PRANK[a[1].priority]??1)-(PRANK[b[1].priority]??1));
    const total=items.length;
    if(st==='done'&&!S.showAllDone)items=items.slice(0,8);
    const prev=TSTATUS[i-1],next=TSTATUS[i+1];
    const cards=items.map(([id,x])=>{
      const p=P(x.projectId),di=dueInfo(x);
      return `<article class="tcard pr-${x.priority||'mid'}" data-act="edit" data-kind="task" data-id="${esc(id)}" draggable="${S.canWrite}" role="button" tabindex="0">
        <div class="tc-top">${codeTag(p)}${smp(x)}<span class="prio">優先 ${PRIO[x.priority]||'中'}</span></div>
        <p class="tc-title${st==='done'?' done-t':''}">${esc(x.title)}</p>
        ${(rv=>(st!=='done'&&tpct(x)>0)||rv.length?`<div class="tc-prog${rv.length?' alert':''}">${miniBar(rv.length?'alert':catT(x),tpct(x))}<em>${tpct(x)}%</em></div>${rv.length?`<span class="pill bad blink">${reviewLabel(rv)}</span>`:''}`:'')(reviewOfTask(id))}
        <div class="tc-meta">${di?`<span class="due ${di[0]}">${di[1]}</span>`:''}${x.assignee?`<span>${esc(x.assignee)}</span>`:''}</div>
        <div class="tc-move w-only">${prev?`<button type="button" data-act="move" data-id="${esc(id)}" data-to="${prev[0]}" aria-label="移到${prev[1]}">‹ ${prev[1]}</button>`:''}${next?`<button type="button" class="nx" data-act="move" data-id="${esc(id)}" data-to="${next[0]}" aria-label="移到${next[1]}">${next[1]} ›</button>`:''}</div>
      </article>`;
    }).join('');
    return `<section class="lane" data-lane="${st}" aria-label="${label}">
      <div class="lane-h"><span class="lamp ${st}"></span><h3>${label}</h3><span class="n">${total}</span></div>
      ${cards||`<p class="lane-empty">${S.canWrite?'拖曳任務到這裡':'沒有任務'}</p>`}
      ${st==='done'&&total>8?`<button type="button" class="showall" data-act="show-done">${S.showAllDone?'只顯示最近 8 筆':`顯示全部 ${total} 筆`}</button>`:''}
    </section>`;
  }).join('');
  return `<section class="vhead"><div><p class="eyebrow">進度看板</p><h1>任務進度<small>${ts.filter(x=>x[1].status!=='done').length} 筆未完成</small></h1></div>
    <div class="vtools"><label class="muted" for="bp" style="font-size:12.5px">專案</label><select class="sel" id="bp" data-change="board-project">${opts}</select><button type="button" class="btn primary w-only" data-act="new" data-kind="task">＋ 新增任務</button></div></section>
    ${statusBanner()}<div class="lanes-wrap"><div class="lanes">${lanes}</div></div>`;
}

/* ================= 管理（人員與權限、備份）================= */
const U={list:null,admins:[],loading:false,error:''};
async function loadUsers(){
  if(!isAdmin()||U.loading)return;
  U.loading=true;render();
  try{const j=await AU.api('users');U.list=j.users||[];U.admins=j.admins||[];U.error='';}
  catch(e){U.error=e.message;}
  U.loading=false;render();
}
function vUsers(){
  if(!isAdmin())return '<section class="panel"><p class="empty">只有管理員可以看這一頁。</p></section>';
  if(!U.list&&!U.loading&&!U.error)setTimeout(loadUsers,0);
  const when=ms=>ms?new Date(ms).toLocaleString('zh-TW',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'還沒登入過';
  let people;
  if(!U.list)people=U.error?`<div class="adm-body"><div class="banner bad"><p>讀不到人員名單：${esc(U.error)}</p><button class="btn" type="button" data-act="reload-users">重試</button></div></div>`:'<p class="empty">正在讀取人員名單…</p>';
  else{
    const admins=U.admins.map(a=>`<div class="urow"><div class="urow-main"><b>${esc(a)}</b><div class="uchips"><span class="uchip perm">管理員：全部權限</span></div></div><span class="muted" style="font-size:12px">要更換管理員，請改雲端後端 Code.gs 的 ADMIN_EMAILS_</span></div>`).join('');
    const rows=U.list.map(u=>`<div class="urow"><div class="urow-main"><b>${esc(u.name||u.email)}</b><span class="hint">${esc(u.email)} · 最後登入 ${esc(when(u.lastLogin))}</span><div class="uchips">${u.enabled?'':'<span class="uchip off">已停用</span>'}${(u.pages||[]).map(p=>`<span class="uchip perm">${esc(PERM_LABEL[p]||p)}</span>`).join('')||'<span class="uchip">只能查看</span>'}</div></div><div class="urow-act"><button class="btn" type="button" data-act="edit-user" data-id="${esc(u.email)}">編輯</button><button class="btn" type="button" data-act="toggle-user" data-id="${esc(u.email)}">${u.enabled?'停用':'啟用'}</button><button class="btn danger" type="button" data-act="delete-user" data-id="${esc(u.email)}">刪除</button></div></div>`).join('');
    people=admins+rows+(U.list.length?'':'<div class="adm-body"><p>還沒有加入任何同事。按「＋ 新增人員」，輸入同事的 Gmail 並勾選權限。</p></div>')+(U.loading?'<p class="empty">更新中…</p>':'');
  }
  const n=c=>Object.keys(S[c]).length;
  return `<section class="vhead"><div><p class="eyebrow">管理</p><h1>人員與資料</h1></div></section>
    <div class="adm">
      <section class="panel"><div class="ph"><h3>人員與權限</h3><button type="button" class="btn primary" data-act="add-user">＋ 新增人員</button></div>
        <div class="adm-body"><p>用 Gmail 加入同事。名單內的人都能查看全部資料；勾「新增與修改」的人才能新增、修改、刪除。</p></div>
        ${people}
      </section>
      <div class="adm-side"><section class="panel"><div class="ph"><h3>備份與還原</h3></div>
        <div class="adm-body">
          <p>目前有 ${n('projects')} 個專案、${n('tasks')} 筆任務、${n('events')} 個行程。雲端每天凌晨 3～4 點會自動備份；需要時也可以自己下載一份。</p>
          <div class="actions"><button type="button" class="btn" data-act="backup">下載 JSON 備份</button><button type="button" class="btn danger" data-act="import">匯入 JSON 備份</button></div>
          <p>匯入會取代雲端上所有人共用的專案、任務與行程，建議先下載目前的備份。</p>
        </div>
      </section>
      ${hbPanel()}${linePanel()}</div>
    </div>`;
}
/* ---------- 交接看板連動（管理員）：後端每 15 分鐘把交接看板上「我」的任務同步到行事曆 ---------- */
const HB={info:null,loading:false,error:'',at:0,busy:'',sending:false,tick:{},arm:''};   // tick：打了勾、正在寫回看板的行程 id→目標狀態；arm：等第二下確認的那一筆
async function loadHb(){
  if(!isAdmin()||HB.loading)return;
  HB.loading=true;
  try{const j=await AU.api('hbStatus');HB.info=j.hb;HB.error='';}
  catch(e){HB.error=e.message;}
  HB.at=Date.now();HB.loading=false;renderKeep();
}
// 重畫時留住管理頁正在填的欄位（金鑰只留在畫面上，不存在裝置）
function renderKeep(){
  const keep={};['hb-url','hb-key','ln-token'].forEach(id=>{const i=document.getElementById(id);if(i&&i.value)keep[id]=i.value;});
  const f=document.activeElement&&document.activeElement.id;
  render();
  Object.keys(keep).forEach(id=>{const i=document.getElementById(id);if(i)i.value=keep[id];});
  if(f in keep){const i=document.getElementById(f);if(i)i.focus();}
}
// 第一次、或上次讀取超過 min 分鐘就重讀
const hbLazy=min=>{if(isAdmin()&&!HB.loading&&!HB.busy&&Date.now()-HB.at>min*60000)setTimeout(loadHb,0);};
async function hbCall(action,payload,busy,okMsg){
  if(HB.busy)return null;
  HB.busy=busy;renderKeep();
  try{
    const j=await AU.api(action,payload);HB.info=j.hb;HB.error='';HB.at=Date.now();HB.busy='';render();
    ST.syncNow&&ST.syncNow();
    if(okMsg)toast(okMsg(j.hb));return j;
  }catch(e){HB.busy='';renderKeep();toast(e.message);return null;}
}
const hbWhen=iso=>{if(!iso)return '';const d=new Date(iso);return ds(d)===TODAY()?pad(d.getHours())+':'+pad(d.getMinutes()):whenTxt(iso);};
const hbTrouble=h=>{
  if(!h||!h.hasKey)return '';
  if(!h.partner)return '還沒選你是交接看板上的哪一位，行事曆不會更新。';
  if(h.trigErr||h.hasTrigger===false)return '自動更新的排程還沒建立，行事曆只有按「立即更新」時才會更新。';
  const st=h.st||{};
  return st.error?`${st.okAt?`從 ${hbWhen(st.okAt)} 之後就沒有更新成功`:'還沒有更新成功過'}：${st.error}`:'';
};
const hbHasOld=()=>E(S.events).some(([,e])=>isHb(e)&&!isLinked(e));
function hbBanner(){
  if(!isAdmin())return '';hbLazy(15);
  const h=HB.info;if(!h)return '';
  const go='<button type="button" class="btn" data-act="nav" data-view="users">到管理頁處理</button>';
  const st=h.st||{},brief=st.error&&st.okAt&&Date.now()-Date.parse(st.okAt)<3600000;   // 偶爾一次沒讀到、一小時內還會自己重試，先不打擾
  const tr=brief?'':hbTrouble(h);
  if(tr)return `<div class="banner warn"><p><b>交接看板連動</b>　${esc(tr)}</p>${go}</div>`;
  if(!h.hasKey&&hbHasOld())return `<div class="banner"><p>行事曆上交接看板的行程還沒有連動，看板改了這裡不會變。</p><button type="button" class="btn" data-act="nav" data-view="users">到管理頁設定</button></div>`;
  return '';
}
function hbSide(){
  const h=isAdmin()&&HB.info;if(!h||!h.hasKey||!h.partner)return '';
  const st=h.st||{};
  return `<p class="gcl-hb"><span>${HB.busy==='sync'?'正在更新…':st.okAt?`交接看板 ${esc(hbWhen(st.okAt))} 更新`:'交接看板還沒更新'}</span><button type="button" class="btn ghost sm" data-act="hb-sync"${HB.busy?' disabled':''}>立即更新</button></p>`;
}
// 行程視窗上半部：看板的內容，加上「標記完成／延後」（只有管理員，按了直接寫回交接看板）
function hbBox(d){
  const h=hbState(d),i=isAdmin()&&HB.info,can=!!(i&&i.hasKey&&i.partner&&i.write!==false),busy=HB.busy==='task',dis=HB.busy?' disabled':'';
  const open=okUrl(d.hbUrl)?`<a class="btn" href="${esc(d.hbUrl)}" target="_blank" rel="noopener">到交接看板開啟 ↗</a>`:'';
  let act='',tip='標題、內容、預交日和完成狀態以交接看板為準。要改請到看板改，這裡約 15 分鐘內自動更新。';
  if(can){
    act=d.hbDone?`<button type="button" class="btn" data-act="hb-done" data-to="0"${dis}>改回未完成</button>`
      :`<button type="button" class="btn primary" data-act="hb-done" data-to="1"${dis}>✓ 標記完成</button><button type="button" class="btn" data-act="hb-later" aria-expanded="${!!HB.later}" aria-controls="hb-lat"${dis}>延後…</button>`;
    tip=(d.hbDone?'':'按「標記完成」後，看板會通知交辦人。')+'標題和內容要到看板改，這裡約 15 分鐘內自動更新。';
  }else if(i&&i.hasKey&&i.write===false)tip='目前的金鑰只能讀，所以不能在這裡按完成或延後。請到「管理 → 交接看板連動」換成可寫入（write）的金鑰。';
  let later='';
  if(can&&!d.hbDone&&HB.later){
    const t=TODAY(),b=d.date>t?d.date:t,m=pd(b),mon=ds(new Date(m.getFullYear(),m.getMonth()+1,Math.min(m.getDate(),new Date(m.getFullYear(),m.getMonth()+2,0).getDate())));
    later=`<div class="hb-lat" id="hb-lat"><p>${d.date>t?'從原本的預交日往後延':'已經到期，從今天往後延'}：</p>
      <div class="hbx-act">${[['1 天',addDays(b,1)],['3 天',addDays(b,3)],['1 週',addDays(b,7)],['1 個月',mon]].map(([l,k])=>`<button type="button" class="btn hb-d" data-act="hb-due" data-day="${k}"${dis}><b>${l}</b><span>${mdw(k)}</span></button>`).join('')}</div>
      <div class="hbx-act"><label for="hb-day">自己選日期</label><input type="date" id="hb-day" min="${t}" value="${esc(d.date>t?d.date:'')}"><button type="button" class="btn" data-act="hb-due"${dis}>改到這天</button></div></div>`;
  }
  return `<h3 id="f-title" tabindex="-1" class="${d.hbDone?'done-t':''}">${esc(d.title)}</h3>
    <p class="hbx-m"><span class="pill ${h[0]}">${h[1]}</span><span>預交日 ${mdw(d.date)}</span>${d.hbFrom?`<span>交辦：${esc(d.hbFrom)}</span>`:''}</p>
    ${d.note?`<div class="hbx-n">${esc(d.note)}</div>`:''}
    <div class="hbx-act">${act}${open}</div>${later}
    <p class="hint" role="status">${busy?'正在寫回交接看板…':tip}</p>`;
}
// 只重畫視窗上半部，下面「我的安排」正在填的內容不動
function hbBoxDraw(){
  const x=document.getElementById('hbx'),e=M&&M.kind==='event'&&S.events[M.id];
  if(!x)return;
  if(!isLinked(e)){closeModal();return;}
  const day=document.getElementById('hb-day'),v=day&&day.value;x.innerHTML=hbBox(e);
  const d2=document.getElementById('hb-day');if(d2&&v&&v>=d2.min)d2.value=v;
  const s=document.getElementById('f-save');if(s)s.disabled=HB.busy==='task';
}
async function hbTask(change,done){
  if(HB.busy||!M||M.kind!=='event')return;
  const id=M.id,ev=S.events[id];if(!isLinked(ev))return;
  HB.busy='task';hbBoxDraw();
  try{
    const j=await AU.api('hbTask',Object.assign({taskId:ev.srcId},change));
    HB.info=j.hb;HB.later=false;
    await ST.syncNow();
    toast(j.late?'看板已改好，行事曆會在 15 分鐘內更新':done);
  }catch(e){toast(e.message);if(e.code==='read_only')loadHb().then(hbBoxDraw);}
  HB.busy='';render();
  if(M&&M.id===id){hbBoxDraw();const f=document.querySelector('#hbx [data-act]');if(f)f.focus();}
}
// 在行事曆直接打勾：交接任務寫回看板（一筆一筆依序送）。完成會通知交辦人、收不回來，所以要按兩下；改回未完成按一下
let hbChain=Promise.resolve(),hbArmT=0,hbArmAt=0;
function hbTick(id){
  const e=S.events[id];if(!isLinked(e)||!isAdmin()||HB.tick[id]!=null)return;
  if(HB.info&&HB.info.write===false){toast('目前的金鑰只能讀，請到「管理 → 交接看板連動」換成可寫入（write）的金鑰');return;}
  const to=!e.hbDone;
  if(to&&HB.arm===id&&Date.now()-hbArmAt<500)return;   // 習慣性連點兩下不算確認
  clearTimeout(hbArmT);
  if(to&&HB.arm!==id){
    HB.arm=id;hbArmAt=Date.now();hbArmT=setTimeout(()=>{HB.arm='';render();},6000);
    render();toast('再按一次就完成，看板會通知交辦人');return;
  }
  HB.arm='';HB.tick[id]=to;render();
  hbChain=hbChain.then(async()=>{
    try{
      const j=await AU.api('hbTask',{taskId:e.srcId,done:to});HB.info=j.hb;
      await ST.syncNow();
      toast(j.late?'看板已改好，行事曆會在 15 分鐘內更新':to?'已完成，交接看板也改好了':'已改回未完成，交接看板也改好了');
    }catch(x){toast(x.message);if(x.code==='read_only')loadHb();}
    delete HB.tick[id];render();
  });
}
function toggleEv(id){
  const e=S.events[id];if(!e||!S.canWrite)return;
  if(isLinked(e)){hbTick(id);return;}
  const to=!evDone(e),now=new Date().toISOString(),n=Object.assign({},e,{done:to,updatedAt:now});
  if(to)n.doneAt=now;else delete n.doneAt;
  put('events',id,n).then(ok=>{if(ok)toast((to?'已完成：':'已改回未完成：')+e.title);});
}
/* ---------- 交辦看板工作給其他夥伴（管理員）：直接新增到交接看板，每位各一筆，不存在整合中心 ---------- */
const hbMay=()=>isAdmin()&&(!HB.info||!!(HB.info.hasKey&&HB.info.room!=null));   // 還沒讀到設定時先顯示，打開視窗再確認
const urlLen=s=>{try{return encodeURIComponent(s).length;}catch(e){return s.length*9;}};
const asSeg=on=>`<div class="seg as-seg" role="group" aria-label="要新增什麼">${[['event','自己的行程'],['assign','交辦給其他人']].map(([k,l])=>`<button type="button" data-act="as-mode" data-to="${k}" aria-pressed="${on===k}">${l}</button>`).join('')}</div>`;
function openAssign(o){
  if(!isAdmin())return;
  o=o||{};
  const me=M={kind:'assign',id:null,opener:o.opener||document.activeElement,keep:o.keep||null,sending:false};
  const draw=()=>{if(M!==me)return;$('#sheet').innerHTML=assignHTML(o);assignRoom();setTimeout(()=>{const f=$('#sheet [name=to]')||$('#sheet .m-foot button');if(f&&M===me)f.focus();},0);};
  $('#modal').hidden=false;lockScroll();
  if(HB.info){draw();return;}
  $('#sheet').innerHTML='<h2 id="m-title">交辦看板工作</h2><p class="empty" role="status">正在讀取夥伴名單…</p><div class="m-foot"><span class="sp"></span><button type="button" class="btn" data-act="close-modal">取消</button></div>';
  (async()=>{while(HB.loading)await new Promise(r=>setTimeout(r,150));if(!HB.info)await loadHb();draw();})();
}
function assignHTML(o){
  const h=HB.info,to=o.to||[],due=o.date&&o.date>=TODAY()?o.date:'';
  const no=!h?`讀不到交接看板的設定：${HB.error||'請稍後再試'}`:!h.hasKey?'還沒連動交接看板，連動後才能交辦工作給其他人。':h.room==null?'雲端後端還沒更新，更新後才能交辦。':h.write===false?'目前的金鑰只能讀，不能新增看板工作。請換成可寫入（write）的金鑰。':!h.partners.length?'交接看板上還沒有夥伴名單，請到管理頁按「立即更新」。':'';
  const seg=o.keep?asSeg('assign'):'';
  if(no)return `<h2 id="m-title">交辦看板工作</h2>${seg}<div class="banner warn"><p>${esc(no)}</p></div><div class="m-foot"><span class="sp"></span><button type="button" class="btn" data-act="close-modal">關閉</button><button type="button" class="btn primary" data-act="as-admin">到管理頁處理</button></div>`;
  const ps=h.partners.filter(p=>p.slug!==h.partner).concat(h.partners.filter(p=>p.slug===h.partner));   // 自己排最後
  return `<form id="m-form" novalidate>
    <h2 id="m-title">交辦看板工作</h2>${seg}
    <p class="hint as-tip">會直接新增到夥伴交接看板。選好幾位的話，每位各有一筆。</p>
    <div class="fgrid">
      <fieldset class="full as-to"><legend>交辦給 <span class="req">*</span></legend><div class="as-picks">${ps.map(p=>`<label class="as-p"><input type="checkbox" name="to" value="${esc(p.slug)}"${to.includes(p.slug)?' checked':''}><span>${esc(p.name)}${p.slug===h.partner?'（我）':''}</span></label>`).join('')}</div></fieldset>
      <label class="full"><span>要做什麼 <span class="req">*</span></span><input name="title" id="f-title" maxlength="80" value="${esc(o.title)}" placeholder="例如：確認年節禮盒紙箱的到貨數量"></label>
      <label class="full">說明<textarea name="note" id="f-note" rows="4" placeholder="數量、地點、要找誰、做到什麼程度算完成">${esc(o.note)}</textarea></label>
      <label>預交日（可以不填）<input type="date" name="date" id="f-date" min="${TODAY()}" value="${esc(due)}"></label>
      <p class="full hint" id="as-room"></p>
    </div>
    <p class="ferr" id="ferr" role="alert"></p>
    <div class="m-foot"><span class="sp"></span><button type="button" class="btn" data-act="close-modal">取消</button><button type="submit" class="btn primary" id="f-save">交辦</button></div>
  </form>`;
}
const asVal=()=>({title:$('#f-title').value.replace(/\s+/g,' ').trim(),text:$('#f-note').value.trim(),due:$('#f-date').value});
const asPicks=()=>[...document.querySelectorAll('#m-form [name=to]:checked')].map(i=>i.value);
const asLeft=()=>{const v=asVal();return HB.info.room-urlLen(v.title+(v.text?'\n'+v.text:''));};
function assignRoom(){
  const b=$('#as-room');if(!b||!M||M.kind!=='assign')return;
  const n=Math.floor(asLeft()/9),k=asPicks().length;
  b.textContent=n<0?`太長了，請縮短約 ${-n} 個中文字，細節可以到交接看板補。`:`看板上會註明是你從整合中心交辦的。還可以寫約 ${n} 個中文字。`;b.classList.toggle('over',n<0);
  if(!M.sending)$('#f-save').textContent=k>1?`交辦給 ${k} 位`:'交辦';
}
// 一位一位送；沒成功的留在視窗，再按一次只送還沒成功的（後端會擋重複）
async function submitAssign(form){
  const me=M;if(me.sending)return;
  const err=$('#ferr'),btn=$('#f-save'),to=asPicks(),v=asVal(),fail=(m,el)=>{err.textContent=m;if(el)el.focus();};
  err.textContent='';
  if(!to.length)return fail('請選要交辦給誰。',$('#m-form [name=to]'));
  if(!v.title)return fail('請寫要做什麼。',$('#f-title'));
  if(!$('#f-date').validity.valid&&!v.due)return fail('預交日沒有填完整。',$('#f-date'));
  if(v.due&&v.due<TODAY())return fail('預交日只能選今天或之後。',$('#f-date'));
  if(asLeft()<0)return fail('內容太長，請縮短一點，細節可以到交接看板補。',$('#f-note'));
  me.sending=HB.sending=true;
  const ctl=[...form.querySelectorAll('input,textarea,[type=submit],[data-act=as-mode]')];ctl.forEach(x=>{x.disabled=true;});
  const names={};HB.info.partners.forEach(p=>{names[p.slug]=p.name;});
  const ok=[],dup=[],bad=[];let own=null;
  for(let i=0;i<to.length;i++){
    if(M!==me)break;   // 關掉視窗：後面的不送
    btn.textContent=to.length>1?`交辦中 ${i+1}／${to.length}`:'交辦中…';
    try{
      const j=await AU.api('hbNew',{to:to[i],title:v.title,text:v.text,due:v.due});
      if(!j.to)throw Object.assign(new Error('雲端沒有確認結果，請到交接看板看有沒有這筆'),{code:'unsure'});
      if(j.hb)HB.info=j.hb;
      (j.dup?dup:ok).push(to[i]);if(j.mine)own=j;
    }catch(x){
      bad.push([to[i],x.code?x.message:navigator.onLine===false?'目前離線':'連不到雲端，不確定有沒有送出。再按一次也不會重複新增']);
      if(x.code==='read_only'){loadHb();break;}   // 金鑰不能寫：其他人也不會成功
    }
  }
  me.sending=HB.sending=false;
  if(own&&ST.syncNow)await ST.syncNow();
  render();
  const nm=a=>a.map(s=>names[s]).join('、'),rest=to.filter(s=>!ok.includes(s)&&!dup.includes(s));
  const did=[ok.length?`已交辦給${nm(ok)}`:'',dup.length?`${nm(dup)}已經有一樣的工作，沒有重複新增`:''].filter(Boolean).join('；');
  const mine=own?(v.due?(own.late?'。行事曆會在 15 分鐘內更新':''):'。自己的那筆沒有預交日，不會出現在行事曆'):'';
  if(!rest.length){if(M===me)closeModal();toast(did+mine,5000);return;}
  if(M!==me){toast(`${did?did+'。':''}沒有交辦成功：${nm(rest)}`,6000);return;}
  ctl.forEach(x=>{x.disabled=false;});
  form.querySelectorAll('[name=to]').forEach(i=>{i.checked=rest.includes(i.value);});
  assignRoom();
  const why=[...new Set(bad.map(b=>b[1]))];
  fail(`${did?did+'。':''}沒有成功：${why.length>1?bad.map(([s,m])=>`${names[s]}（${m}）`).join('、'):`${nm(rest)}（${why[0]}）`}。${did?'再按一次只會送還沒成功的。':''}`,btn);
}
// 新增行程 ⇄ 交辦給其他人：名稱、日期、備註帶過去，行程的其他欄位先記著
function assignMode(to){
  if(!M||M.sending||(to==='assign')===(M.kind==='assign'))return;
  const f=$('#m-form'),cur=f?Object.fromEntries(new FormData(f)):{},op=M.opener;
  if(to==='assign'){openAssign({opener:op,keep:cur,title:cur.title,note:cur.note,date:cur.date,to:M.to||[]});return;}
  const keep=Object.assign({},M.keep,f?{title:cur.title,note:cur.note}:null,cur.date?{date:cur.date}:null),picks=asPicks();
  openForm('event',null,{keep});M.opener=op;M.to=picks;
}
// 個人頁網址不寫在公開的程式裡：從之前匯入的行程備註帶出來當預設值
function hbGuessUrl(){
  for(const [,e] of E(S.events)){const m=isHb(e)&&/看板：(https:\/\/script\.google\.com\/\S+)/.exec(e.note||'');if(m)return m[1];}
  return '';
}
function hbPanel(){
  hbLazy(HB.info&&HB.info.hasKey?2:15);
  const h=HB.info,head='<div class="ph"><h3>交接看板連動</h3></div>',busy=HB.busy;
  if(!h)return `<section class="panel ln">${head}<div class="adm-body">${HB.error?`<div class="banner bad"><p>讀不到連動設定：${esc(HB.error)}</p><button class="btn" type="button" data-act="hb-reload">重試</button></div>`:'<p class="empty">正在讀取…</p>'}</div></section>`;
  const st=h.st||{},tr=hbTrouble(h);
  const form=`<div class="ln-row"><label class="sr-only" for="hb-url">交接看板網址</label><input type="url" id="hb-url" class="grow" autocomplete="off" spellcheck="false" value="${esc(h.url||hbGuessUrl())}" placeholder="你的個人頁網址（https://script.google.com/…/exec?page=personal&p=…）"></div>
      <div class="ln-row"><label class="sr-only" for="hb-key">交接看板金鑰</label><input type="password" id="hb-key" autocomplete="off" spellcheck="false" placeholder="${h.hasKey?'要更換時才貼新的金鑰':'貼上交接看板的金鑰'}"><button class="btn${h.hasKey?'':' primary'}" type="button" data-act="hb-save"${busy?' disabled':''}>${busy==='save'?'連接中…':h.hasKey?'更換':'連接並更新'}</button></div>`;
  if(!h.hasKey)return `<section class="panel ln">${head}
    <div class="adm-body">
      <p>連接後，交接看板上交辦給你的任務會自動出現在行事曆。看板改預交日、改內容、標完成、刪除或改派，行事曆每 ${h.every} 分鐘跟著更新。你在行程裡按「標記完成」或「延後」，也會寫回看板。</p>
      <ol class="hb-steps"><li>跟交接看板的管理人要一組<b>可寫入（write）金鑰</b>。唯讀（read）金鑰也能連，但不能按完成和延後。</li><li>確認下面的網址是你自己的個人頁，再貼上金鑰，按「連接並更新」。</li></ol>
      ${form}
    </div></section>`;
  const opts=(h.partner?'':'<option value="">請選擇你是哪一位</option>')+h.partners.map(x=>`<option value="${esc(x.slug)}"${x.slug===h.partner?' selected':''}>${esc(x.name)}${x.role&&x.name.indexOf(x.role)<0?'（'+esc(x.role)+'）':''}</option>`).join('');
  const last=st.changedAt?`最近一次有變動：${esc(hbWhen(st.changedAt))}（新增 ${st.added}、更新 ${st.changed}、移除 ${st.removed}）。`:'';
  return `<section class="panel ln">${head}
    <div class="adm-body">
      ${tr?`<div class="banner warn"><p>${esc(tr)}${h.trigErr||h.hasTrigger===false?' 請在 Apps Script 編輯器選「setupHandover」按「執行」一次。':''}</p></div>`:`<p class="ln-ok">已連動「${esc(h.name||h.partner)}」的任務，每 ${h.every} 分鐘自動更新。</p>`}
      ${h.partner&&st.okAt?`<p>上次更新：${esc(hbWhen(st.okAt))}，未完成 ${st.open} 件${st.noDate?`，其中 ${st.noDate} 件在看板上沒填預交日，不會出現在行事曆`:''}。${last}</p>`:''}
      ${st.warn?`<div class="banner warn"><p>${esc(st.warn)}</p></div>`:''}
      ${h.write===false?'<div class="banner warn"><p>目前的金鑰只能讀，行程裡不能按「標記完成」和「延後」。請跟看板管理人要可寫入（write）的金鑰，在下面「更換金鑰」貼上。</p></div>':''}
      <div class="ln-row"><label class="sr-only" for="hb-who">我是哪一位夥伴</label><select id="hb-who" class="grow" data-change="hb-who"${busy?' disabled':''}>${opts}</select><button class="btn${h.partner?' primary':''}" type="button" data-act="hb-sync"${busy||!h.partner?' disabled':''}>${busy==='sync'||busy==='who'?'更新中…':'立即更新'}</button></div>
      <details class="ln-setup"><summary>更換金鑰或停止連動</summary><div class="hb-more">${form}<p>停止後，已經在行事曆上的行程會留著，變回可以自己修改的一般行程。</p><button class="btn danger" type="button" data-act="hb-stop"${busy?' disabled':''}>停止連動</button></div></details>
    </div></section>`;
}
/* ---------- LINE 到期提醒（管理員）：每天把 3 天內到期的任務、專案截止傳到綁定的人的 LINE ---------- */
const LN={info:null,loading:false,error:'',code:null};
async function loadLine(){
  if(!isAdmin()||LN.loading)return;
  LN.loading=true;
  try{const j=await AU.api('lineStatus');LN.info=j.line;LN.error='';
    if(LN.code&&j.line.users.some(u=>u.email===LN.code.email&&Date.parse(u.at)>=LN.code.at)){toast(`${LN.code.label} 已綁定 LINE`);LN.code=null;}}
  catch(e){LN.error=e.message;}
  LN.loading=false;render();
}
async function lineCall(action,payload,okMsg){
  try{const j=await AU.api(action,payload);if(j.line)LN.info=j.line;render();if(okMsg)toast(typeof okMsg==='function'?okMsg(j):okMsg);return j;}
  catch(e){toast(e.message);return null;}
}
function linePanel(){
  if(!LN.info&&!LN.loading&&!LN.error)setTimeout(loadLine,0);
  const L=LN.info,head='<div class="ph"><h3>LINE 到期提醒</h3></div>';
  if(!L)return `<section class="panel ln">${head}<div class="adm-body">${LN.error?`<div class="banner bad"><p>讀不到 LINE 設定：${esc(LN.error)}</p><button class="btn" type="button" data-act="line-reload">重試</button></div>`:'<p class="empty">正在讀取…</p>'}</div></section>`;
  const url=((window.WI_CLOUD||{}).url||'').trim();
  const when=iso=>iso?new Date(iso).toLocaleString('zh-TW',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';
  const me=AU.email();
  const who=[...U.admins.map(e=>({email:e,name:e===me?AU.name():''})),...(U.list||[]).filter(u=>u.enabled).map(u=>({email:u.email,name:u.name}))];
  const opts=who.map(w=>`<option value="${esc(w.email)}" data-name="${esc(w.name||'')}"${w.email===me?' selected':''}>${esc(w.name?w.name+'（'+w.email+'）':w.email)}</option>`).join('');
  const hours=Array.from({length:17},(_,i)=>i+6).map(h=>`<option value="${h}"${h===L.hour?' selected':''}>${h} 點</option>`).join('');
  const bot=L.bot?`「${esc(L.bot)}」${L.basic?`（${esc(L.basic)}）`:''}`:'';
  const add=L.basic?`<a class="btn" href="https://line.me/R/ti/p/${encodeURIComponent(L.basic)}" target="_blank" rel="noopener">加官方帳號好友</a>`:'';
  const code=LN.code&&LN.code.exp>Date.now()?`<div class="ln-code"><b>${esc(LN.code.code)}</b><span>請 ${esc(LN.code.label)} 用 LINE 把這 6 位數字傳給官方帳號${bot}，30 分鐘內有效。傳完按「重新整理」就會出現在上面的名單。</span>${add}</div>`:'';
  const users=L.users.length?L.users.map(u=>`<div class="urow"><div class="urow-main"><b>${esc(u.name||u.email)}</b><span class="hint">${esc(u.email)} · ${esc(when(u.at))} 綁定</span></div><div class="urow-act"><button class="btn" type="button" data-act="line-unbind" data-id="${esc(u.email)}">解除</button></div></div>`).join(''):'<div class="adm-body"><p>還沒有人綁定。用下面的「產生綁定碼」綁定自己的 LINE。</p></div>';
  const steps=`<details class="ln-setup"${L.hasToken?'':' open'}><summary>第一次設定步驟（約 10 分鐘）</summary><ol>
    <li>到 LINE Developers（developers.line.biz）用公司的 LINE 帳號登入，建立 Provider，再建立一個「Messaging API」channel（會同時建立一個 LINE 官方帳號，免費方案每月可以傳 200 則）。</li>
    <li>在 channel 的「Messaging API」分頁最下面，找到 Channel access token（long-lived），按「Issue」，複製後貼到下面的欄位，按「連接」。</li>
    <li>同一頁的 Webhook URL 貼上這個網址，按「Update」，再打開「Use webhook」：${url?`<code class="ln-url">${esc(url)}</code>`:'<b>（雲端網址還沒設定）</b>'}按「Verify」如果顯示 302 錯誤可以不用管（Google 的網址會先轉址，實際收得到訊息）。</li>
    <li>同一頁的「Auto-reply messages」按「Edit」，把「自動回應訊息」關掉，不然每傳一次都會收到官方帳號的預設回覆。</li>
    <li>用手機 LINE 加官方帳號好友（同一頁有 QR code），再用下面的「產生綁定碼」把 6 位數字傳給官方帳號。</li>
  </ol></details>`;
  const last=L.lastAt?`上次自動傳送：${esc(when(L.lastAt))}，傳給 ${L.lastSent} 人。`:'還沒有自動傳送過。';
  return `<section class="panel ln">${head}
    <div class="adm-body">
      <p>每天定時把 <b>${L.days} 天內到期</b>的任務和專案截止、還有已逾期的任務，傳到綁定的人的 LINE。沒有到期也沒有逾期的那天不傳。綁定的人隨時在 LINE 傳「到期」也會回覆目前的清單。</p>
      ${L.hasToken?`<p class="ln-ok">已連接官方帳號${bot}，token 末四碼 ${esc(L.tokenTail)}。</p>`:'<div class="banner warn"><p>還沒連接 LINE 官方帳號，請照下面的步驟設定。</p></div>'}
      ${L.hasToken&&(L.trigErr||L.hasTrigger===false)?`<div class="banner warn"><p>每天定時傳送的排程還沒建立${L.trigErr?`（${esc(L.trigErr)}）`:''}。請管理員在 Apps Script 編輯器選「setupLine」按「執行」一次。</p></div>`:''}
      ${steps}
      <div class="ln-row"><label class="sr-only" for="ln-token">Channel access token</label><input type="password" id="ln-token" autocomplete="off" spellcheck="false" placeholder="${L.hasToken?'要更換時才貼新的 token':'貼上 Channel access token（長期）'}"><button class="btn${L.hasToken?'':' primary'}" type="button" data-act="line-token">${L.hasToken?'更換':'連接'}</button></div>
      <div class="ln-row"><label class="ln-on" for="ln-on"><input type="checkbox" id="ln-on"${L.on?' checked':''}>每天</label><label class="sr-only" for="ln-hour">提醒時間</label><select id="ln-hour">${hours}</select><span>傳到期提醒</span><button class="btn" type="button" data-act="line-save">儲存</button></div>
    </div>
    <div class="ln-sub">已綁定的人</div>
    ${users}
    <div class="adm-body">
      ${L.hasToken?`<div class="ln-row"><label class="sr-only" for="ln-who">要綁定的人</label><select id="ln-who">${opts}</select><button class="btn primary" type="button" data-act="line-bind">產生綁定碼</button></div>${code}`:''}
      <div class="actions"><button class="btn" type="button" data-act="line-test"${L.users.length?'':' disabled'}>傳測試訊息</button><button class="btn" type="button" data-act="line-due"${L.users.length?'':' disabled'}>現在傳一次到期提醒</button><button class="btn" type="button" data-act="line-refresh">重新整理</button></div>
      <p>${last}</p>
      <details class="ln-prev"><summary>今天的提醒內容預覽</summary><pre>${esc(L.preview||`今天 ${L.days} 天內沒有到期的事項，也沒有逾期的任務，所以不會傳。`)}</pre></details>
    </div>
  </section>`;
}
function permChecks(sel){
  return `<div class="perm-list">${PERMS.map(p=>`<label class="permopt" for="u-p-${p.id}"><input type="checkbox" id="u-p-${p.id}" value="${p.id}"${(sel||[]).includes(p.id)?' checked':''}><span><b>${p.label}</b><small>${p.desc}</small></span></label>`).join('')}</div>`;
}
function openUserForm(u,isEdit){
  u=u||{email:'',name:'',pages:['edit'],enabled:true};
  M={kind:'user',id:isEdit?u.email:null,opener:document.activeElement,user:u};
  $('#sheet').innerHTML=`<form id="m-form" novalidate>
    <h2 id="m-title">${isEdit?'編輯人員':'新增人員'}</h2>
    <div class="fgrid">
      <label class="full"><span>Gmail <span class="req">*</span></span><input type="email" name="email" id="f-title" value="${esc(u.email)}" ${isEdit?'readonly':''} placeholder="name@gmail.com" autocomplete="off"></label>
      <label class="full">姓名（顯示在更新紀錄）<input name="name" id="u-name" value="${esc(u.name)}" placeholder="例如：王小明" maxlength="30"></label>
      <div class="full">${permChecks(u.pages)}<p class="muted" style="font-size:12px;margin-top:6px">都不勾＝只能查看</p></div>
    </div>
    <p class="ferr" id="ferr" role="alert"></p>
    <div class="m-foot"><span class="sp"></span><button type="button" class="btn" data-act="close-modal">取消</button><button type="submit" class="btn primary" id="f-save">儲存</button></div>
  </form>`;
  $('#modal').hidden=false;lockScroll();
  setTimeout(()=>{const f=isEdit?$('#u-name'):$('#f-title');if(f)f.focus();},0);
}
async function submitUser(form){
  const f=new FormData(form);const email=String(f.get('email')||'').trim(),name=String(f.get('name')||'').trim();
  if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)){$('#ferr').textContent='請輸入正確的 Gmail 地址。';return;}
  const pages=PERMS.filter(p=>form.querySelector('#u-p-'+p.id).checked).map(p=>p.id);
  const btn=$('#f-save');btn.disabled=true;btn.textContent='儲存中…';
  const isEdit=!!M.id,enabled=M.user.enabled!==false;
  try{const j=await AU.api('userSave',{email,name,pages,enabled});U.list=j.users||U.list;closeModal();render();toast(isEdit?'已更新':`已加入 ${email}，請他用這個 Gmail 登入`);}
  catch(e){$('#ferr').textContent=e.message;btn.disabled=false;btn.textContent='儲存';}
}
async function userCall(action,payload,okMsg){
  try{const j=await AU.api(action,payload);U.list=j.users||U.list;render();toast(okMsg);}catch(e){toast(e.message);}
}

/* ---------- 備份 ---------- */
function downloadFile(filename,content,mime){
  try{const blob=new Blob([content],{type:mime});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);toast('備份已下載');}
  catch(e){toast('下載失敗：'+e.message);}
}
function exportBackup(){
  const strip=kind=>ST.list(kind).map(r=>JSON.parse(JSON.stringify(r)));
  downloadFile(`倉儲IT整合中心_備份_${TODAY()}.json`,JSON.stringify({app:BACKUP_APP,version:1,exportedAt:new Date().toISOString(),exportedBy:myName(),projects:strip('projects'),tasks:strip('tasks'),events:strip('events'),links:strip('links'),requests:strip('requests'),guides:strip('guides')},null,2),'application/json;charset=utf-8');
}
let pendingImport=null;
function readImport(file){
  const r=new FileReader();
  r.onload=()=>{
    let o;try{o=JSON.parse(r.result);}catch(e){toast('這個檔案不是 JSON。');return;}
    const okArr=a=>Array.isArray(a)&&a.every(x=>x&&typeof x==='object'&&x.id!=null);
    if(!o||o.app!==BACKUP_APP||!okArr(o.projects)||!okArr(o.tasks)||!okArr(o.events)){toast('這不是倉儲 IT 整合中心的備份檔。');return;}
    if(o.events.some(e=>!pd(e.date))){toast('備份裡有行程缺少日期，無法匯入。');return;}
    if(o.links!=null&&!okArr(o.links)){toast('備份裡的常用連結格式不對，無法匯入。');return;}
    if(o.requests!=null&&!okArr(o.requests)){toast('備份裡的留言格式不對，無法匯入。');return;}
    if(o.guides!=null&&!okArr(o.guides)){toast('備份裡的操作指南格式不對，無法匯入。');return;}
    pendingImport=o;
    M={kind:'import',id:null,opener:document.activeElement};
    $('#sheet').innerHTML=`<form id="m-form" novalidate>
      <h2 id="m-title">匯入 JSON 備份？</h2>
      <p>將以「${esc(file.name)}」取代雲端上所有人共用的資料：</p>
      <ul><li>專案 ${o.projects.length} 個</li><li>任務 ${o.tasks.length} 筆</li><li>行程 ${o.events.length} 個</li>${o.links?`<li>常用連結 ${o.links.length} 個</li>`:''}${o.requests?`<li>留言與工程師討論 ${o.requests.length} 則</li>`:''}</ul>
      <p class="muted">目前的 ${Object.keys(S.projects).length} 個專案、${Object.keys(S.tasks).length} 筆任務、${Object.keys(S.events).length} 個行程會被取代。建議先下載目前的備份。</p>
      <p class="ferr" id="ferr" role="alert"></p>
      <div class="m-foot"><span class="sp"></span><button type="button" class="btn" data-act="close-modal">取消</button><button type="submit" class="btn danger armed" id="f-save">匯入並取代</button></div>
    </form>`;
    $('#modal').hidden=false;lockScroll();
  };
  r.onerror=()=>toast('讀不到這個檔案。');
  r.readAsText(file,'utf-8');
}
function doImport(){
  const o=pendingImport;pendingImport=null;if(!o)return;
  // 舊的備份沒有常用連結：保留目前的連結，不清掉
  const kinds={projects:o.projects,tasks:o.tasks,events:o.events};if(o.links)kinds.links=o.links;if(o.requests)kinds.requests=o.requests;if(o.guides)kinds.guides=o.guides;
  try{ST.replaceKinds(kinds);closeModal();S.openProject=null;toast(`已匯入 ${o.projects.length} 個專案、${o.tasks.length} 筆任務、${o.events.length} 個行程`);}
  catch(e){$('#ferr').textContent='匯入失敗：'+e.message;}
}

/* ================= drawer (project detail) ================= */
function renderDrawer(){
  const el=$('#drawer');const id=S.openProject;const p=P(id);
  if(!p){S.openProject=null;el.hidden=true;el.innerHTML='';lockScroll();return;}
  const keep=el.querySelector('.drawer');const st=keep?keep.scrollTop:0;
  const ta0=el.querySelector('#rq-text');const draft=ta0?{v:ta0.value,f:document.activeElement===ta0,a:ta0.selectionStart,b:ta0.selectionEnd,pid:S.openProject}:null;
  const g=prog(id),c=catP(p);
  const ts=E(S.tasks).filter(x=>x[1].projectId===id).sort((a,b)=>{
    const o={todo:1,doing:0,review:2,done:3};return (o[a[1].status]??1)-(o[b[1].status]??1)||(a[1].due||'9999').localeCompare(b[1].due||'9999');});
  const evs=E(S.events).filter(x=>x[1].projectId===id&&x[1].date>=TODAY()).sort((a,b)=>(a[1].date+(a[1].start||'')).localeCompare(b[1].date+(b[1].start||''))).slice(0,6);
  el.innerHTML=`<div class="drawer" role="dialog" aria-modal="true" aria-labelledby="d-title">
    <div class="d-head">${codeTag(p)}<span class="tag c-${c}">${CAT[c]}</span>${p.vendor?'<span class="rq-task">委外</span>':''}${statusPill(p)}${smp(p)}<button type="button" class="btn ghost icon" data-act="close-drawer" aria-label="關閉專案詳情">✕</button></div>
    <h2 id="d-title">${esc(p.name)}</h2>
    ${(u=>u&&!isSelf(u)?`<a class="btn primary d-open" href="${esc(u)}" target="_blank" rel="noopener">開啟系統 ↗<span class="d-site">${esc(siteOf(u))}</span></a>`:'')(projUrl(p))}
    <dl class="facts">
      <div><dt>負責人</dt><dd>${esc(p.owner)||'—'}</dd></div>
      <div><dt>優先級</dt><dd>${PRIO[p.priority]||'中'}</dd></div>
      <div><dt>期間</dt><dd>${fmtD(p.start)} → ${fmtD(p.end)}</dd></div>
      <div><dt>截止</dt><dd>${endLabel(p)}</dd></div>
    </dl>
    ${p.desc?`<p class="desc">${esc(p.desc)}</p>`:''}
    <div class="d-prog${reviewOfProject(id).length?' alert':''}">${barHTML(reviewOfProject(id).length?'alert':c,g.pct,g.tpos)}<div class="d-prog-meta"><span>整體進度 <b>${g.pct}%</b></span>${alertPill(reviewOfProject(id))}${g.tpos!==null?`<span>時程已過 ${g.tpos}%</span>`:''}<span class="pill ${g.health[0]}">${g.health[1]}</span>${g.total?'<span>（各任務進度的平均）</span>':'<span>（沒有任務時，以專案設定的進度為準）</span>'}</div></div>
    <div class="d-sec">
      <div class="d-sec-h"><h3>任務<span>${g.done}/${g.total}</span></h3><button type="button" class="btn w-only" data-act="new" data-kind="task" data-project="${esc(id)}">＋ 任務</button></div>
      ${ts.length?ts.map(([tid,x])=>{const di=dueInfo(x),tp=tpct(x);return `<div class="dtask">${ckBtn(tid,x)}<button type="button" class="amain" data-act="edit" data-kind="task" data-id="${esc(tid)}" aria-label="${esc(x.title)}，執行進度 ${tp}%，按一下修改"><b class="${x.status==='done'?'done-t':''}">${esc(x.title)} ${smp(x)}</b><small>${x.assignee?esc(x.assignee)+' · ':''}${di?`<span class="due ${di[0]}">${di[1]}</span>`:'未設到期日'}${(l=>l.length?` · 留言 ${l.length}`:'')(taskReqs(tid))}</small><span class="dt-prog${reviewOfTask(tid).length?' alert':''}">${miniBar(reviewOfTask(tid).length?'alert':c,tp)}<em>${tp}%</em>${alertPill(reviewOfTask(tid))}</span></button><span class="pill ${x.status==='done'?'ok':x.status==='review'?'warn':x.status==='doing'?'info':''}">${TLABEL[x.status]||'待辦'}</span></div>`;}).join(''):'<p class="muted">還沒有任務。把專案拆成幾個具體步驟，每個任務有自己的進度，專案進度會自動平均。</p>'}
    </div>
    <div class="d-sec">
      <div class="d-sec-h"><h3>接下來的行程</h3><button type="button" class="btn w-only" data-act="new" data-kind="event" data-project="${esc(id)}">＋ 行程</button></div>
      ${evs.length?evs.map(([eid,e])=>`<button type="button" class="dpi c-${catE(e)}" data-act="edit" data-kind="event" data-id="${esc(eid)}"><span class="dpi-t">${mdw(e.date)}</span><span class="dpi-m"><b class="${evDone(e)?'done-t':''}">${esc(e.title)}</b><small>${e.start?esc(e.start)+' · ':''}${evMeta(e)}</small></span></button>`).join(''):'<p class="muted">沒有排定的行程。</p>'}
    </div>
    <div class="d-sec">
      <div class="d-sec-h"><h3>${p.vendor?'跟委外工程師討論的事項':'給 Claude 的留言'}</h3>${p.vendor?`<button type="button" class="btn" data-act="vendor-list" data-id="${esc(id)}">工程師討論清單</button>`:''}</div>
      <p class="muted rq-hint">${p.vendor?VENDOR_HINT+'只針對某個任務（頁面）的話，點上面那個任務，在任務視窗下方留言。':'送出後會直接交給 Claude 處理，不用打開專案。Claude 收到後會在這裡回覆（電腦上的 Claude 要開著）；改好會先附 demo 截圖，你按「核准上線」才會上線。只針對某個任務的話，點上面那個任務，在任務視窗下方留言。'}</p>
      ${liveReqs(id).map(x=>reqHTML(x,true)).join('')}
      ${doneReqsHTML('p:'+id,doneReqsOfProject(id),true)}
      ${composerHTML('p:'+id,'rq-text',p.vendor?'例如：整個入口網站的登入很慢（附截圖）':'例如：首頁的表格加一欄「負責人」',`<button type="button" class="btn primary" data-act="req-send" data-id="${esc(id)}">送出留言</button>`)}
    </div>
    ${p.updatedBy?`<p class="muted" style="font-size:12px">最後更新：${esc(p.updatedBy)}${p.updatedAt?' · '+esc(new Date(p.updatedAt).toLocaleString('zh-TW',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})):''}</p>`:''}
    <div class="d-foot w-only"><button type="button" class="btn" data-act="edit" data-kind="project" data-id="${esc(id)}">編輯專案</button></div>
  </div>`;
  el.hidden=false;
  const nd=el.querySelector('.drawer');if(nd)nd.scrollTop=st;
  const ta1=el.querySelector('#rq-text');
  if(ta1&&draft&&draft.pid===id){ta1.value=draft.v;if(draft.f){ta1.focus({preventScroll:true});try{ta1.setSelectionRange(draft.a,draft.b);}catch(e){}}}
  loadImgs();
  lockScroll();
}

/* ================= forms ================= */
let M=null;
function projOptions(sel){
  return `<option value="">（不指定專案）</option>`+E(S.projects).sort((a,b)=>(a[1].code||'').localeCompare(b[1].code||'')).map(([id,p])=>`<option value="${esc(id)}"${id===sel?' selected':''}>${esc(p.code)} ${esc(p.name)}${p.status==='done'?'（已完成）':''}</option>`).join('');
}
const optList=(pairs,sel)=>pairs.map(([v,l])=>`<option value="${v}"${v===sel?' selected':''}>${l}</option>`).join('');
function defaults(kind,o){
  if(kind==='event')return {title:'',type:S.cat==='wh'?'inbound':S.cat==='it'?'it':'meeting',date:o.date||(S.view==='calendar'?S.selDay:TODAY()),start:o.allDay?'':(o.start||'09:00'),end:o.allDay?'':(o.end||'10:00'),projectId:o.project||'',location:'',note:''};
  if(kind==='task')return {title:'',projectId:o.project||(S.view==='board'&&P(S.boardProject)?S.boardProject:''),status:'todo',priority:'mid',due:o.date||'',assignee:'',note:'',progress:0};
  if(kind==='link')return {title:'',url:'',category:S.cat==='all'?'gn':S.cat,note:''};
  const cat=S.cat==='all'?'wh':S.cat;
  return {name:'',category:cat,code:nextCode(cat),status:'active',priority:'mid',start:TODAY(),end:'',owner:'',folder:'',url:'',vendor:false,desc:'',progress:0};
}
function formHTML(kind,d,isEdit){
  const ro=!S.canWrite;
  let title,body;
  if(kind==='event'&&isLinked(d)){
    title='交接看板的任務';
    body=`<div class="full hbx" id="hbx">${hbBox(d)}</div>
      <p class="full hbx-own">我的安排（只存在整合中心，不會傳回看板）</p>
      <label>類型<select name="type" id="f-type">${optList(Object.entries(ETYPE).map(([k,v])=>[k,v[0]]),d.type)}</select></label>
      <label>關聯專案<select name="projectId" id="f-proj">${projOptions(d.projectId)}</select></label>
      <label>開始時間<input type="time" name="start" id="f-start" value="${esc(d.start)}"></label>
      <label>結束時間<input type="time" name="end" id="f-end" value="${esc(d.end)}"></label>
      <label class="full">地點／儲位<input name="location" id="f-loc" maxlength="60" value="${esc(d.location)}" placeholder="例如：A 區收貨月台、機房"></label>
      <label class="full">我的備註<textarea name="memo" id="f-memo" maxlength="1000">${esc(d.memo)}</textarea></label>`;
  }else if(kind==='event'){
    title=isEdit?'編輯行程':'新增行程';
    body=`<label class="full"><span>行程名稱 <span class="req">*</span></span><input name="title" id="f-title" maxlength="80" value="${esc(d.title)}" placeholder="例如：供應商 A 進貨驗收" required></label>
      <label>類型<select name="type" id="f-type">${optList(Object.entries(ETYPE).map(([k,v])=>[k,v[0]]),d.type)}</select></label>
      <label><span>日期 <span class="req">*</span></span><input type="date" name="date" id="f-date" value="${esc(d.date)}" required></label>
      <label>開始時間<input type="time" name="start" id="f-start" value="${esc(d.start)}"></label>
      <label>結束時間<input type="time" name="end" id="f-end" value="${esc(d.end)}"></label>
      <label class="full">關聯專案<select name="projectId" id="f-proj">${projOptions(d.projectId)}</select></label>
      <label class="full">地點／儲位<input name="location" id="f-loc" maxlength="60" value="${esc(d.location)}" placeholder="例如：A 區收貨月台、機房"></label>
      <label class="full">備註<textarea name="note" id="f-note" maxlength="1000">${esc(d.note)}</textarea></label>
      ${isEdit?`<label class="full chk"><input type="checkbox" name="done" id="f-done"${evDone(d)?' checked':''}><span>已完成</span></label>`:''}`;
  }else if(kind==='task'){
    title=isEdit?'編輯任務':'新增任務';
    body=`<label class="full"><span>任務名稱 <span class="req">*</span></span><input name="title" id="f-title" maxlength="100" value="${esc(d.title)}" placeholder="例如：完成 A 區儲位條碼張貼" required></label>
      <label class="full">所屬專案<select name="projectId" id="f-proj">${projOptions(d.projectId)}</select></label>
      <label>狀態<select name="status" id="f-status">${optList(TSTATUS,d.status||'todo')}</select></label>
      <label>優先級<select name="priority" id="f-prio">${optList([['high','高'],['mid','中'],['low','低']],d.priority||'mid')}</select></label>
      <label>到期日<input type="date" name="due" id="f-due" value="${esc(d.due)}"></label>
      <label>負責人<input name="assignee" id="f-who" maxlength="30" value="${esc(d.assignee)}" placeholder="姓名"></label>
      ${(tp=>`<label class="full">執行進度 <output id="f-tprog-out">${tp}%</output><input type="range" name="progress" id="f-tprog" min="0" max="100" step="5" value="${tp}"><span class="hint">這個任務自己做到幾 %。狀態選「已完成」一律算 100%；專案進度是所有任務進度的平均。</span></label>`)(Math.max(0,Math.min(100,Math.round(+d.progress||0))))}
      <label class="full">備註<textarea name="note" id="f-note" maxlength="1000">${esc(d.note)}</textarea></label>`;
  }else if(kind==='link'){
    title=isEdit?'編輯連結':'新增連結';
    body=`<label class="full"><span>名稱 <span class="req">*</span></span><input name="title" id="f-title" maxlength="60" value="${esc(d.title)}" placeholder="例如：夥伴交接看板" required></label>
      <label class="full"><span>網址 <span class="req">*</span></span><input type="url" name="url" id="f-url" maxlength="600" value="${esc(d.url)}" placeholder="https://…" required style="font-family:var(--f-mono)"></label>
      <label>類別<select name="category" id="f-lcat">${optList([['wh','倉儲'],['it','IT'],['gn','綜合']],d.category||'gn')}</select></label>
      <label class="full">說明<textarea name="note" id="f-note" maxlength="300" placeholder="這個系統是做什麼用的">${esc(d.note)}</textarea></label>`;
  }else{
    title=isEdit?'編輯專案':'新增專案';
    body=`<label class="full"><span>專案名稱 <span class="req">*</span></span><input name="name" id="f-title" maxlength="60" value="${esc(d.name)}" placeholder="例如：2026 年終盤點" required></label>
      <label>類別<select name="category" id="f-cat">${optList([['wh','倉儲'],['it','IT'],['gn','綜合']],d.category||'wh')}</select></label>
      <label>專案代碼<input name="code" id="f-code" maxlength="16" value="${esc(d.code)}" data-auto="${isEdit?'0':'1'}" style="font-family:var(--f-mono)"></label>
      <label>狀態<select name="status" id="f-status">${optList([['plan','規劃中'],['active','進行中'],['hold','暫停'],['done','已完成']],d.status||'active')}</select></label>
      <label>優先級<select name="priority" id="f-prio">${optList([['high','高'],['mid','中'],['low','低']],d.priority||'mid')}</select></label>
      <label>開始日<input type="date" name="start" id="f-start" value="${esc(d.start)}"></label>
      <label>截止日<input type="date" name="end" id="f-end" value="${esc(d.end)}"></label>
      <label class="full">負責人<input name="owner" id="f-owner" maxlength="30" value="${esc(d.owner)}" placeholder="姓名"></label>
      <label class="full">資料夾（Claude 用來對應這個專案）<input name="folder" id="f-folder" maxlength="260" value="${esc(d.folder||projFolder(d))}" placeholder="例如：D:\\AI\\採購工作看板App" style="font-family:var(--f-mono)"></label>
      <label class="full">系統網址（「入口」頁的連結）<input type="url" name="url" id="f-url" maxlength="600" value="${esc(d.url||projUrl(d))}" placeholder="例如：https://cheesedukead4.github.io/cheeseduke-fefo/" style="font-family:var(--f-mono)"></label>
      <label class="full chk"><input type="checkbox" name="vendor" id="f-vendor"${d.vendor?' checked':''}><span>委外工程師負責：留言由 Claude 整理成「給工程師的討論重點」，不直接修改系統</span></label>
      <label class="full">說明<textarea name="desc" id="f-desc" maxlength="2000" placeholder="目標、範圍、注意事項">${esc(d.desc)}</textarea></label>
      <label class="full">手動進度 <output id="f-prog-out">${Math.round(+d.progress||0)}%</output><input type="range" name="progress" id="f-prog" min="0" max="100" step="5" value="${Math.round(+d.progress||0)}"><span class="hint">專案底下有任務時，進度會改用所有任務進度的平均自動計算。</span></label>`;
  }
  const del=isEdit&&!ro&&!(kind==='event'&&isLinked(d))?`<button type="button" class="btn danger" data-act="del">刪除</button>`:'';
  const who=isEdit&&d.updatedBy?`<p class="muted" style="font-size:12px;margin-top:8px">最後更新：${esc(d.updatedBy)}${d.updatedAt?' · '+esc(new Date(d.updatedAt).toLocaleString('zh-TW',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})):''}</p>`:'';
  return `<form id="m-form" novalidate>
    <h2 id="m-title">${title}${smp(d)}</h2>${kind==='event'&&!isEdit&&hbMay()?asSeg('event'):''}
    <fieldset style="border:0;padding:0;margin:0"${ro?' disabled':''}><div class="fgrid">${body}</div></fieldset>
    ${who}<p class="ferr" id="ferr" role="alert"></p>
    <div class="m-foot">${del}<span class="sp"></span><button type="button" class="btn" data-act="close-modal">${ro?'關閉':'取消'}</button>${ro?'':'<button type="submit" class="btn primary" id="f-save">儲存</button>'}</div>
  </form>`;
}
function openForm(kind,id,o){
  const coll=COLL[kind];if(!coll)return;
  if(id&&!S[coll][id]){toast('這筆資料已被刪除');return;}
  if(!id&&!S.canWrite)return;
  M={kind,id:id||null,opener:document.activeElement};HB.later=false;
  const d=id?Object.assign({},S[coll][id]):Object.assign(defaults(kind,o||{}),o&&o.keep);
  $('#sheet').innerHTML=formHTML(kind,d,!!id)+(kind==='task'&&id?taskReqSection(id):'');
  if(kind==='task'&&id)loadImgs();
  $('#modal').hidden=false;lockScroll();
  setTimeout(()=>{const f=$('#f-title');if(f){f.focus();if(!id)f.select();}},0);
}
function closeModal(){
  const op=M&&M.opener;M=null;pendingImport=null;$('#modal').hidden=true;$('#sheet').innerHTML='';$('#sheet').classList.remove('wide');document.body.classList.remove('print-sheet');lockScroll();
  if(op&&op.isConnected)try{op.focus();}catch(e){}
}
function lockScroll(){document.body.classList.toggle('locked',!$('#modal').hidden||!$('#drawer').hidden);}

async function submitForm(form){
  if(!M)return;
  if(M.kind==='user')return submitUser(form);
  if(M.kind==='import')return doImport();
  if(M.kind==='reqrevise')return submitRevise(form);
  if(M.kind==='reqreject')return submitReject();
  if(M.kind==='guide')return doGuideImport();
  if(M.kind==='assign')return submitAssign(form);
  if(!S.canWrite)return;
  const f=new FormData(form);const v=k=>String(f.get(k)||'').trim();
  const kind=M.kind,coll=COLL[kind],prev=M.id?S[coll][M.id]:null;
  let data,err='';
  if(kind==='event'&&isLinked(prev)){
    data=Object.assign({},prev,{type:ETYPE[v('type')]?v('type'):'other',start:v('start'),end:v('end'),projectId:v('projectId'),location:v('location'),memo:v('memo')});
    if(data.start&&data.end&&data.end<data.start)err='結束時間不能早於開始時間。';
  }else if(kind==='event'){
    data={title:v('title'),type:ETYPE[v('type')]?v('type'):'other',date:v('date'),start:v('start'),end:v('end'),projectId:v('projectId'),location:v('location'),note:v('note')};
    if(f.get('done')==='on'){data.done=true;data.doneAt=(prev&&prev.doneAt)||new Date().toISOString();}else if(prev&&evDone(prev))data.done=false;
    if(!data.title)err='請填寫行程名稱。';else if(!pd(data.date))err='請選擇行程日期。';else if(data.start&&data.end&&data.end<data.start)err='結束時間不能早於開始時間。';
  }else if(kind==='task'){
    data={title:v('title'),projectId:v('projectId'),status:TLABEL[v('status')]?v('status'):'todo',priority:PRIO[v('priority')]?v('priority'):'mid',due:v('due'),assignee:v('assignee'),note:v('note'),progress:Math.max(0,Math.min(100,Math.round(+v('progress')||0)))};
    if(!data.title)err='請填寫任務名稱。';
    // 有進度就是開始做了：待辦自動改成進行中
    if(data.status==='todo'&&data.progress>0)data.status='doing';
    if(data.status==='done')data.doneAt=(prev&&prev.status==='done'&&prev.doneAt)?prev.doneAt:new Date().toISOString();
  }else if(kind==='link'){
    data={title:v('title'),url:v('url'),category:CAT[v('category')]?v('category'):'gn',note:v('note')};
    if(!data.title)err='請填寫名稱。';else if(!okUrl(data.url))err='請填寫正確的網址（https:// 開頭）。';
  }else{
    data={name:v('name'),category:CAT[v('category')]?v('category'):'gn',code:v('code').toUpperCase(),status:PSTATUS[v('status')]?v('status'):'active',priority:PRIO[v('priority')]?v('priority'):'mid',start:v('start'),end:v('end'),owner:v('owner'),folder:v('folder'),url:v('url'),vendor:f.get('vendor')==='on',desc:v('desc'),progress:Math.max(0,Math.min(100,+v('progress')||0))};
    if(!data.code)data.code=nextCode(data.category);
    const dup=E(S.projects).find(([pid,p])=>pid!==M.id&&(p.code||'').toUpperCase()===data.code);
    if(!data.name)err='請填寫專案名稱。';else if(data.start&&data.end&&data.end<data.start)err='截止日不能早於開始日。';else if(data.url&&!okUrl(data.url))err='系統網址要以 https:// 或 http:// 開頭。';else if(dup)err=`代碼 ${data.code} 已被「${dup[1].name}」使用，請換一個。`;
  }
  if(err){$('#ferr').textContent=err;return;}
  const nowIso=new Date().toISOString();
  data.createdAt=(prev&&prev.createdAt)||nowIso;data.updatedAt=nowIso;
  if(prev&&prev.createdBy)data.createdBy=prev.createdBy;
  const id=M.id||uid(kind[0]);
  const ok=await put(coll,id,data);
  if(ok){closeModal();toast(prev?'已儲存變更':(kind==='event'?'已新增行程':kind==='task'?'已新增任務':kind==='link'?'已新增連結':'已新增專案'));}
}
async function deleteCurrent(){
  if(!M||!M.id)return;
  const {kind,id}=M,coll=COLL[kind];
  if(kind==='project'){
    const tids=E(S.tasks).filter(([,t])=>t.projectId===id).map(([tid])=>tid);
    if(tids.length&&canEdit())ST.removeMany('tasks',tids);
    if(S.openProject===id)S.openProject=null;
  }
  const ok=await drop(coll,id);
  if(ok){closeModal();renderDrawer();toast('已刪除');}
}
function arm(btn,label,fn){
  if(btn.dataset.armed){fn();return;}
  const old=btn.textContent;btn.dataset.armed='1';btn.textContent=label;btn.classList.add('armed');
  setTimeout(()=>{if(btn.isConnected){delete btn.dataset.armed;btn.textContent=old;btn.classList.remove('armed');}},4000);
}

/* ---------- 給 Claude 的留言 ---------- */
// tid 有值：針對任務的留言（任務視窗裡的留言框）
function sendReq(pid,tid){
  const ta=$(tid?'#trq-text':'#rq-text');const t=(ta&&ta.value||'').trim();
  const k=tid?'t:'+tid:'p:'+pid;
  if(!t&&!pendOf(k).length){toast('請先寫留言內容或加入圖片');if(ta)ta.focus();return;}
  const iso=new Date().toISOString(),task=tid?S.tasks[tid]:null;
  if(tid&&!task){toast('這個任務已被刪除');return;}
  const images=takePend(k);if(!images)return;
  const projectId=pid||(task&&task.projectId)||'',vend=!!(P(projectId)||{}).vendor;
  const rec={projectId,text:t,status:'open',replies:[],createdAt:iso,updatedAt:iso};
  if(images.length)rec.images=images;
  if(vend)rec.vendor=true;
  if(task){
    rec.taskId=tid;rec.taskTitle=task.title;
    const m=/https?:\/\/[^\s<>"']+/.exec(task.note||'');if(m)rec.taskUrl=m[0];   // 頁面網址（Claude 整理討論重點時用）
  }
  put('requests',uid('r'),rec);
  if(ta)ta.value='';refreshPend(k);
  toast(vend?'已送出，Claude 會整理成給工程師的討論重點（幾分鐘內在這裡回覆）':'已送出，Claude 會直接收到並開始處理（約 1 分鐘內在這裡回覆）');
}
function setReq(id,patch,msg){
  const r=S.requests[id];if(!r)return;
  put('requests',id,Object.assign({},r,patch,{updatedAt:new Date().toISOString()}));
  if(msg)toast(msg);
}
/* ---------- 委外事項的驗收：工程師做好 → 照驗收清單逐項確認 → 驗收通過（結案）或不通過（退回工程師） ---------- */
// 驗收清單＝討論重點裡「【驗收標準】」的每一條；舊的重點沒有這段時，用「【希望的結果】」
function acceptItems(r){
  const b=String(r.brief||''),sec=name=>{const m=new RegExp('【'+name+'】([\\s\\S]*?)(?=\\n\\s*【|$)').exec(b);return m?m[1]:'';};
  const pick=src=>src.split('\n').map(l=>/^\s*(?:\d+\s*[.、．)）]|[-・•])\s*(.+)$/.exec(l)).filter(Boolean).map(m=>m[1].trim());
  const a=pick(sec('驗收標準'));return a.length?a:pick(sec('希望的結果'));
}
const hasAcceptStd=r=>/【驗收標準】/.test(String(r.brief||''));
function acceptHTML(id,r){
  if(r.status!=='accept'&&r.status!=='done')return '';
  const items=acceptItems(r),ck=r.acceptChecks||[],edit=r.status==='accept';
  const ok=items.filter((_,i)=>ck[i]).length;
  const rows=items.length?items.map((t,i)=>`<li><label class="acc-row"><input type="checkbox" data-act="acc-check" data-id="${esc(id)}" data-i="${i}"${ck[i]?' checked':''}${edit&&S.canWrite?'':' disabled'}><span>${esc(t)}</span></label></li>`).join(''):'<li class="muted">討論重點裡沒有列出驗收標準，請照「希望的結果」逐項確認。</li>';
  const head=r.status==='done'?`驗收通過<span class="muted"> · ${esc(r.acceptedBy||'')} ${whenTxt(r.acceptedAt)}（${ok}／${items.length} 項符合）</span>`:`驗收清單 <span class="muted">${ok}／${items.length} 項符合${hasAcceptStd(r)?'':'（取自「希望的結果」）'}</span>`;
  return `<div class="acc${r.status==='done'?' acc-done':''}"><div class="acc-h"><b>${head}</b></div>${edit?'<p class="muted acc-tip">到系統上實際操作，符合的打勾；全部符合才能按「驗收通過」。</p>':''}<ol class="acc-list">${rows}</ol></div>`;
}
function accActs(id,r){
  if(r.status==='dev')return `<button type="button" class="btn primary" data-act="req-dev-done" data-id="${esc(id)}">工程師已完成，開始驗收</button>`;
  if(r.status==='accept')return `<button type="button" class="btn primary" data-act="req-accept" data-id="${esc(id)}">驗收通過</button><button type="button" class="btn" data-act="req-reject" data-id="${esc(id)}">驗收不通過</button>`;
  return '';
}
function toggleAccept(id,i,on){
  const r=S.requests[id];if(!r||r.status!=='accept')return;
  const ck=(r.acceptChecks||[]).slice();ck[i]=!!on;
  for(let k=0;k<ck.length;k++)if(ck[k]==null)ck[k]=false;
  setReq(id,{acceptChecks:ck});
}
function acceptPass(btn,id){
  const r=S.requests[id];if(!r)return;
  const items=acceptItems(r),ck=r.acceptChecks||[],left=items.filter((_,i)=>!ck[i]).length;
  if(left){toast(`還有 ${left} 項沒勾。全部確認符合才能驗收通過；有不符合的請按「驗收不通過」。`);return;}
  arm(btn,'再按一次確認驗收通過',()=>setReq(id,{status:'done',acceptedAt:new Date().toISOString(),acceptedBy:myName()},'驗收通過，這項已結案'));
}
function openReject(id){
  const r=S.requests[id];if(!r)return;
  M={kind:'reqreject',id,opener:document.activeElement};
  const items=acceptItems(r),ck=r.acceptChecks||[],bad=items.filter((_,i)=>!ck[i]);
  $('#sheet').innerHTML=`<form id="m-form" novalidate>
    <h2 id="m-title">驗收不通過</h2>
    <p class="muted" style="margin-bottom:10px">寫清楚哪一條不符合、你怎麼操作、看到什麼（最好附截圖）。送出後退回「工程師處理中」，原因會記在留言裡，方便轉給工程師。</p>
    ${bad.length?`<p style="margin-bottom:6px">還沒勾的項目：</p><ul class="acc-bad">${bad.map(t=>`<li>${esc(t)}</li>`).join('')}</ul>`:''}
    <p style="font-weight:500;margin:8px 0 6px">不通過的原因 <span class="req">*</span></p>
    ${composerHTML('j:'+id,'f-title','例如：第 2 條，入貨單拍照後金額沒有自動核對，畫面停在…','')}
    <p class="ferr" id="ferr" role="alert"></p>
    <div class="m-foot"><span class="sp"></span><button type="button" class="btn" data-act="close-modal">取消</button><button type="submit" class="btn danger" id="f-save">退回工程師</button></div>
  </form>`;
  $('#modal').hidden=false;lockScroll();
  setTimeout(()=>{const f=$('#f-title');if(f)f.focus();},0);
}
function submitReject(){
  const r=S.requests[M.id],ta=$('#f-title'),t=String((ta&&ta.value)||'').trim(),k='j:'+M.id;
  if(!t){$('#ferr').textContent='請寫不通過的原因。';return;}
  if(!r){closeModal();return;}
  const images=takePend(k);if(!images)return;
  const reply={id:uid('c'),by:myName(),text:'驗收不通過：'+t,at:new Date().toISOString(),kind:'reject'};if(images.length)reply.images=images;
  setReq(M.id,{replies:(r.replies||[]).concat([reply]),status:'dev',acceptChecks:[]},'已退回「工程師處理中」，原因記在留言裡');
  closeModal();
}
function openRevise(id){
  if(!S.requests[id])return;
  M={kind:'reqrevise',id,opener:document.activeElement};
  const vend=isVendorReq(S.requests[id]);
  $('#sheet').innerHTML=`<form id="m-form" novalidate>
    <h2 id="m-title">${vend?'要補充或修改什麼？':'還要修改什麼？'}</h2>
    <p class="muted" style="margin-bottom:10px">原本的留言：${esc(S.requests[id].text||'（只有圖片）')}</p>
    <p style="font-weight:500;margin-bottom:6px">補充說明 <span class="req">*</span></p>
    ${composerHTML('r:'+id,'f-title',vend?'例如：重點裡第 2 點不對，應該是…（可以附圖）':'例如：按鈕再大一點，手機上也要看得到','')}
    <p class="ferr" id="ferr" role="alert"></p>
    <div class="m-foot"><span class="sp"></span><button type="button" class="btn" data-act="close-modal">取消</button><button type="submit" class="btn primary" id="f-save">送出</button></div>
  </form>`;
  $('#modal').hidden=false;lockScroll();
  setTimeout(()=>{const f=$('#f-title');if(f)f.focus();},0);
}
function submitRevise(form){
  const r=S.requests[M.id],ta=$('#f-title'),t=String((ta&&ta.value)||'').trim(),k='r:'+M.id;
  if(!t&&!pendOf(k).length){$('#ferr').textContent='請寫要修改的地方，或加入圖片。';return;}
  if(!r){closeModal();return;}
  const images=takePend(k);if(!images)return;
  const reply={id:uid('c'),by:myName(),text:t,at:new Date().toISOString()};if(images.length)reply.images=images;
  const replies=(r.replies||[]).concat([reply]);
  setReq(M.id,{replies,status:'open'},isVendorReq(r)?'已送出，Claude 會照補充更新討論重點':'已送出，Claude 會直接收到並再修改');
  closeModal();
}

/* ---------- 工程師討論清單（委外專案）：依任務（頁面）整理，可以列印或複製 ---------- */
const VL_FILTER={open:['還沒討論',s=>s==='open'||s==='review'||s==='approved'],dev:['工程師處理中',s=>s==='dev'],accept:['待驗收',s=>s==='accept'],done:['已結案',s=>s==='done'],all:['全部',()=>true]};
const urlIn=s=>{const m=/https?:\/\/[^\s<>"']+/.exec(s||'');return m?m[0]:'';};
function vlGroups(pid){
  const f=(VL_FILTER[S.vlFilter]||VL_FILTER.open)[1];
  const reqs=E(S.requests).filter(([,r])=>r.projectId===pid&&r.status!=='closed'&&f(r.status));
  const order={accept:0,review:1,approved:2,open:3,dev:4,done:5};
  const groups=[];
  const tasks=E(S.tasks).filter(([,t])=>t.projectId===pid).sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
  for(const [tid,t] of tasks){
    const items=reqs.filter(([,r])=>r.taskId===tid).sort((a,b)=>(order[a[1].status]??9)-(order[b[1].status]??9)||(a[1].createdAt||'').localeCompare(b[1].createdAt||''));
    if(items.length)groups.push({title:t.title,url:urlIn(t.note),pct:tpct(t),items});
  }
  const rest=reqs.filter(([,r])=>!r.taskId||!S.tasks[r.taskId]);
  if(rest.length)groups.push({title:'整個專案／其他',url:'',pct:null,items:rest});
  return groups;
}
function vlBody(pid){
  const gs=vlGroups(pid);
  if(!gs.length)return `<p class="empty">${S.vlFilter==='open'?'目前沒有要跟工程師討論的事項。在任務視窗下方留言，Claude 整理後會出現在這裡。':`目前沒有「${(VL_FILTER[S.vlFilter]||VL_FILTER.all)[0]}」的事項。`}</p>`;
  let n=0;
  return gs.map(g=>`<section class="vl-grp"><h3>${esc(g.title)}${g.pct!==null?`<span class="muted">執行進度 ${g.pct}%</span>`:''}</h3>${g.url?`<p class="vl-url">${esc(g.url)}</p>`:''}
    ${g.items.map(([id,r])=>{n++;const st=reqLabel(r);
      return `<article class="vl-item"><div class="vl-h"><b>${n}.</b><span class="pill ${st[1]}">${st[0]}</span><span class="muted">${esc(r.createdBy||'')} · ${whenTxt(r.createdAt)}</span></div>
        ${r.brief?`<div class="vl-brief">${esc(r.brief)}</div><p class="vl-orig"><span class="muted">原始留言：</span>${esc(r.text||'（只有圖片）')}</p>`:`<div class="vl-brief vl-raw"><span class="muted">（Claude 還沒整理）</span>\n${esc(r.text||'（只有圖片）')}</div>`}
        ${acceptHTML(id,r)}${(r.replies||[]).filter(c=>c.kind==='reject').map(c=>`<p class="vl-reject"><b>${esc(c.by||'')}</b> <span class="muted">${whenTxt(c.at)}</span> ${esc(c.text||'')}</p>`).join('')}
        ${imgsHTML((r.images||[]).concat(...(r.replies||[]).filter(c=>c.by!=='Claude').map(c=>c.images||[])))}
        ${vlActs(id,r)}
      </article>`;}).join('')}</section>`).join('');
}
// 清單上直接確認／標記已討論；「打開留言」回到任務視窗看完整對話
function vlActs(id,r){
  let a='';
  if(r.status==='review')a=`<button type="button" class="btn primary" data-act="req-approve" data-id="${esc(id)}">確認，列入討論清單</button><button type="button" class="btn" data-act="req-revise" data-id="${esc(id)}">還要修改</button>`;
  else if(r.status==='approved')a=`<button type="button" class="btn primary" data-act="req-discussed" data-id="${esc(id)}">已跟工程師討論</button><button type="button" class="btn" data-act="req-revise" data-id="${esc(id)}">補充</button>`;
  else if(r.status==='open')a=`<span class="muted" style="font-size:12.5px">等待 Claude 整理…</span>`;
  else if(r.status==='dev'||r.status==='accept')a=accActs(id,r);
  const open=r.taskId&&S.tasks[r.taskId]?`<button type="button" class="linkbtn" data-act="edit" data-kind="task" data-id="${esc(r.taskId)}">打開留言</button>`:`<button type="button" class="linkbtn" data-act="open-project" data-id="${esc(r.projectId)}">打開專案</button>`;
  return `<div class="vl-acts no-print w-only">${a}<span class="sp"></span>${open}</div>`;
}
/* ---------- 「工程師討論」分頁：所有委外專案要跟工程師討論的事項 ---------- */
const vendorProjects=()=>E(S.projects).filter(([,p])=>p.vendor).sort((a,b)=>(a[1].code||'').localeCompare(b[1].code||''));
const vendorReqs=()=>E(S.requests).filter(([,r])=>r.status!=='closed'&&isVendorReq(r));
function vVendor(){
  if(!VL_FILTER[S.vlFilter])S.vlFilter='open';
  const vps=vendorProjects(),all=vendorReqs(),n=s=>all.filter(x=>x[1].status===s).length;
  const seg=`<div class="seg" role="group" aria-label="篩選">${Object.entries(VL_FILTER).map(([k,[l]])=>`<button type="button" data-act="vl-filter" data-status="${k}" aria-pressed="${S.vlFilter===k}">${l}</button>`).join('')}</div>`;
  const head=`<section class="vhead"><div><p class="eyebrow">工程師討論</p><h1>要跟委外工程師討論的事項<small>${TODAY().replace(/-/g,'/')}</small></h1></div>
    <div class="vtools no-print">${seg}<button type="button" class="btn" data-act="vl-copy">複製文字</button><button type="button" class="btn" data-act="vl-print">列印／存成 PDF</button></div></section>`;
  if(!vps.length)return head+statusBanner()+`<section class="panel"><p class="empty">還沒有委外工程師負責的專案。到「專案」打開專案，按「編輯專案」勾選「委外工程師負責」，那個專案的留言就會整理到這裡。</p></section>`;
  const sum=`<section class="vv-sum">
    <div class="kpi${n('review')?' alert':''}"><span class="kl">已整理，待你確認</span><b class="kn">${n('review')}</b></div>
    <div class="kpi"><span class="kl">待跟工程師討論</span><b class="kn">${n('approved')}</b></div>
    <div class="kpi"><span class="kl">工程師處理中</span><b class="kn">${n('dev')}</b></div>
    <div class="kpi${n('accept')?' alert':''}"><span class="kl">待驗收</span><b class="kn">${n('accept')}</b></div>
    <div class="kpi"><span class="kl">已驗收，結案</span><b class="kn">${n('done')}</b></div>
    <div class="kpi"><span class="kl">Claude 整理中</span><b class="kn">${n('open')}</b></div>
  </section>
  <p class="muted vv-note no-print">怎麼用：在專案的任務視窗下方留言（可以貼截圖）→ Claude 整理成討論重點 →「確認，列入討論清單」→ 跟工程師討論完按「已跟工程師討論」→ 工程師做好後按「工程師已完成，開始驗收」→ 照驗收清單到系統上逐項確認，全部符合按「驗收通過」（結案），有不符合的按「驗收不通過」寫原因（退回工程師）。資料存在整合中心的雲端資料（每天自動備份），圖片存在雲端硬碟「留言截圖」。</p>`;
  const body=vps.map(([pid,p])=>{const u=projUrl(p);
    return `<section class="panel vv-proj"><div class="ph"><h3>${codeTag(p)} ${esc(p.name)}</h3>${u?`<a class="btn ghost no-print" href="${esc(u)}" target="_blank" rel="noopener">開啟系統 ↗</a>`:''}</div><div class="vv-body">${vlBody(pid)}</div></section>`;}).join('');
  return head+statusBanner()+sum+body;
}
function vlText(pid){
  const p=P(pid)||{},gs=vlGroups(pid);let n=0;
  const lines=[`【工程師討論清單】${p.name||''}（${TODAY().replace(/-/g,'/')}，${VL_FILTER[S.vlFilter||'open'][0]}）`];
  for(const g of gs){
    lines.push('',`■ ${g.title}${g.pct!==null?`（執行進度 ${g.pct}%）`:''}${g.url?' '+g.url:''}`);
    for(const [,r] of g.items){
      n++;const imgs=(r.images||[]).length+(r.replies||[]).filter(c=>c.by!=='Claude').reduce((s,c)=>s+(c.images||[]).length,0);
      lines.push(`${n}.〔${reqLabel(r)[0]}〕`,r.brief||r.text||'（只有圖片）');
      if(r.status==='accept'||r.status==='done'){const it=acceptItems(r),ck=r.acceptChecks||[];lines.push(r.status==='done'?`驗收通過（${r.acceptedBy||''} ${whenTxt(r.acceptedAt)}）`:'驗收中：');it.forEach((t,i)=>lines.push(`  ${ck[i]?'☑':'☐'} ${t}`));}
      (r.replies||[]).filter(c=>c.kind==='reject').forEach(c=>lines.push(`  ${c.text}（${c.by||''} ${whenTxt(c.at)}）`));
      if(imgs)lines.push(`（附圖 ${imgs} 張，在倉儲 IT 整合中心看）`);
    }
  }
  return lines.join('\n');
}
function openVendorList(pid){
  const p=P(pid);if(!p)return;
  if(!VL_FILTER[S.vlFilter])S.vlFilter='open';
  M={kind:'vlist',id:pid,opener:document.activeElement};
  $('#sheet').classList.add('wide');document.body.classList.add('print-sheet');
  $('#sheet').innerHTML=`<h2 id="m-title">工程師討論清單</h2>
    <p class="muted vl-sub">${esc(p.code||'')} ${esc(p.name)} · ${TODAY().replace(/-/g,'/')} 整理</p>
    <div class="vl-tools no-print"><div class="seg" role="group" aria-label="篩選">${Object.entries(VL_FILTER).map(([k,[l]])=>`<button type="button" data-act="vl-filter" data-status="${k}" aria-pressed="${S.vlFilter===k}">${l}</button>`).join('')}</div><span class="sp"></span><button type="button" class="btn" data-act="vl-copy">複製文字</button><button type="button" class="btn" data-act="vl-print">列印／存成 PDF</button><button type="button" class="btn" data-act="close-modal">關閉</button></div>
    <div id="vl-body">${vlBody(pid)}</div>`;
  $('#modal').hidden=false;lockScroll();loadImgs();
}
function vlRefresh(){
  if(!M||M.kind!=='vlist')return;
  const b=$('#vl-body');if(b){b.innerHTML=vlBody(M.id);loadImgs();}
  document.querySelectorAll('[data-act=vl-filter]').forEach(x=>x.setAttribute('aria-pressed',String(x.dataset.status===S.vlFilter)));
}
async function vlCopy(){
  // 專案的討論清單視窗：只複製這個專案；「工程師討論」分頁：所有委外專案
  const txt=M&&M.kind==='vlist'?vlText(M.id):vendorProjects().map(([pid])=>vlText(pid)).join('\n\n');
  if(!txt)return;
  try{await navigator.clipboard.writeText(txt);toast('已複製，可以貼到 LINE 或 Email 給工程師');}
  catch(e){toast('複製失敗，請改用「列印／存成 PDF」');}
}

/* ================= actions ================= */
function setStatus(id,status){
  const t=S.tasks[id];if(!t||!S.canWrite||(t.status||'todo')===status)return;
  const n=Object.assign({},t,{status,updatedAt:new Date().toISOString()});
  if(status==='done')n.doneAt=new Date().toISOString();else delete n.doneAt;
  put('tasks',id,n);
}
function toggleTask(id){const t=S.tasks[id];if(t)setStatus(id,t.status==='done'?'todo':'done');}
/* ================= 操作指南（各系統操作說明書，存在雲端 guides，一章一筆） ================= */
// 管理員按「匯入說明書」：選從 Claude 文件匯出的 Markdown（.md）或直接貼上，每個「## 標題」是一章，整份取代。
// Markdown 只支援說明書用到的格式：### / #### 小標、段落、1. 編號清單、- 項目清單、表格、**粗體**、`程式字`、網址自動變連結、
// 單獨一行的圖片 ![說明](gimg:檔案id)（截圖存在雲端硬碟「操作指南圖片」，登入後用 guideImg 讀，讀過的存在這台裝置的 IndexedDB）。
const guideList=()=>Object.values(S.guides).filter(g=>g&&g.title).sort((a,b)=>(a.order||0)-(b.order||0));
function curGuide(list){list=list||guideList();return list.find(g=>g.id===S.guideCh)||list[0]||null;}
function setGuideCh(id){S.guideCh=id;try{localStorage.setItem(LS_GUIDE,id);}catch(e){}}
// 章的 id 用標題算（重新匯入後，書籤和入口頁的「操作說明」連結還是對得到）
function guideId(title,used){let h=5381;for(const c of title)h=((h*33)^c.codePointAt(0))>>>0;let id='gd'+h.toString(36),n=2;while(used.has(id))id='gd'+h.toString(36)+'-'+(n++);used.add(id);return id;}
function parseGuideMd(text){
  const lines=String(text||'').replace(/^﻿/,'').replace(/\r\n?/g,'\n').split('\n');
  let docTitle='',cur=null;const chs=[];
  for(const ln of lines){
    const h2=/^##\s+(.+?)\s*#*\s*$/.exec(ln);
    if(h2){cur={title:h2[1].trim(),lines:[]};chs.push(cur);continue;}
    const h1=/^#\s+(.+?)\s*#*\s*$/.exec(ln);
    if(h1&&!cur){docTitle=h1[1].trim();continue;}
    if(cur)cur.lines.push(ln);
  }
  return {docTitle,chapters:chs.map(c=>({title:c.title,md:c.lines.join('\n').trim()})).filter(c=>c.title)};
}
const MD_ESC=/\\([!-\/:-@\[-`{-~])/g;
function mdInline(s){
  let t=esc(s);const codes=[];
  t=t.replace(/`([^`]+)`/g,(m,c)=>{codes.push(c);return '\u0000'+(codes.length-1)+'\u0000';});
  t=t.replace(MD_ESC,'$1');
  t=t.replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>');
  t=t.replace(/https?:\/\/[^\s<>"）」，。、；]+/g,u=>{const tail=(/[.,;:!?)]+$/.exec(u)||[''])[0],url=tail?u.slice(0,-tail.length):u;return `<a href="${url}" target="_blank" rel="noopener">${url}</a>${tail}`;});
  return t.replace(/\u0000(\d+)\u0000/g,(m,i)=>`<code>${codes[+i]}</code>`);
}
const GIMG_LINE=/^\s*!\[([^\]]*)\]\(gimg:([A-Za-z0-9_\-]{10,80})\)\s*$/;
// 截圖：src 等畫面出來後才補（loadGuideImgs），快取的 HTML 不含圖片資料
const gimgFig=(id,alt)=>`<figure class="gd-fig"><button type="button" class="gd-img" data-act="req-img" data-id="${esc(id)}" data-title="${esc(alt||'操作畫面')}" aria-label="放大圖片${alt?'：'+esc(alt):''}"><img data-gimg="${esc(id)}" alt="${esc(alt||'操作畫面')}"></button>${alt?`<figcaption>${mdInline(alt)}</figcaption>`:''}</figure>`;
const MD_CACHE=new Map();
function mdBlocks(md,pre){
  const key=pre+'\n'+md;if(MD_CACHE.has(key))return MD_CACHE.get(key);
  const L=String(md||'').split('\n'),isRow=l=>/^\s*\|/.test(l),isSep=l=>/^\s*\|?\s*:?-{3,}/.test(l);
  const cells=l=>{let x=l.trim().replace(/\\\|/g,'\u0001');if(x.startsWith('|'))x=x.slice(1);if(x.endsWith('|'))x=x.slice(0,-1);return x.split('|').map(c=>c.replace(/\u0001/g,'|').trim());};
  const OL=/^\d+[.)]\s+/,UL=/^[-*+]\s+/,HD=/^(#{2,6})\s+(.+?)\s*#*\s*$/;
  let i=0,h='',sec=0;
  while(i<L.length){
    const l=L[i];let m;
    if(!l.trim()){i++;continue;}
    if((m=GIMG_LINE.exec(l))){h+=gimgFig(m[2],m[1]);i++;continue;}
    if((m=HD.exec(l))){sec++;const lv=m[1].length<=3?3:4;h+=`<h${lv} id="gs-${pre}-${sec}" tabindex="-1">${mdInline(m[2])}</h${lv}>`;i++;continue;}
    if(isRow(l)&&i+1<L.length&&isSep(L[i+1])){
      const head=cells(l),rows=[];i+=2;
      while(i<L.length&&isRow(L[i])){rows.push(cells(L[i]));i++;}
      h+=`<div class="gd-tbl" role="region" aria-label="表格" tabindex="0"><table><thead><tr>${head.map(c=>`<th scope="col">${mdInline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(c=>`<td>${mdInline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
      continue;
    }
    if(OL.test(l)||UL.test(l)){
      const ord=OL.test(l),re=ord?OL:UL,start=ord?parseInt(l,10):1,items=[];
      while(i<L.length&&re.test(L[i])){items.push(L[i].replace(re,''));i++;while(i<L.length&&/^\s{2,}\S/.test(L[i])&&!OL.test(L[i].trim())&&!UL.test(L[i].trim())){items[items.length-1]+=' '+L[i].trim();i++;}}
      const tag=ord?'ol':'ul';
      h+=`<${tag}${ord&&start>1?` start="${start}"`:''}>${items.map(x=>`<li>${mdInline(x)}</li>`).join('')}</${tag}>`;
      continue;
    }
    const buf=[];
    while(i<L.length&&L[i].trim()&&!GIMG_LINE.test(L[i])&&!HD.test(L[i])&&!OL.test(L[i])&&!UL.test(L[i])&&!(isRow(L[i])&&i+1<L.length&&isSep(L[i+1]))){buf.push(L[i].trim());i++;}
    if(!buf.length){buf.push(l.trim());i++;}
    const txt=buf.join(' ');
    const cls=/^注意[：:]/.test(txt)?' class="gd-note"':/^\*\*[^*]+\*\*$/.test(txt)?' class="gd-sub"':'';
    h+=`<p${cls}>${mdInline(txt)}</p>`;
  }
  if(MD_CACHE.size>60)MD_CACHE.clear();
  MD_CACHE.set(key,h);return h;
}
// 搜尋：以「小標」為單位；第 0 段是章首（第一個小標之前）
const plainMd=s=>String(s).replace(/!\[[^\]]*\]\([^)]*\)/g,'').replace(/^\s*(\d+[.)]|[-*+])\s+/,'').replace(/^\s*\|?\s*:?-{3,}.*$/,'').replace(/\|/g,' ').replace(/\*\*|`/g,'').replace(MD_ESC,'$1').trim();
const SEC_CACHE=new Map();
function guideSections(g){
  const key=g.id+'\n'+g.md;if(SEC_CACHE.has(key))return SEC_CACHE.get(key);
  const out=[{n:0,title:'',text:''}];let sec=0;
  for(const l of String(g.md||'').split('\n')){
    const m=/^#{2,6}\s+(.+?)\s*#*\s*$/.exec(l);
    if(m){sec++;out.push({n:sec,title:plainMd(m[1]),text:''});continue;}
    const t=plainMd(l);if(t)out[out.length-1].text+=t+'\n';
  }
  if(SEC_CACHE.size>60)SEC_CACHE.clear();
  SEC_CACHE.set(key,out);return out;
}
function guideSearch(terms){
  const res=[];
  for(const g of guideList()){
    const gt=g.title.toLowerCase();
    for(const s of guideSections(g)){
      if(!s.n&&!s.text)continue;
      const own=(s.title+'\n'+s.text).toLowerCase();
      // 每個關鍵字要出現在章名或這一段；只靠章名對到的不算（不然整章每一段都會列出來）
      if(terms.every(t=>own.includes(t)||gt.includes(t))&&terms.some(t=>own.includes(t)))res.push({g,s});
    }
  }
  return res;
}
function hl(text,terms){
  if(!terms.length)return esc(text);
  const re=new RegExp('('+terms.map(t=>t.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')+')','gi');
  return String(text).split(re).map((p,i)=>i%2?`<mark>${esc(p)}</mark>`:esc(p)).join('');
}
function snippet(s,terms){
  const t=s.text.replace(/\s+/g,' ').trim();if(!t)return '';
  const low=t.toLowerCase();let at=-1;
  for(const x of terms){const k=low.indexOf(x);if(k>=0&&(at<0||k<at))at=k;}
  if(at<0)at=0;const a=Math.max(0,at-30),b=Math.min(t.length,at+80);
  return (a>0?'…':'')+hl(t.slice(a,b),terms)+(b<t.length?'…':'');
}
function guideResultsHTML(q){
  const terms=q.toLowerCase().split(/\s+/).filter(Boolean),res=guideSearch(terms);
  if(!res.length)return `<section class="panel"><p class="empty">找不到「${esc(q)}」。換個說法試試，例如按鈕上的字或系統名稱。</p></section>`;
  const shown=res.slice(0,60);
  return `<section class="panel gd-res" aria-label="搜尋結果"><div class="ph"><h3>找到 ${res.length} 處${res.length>shown.length?`（列出前 ${shown.length} 處）`:''}</h3><button type="button" class="linkbtn" data-act="g-clear">清除搜尋</button></div>
    <ul>${shown.map(({g,s})=>`<li><button type="button" class="gd-hit" data-act="g-goto" data-id="${esc(g.id)}" data-sec="${s.n}"><span class="gd-hit-t">${hl(g.title,terms)}${s.n?` <span class="gd-hit-sep" aria-hidden="true">›</span> ${hl(s.title,terms)}`:''}</span>${s.text?`<span class="gd-hit-s">${snippet(s,terms)}</span>`:''}</button></li>`).join('')}</ul></section>`;
}
function guideChapterHTML(g,list){
  const i=list?list.findIndex(x=>x.id===g.id):-1,prev=i>0?list[i-1]:null,next=i>=0&&i<list.length-1?list[i+1]:null;
  const back=list&&S.guideLastQ?`<button type="button" class="linkbtn gd-back no-print" data-act="g-back">← 回到「${esc(S.guideLastQ)}」的搜尋結果</button>`:'';
  const pn=list?`<nav class="gd-pn no-print" aria-label="上一章、下一章">${prev?`<button type="button" class="btn ghost" data-act="g-ch" data-id="${esc(prev.id)}"><span aria-hidden="true">←</span> 上一章：${esc(prev.title)}</button>`:'<span></span>'}${next?`<button type="button" class="btn ghost" data-act="g-ch" data-id="${esc(next.id)}">下一章：${esc(next.title)} <span aria-hidden="true">→</span></button>`:''}</nav>`:'';
  return `<article class="panel gd-doc">${back}<h2 class="gd-h" tabindex="-1">${esc(g.title)}</h2><div class="gd-md">${mdBlocks(g.md,(list?'':'p-')+g.id)}</div>${pn}</article>`;
}
function vGuide(){
  const list=guideList(),g=curGuide(list),q=S.guideQ.trim();
  const upd=list.reduce((m,x)=>x.importedAt&&x.importedAt>m?x.importedAt:m,'');
  const docTitle=(list[0]&&list[0].docTitle)||'各系統操作說明書';
  const tools=`<div class="vtools no-print">
    ${list.length?`<input type="search" class="gd-q" id="g-q" data-act="g-q" placeholder="搜尋功能、按鈕名稱…" aria-label="搜尋操作指南" value="${esc(S.guideQ)}" autocomplete="off">
    <button type="button" class="btn" data-act="g-print" data-all="0">列印這一章</button><button type="button" class="btn" data-act="g-print" data-all="1">列印整本</button>`:''}
    ${isAdmin()?`<button type="button" class="btn${list.length?'':' primary'}" data-act="g-import">${list.length?'更新說明書':'匯入說明書'}</button>`:''}</div>`;
  const head=`<section class="vhead"><div><p class="eyebrow">操作指南</p><h1>${esc(docTitle)}${list.length?`<small>${list.length} 章${upd?'・'+esc(new Date(upd).toLocaleDateString('zh-TW'))+' 更新':''}</small>`:''}</h1></div>${tools}</section>`;
  if(!list.length)return head+statusBanner()+`<section class="panel"><p class="empty">還沒有匯入操作說明書。${isAdmin()?'按右上角「匯入說明書」，選擇從 Claude 文件匯出的 Markdown 檔（.md），或直接貼上內容。':'請管理員匯入。'}</p></section>`;
  const toc=`<nav class="panel gd-toc no-print" aria-label="章節"><ol>${list.map((x,i)=>`<li><button type="button" data-act="g-ch" data-id="${esc(x.id)}"${!q&&x.id===g.id?' aria-current="true"':''}><span class="gd-n">${i+1}</span><span>${esc(x.title)}</span></button></li>`).join('')}</ol></nav>`;
  const sel=`<label class="gd-sel no-print"><span>章節</span><select class="sel" id="g-sel">${list.map((x,i)=>`<option value="${esc(x.id)}"${x.id===g.id?' selected':''}>${i+1}. ${esc(x.title)}</option>`).join('')}</select></label>`;
  return head+statusBanner()+`<div class="gd">${toc}<div class="gd-main">${sel}<div id="gd-body">${q?guideResultsHTML(q):guideChapterHTML(g,list)}</div></div></div><div class="gd-print-all"></div>`;
}
// 截圖讀取：畫面捲到附近才讀，一次最多 3 張；讀過的存在 IndexedDB（wi-guide-img），下次直接用
const gimgP={};let gimgIO=null,gimgBusy=0;const gimgWait=[];
function gimgDb(){
  if(gimgDb.p)return gimgDb.p;
  gimgDb.p=new Promise(res=>{try{const r=indexedDB.open('wi-guide-img',1);r.onupgradeneeded=()=>r.result.createObjectStore('img');r.onsuccess=()=>res(r.result);r.onerror=()=>res(null);}catch(e){res(null);}});
  return gimgDb.p;
}
async function gimgGet(id){const db=await gimgDb();if(!db)return null;return new Promise(res=>{try{const q=db.transaction('img').objectStore('img').get(id);q.onsuccess=()=>res(q.result||null);q.onerror=()=>res(null);}catch(e){res(null);}});}
async function gimgPut(id,v){const db=await gimgDb();if(!db)return;try{db.transaction('img','readwrite').objectStore('img').put(v,id);}catch(e){}}
const gimgEls=id=>document.querySelectorAll(`img[data-gimg="${CSS.escape(id)}"]`);
function fetchGimg(id){
  if(IMGS[id])return Promise.resolve(IMGS[id]);
  if(gimgP[id])return gimgP[id];
  return gimgP[id]=(async()=>{
    let v=await gimgGet(id);
    if(!v){
      if(!AU||!AU.user())throw new Error('尚未登入');
      if(gimgBusy>=3)await new Promise(r=>gimgWait.push(r));
      gimgBusy++;
      try{const j=await AU.api('guideImg',{id});v='data:'+j.mime+';base64,'+j.data;gimgPut(id,v);}
      finally{gimgBusy--;const n=gimgWait.shift();if(n)n();}
    }
    IMGS[id]=v;gimgEls(id).forEach(x=>{x.src=v;});return v;
  })().catch(e=>{delete gimgP[id];gimgEls(id).forEach(x=>{x.alt='圖片讀取失敗，請按左上角同步後重新打開這一章';x.closest('.gd-fig')&&x.closest('.gd-fig').classList.add('gd-fig-err');});throw e;});
}
function loadGuideImgs(){
  const els=[...document.querySelectorAll('img[data-gimg]:not([src])')];
  if(gimgIO)gimgIO.disconnect();
  if(!els.length)return;
  if(!('IntersectionObserver' in window)){els.forEach(el=>fetchGimg(el.dataset.gimg).catch(()=>{}));return;}
  gimgIO=new IntersectionObserver(es=>{for(const e of es)if(e.isIntersecting){gimgIO.unobserve(e.target);fetchGimg(e.target.dataset.gimg).catch(()=>{});}},{rootMargin:'800px 0px'});
  els.forEach(el=>{const id=el.dataset.gimg;if(IMGS[id])el.src=IMGS[id];else gimgIO.observe(el);});
}
// 列印前把要印的截圖都讀好
async function loadAllGimg(ids){
  const need=[...new Set(ids)].filter(id=>!IMGS[id]);if(!need.length)return;
  let done=0;toast(`正在準備圖片 0／${need.length}…`);
  await Promise.all(need.map(id=>fetchGimg(id).catch(()=>{}).then(()=>{done++;toast(`正在準備圖片 ${done}／${need.length}…`);})));
}
const gimgIds=md=>[...String(md||'').matchAll(/gimg:([A-Za-z0-9_\-]{10,80})/g)].map(m=>m[1]);
// 打字搜尋時只換內容區，搜尋框不重畫（游標不會跳）
function refreshGuideBody(){
  const b=$('#gd-body');if(!b)return;
  const list=guideList(),q=S.guideQ.trim(),g=curGuide(list);
  b.innerHTML=q?guideResultsHTML(q):g?guideChapterHTML(g,list):'';
  document.querySelectorAll('.gd-toc [data-act=g-ch]').forEach(x=>{if(!q&&g&&x.dataset.id===g.id)x.setAttribute('aria-current','true');else x.removeAttribute('aria-current');});
  loadGuideImgs();
}
function scrollToEl(el){const top=$('.top'),off=(top?top.getBoundingClientRect().height:0)+12;window.scrollTo({top:Math.max(0,el.getBoundingClientRect().top+window.scrollY-off)});}
function openGuideCh(id,sec){
  if(!S.guides[id])return;
  setGuideCh(id);S.guideQ='';
  const fromToc=document.activeElement&&document.activeElement.closest&&document.activeElement.closest('.gd-toc,.gd-sel');
  if(S.view!=='guide'){S.view='guide';try{history.replaceState(null,'','#guide');}catch(e){}}
  render();
  const el=sec?document.getElementById(`gs-${id}-${sec}`):$('.gd-doc');
  if(el){scrollToEl(el);if(sec){el.classList.add('gd-flash');setTimeout(()=>el.classList.remove('gd-flash'),1800);}}
  if(!fromToc){const f=sec?el:$('.gd-h');if(f)f.focus({preventScroll:true});}
}
async function printGuide(all){
  if(!all&&S.guideQ.trim()){S.guideQ='';render();}
  const list=guideList(),cur=curGuide(list);
  await loadAllGimg(all?list.flatMap(x=>gimgIds(x.md)):cur?gimgIds(cur.md):[]);
  document.body.classList.add('print-guide');document.body.classList.toggle('print-guide-all',all);
  const b=$('.gd-print-all');if(b)b.innerHTML=all?list.map(x=>guideChapterHTML(x,null)).join(''):'';
  document.querySelectorAll('img[data-gimg]').forEach(x=>{if(IMGS[x.dataset.gimg])x.src=IMGS[x.dataset.gimg];});
  setTimeout(()=>window.print(),80);
}
// 入口頁卡片的「操作說明」：用系統名稱對到章名（去掉空白、括號、App／系統／管理等字）
const gnorm=s=>String(s||'').replace(/（[^）]*）|\([^)]*\)/g,'').replace(/\s+/g,'').replace(/app|系統|管理|網頁版/gi,'').toLowerCase();
function guideFor(name){
  const n=gnorm(name);if(n.length<2)return null;
  for(const g of guideList()){
    const alt=/（([^）]+)）/.exec(g.title);
    for(const x of [g.title].concat(alt?[alt[1]]:[])){
      const m=gnorm(x);
      if(m.length>=2&&(m===n||(m.length>=4&&n.includes(m))||(n.length>=4&&m.includes(n))))return g;
    }
  }
  return null;
}
function openGuideImport(){
  if(!isAdmin())return;
  M={kind:'guide',id:null,opener:document.activeElement};
  const has=guideList().length;
  $('#sheet').classList.add('wide');
  $('#sheet').innerHTML=`<form id="m-form" novalidate>
    <h2 id="m-title">${has?'更新操作說明書':'匯入操作說明書'}</h2>
    <p>在 Claude 文件「起士公爵 各系統操作說明書」匯出 Markdown（.md），再按「選擇 .md 檔」；也可以把內容直接貼在下面。每個「## 標題」會變成一章。</p>
    <div class="fgrid">
      <div class="full gd-imp-row"><button type="button" class="btn" data-act="g-file">選擇 .md 檔</button><span class="muted" id="g-fname">還沒選檔案</span></div>
      <label class="full">說明書內容（Markdown）<textarea name="md" id="f-gmd" rows="12" spellcheck="false" placeholder="# 起士公爵 各系統操作說明書&#10;&#10;## 共通操作&#10;…"></textarea></label>
    </div>
    <p class="muted gd-prev" id="g-prev" aria-live="polite">偵測到 0 章</p>
    <p class="muted">${has?`會取代目前的 ${has} 章。`:''}所有登入整合中心的人都看得到；內容存在整合中心的雲端資料，不會放到公開網站。</p>
    <p class="ferr" id="ferr" role="alert"></p>
    <div class="m-foot"><span class="sp"></span><button type="button" class="btn" data-act="close-modal">取消</button><button type="submit" class="btn primary" id="f-save">${has?'更新並取代':'匯入'}</button></div>
  </form>`;
  $('#modal').hidden=false;lockScroll();
  setTimeout(()=>{const b=$('#sheet [data-act=g-file]');if(b)b.focus();},0);
}
function readGuideFile(f){
  if(f.size>3000000){toast('檔案太大（3MB 以內）。');return;}
  const r=new FileReader();
  r.onload=()=>{const ta=$('#f-gmd');if(ta){ta.value=String(r.result||'');guidePreview();}const n=$('#g-fname');if(n)n.textContent=f.name;};
  r.onerror=()=>toast('讀不到這個檔案。');
  r.readAsText(f,'utf-8');
}
function guidePreview(){
  const ta=$('#f-gmd'),p=$('#g-prev');if(!ta||!p)return;
  const r=parseGuideMd(ta.value);
  p.textContent=r.chapters.length?`偵測到 ${r.chapters.length} 章：${r.chapters.map(c=>c.title).join('、')}`:'偵測到 0 章（每章要用「## 標題」開頭）';
}
function doGuideImport(){
  if(!isAdmin())return;
  const r=parseGuideMd(($('#f-gmd')||{}).value);
  if(!r.chapters.length){$('#ferr').textContent='找不到「## 標題」，沒辦法分章。請確認貼上的是 Markdown。';return;}
  const at=new Date().toISOString(),by=myName(),used=new Set();
  const recs=r.chapters.map((c,i)=>({id:guideId(c.title,used),order:i+1,title:c.title,md:c.md,docTitle:r.docTitle,importedAt:at,importedBy:by,updatedBy:by}));
  try{
    ST.replaceKinds({guides:recs});
    if(!recs.some(x=>x.id===S.guideCh))setGuideCh(recs[0].id);
    S.guideQ='';S.guideLastQ='';closeModal();
    toast(`已匯入 ${recs.length} 章操作指南`);
    if(S.view!=='guide')go('guide');
  }catch(e){$('#ferr').textContent='匯入失敗：'+e.message;}
}

function go(view){
  if(!VIEWS.includes(view)||(view==='users'&&!isAdmin()))view='portal';
  S.view=view;render();window.scrollTo(0,0);
  try{if(location.hash!=='#'+view)history.replaceState(null,'','#'+view);}catch(e){}
}
function readHash(){const h=(location.hash||'').slice(1);S.view=VIEWS.includes(h)?h:'portal';if(S.view==='users'&&AU&&AU.user()&&!isAdmin())S.view='portal';}
function toggleMenu(force){
  const m=$('#add-menu'),b=$('#add-btn');const open=force!==undefined?force:m.hidden;
  m.hidden=!open;b.setAttribute('aria-expanded',String(open));
  if(open){const f=m.querySelector('button');if(f)f.focus();}
}

/* ================= render ================= */
let raf=0;
function schedule(){if(raf)return;raf=requestAnimationFrame(()=>{raf=0;render();});setTimeout(()=>{if(raf){cancelAnimationFrame(raf);raf=0;render();}},250);}
function focusKey(el){if(!el||!el.dataset||!el.dataset.act)return null;const d=el.dataset;return [d.act,d.id||'',d.to||'',d.day||'',d.dir||'',d.view||'',d.status||'',el.closest('.gagd')?'ag':''].join('|');}
function render(){
  if(calDrag&&calDrag.moved)return;   // 拖曳行程中先不重畫，放開後會重畫
  document.body.classList.toggle('readonly',!S.canWrite);
  document.body.classList.toggle('is-admin',isAdmin());
  document.body.classList.toggle('cal-wide',S.view==='calendar'&&S.calAg);
  if(S.view==='users'&&AU&&AU.user()&&!isAdmin())S.view='portal';
  document.querySelectorAll('.tabs [data-act=nav]').forEach(b=>{if(b.dataset.view===S.view)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
  document.querySelectorAll('[data-act=cat]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.cat===S.cat)));
  const main=$('#main');
  const fk=main.contains(document.activeElement)?focusKey(document.activeElement):null;
  const lw=main.querySelector('.lanes-wrap');const sl=lw?lw.scrollLeft:0;
  const tgs=main.querySelector('.tg-scroll');const tgTop=tgs?tgs.scrollTop:null;
  S.loaded=!!ST.status().loaded;
  main.innerHTML=S.view==='users'?vUsers():!S.loaded?loadingHTML():({portal:vPortal,overview:vOverview,calendar:vCalendar,projects:vProjects,board:vBoard,vendor:vVendor,guide:vGuide}[S.view]||vPortal)();
  document.body.classList.toggle('print-view',S.view==='vendor');
  const lw2=main.querySelector('.lanes-wrap');if(lw2)lw2.scrollLeft=sl;
  const tg2=main.querySelector('.tg-scroll');if(tg2){if(tgTop!=null)tg2.scrollTop=tgTop;else{const h=new Date().getHours();tg2.scrollTop=(calRange().includes(TODAY())?Math.max(7,Math.min(16,h-4)):7)*HOUR_PX;}}
  if(fk){for(const el of main.querySelectorAll('[data-act]'))if(el.tabIndex>=0&&focusKey(el)===fk){el.focus({preventScroll:true});if(el.id==='g-q'){const n=el.value.length;try{el.setSelectionRange(n,n);}catch(e){}}break;}}
  const top=$('.top');if(top)document.documentElement.style.setProperty('--top-h',top.offsetHeight+'px');
  if(S.view==='guide')loadGuideImgs();
  renderSync();renderFoot();renderAlert();
  // 任務視窗開著時，留言有新回覆就更新（留言框不動，打到一半的字不會不見）
  if(M&&M.kind==='task'&&M.id){const l=$('#t-rq-list');if(l){l.innerHTML=taskReqList(M.id);loadImgs();}}
  vlRefresh();
  if(S.openProject||!$('#drawer').hidden){
    const dr=$('#drawer');const dfk=dr.contains(document.activeElement)?focusKey(document.activeElement):null;
    renderDrawer();
    if(dfk){for(const el of dr.querySelectorAll('[data-act]'))if(focusKey(el)===dfk){el.focus({preventScroll:true});break;}}
  }
}
function renderSync(){
  const st=ST.status(),el=$('#sync');
  const map={loading:['busy','讀取中…'],syncing:['busy','同步中…'],pending:['busy','等待上傳'],synced:['ok','已同步'],offline:['warn','離線'],error:['bad','連線失敗']};
  const [cls,txt]=map[st.state]||['',st.state];
  el.className='sync '+cls;el.querySelector('span').textContent=txt;
  el.title=(st.detail?st.detail+'。':'')+(st.lastSync?'上次同步 '+new Date(st.lastSync).toLocaleTimeString('zh-TW',{hour:'2-digit',minute:'2-digit'})+'。':'')+'按一下立即同步';
}
// Demo 待你確認的數量：「專案」分頁的紅色數字、瀏覽器分頁標題（視窗在背景時也看得到）
const BASE_TITLE=document.title;
function renderAlert(){
  const n=E(S.requests).filter(x=>x[1].status==='review').length,b=$('#nb-review');
  if(b){b.textContent=n;b.hidden=!n;b.setAttribute('aria-label',`${n} 個待你確認`);}
  document.title=n?`(${n}) 待你確認｜${BASE_TITLE}`:BASE_TITLE;
  // 「工程師討論」分頁：有委外專案才顯示；數字＝待你確認＋待跟工程師討論
  const tab=document.querySelector('.tabs [data-view=vendor]'),vb=$('#nb-vendor');
  if(tab)tab.hidden=!vendorProjects().length;
  if(vb){const m=vendorReqs().filter(x=>x[1].status==='review'||x[1].status==='approved'||x[1].status==='accept').length;vb.textContent=m;vb.hidden=!m;vb.setAttribute('aria-label',`${m} 件要處理`);}
}
function renderFoot(){
  const n=c=>Object.keys(S[c]).length;
  const me=AU&&AU.user()?`<span class="me">登入：<b>${esc(myName())}</b>${canEdit()?'':'（只能查看）'}<button type="button" class="linkbtn" data-act="logout">登出</button></span>`:'';
  $('#foot').innerHTML=`${me}<span>${n('projects')} 個專案 · ${n('tasks')} 筆任務 · ${n('events')} 個行程</span>`;
}
let tt=0;
function toast(msg,ms){const t=$('#toast');t.textContent=msg;t.hidden=false;clearTimeout(tt);tt=setTimeout(()=>{t.hidden=true;},ms||2800);}

/* ================= events ================= */
document.addEventListener('click',e=>{
  if(Date.now()<calClickBlock)return;   // 剛拖曳完行程，不要當成點擊
  if(ckDown&&e.detail&&!e.target.closest('.ck')){ckDown=false;return;}   // 從打勾框按下、滑到別處才放開：不算點擊（不然會跳出新增行程）
  const menu=$('#add-menu');
  if(!menu.hidden&&!e.target.closest('.add'))toggleMenu(false);
  if(e.target.id==='drawer'){S.openProject=null;renderDrawer();return;}
  if(e.target.id==='modal'){closeModal();return;}
  const a=e.target.closest('[data-act]');if(!a)return;
  const d=a.dataset;
  switch(d.act){
    case 'nav':go(d.view);break;
    case 'cat':S.cat=d.cat;savePref();render();break;
    case 'add-menu':toggleMenu();break;
    case 'new':toggleMenu(false);openForm(d.kind,null,{date:d.date,project:d.project});break;
    case 'assign':toggleMenu(false);openAssign();break;
    case 'as-mode':assignMode(d.to);break;
    case 'as-admin':closeModal();go('users');break;
    case 'edit':openForm(d.kind,d.id);break;
    case 'open-project':S.openProject=d.id;renderDrawer();setTimeout(()=>{const b=$('#drawer [data-act=close-drawer]');if(b)b.focus();},0);break;
    case 'close-drawer':S.openProject=null;renderDrawer();break;
    case 'close-modal':closeModal();break;
    case 'toggle':toggleTask(d.id);break;
    case 'ev-done':toggleEv(d.id);break;
    case 'move':setStatus(d.id,d.to);break;
    case 'cal':calNav(+d.dir);break;
    case 'cal-view':calSetView(d.v);break;
    case 'ag-tog':S.calAg=!S.calAg;saveCal();render();break;
    case 'ag-more':S.agAll=!S.agAll;render();break;
    case 'cal-day':S.selDay=d.day;S.miniMonth=d.day.slice(0,7);S.calView='day';saveCal();render();break;
    case 'cal-pick':S.selDay=d.day;S.miniMonth=d.day.slice(0,7);render();break;
    case 'mm-nav':{const [y,m]=S.miniMonth.split('-').map(Number);S.miniMonth=ds(new Date(y,m-1+(+d.dir),1)).slice(0,7);render();break;}
    case 'cal-hide':if(a.checked)S.calHide.delete(d.k);else S.calHide.add(d.k);saveCal();render();break;
    case 'cal-cell':if(S.canWrite)openForm('event',null,{date:d.day});else{S.selDay=d.day;S.calView='day';saveCal();render();}break;
    case 'cal-new':if(S.canWrite)openForm('event',null,{date:d.day,allDay:true});break;
    case 'cal-slot':{if(!S.canWrite)break;const r=a.getBoundingClientRect(),m=Math.max(0,Math.min(1410,Math.floor((e.clientY-r.top)/HOUR_PX*2)*30));openForm('event',null,{date:d.day,start:fromMin(m),end:fromMin(Math.min(1440,m+60))});break;}
    case 'proj-status':S.projStatus=d.status;render();break;
    case 'show-done':S.showAllDone=!S.showAllDone;render();break;
    case 'del':{
      let label='再按一次確認刪除';
      if(M&&M.kind==='project'){const n=Object.values(S.tasks).filter(t=>t.projectId===M.id).length;if(n)label=`再按一次：連同 ${n} 筆任務一起刪除`;}
      arm(a,label,deleteCurrent);break;}
    case 'sync':ST.syncNow();break;
    case 'logout':AU.logout();break;
    case 'add-user':openUserForm(null,false);break;
    case 'reload-users':U.error='';loadUsers();break;
    case 'edit-user':{const u=(U.list||[]).find(x=>x.email===d.id);if(u)openUserForm(Object.assign({},u),true);break;}
    case 'toggle-user':{const u=(U.list||[]).find(x=>x.email===d.id);if(u)userCall('userSave',{email:u.email,name:u.name,pages:u.pages,enabled:!u.enabled},u.enabled?`已停用 ${u.email}`:`已啟用 ${u.email}`);break;}
    case 'delete-user':arm(a,'再按一次確認刪除',()=>userCall('userDelete',{email:d.id},`已刪除 ${d.id}`));break;
    case 'backup':exportBackup();break;
    case 'hb-reload':HB.error='';loadHb();break;
    case 'hb-save':{const u=document.getElementById('hb-url').value.trim(),k=document.getElementById('hb-key').value.trim();
      if(!u){toast('請貼上交接看板的網址');break;}
      if(!k&&(!HB.info||!HB.info.hasKey)){toast('請貼上交接看板的金鑰');break;}
      hbCall('hbSave',{url:u,boardKey:k},'save',h=>h.partner?`已連動「${h.name}」，行事曆已更新`:'已連接，請選擇你是哪一位');break;}
    case 'hb-sync':hbCall('hbSync',{},'sync',h=>{const x=h.st||{};return x.error?'更新失敗：'+x.error:x.changedAt===x.at&&x.at?`已更新：新增 ${x.added}、更新 ${x.changed}、移除 ${x.removed}`:'已是最新，看板沒有變動';});break;
    case 'hb-done':hbTask({done:d.to==='1'},d.to==='1'?'已完成，交接看板也改好了':'已改回未完成，交接看板也改好了');break;
    case 'hb-later':HB.later=!HB.later;hbBoxDraw();{const b=document.querySelector('#hbx [data-act=hb-later]');if(b)b.focus();}break;
    case 'hb-due':{const k=d.day||(document.getElementById('hb-day')||{}).value||'',ev=M&&S.events[M.id];
      if(!pd(k)||k<TODAY()){toast('請選今天或之後的日期');break;}
      if(ev&&k===ev.date){toast('預交日本來就是這天');break;}
      hbTask({due:k},`預交日改到 ${mdw(k)}，交接看板也改好了`);break;}
    case 'hb-stop':arm(a,'再按一次停止連動',()=>hbCall('hbStop',{},'stop',()=>'已停止連動'));break;
    case 'line-reload':case 'line-refresh':LN.error='';loadLine();break;
    case 'line-token':{const i=document.getElementById('ln-token'),v=i?i.value.trim():'';if(!v){toast('請先貼上 Channel access token');break;}a.disabled=true;lineCall('lineSave',{lineToken:v},j=>`已連接 LINE 官方帳號「${j.line.bot||'LINE'}」`).then(()=>{a.disabled=false;});break;}
    case 'line-save':lineCall('lineSave',{on:document.getElementById('ln-on').checked,hour:Number(document.getElementById('ln-hour').value)},j=>j.line.on?`已儲存：每天 ${j.line.hour} 點傳到期提醒`:'已儲存：暫停每天的到期提醒');break;
    case 'line-bind':{const sel=document.getElementById('ln-who'),o=sel&&sel.selectedOptions[0];if(!o)break;lineCall('lineBind',{email:sel.value,name:o.dataset.name||''}).then(j=>{if(j){LN.code={code:j.code,exp:j.exp,at:Date.now()-60000,email:sel.value,label:o.dataset.name||sel.value};render();}});break;}
    case 'line-unbind':arm(a,'再按一次解除綁定',()=>lineCall('lineUnbind',{email:d.id},`已解除 ${d.id} 的 LINE 綁定`));break;
    case 'line-test':lineCall('lineTest',{},j=>`已傳測試訊息給 ${j.sent} 人`+(j.fail.length?`；傳送失敗：${j.fail.join('、')}`:''));break;
    case 'line-due':lineCall('lineTest',{kind:'due'},j=>`已傳到期提醒給 ${j.sent} 人`+(j.fail.length?`；傳送失敗：${j.fail.join('、')}`:''));break;
    case 'req-send':sendReq(d.id);break;
    case 'req-send-task':{const t=S.tasks[d.id];if(t)sendReq(t.projectId,d.id);else toast('這個任務已被刪除');break;}
    case 'req-approve':{const r=S.requests[d.id];setReq(d.id,{status:'approved'},r&&isVendorReq(r)?'已列入「工程師討論清單」':'已核准，Claude 會直接收到並上線');break;}
    case 'req-discussed':setReq(d.id,{status:'dev'},'已標記為「已跟工程師討論」，改成「工程師處理中」');break;
    case 'req-dev-done':setReq(d.id,{status:'accept',acceptChecks:[]},'開始驗收：到系統上照驗收清單逐項確認');break;
    case 'acc-check':toggleAccept(d.id,+d.i,a.checked);break;
    case 'req-accept':acceptPass(a,d.id);break;
    case 'req-reject':openReject(d.id);break;
    case 'req-done-toggle':if(SHOW_DONE.has(d.key))SHOW_DONE.delete(d.key);else SHOW_DONE.add(d.key);render();break;
    case 'vendor-list':openVendorList(d.id);break;
    case 'vl-filter':S.vlFilter=d.status;if(M&&M.kind==='vlist')vlRefresh();else render();break;
    case 'vl-copy':vlCopy();break;
    case 'vl-print':window.print();break;
    case 'img-pick':{const f=$('#imgFile');f.dataset.key=d.key;f.value='';f.click();break;}
    case 'img-remove':PEND[d.key]=pendOf(d.key).filter(im=>im.id!==d.id);refreshPend(d.key);break;
    case 'req-cancel':arm(a,'再按一次確認取消',()=>setReq(d.id,{status:'closed'},'已取消這則留言'));break;
    case 'req-revise':openRevise(d.id);break;
    case 'req-img':openImg(d.id,d.title);break;
    case 'import':{const f=$('#importFile');f.value='';f.click();break;}
    case 'g-ch':S.guideLastQ='';openGuideCh(d.id);break;
    case 'g-open':S.guideLastQ='';openGuideCh(d.id);break;
    case 'g-goto':S.guideLastQ=S.guideQ.trim();openGuideCh(d.id,+d.sec||0);break;
    case 'g-back':S.guideQ=S.guideLastQ;S.guideLastQ='';render();setTimeout(()=>{const q=$('#g-q');if(q){q.focus();const n=q.value.length;try{q.setSelectionRange(n,n);}catch(e){}}},0);break;
    case 'g-clear':S.guideQ='';S.guideLastQ='';render();setTimeout(()=>{const q=$('#g-q');if(q)q.focus();},0);break;
    case 'g-import':openGuideImport();break;
    case 'g-file':{const f=$('#guideFile');f.value='';f.click();break;}
    case 'g-print':printGuide(d.all==='1');break;
  }
});
$('#sync').addEventListener('click',()=>ST.syncNow());
$('#importFile').addEventListener('change',e=>{const f=e.target.files&&e.target.files[0];if(f)readImport(f);});
$('#imgFile').addEventListener('change',e=>{const k=e.target.dataset.key;if(k)addImages(k,e.target.files);});
$('#guideFile').addEventListener('change',e=>{const f=e.target.files&&e.target.files[0];if(f)readGuideFile(f);});
window.addEventListener('beforeunload',e=>{if(Object.keys(HB.tick).length||HB.sending)e.preventDefault();});   // 打勾或交辦還在寫進看板時先提醒
window.addEventListener('afterprint',()=>{document.body.classList.remove('print-guide','print-guide-all');const b=$('.gd-print-all');if(b)b.innerHTML='';});
// 在留言框貼上截圖（Ctrl+V）：有圖片就上傳，純文字照常貼上
document.addEventListener('paste',e=>{
  const box=e.target&&e.target.closest&&e.target.closest('.rq-new');if(!box)return;
  const files=[...((e.clipboardData&&e.clipboardData.files)||[])].filter(f=>/^image\//.test(f.type));
  if(!files.length)return;
  e.preventDefault();addImages(box.dataset.key,files);
});
document.addEventListener('submit',e=>{if(e.target&&e.target.id==='m-form'){e.preventDefault();submitForm(e.target);}});
document.addEventListener('change',e=>{
  const t=e.target;
  if(t.dataset&&t.dataset.change==='hb-who'){if(t.value)hbCall('hbSave',{partner:t.value},'who',h=>h.st&&h.st.error?'更新失敗：'+h.st.error:`已改成「${h.name}」的任務`);return;}
  if(t.dataset&&t.dataset.change==='board-project'){S.boardProject=t.value;render();return;}
  if(t.id==='g-sel'){S.guideLastQ='';openGuideCh(t.value);return;}
  if(t.id==='f-cat'){const c=$('#f-code');if(c&&c.dataset.auto==='1')c.value=nextCode(t.value);}
});
document.addEventListener('input',e=>{
  const t=e.target;
  if(M&&M.kind==='assign')assignRoom();
  if(t.id==='f-code')t.dataset.auto='0';
  if(t.id==='f-prog'){const o=$('#f-prog-out');if(o)o.textContent=t.value+'%';}
  if(t.id==='f-tprog'){const o=$('#f-tprog-out');if(o)o.textContent=t.value+'%';}
  if(t.id==='g-q'){S.guideQ=t.value;S.guideLastQ='';refreshGuideBody();}
  if(t.id==='f-gmd')guidePreview();
});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'){
    if(!$('#modal').hidden){closeModal();return;}
    if(!$('#add-menu').hidden){toggleMenu(false);$('#add-btn').focus();return;}
    if(S.openProject){S.openProject=null;renderDrawer();return;}
    return;
  }
  if(e.key==='Enter'&&!e.isComposing&&M&&M.kind==='assign'&&e.target.tagName==='INPUT'){e.preventDefault();if(e.target.id==='f-title')$('#f-note').focus();return;}   // 交辦收不回來，按 Enter 不送出
  if(S.view==='calendar'&&$('#modal').hidden&&!S.openProject&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName||'')){
    const k=(e.key||'').toLowerCase(),v={d:'day',w:'week',m:'month'}[k];
    if(v){e.preventDefault();calSetView(v);return;}
    if(k==='t'){e.preventDefault();calNav(0);return;}
    if(k==='j'||k==='n'){e.preventDefault();calNav(1);return;}
    if(k==='k'||k==='p'){e.preventDefault();calNav(-1);return;}
  }
  if((e.key==='Enter'||e.key===' ')&&e.target.matches&&e.target.matches('[role=button][data-act]')){e.preventDefault();e.target.click();}
});
window.addEventListener('hashchange',()=>{readHash();render();});

let dragId=null;
const elOf=t=>t&&t.nodeType===1?t:(t&&t.parentElement);
document.addEventListener('dragstart',e=>{
  const c=elOf(e.target)&&elOf(e.target).closest('.tcard');if(!c||!S.canWrite)return;
  dragId=c.dataset.id;try{e.dataTransfer.setData('text/plain',dragId);e.dataTransfer.effectAllowed='move';}catch(x){}
  c.classList.add('dragging');
});
document.addEventListener('dragend',()=>{dragId=null;document.querySelectorAll('.dragging,.lane.over').forEach(x=>x.classList.remove('dragging','over'));});
document.addEventListener('dragover',e=>{
  const l=elOf(e.target)&&elOf(e.target).closest('.lane');if(!l||!dragId)return;
  e.preventDefault();try{e.dataTransfer.dropEffect='move';}catch(x){}
  document.querySelectorAll('.lane.over').forEach(x=>{if(x!==l)x.classList.remove('over');});l.classList.add('over');
});
document.addEventListener('drop',e=>{
  const l=elOf(e.target)&&elOf(e.target).closest('.lane');if(!l||!dragId)return;
  e.preventDefault();const id=dragId;dragId=null;l.classList.remove('over');setStatus(id,l.dataset.lane);
});

/* ================= 啟動 ================= */
let wasDown=false;   // 上次畫面上有離線或錯誤的提示，恢復後要重畫才會消失
ST.on(type=>{
  if(type==='change'){pullFromStore();schedule();}
  else if(type==='status'){renderSync();const s=ST.status(),down=s.state==='error'||s.state==='offline';if(!!s.loaded!==S.loaded||down||(wasDown&&s.state==='synced'))schedule();if(down)wasDown=true;else if(s.state==='synced')wasDown=false;}
  else if(type==='conflict')toast('有同事同時修改了同一筆資料，已自動合併；同一個欄位以你的修改為準。');
});
AU.on(()=>{U.list=null;schedule();});
readHash();pullFromStore();render();
AU.ready.then(()=>{pullFromStore();render();});
if('serviceWorker' in navigator&&location.protocol==='https:'){
  window.addEventListener('load',()=>{navigator.serviceWorker.register('service-worker.js').catch(()=>{});});
}
// 跨日（App 開著過午夜）時，「今天」跟著更新
let lastDay=TODAY();
setInterval(()=>{const d=TODAY();if(d!==lastDay){lastDay=d;schedule();}
  const n=new Date();document.querySelectorAll('.tg-now').forEach(x=>{x.style.top=((n.getHours()*60+n.getMinutes())/60*HOUR_PX)+'px';});},60000);
})();
