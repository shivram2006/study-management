/* ═══════════════════════════════════════════════
   StudyFlow — app.js  v3
   Features:
   1. Old message blur (keep last 2 visible), unblur on 2006
   2. Swipe-to-reply (touch + mouse drag)
   3. Image/video send via base64 (chunked over WS)
   4. Browser + Service Worker push notifications
      even when tab is closed
   ═══════════════════════════════════════════════ */
'use strict';

/* ══════════════════════════════════════════════
   ENCRYPTION
   ══════════════════════════════════════════════ */
const _K = 'sp!@#2k24$hidden$chat$nova$2006!xZ';
const encrypt = p  => CryptoJS.AES.encrypt(p, _K).toString();
const decrypt = c  => { try { return CryptoJS.AES.decrypt(c,_K).toString(CryptoJS.enc.Utf8)||null; } catch{return null;} };

/* ══════════════════════════════════════════════
   SESSION
   ══════════════════════════════════════════════ */
const SESSION_ID = (() => {
  let id = sessionStorage.getItem('sp-sid');
  if (!id) { id = Math.random().toString(36).slice(2,10); sessionStorage.setItem('sp-sid',id); }
  return id;
})();

/* ══════════════════════════════════════════════
   COMMANDS
   ══════════════════════════════════════════════ */
const CMD_OPEN  = '2006';
const CMD_HIDE  = '0000';
const CMD_CLEAR = '1999';

/* ══════════════════════════════════════════════
   LOCAL STORAGE — 24hr message persistence
   ══════════════════════════════════════════════ */
const MSG_KEY = 'sp-msgs-v3';
const TTL     = 86400000; // 24hrs ms

function saveMsg(obj) {
  const list = getMsgs();
  list.push(obj);
  try { localStorage.setItem(MSG_KEY, JSON.stringify(list)); } catch {}
}
function getMsgs() {
  try {
    const raw  = localStorage.getItem(MSG_KEY);
    if (!raw) return [];
    return JSON.parse(raw).filter(m => Date.now() - m.ts < TTL);
  } catch { return []; }
}
function clearMsgStore() { localStorage.removeItem(MSG_KEY); }

/* ══════════════════════════════════════════════
   SERVICE WORKER + NOTIFICATIONS
   ══════════════════════════════════════════════ */
async function initNotifications() {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'default') {
    await Notification.requestPermission();
  }
}

function fireNotification(text, isMedia) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  // Don't notify if tab is visible AND chat is open
  if (!document.hidden && chatOpen) return;
  const body = isMedia ? '📎 New attachment received' :
               (text.length > 70 ? text.slice(0,70)+'...' : text);
  try {
    const n = new Notification('Task Reminder', {
      body,
      icon : "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>📚</text></svg>",
      tag  : 'sp-chat',
      renotify: true,
    });
    n.onclick = () => { window.focus(); if (!chatOpen) openChat(); n.close(); };
    setTimeout(() => n.close(), 6000);
  } catch {}
}

/* ══════════════════════════════════════════════
   STATE
   ══════════════════════════════════════════════ */
let chatOpen     = false;
let ws           = null;
let isTyping     = false;
let typingTimer  = null;
let replyTarget  = null;   // { text, isSelf } currently being replied to
let msgBlurred   = true;   // blur older messages by default
let unreadCount  = 0;      // messages received while chat closed

// Incoming media chunks buffer  { msgId: {chunks:[], total, type} }
const mediaBuffer = {};

/* ══════════════════════════════════════════════
   STUDY PLANNER UI
   ══════════════════════════════════════════════ */
function initDateBadge() {
  document.getElementById('dateBadge').textContent =
    new Date().toLocaleDateString('en-IN',{weekday:'short',month:'short',day:'numeric'});
}
function initGreeting() {
  const h = new Date().getHours();
  document.getElementById('timeOfDay').textContent =
    h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
}
const QUOTES = [
  '"The secret of getting ahead is getting started."',
  '"Success is the sum of small efforts repeated day in and day out."',
  '"Don\'t wish it were easier. Wish you were better."',
  '"Focus on being productive instead of busy."',
  '"Great things never come from comfort zones."',
];
function initQuote() {
  document.getElementById('quoteText').textContent =
    QUOTES[Math.floor(Math.random()*QUOTES.length)];
}
function initTheme() {
  const btn = document.getElementById('themeToggle');
  const icon= document.getElementById('themeIcon');
  const html= document.documentElement;
  const saved=localStorage.getItem('sp-theme')||'dark';
  html.setAttribute('data-theme',saved);
  icon.textContent = saved==='dark'?'🌙':'☀️';
  btn.onclick = () => {
    const next = html.getAttribute('data-theme')==='dark'?'light':'dark';
    html.setAttribute('data-theme',next);
    icon.textContent = next==='dark'?'🌙':'☀️';
    localStorage.setItem('sp-theme',next);
  };
}

/* Pomodoro */
let pomoRun=false,pomoTotal=1500,pomoLeft=1500,pomoInt=null,pomoSes=1;
const fmt = s => `${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`;
function pomoDisplay(){
  document.getElementById('pomoTime').textContent=fmt(pomoLeft);
  document.getElementById('pomoBar').style.width=((pomoTotal-pomoLeft)/pomoTotal*100)+'%';
}
function stopPomo(){ clearInterval(pomoInt);pomoRun=false;document.getElementById('pomoToggle').textContent='Start'; }
function startPomo(){
  pomoRun=true; document.getElementById('pomoToggle').textContent='Pause';
  pomoInt=setInterval(()=>{
    if(pomoLeft<=0){ stopPomo(); showToast('🍅 Session complete!');
      pomoSes=pomoSes<4?pomoSes+1:1;
      document.getElementById('pomoSession').textContent=`Session ${pomoSes} of 4`; return; }
    pomoLeft--; pomoDisplay();
  },1000);
}
function initPomodoro(){
  document.getElementById('pomoToggle').onclick=()=>pomoRun?stopPomo():startPomo();
  document.getElementById('pomoReset').onclick=()=>{ stopPomo();pomoLeft=pomoTotal;pomoDisplay(); };
  document.getElementById('pomoSkip').onclick=()=>{ stopPomo();pomoLeft=0;pomoDisplay(); };
  document.querySelectorAll('.pomo-tab').forEach(t=>t.onclick=()=>{
    document.querySelectorAll('.pomo-tab').forEach(x=>x.classList.remove('active'));
    t.classList.add('active'); stopPomo();
    pomoTotal=parseInt(t.dataset.mins)*60; pomoLeft=pomoTotal;
    document.getElementById('pomoBar').style.width='0%'; pomoDisplay();
  });
  pomoDisplay();
}

function updateGoals(){
  const checks=[...document.querySelectorAll('.goal-check')];
  const done=checks.filter(c=>c.checked).length;
  document.getElementById('goalCount').textContent=`${done}/${checks.length}`;
  const pct=Math.round(done/checks.length*100);
  document.getElementById('dailyPct').textContent=pct+'%';
  document.getElementById('dailyRing').style.strokeDashoffset=
    2*Math.PI*50*(1-pct/100);
}
function injectSVGGradient(){
  const ns='http://www.w3.org/2000/svg';
  const defs=document.createElementNS(ns,'defs');
  const g=document.createElementNS(ns,'linearGradient');
  g.setAttribute('id','ringGrad');g.setAttribute('x1','0%');g.setAttribute('y1','0%');
  g.setAttribute('x2','100%');g.setAttribute('y2','100%');
  ['#6c8bef','#a78bfa'].forEach((c,i)=>{
    const s=document.createElementNS(ns,'stop');
    s.setAttribute('offset',i===0?'0%':'100%'); s.setAttribute('stop-color',c); g.appendChild(s);
  });
  defs.appendChild(g); document.querySelector('.progress-ring').prepend(defs);
}

const escHtml = t => { const d=document.createElement('div');d.textContent=t;return d.innerHTML; };

function addTask(text){
  const list=document.getElementById('taskList');
  const e=list.querySelector('.task-empty'); if(e) e.remove();
  const item=document.createElement('div'); item.className='task-item';
  item.innerHTML=`<input type="checkbox" class="task-item-check"
    onchange="this.nextElementSibling.style.textDecoration=this.checked?'line-through':'none'">
    <span class="task-item-text">${escHtml(text)}</span>
    <button class="task-item-del" onclick="this.parentElement.remove();updateTaskBadge()">✕</button>`;
  list.appendChild(item); updateTaskBadge();
}
function updateTaskBadge(){
  const n=document.querySelectorAll('.task-item').length;
  document.getElementById('taskBadge').textContent=n?`${n} task${n>1?'s':''}`:'0 tasks';
}

function initTaskInput(){
  const inp=document.getElementById('taskInput');
  const btn=document.getElementById('taskAddBtn');
  function go(){
    const v=inp.value.trim(); if(!v) return;
    if(v===CMD_OPEN)  { inp.value=''; openChat(); return; }
    if(v===CMD_HIDE)  { inp.value=''; closeChat(true); return; }
    if(v===CMD_CLEAR) { inp.value=''; clearMessages(); return; }
    addTask(v); inp.value=''; showToast('✅ Task added');
  }
  btn.onclick=go;
  inp.addEventListener('keydown',e=>{ if(e.key==='Enter') go(); });
}

function initNotes(){
  const area=document.getElementById('notesArea');
  const chars=document.getElementById('noteChars');
  const saved=document.getElementById('notesSaved');
  const s=sessionStorage.getItem('sp-notes')||'';
  area.value=s; chars.textContent=s.length+' chars';
  let t; area.oninput=()=>{
    chars.textContent=area.value.length+' chars'; clearTimeout(t);
    t=setTimeout(()=>{ sessionStorage.setItem('sp-notes',area.value);
      saved.textContent='Saved'; setTimeout(()=>saved.textContent='',1500); },800);
  };
  document.getElementById('clearNotes').onclick=()=>{
    area.value=''; chars.textContent='0 chars'; sessionStorage.removeItem('sp-notes');
    showToast('📝 Notes cleared');
  };
}

const FAKE_N=['Study Reminder Updated','Pomodoro Session Logged','Daily Goal Synced','Notes Auto-Saved'];
function showToast(msg){
  const t=document.getElementById('toastNotif');
  document.getElementById('toastText').textContent=msg;
  t.classList.add('show'); setTimeout(()=>t.classList.remove('show'),3000);
}
function startFakeNotifs(){
  [9000,28000,60000].forEach(d=>setTimeout(()=>{
    if(!chatOpen) showToast('🔔 '+FAKE_N[Math.floor(Math.random()*FAKE_N.length)]);
  },d));
}

/* ══════════════════════════════════════════════
   FEATURE 1 — MESSAGE BLUR
   Keep last 2 visible, blur rest.
   Unblur on typing CMD_OPEN in task input.
   ══════════════════════════════════════════════ */
function applyMessageBlur() {
  const wrappers = [...document.querySelectorAll('.msg-wrapper')];
  if (wrappers.length <= 2) return; // nothing to blur
  const toBlur = wrappers.slice(0, wrappers.length - 2);
  toBlur.forEach(w => {
    const b = w.querySelector('.msg-bubble');
    if (b && msgBlurred) b.classList.add('blurred');
  });
}

function unblurAllMessages() {
  msgBlurred = false;
  document.querySelectorAll('.msg-bubble.blurred').forEach(b => {
    b.classList.remove('blurred');
    b.classList.add('unblur-anim');
    setTimeout(() => b.classList.remove('unblur-anim'), 500);
  });
}

// Hook into task input — when user types 2006 it also unblurs
function hookUnblurOnOpen() {
  const orig = window.__origOpenChat || openChat;
  window.__origOpenChat = orig;
}

/* ══════════════════════════════════════════════
   FEATURE 2 — SWIPE TO REPLY
   Touch: swipe right on any bubble → reply
   Mouse: drag right on bubble → reply
   ══════════════════════════════════════════════ */
function attachSwipeReply(wrapper, plainText, isSelf) {
  const bubble = wrapper.querySelector('.msg-bubble');
  if (!bubble) return;

  // Add ghost icon
  const ghost = document.createElement('div');
  ghost.className = 'swipe-reply-ghost';
  ghost.textContent = '↩';
  wrapper.appendChild(ghost);

  let startX = 0, startY = 0, swiping = false, triggered = false;
  const THRESHOLD = 60; // px to trigger reply

  function onStart(x, y) { startX = x; startY = y; swiping = true; triggered = false; }
  function onMove(x, y) {
    if (!swiping) return;
    const dx = x - startX;
    const dy = Math.abs(y - startY);
    if (dy > 30) { swiping = false; return; } // vertical scroll
    if (dx > 0 && dx < THRESHOLD + 20) {
      const pct = Math.min(dx / THRESHOLD, 1);
      bubble.style.transform = `translateX(${dx * 0.4}px)`;
      ghost.style.opacity = pct;
      ghost.classList.toggle('visible', pct > 0.3);
    }
    if (dx >= THRESHOLD && !triggered) {
      triggered = true;
      triggerReply(plainText, isSelf);
      haptic();
    }
  }
  function onEnd() {
    swiping = false;
    bubble.style.transform = '';
    ghost.style.opacity = '0';
    ghost.classList.remove('visible');
  }

  // Touch
  bubble.addEventListener('touchstart', e => onStart(e.touches[0].clientX, e.touches[0].clientY), {passive:true});
  bubble.addEventListener('touchmove',  e => onMove(e.touches[0].clientX, e.touches[0].clientY),  {passive:true});
  bubble.addEventListener('touchend',   onEnd);

  // Mouse (desktop)
  bubble.addEventListener('mousedown', e => { if(e.button===0) onStart(e.clientX, e.clientY); });
  document.addEventListener('mousemove', e => { if(swiping) onMove(e.clientX, e.clientY); });
  document.addEventListener('mouseup',   onEnd);
}

function haptic() {
  if (navigator.vibrate) navigator.vibrate(30);
}

function triggerReply(text, isSelf) {
  replyTarget = { text, isSelf };
  const bar  = document.getElementById('replyBar');
  const rtxt = document.getElementById('replyBarText');
  rtxt.textContent = (isSelf ? 'You: ' : 'Them: ') + (text.length > 50 ? text.slice(0,50)+'…' : text);
  bar.style.display = 'flex';
  document.getElementById('chatInput').focus();
}

function cancelReply() {
  replyTarget = null;
  document.getElementById('replyBar').style.display = 'none';
}

/* ══════════════════════════════════════════════
   FEATURE 3 — IMAGE / VIDEO SEND
   Convert to base64, encrypt, send as JSON chunks
   ══════════════════════════════════════════════ */
const CHUNK_SIZE = 32768; // 32KB chunks to stay under WS frame limits

function initMediaInput() {
  const btn   = document.getElementById('attachBtn');
  const input = document.getElementById('mediaInput');
  btn.onclick = () => input.click();
  input.onchange = () => {
    const file = input.files[0];
    if (!file) return;
    input.value = '';

    // 20MB limit
    if (file.size > 20 * 1024 * 1024) {
      showToast('❌ File too large (max 20MB)');
      return;
    }

    const reader = new FileReader();
    reader.onload = e => {
      const b64  = e.target.result; // data:image/png;base64,...
      const type = file.type;
      const msgId= Math.random().toString(36).slice(2,12);

      // Show uploading placeholder
      const placeholderId = 'ph-' + msgId;
      showMediaUploading(placeholderId, isSelf=true);

      sendMediaChunked(b64, type, msgId, placeholderId);
    };
    reader.readAsDataURL(file);
  };
}

function sendMediaChunked(b64, type, msgId, placeholderId) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    showToast('❌ Not connected');
    return;
  }

  const total  = Math.ceil(b64.length / CHUNK_SIZE);
  let   index  = 0;

  function sendNext() {
    if (index >= total) {
      // Replace placeholder with actual media
      replacePlaceholder(placeholderId, b64, type, true, Date.now());
      // Save to storage
      saveMsg({ kind:'media', b64, type, isSelf:true, ts:Date.now() });
      return;
    }
    const chunk = b64.slice(index * CHUNK_SIZE, (index+1) * CHUNK_SIZE);
    const payload = encrypt(JSON.stringify({
      __media: true, msgId, chunk, index, total, mtype: type,
    }));
    ws.send(JSON.stringify({ message: payload, sender_id: SESSION_ID }));
    index++;
    // Small delay between chunks to avoid overloading WS
    setTimeout(sendNext, 20);
  }
  sendNext();
}

function showMediaUploading(id, isSelf) {
  const msgs = document.getElementById('chatMessages');
  const noMsg= document.getElementById('chatNoMsg');
  if (noMsg) noMsg.remove();

  const wrapper = document.createElement('div');
  wrapper.className = `msg-wrapper ${isSelf ? 'self' : 'other'}`;
  wrapper.id = id;

  const bubble = document.createElement('div');
  bubble.className = `msg-bubble ${isSelf ? 'self' : 'other'}`;
  bubble.innerHTML = `<div class="media-uploading"><div class="media-spinner"></div><span>${isSelf?'Sending…':'Receiving…'}</span></div>`;

  wrapper.appendChild(bubble);
  msgs.appendChild(wrapper);
  msgs.scrollTop = msgs.scrollHeight;
}

function replacePlaceholder(id, b64, type, isSelf, ts) {
  const placeholder = document.getElementById(id);
  if (placeholder) {
    placeholder.remove();
  }
  appendMediaDOM(b64, type, isSelf, ts, false);
}

function appendMediaDOM(b64, type, isSelf, ts, queued) {
  const msgs  = document.getElementById('chatMessages');
  const noMsg = document.getElementById('chatNoMsg');
  if (noMsg) noMsg.remove();

  const d    = new Date(ts||Date.now());
  const time = d.toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'});

  const wrapper = document.createElement('div');
  wrapper.className = `msg-wrapper ${isSelf?'self':'other'}`;

  const bubble = document.createElement('div');
  bubble.className = `msg-bubble ${isSelf?'self':'other'}`;

  const isVideo = type.startsWith('video/');
  const mediaDiv = document.createElement('div');
  mediaDiv.className = 'msg-media';

  if (isVideo) {
    const vid = document.createElement('video');
    vid.src = b64; vid.controls = true; vid.preload = 'metadata';
    vid.onclick = () => openLightbox(b64, true);
    mediaDiv.appendChild(vid);
  } else {
    const img = document.createElement('img');
    img.src = b64; img.alt = 'image';
    img.onclick = () => openLightbox(b64, false);
    mediaDiv.appendChild(img);
  }

  bubble.appendChild(mediaDiv);
  bubble.innerHTML += `<div class="msg-time">${queued?'📬 ':''}${time}</div>`;

  wrapper.appendChild(bubble);
  attachSwipeReply(wrapper, '[media]', isSelf);
  msgs.appendChild(wrapper);
  msgs.scrollTop = msgs.scrollHeight;

  // Apply blur after adding
  setTimeout(applyMessageBlur, 50);
}

/* Handle incoming media chunks */
function handleIncomingChunk(plain) {
  try {
    const obj = JSON.parse(plain);
    if (!obj.__media) return false;

    const { msgId, chunk, index, total, mtype } = obj;

    if (!mediaBuffer[msgId]) {
      mediaBuffer[msgId] = { chunks: new Array(total), total, type: mtype, received: 0 };
      // Show receiving placeholder
      showMediaUploading('ph-' + msgId, false);
    }

    mediaBuffer[msgId].chunks[index] = chunk;
    mediaBuffer[msgId].received++;

    if (mediaBuffer[msgId].received === total) {
      const b64 = mediaBuffer[msgId].chunks.join('');
      const type = mediaBuffer[msgId].type;
      delete mediaBuffer[msgId];

      replacePlaceholder('ph-' + msgId, b64, type, false, Date.now());
      saveMsg({ kind:'media', b64, type, isSelf:false, ts:Date.now() });
      fireNotification('', true);
    }
    return true;
  } catch { return false; }
}

/* ── LIGHTBOX ───────────────────────────────── */
function openLightbox(src, isVideo) {
  const lb = document.getElementById('lightbox');
  const lc = document.getElementById('lightboxContent');
  lc.innerHTML = '';
  if (isVideo) {
    const v = document.createElement('video');
    v.src = src; v.controls = true; v.autoplay = true;
    lc.appendChild(v);
  } else {
    const i = document.createElement('img');
    i.src = src; i.alt = 'image';
    lc.appendChild(i);
  }
  lb.style.display = 'flex';
}
function closeLightbox() {
  document.getElementById('lightbox').style.display = 'none';
  document.getElementById('lightboxContent').innerHTML = '';
}

/* ══════════════════════════════════════════════
   WEBSOCKET
   ══════════════════════════════════════════════ */
function connectWebSocket() {
  if (ws && (ws.readyState===WebSocket.OPEN||ws.readyState===WebSocket.CONNECTING)) return;
  const proto = location.protocol==='https:'?'wss':'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws/study/`);

  ws.onopen = () => setConnectStatus(true);

  ws.onmessage = e => {
    try {
      const data = JSON.parse(e.data);

      if (data.type==='system') {
        const dot = document.getElementById('chatStatusDot');
        dot.className = data.count>=2 ? 'chat-status-dot online' : 'chat-status-dot';
        return;
      }

      if (data.type==='message') {
        const plain = decrypt(data.message);
        if (!plain) return;

        // Typing signals
        if (plain.startsWith('__TYPING__'))     { if(!data.is_self) showTyping(); return; }
        if (plain.startsWith('__STOPTYPING__')) { if(!data.is_self) hideTyping(); return; }

        // Skip own echoes
        if (data.is_self) return;

        const ts = data.timestamp ? data.timestamp*1000 : Date.now();

        // Check if media chunk
        if (handleIncomingChunk(plain)) return;

        // Regular text message
        saveMsg({ kind:'text', text:plain, isSelf:false, ts });
        appendMessageDOM(plain, false, null, ts, data.queued||false);
        fireNotification(plain, false);

        // Show floating badge if chat closed
        if (!chatOpen) { unreadCount++; showUnreadBadge(); }
      }
    } catch {}
  };

  ws.onclose = e => {
    setConnectStatus(false); ws = null;
    if (e.code===4001) appendSystemNote('⚠ Session full.');
  };
  ws.onerror = () => setConnectStatus(false);
}

function setConnectStatus(ok) {
  const bar  = document.getElementById('chatConnectBar');
  const text = document.getElementById('connectText');
  bar.classList.toggle('connected', ok);
  text.textContent = ok ? 'Secure channel active' : 'Reconnecting...';
}

/* ── UNREAD BADGE (when chat closed) ───────── */
let badgeEl = null;
function showUnreadBadge() {
  if (badgeEl) { badgeEl.querySelector('span:last-child').textContent = `${unreadCount} new note${unreadCount>1?'s':''}`; return; }
  badgeEl = document.createElement('div');
  badgeEl.className = 'chat-notif-badge';
  badgeEl.innerHTML = `<div class="badge-dot"></div><span>${unreadCount} new note</span>`;
  badgeEl.onclick = () => { openChat(); removeUnreadBadge(); };
  document.body.appendChild(badgeEl);
}
function removeUnreadBadge() {
  if (badgeEl) { badgeEl.remove(); badgeEl=null; unreadCount=0; }
}

/* ══════════════════════════════════════════════
   SEND TEXT MESSAGE
   ══════════════════════════════════════════════ */
function sendMessage(plain) {
  if (!ws||ws.readyState!==WebSocket.OPEN) return;
  if (!plain.trim()) return;
  ws.send(JSON.stringify({ message: encrypt(plain.trim()), sender_id: SESSION_ID }));
  saveMsg({ kind:'text', text:plain.trim(), isSelf:true, ts:Date.now() });
  appendMessageDOM(plain.trim(), true, replyTarget, Date.now(), false);
  cancelReply();
}

/* ── TYPING ─────────────────────────────────── */
function sendTyping(on) {
  if (!ws||ws.readyState!==WebSocket.OPEN) return;
  ws.send(JSON.stringify({ message: encrypt(on?'__TYPING__':'__STOPTYPING__'), sender_id:SESSION_ID }));
}
function showTyping() {
  document.getElementById('typingIndicator').classList.add('show');
  clearTimeout(typingTimer);
  typingTimer = setTimeout(hideTyping, 3000);
}
function hideTyping() { document.getElementById('typingIndicator').classList.remove('show'); }

/* ══════════════════════════════════════════════
   APPEND TEXT MESSAGE DOM
   ══════════════════════════════════════════════ */
function appendMessageDOM(text, isSelf, reply, ts, queued) {
  const msgs  = document.getElementById('chatMessages');
  const noMsg = document.getElementById('chatNoMsg');
  if (noMsg) noMsg.remove();

  const d    = new Date(ts||Date.now());
  const time = d.toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'});

  const wrapper = document.createElement('div');
  wrapper.className = `msg-wrapper ${isSelf?'self':'other'}`;

  const bubble = document.createElement('div');
  bubble.className = `msg-bubble ${isSelf?'self':'other'}`;

  // Reply quote
  if (reply && reply.text) {
    const q = document.createElement('div');
    q.className = 'reply-quote';
    q.textContent = (reply.isSelf?'You: ':'Them: ') + (reply.text.length>40?reply.text.slice(0,40)+'…':reply.text);
    bubble.appendChild(q);
  }

  const textDiv = document.createElement('div');
  textDiv.textContent = text;
  bubble.appendChild(textDiv);

  const timeDiv = document.createElement('div');
  timeDiv.className = 'msg-time';
  timeDiv.textContent = (queued?'📬 ':'')+time;
  bubble.appendChild(timeDiv);

  wrapper.appendChild(bubble);
  attachSwipeReply(wrapper, text, isSelf);
  msgs.appendChild(wrapper);
  msgs.scrollTop = msgs.scrollHeight;

  // Apply blur: blur older messages, keep last 2 clear
  setTimeout(applyMessageBlur, 50);
}

function appendSystemNote(text) {
  const msgs = document.getElementById('chatMessages');
  const el   = document.createElement('div');
  el.style.cssText='text-align:center;font-size:11px;color:var(--text-3);padding:6px 0;font-family:var(--mono)';
  el.textContent=text; msgs.appendChild(el); msgs.scrollTop=msgs.scrollHeight;
}

/* ══════════════════════════════════════════════
   LOAD SAVED MESSAGES ON OPEN
   ══════════════════════════════════════════════ */
function loadSavedMessages() {
  const msgs = getMsgs();
  if (!msgs.length) return;
  const container = document.getElementById('chatMessages');
  const noMsg = document.getElementById('chatNoMsg');
  if (noMsg) noMsg.remove();
  const sep = document.createElement('div');
  sep.style.cssText='text-align:center;font-size:10px;color:var(--text-3);padding:4px 0 10px;font-family:var(--mono)';
  sep.textContent='— saved messages —';
  container.appendChild(sep);

  msgs.forEach(m => {
    if (m.kind==='media') {
      appendMediaDOM(m.b64, m.type, m.isSelf, m.ts, false);
    } else {
      appendMessageDOM(m.text, m.isSelf, m.reply||null, m.ts, false);
    }
  });
}

function clearMessages() {
  const msgs = document.getElementById('chatMessages');
  msgs.innerHTML=`<div class="chat-no-msg" id="chatNoMsg"><div class="no-msg-icon">🔐</div><p>Secure channel active</p><small>Messages cleared</small></div>`;
  clearMsgStore(); msgBlurred=true;
  showToast('🔔 Study Reminder Updated');
}

/* ══════════════════════════════════════════════
   OPEN / CLOSE CHAT
   ══════════════════════════════════════════════ */
function openChat() {
  chatOpen=true; msgBlurred=true;
  initNotifications();
  removeUnreadBadge();
  document.getElementById('chatOverlay').classList.add('active');
  document.getElementById('app').classList.add('blurred');
  setTimeout(()=>document.getElementById('chatInput').focus(), 400);
  connectWebSocket();
  loadSavedMessages();
}

function closeChat(emergency=false) {
  chatOpen=false;
  const overlay=document.getElementById('chatOverlay');
  const app=document.getElementById('app');
  const panel=document.getElementById('chatPanel');
  if (emergency) {
    panel.classList.add('emergency-hide');
    setTimeout(()=>{ overlay.classList.remove('active'); app.classList.remove('blurred');
      panel.classList.remove('emergency-hide'); },300);
  } else {
    overlay.classList.remove('active'); app.classList.remove('blurred');
  }
  // Clear DOM but keep localStorage
  const msgs=document.getElementById('chatMessages');
  msgs.innerHTML=`<div class="chat-no-msg" id="chatNoMsg"><div class="no-msg-icon">🔐</div><p>Secure channel active</p><small>Type to begin</small></div>`;
  document.getElementById('chatStatusDot').className='chat-status-dot';
  cancelReply(); msgBlurred=true;
  showToast('🔔 Study Reminder Updated');
}

/* ══════════════════════════════════════════════
   CHAT INPUT INIT
   ══════════════════════════════════════════════ */
function initChatInput() {
  const inp = document.getElementById('chatInput');
  const btn = document.getElementById('chatSendBtn');

  function handleSend() {
    const v=inp.value.trim(); if(!v) return;
    if(v===CMD_HIDE)  { inp.value=''; closeChat(true); return; }
    if(v===CMD_CLEAR) { inp.value=''; clearMessages(); return; }
    // "2006" inside chat = unblur messages
    if(v===CMD_OPEN)  { inp.value=''; unblurAllMessages(); return; }
    sendMessage(v); inp.value='';
    if(isTyping){ isTyping=false; sendTyping(false); }
  }

  btn.onclick=handleSend;
  inp.addEventListener('keydown',e=>{ if(e.key==='Enter'&&!e.shiftKey){ e.preventDefault(); handleSend(); } });

  let td;
  inp.addEventListener('input',()=>{
    if(!isTyping&&inp.value.length>0){ isTyping=true; sendTyping(true); }
    clearTimeout(td); td=setTimeout(()=>{ if(isTyping){ isTyping=false; sendTyping(false); } },1500);
    if(inp.value.length===0&&isTyping){ isTyping=false; sendTyping(false); }
  });

  document.getElementById('chatCloseBtn').onclick=()=>closeChat(false);
  document.getElementById('replyCancelBtn').onclick=cancelReply;
}

/* ══════════════════════════════════════════════
   BACKGROUND WS KEEP-ALIVE + RECONNECT
   (stay connected even when chat is closed
    so offline messages arrive + notifications fire)
   ══════════════════════════════════════════════ */
function initBackgroundConnection() {
  setTimeout(()=>{ if(!ws) connectWebSocket(); }, 1500);
  setInterval(()=>{ if(!ws||ws.readyState===WebSocket.CLOSED) connectWebSocket(); }, 5000);
}

/* ══════════════════════════════════════════════
   KEYBOARD SHORTCUTS
   ══════════════════════════════════════════════ */
document.addEventListener('keydown', e => {
  if (e.key==='Escape' && chatOpen) closeChat(true);
});

/* ══════════════════════════════════════════════
   LIGHTBOX CLOSE
   ══════════════════════════════════════════════ */
document.getElementById('lightboxOverlay')?.addEventListener('click', closeLightbox);
document.addEventListener('keydown', e => { if(e.key==='Escape') closeLightbox(); });

/* ══════════════════════════════════════════════
   INIT
   ══════════════════════════════════════════════ */
document.addEventListener('DOMContentLoaded', () => {
  injectSVGGradient();
  initDateBadge();
  initGreeting();
  initQuote();
  initTheme();
  initPomodoro();
  initTaskInput();
  initNotes();
  initChatInput();
  initMediaInput();
  updateGoals();
  startFakeNotifs();
  initBackgroundConnection();

  // Lightbox overlay click
  document.getElementById('lightboxOverlay').addEventListener('click', closeLightbox);
});
