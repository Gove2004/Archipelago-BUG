// 元素合成逻辑 (前端)
let elements = [];
let selA = null, selB = null;
let promptsText = '';

const elementsList = document.getElementById('elementsList');
const slotA = document.getElementById('slotA');
const slotB = document.getElementById('slotB');
const resultBox = document.getElementById('resultBox');
const resultSection = document.getElementById('resultSection');
const combineBtn = document.getElementById('combineBtn');
const clearSelBtn = document.getElementById('clearSel');
const apiKeyInput = document.getElementById('apiKey');
const reloadFilesBtn = document.getElementById('reloadFiles');
const apiBaseInput = document.getElementById('apiBase');
const modelInput = document.getElementById('modelInput');
const storySlot = document.getElementById('storySlot');
let storyElement = null;
const dropElementBtn = document.getElementById('dropElement');

// Default API / model settings
const API_BASE = 'https://api.kkyyxx.xyz/v1/chat/completions';
const DEFAULT_MODEL = 'gpt-5';

// Check whether a string contains characters outside ISO-8859-1 (code point > 255)
function containsNonLatin1(str){
  for(let i=0;i<str.length;i++){
    const code = str.charCodeAt(i);
    if(code > 255) return true;
  }
  return false;
}

// Audio state and helpers (Web Audio API)
let audioCtx = null;
let masterGain = null;
// force enable sound and fixed loud volume (no user volume control)
let soundEnabled = true;

// Rarity tier mapping helpers
function getRarityTier(val){
  const labels = { common: '平凡', uncommon: '普通', rare: '稀有', epic: '史诗', legendary: '传说' };
  let num = parseFloat(val);
  if(Number.isNaN(num)) num = 0.01;
  if(num < 0) num = 0; if(num > 1) num = 1;
  let key;
  if(num < 0.2) key = 'common';
  else if(num < 0.4) key = 'uncommon';
  else if(num < 0.6) key = 'rare';
  else if(num < 0.8) key = 'epic';
  else key = 'legendary';
  return { key, label: labels[key], value: num };
}

function ensureAudio(){
  if(!soundEnabled) return false;
  if(!audioCtx){
    try{
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      masterGain = audioCtx.createGain();
      // force loud volume
      masterGain.gain.value = 1.0;
      masterGain.connect(audioCtx.destination);
    }catch(e){
      console.warn('Audio init failed', e);
      audioCtx = null; masterGain = null; return false;
    }
  }else{
    if(masterGain) masterGain.gain.value = 1.0;
  }
  return !!audioCtx;
}

// sound is forced on and volume fixed (no UI control)

function playTone(freq, type='sine', duration=0.12, when=0, vol=1){
  if(!ensureAudio()) return;
  const o = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.value = 0.0001;
  o.connect(g); g.connect(masterGain);
  const t = audioCtx.currentTime + when;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol * 0.8, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + duration);
  o.start(t); o.stop(t + duration + 0.02);
}

function playClick(){ playTone(1200,'square',0.06,0,0.12); }
function playDrag(){ playTone(800,'sine',0.01,0,0.01); }
function playDrop(){ playTone(520,'sawtooth',0.12,0,0.16); }
function playSuccess(){ if(!ensureAudio()) return; playTone(640,'sine',0.12,0,0.18); setTimeout(()=>playTone(820,'triangle',0.14,0,0.14),120); setTimeout(()=>playTone(1000,'sine',0.14,0,0.12),280); }
function playFail(){ playTone(200,'sine',0.22,0,0.18); }

async function loadFiles(){
  try{
    // now we expect JSON files
    const w = await fetch('world.json');
    const p = await fetch('prompts.json');
    const worldRaw = await w.text();
    promptsText = await p.text();

    // parse prompts.json (must be JSON)
    try{
      const jp = JSON.parse(promptsText);
      window.elementPrompt = jp.elementPrompt || jp.element || '';
      window.storyPrompt = jp.storyPrompt || jp.story || '';
    }catch(e){
      throw new Error('解析 prompts.json 失败：' + e.message);
    }

    // parse world.json (must be JSON with keys elements, initialStory)
    try{
      const jw = JSON.parse(worldRaw);
      elements = Array.isArray(jw.elements) ? jw.elements.map(normalizeElement) : [];
      window.initialStory = jw.initialStory || '';
    }catch(e){
      throw new Error('解析 world.json 失败：' + e.message);
    }

    // populate page pieces
    const worldTextEl = document.getElementById('worldText');
    if(worldTextEl) worldTextEl.textContent = worldRaw.trim();
    const storyBox = document.getElementById('storyBox');
    if(storyBox) storyBox.value = window.initialStory || '';

    renderElements();
    updateSelectionUI();
  }catch(e){
    const worldTextEl = document.getElementById('worldText');
    if(worldTextEl) worldTextEl.textContent = '无法加载 world.json 或 prompts.json：'+e;
    else console.warn('无法加载 world 或 prompts：', e);
  }
}


function normalizeElement(obj){
  // Ensure element has only the allowed fields and normalized types
  const name = (obj.name||obj.title||'Unnamed').toString();
  const id = (obj.id || name.toLowerCase().replace(/[^a-z0-9_-]/ig,'-')).toString();
  const description = (obj.description||'').toString();
  let rarity = (obj.rarity===undefined)?0.01:parseFloat(obj.rarity);
  if(Number.isNaN(rarity)) rarity = 0.01;
  if(rarity < 0) rarity = 0; if(rarity > 1) rarity = 1;
  return { name, id, rarity, description };
}

// parse prompts.txt into element prompt and story prompt (split by marker)
// Legacy prompt marker parsing removed — prompts.json is required and parsed in loadFiles

// Story continuation: call AI with story prompt and return text, or fallback
async function continueStoryWithAI(apiKey, model, elementObj, currentStory, storyPrompt){
  if(!storyPrompt) throw new Error('story prompt 未加载');
  const apiBaseToUse = (apiBaseInput && apiBaseInput.value && apiBaseInput.value.trim())?apiBaseInput.value.trim():API_BASE;
  if(!apiBaseToUse.startsWith('http')) throw new Error('无效的 API Base URL: '+apiBaseToUse);
  const messages = [
    { role: 'system', content: storyPrompt },
    { role: 'user', content: `current_story:\n${currentStory}\n\nelement: ${JSON.stringify(elementObj)}` }
  ];
  const resp = await fetch(apiBaseToUse,{
    method:'POST',
    headers:{ 'Content-Type':'application/json', 'Authorization': `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages, max_tokens:300, temperature:0.8 })
  });
  if(!resp.ok){ const txt = await resp.text(); throw new Error('AI 请求失败: '+resp.status+' '+txt); }
  const j = await resp.json();
  const content = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  if(!content) throw new Error('AI 未返回文本');
  return content.trim();
}


function renderElements(){
  elementsList.innerHTML = '';
  for(const el of elements){
    const d = document.createElement('div');
    const rinfo = getRarityTier(el.rarity===undefined?0.01:el.rarity);
    d.className = 'elem ' + rinfo.key;
    d.innerHTML = `<div class="name">${escapeHtml(el.name)}<span class="badge ${rinfo.key}">${escapeHtml(rinfo.label)}</span></div><span class="meta">${escapeHtml(el.id)}</span>`;
    d.dataset.id = el.id;
    d.setAttribute('draggable','true');
    d.addEventListener('dragstart',(ev)=>onDragStart(ev, el));
    d.onclick = ()=>{ onElementClick(el); showDetails(el); };
    if(selA && selA.id===el.id) d.classList.add('selected');
    if(selB && selB.id===el.id) d.classList.add('selected');
    if(window.currentDetail && window.currentDetail.id===el.id) d.classList.add('focused');
    elementsList.appendChild(d);
  }
}

function onElementClick(el){
  // clicking will place into first available slot (A then B), or clear if already in a slot
  if(selA && selA.id===el.id){ clearSlot('A'); return; }
  if(selB && selB.id===el.id){ clearSlot('B'); return; }
  if(!selA){ setSlot('A', el); }
  else if(!selB){ setSlot('B', el); }
  else { setSlot('A', el); }
}

function updateSelectionUI(){
  // render slot contents (cards) instead of plain text
  renderSlot('A');
  renderSlot('B');
  renderSlot('story');
}

function renderSlot(which){
  let slotEl, el;
  if(which === 'A'){ slotEl = slotA; el = selA; }
  else if(which === 'B'){ slotEl = slotB; el = selB; }
  else if(which === 'story'){ slotEl = storySlot; el = storyElement; }
  else return;
  if(!slotEl) return;
  const content = slotEl.querySelector('.slotContent');
  if(!content) return;
  if(!el){
    content.innerHTML = '<span class="slotEmpty">—</span>';
    return;
  }
  const rinfo = getRarityTier(el.rarity===undefined?0.01:el.rarity);
  const html = `
    <div class="slotCard ${rinfo.key}">
      <div class="name">${escapeHtml(el.name)} <span class="badge ${rinfo.key}">${escapeHtml(rinfo.label)}</span></div>
      <div class="meta">${escapeHtml(el.id)}</div>
    </div>`;
  content.innerHTML = html;
}

function clearSlot(which){
  if(which==='A') selA=null; else selB=null;
  updateSelectionUI(); renderElements();
}

function setSlot(which, el){
  if(which==='A') selA = el; else selB = el;
  updateSelectionUI(); renderElements();
}

clearSelBtn.onclick = ()=>{ selA=null; selB=null; renderElements(); updateSelectionUI(); resultBox.textContent='已清除槽位'; };
// also clear story slot when clearing selections
clearSelBtn.onclick = ()=>{ selA=null; selB=null; storyElement=null; renderElements(); updateSelectionUI(); resultBox.textContent='已清除槽位'; };
clearSelBtn.addEventListener('click', ()=>{ playClick(); });
if(reloadFilesBtn) reloadFilesBtn.onclick = ()=>loadFiles();

// story UI elements
const storyBox = document.getElementById('storyBox');
const resetStoryBtn = document.getElementById('resetStory');
const submitElementBtn = document.getElementById('submitElement');
const playStoryBtn = document.getElementById('playStory');

if(resetStoryBtn){
  resetStoryBtn.addEventListener('click', ()=>{
    if(storyBox) storyBox.value = window.initialStory || '';
    playClick();
  });
}

if(submitElementBtn){
  submitElementBtn.addEventListener('click', async ()=>{
    // prefer story slot element, then current detail, then A/B
    let el = storyElement || window.currentDetail || selA || selB;
    if(!el){ alert('请先选中或拖入一个元素到故事槽或选择槽位中的元素。'); return; }
    // ensure we have canonical element from elements array (if applicable)
    const found = elements.find(e=>e.id===el.id);
    if(found) el = found;
    const cur = (storyBox && storyBox.value)?storyBox.value: (window.initialStory || '');
    const apiKey = apiKeyInput.value.trim();
    const modelToUse = (modelInput && modelInput.value && modelInput.value.trim())?modelInput.value.trim():DEFAULT_MODEL;

    // UI: indicate processing
    const prevText = submitElementBtn.textContent;
    submitElementBtn.disabled = true;
    submitElementBtn.textContent = 'AI 处理中…';
    submitElementBtn.classList.add('loading');
    try{
      let cont = null;
    cont = await continueStoryWithAI(apiKey, modelToUse, el, cur, window.storyPrompt);

      if(storyBox){
        const existing = storyBox.value || '';
        const glue = existing.trim() ? '\n\n' : '';
        storyBox.value = existing + glue + cont;
        // auto-read the newly generated content
        try{ speakText(cont); }catch(e){ console.warn('auto TTS failed', e); }
      }
      playSuccess();
    }catch(err){
      console.warn('story continue error', err);
      if(storyBox){
        const existing = storyBox.value || '';
        const glue = existing.trim() ? '\n\n' : '';
        storyBox.value = existing + glue + fallback;
        try{ speakText(fallback); }catch(e){ console.warn('auto TTS failed', e); }
      }
      playFail();
    }finally{
      submitElementBtn.disabled = false;
      submitElementBtn.textContent = prevText;
      submitElementBtn.classList.remove('loading');
    }
  });
}

// Story TTS (朗读) using Web Speech API
if(playStoryBtn){
  let utter = null;
  playStoryBtn.addEventListener('click', ()=>{
    if(!('speechSynthesis' in window)){
      alert('当前浏览器不支持语音合成（Web Speech API）。');
      return;
    }
    const text = (storyBox && storyBox.value) ? storyBox.value.trim() : '';
    if(!text){ alert('故事内容为空，无法朗读。'); return; }
    // if speaking, cancel (acts as stop)
    if(window.speechSynthesis.speaking){
      window.speechSynthesis.cancel();
      playStoryBtn.textContent = '朗读故事';
      return;
    }
    utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'zh-CN';
    utter.rate = 1.0; // normal speed
    utter.pitch = 1.0;
    // choose a Chinese voice if available
    const voices = window.speechSynthesis.getVoices();
    if(voices && voices.length){
      const zh = voices.find(v=>/zh|Chinese|Mandarin/i.test(v.lang) || /谷歌|Microsoft|Microsoft Han/i.test(v.name));
      if(zh) utter.voice = zh;
    }
    utter.onstart = ()=>{ playStoryBtn.textContent = '停止朗读'; };
    utter.onend = ()=>{ playStoryBtn.textContent = '朗读故事'; };
    utter.onerror = ()=>{ playStoryBtn.textContent = '朗读故事'; console.warn('TTS error'); };
    // speak
    try{ window.speechSynthesis.speak(utter); }
    catch(e){ console.warn('TTS speak failed', e); alert('朗读失败：'+e); }
  });
}

// Reusable speak function to auto-read generated content
function speakText(text){
  if(!('speechSynthesis' in window)) return;
  try{ window.speechSynthesis.cancel(); }catch(e){}
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'zh-CN';
  u.rate = 1.0; u.pitch = 1.0;
  const voices = window.speechSynthesis.getVoices();
  if(voices && voices.length){
    const zh = voices.find(v=>/zh|Chinese|Mandarin/i.test(v.lang) || /谷歌|Microsoft|Microsoft Han/i.test(v.name));
    if(zh) u.voice = zh;
  }
  u.onstart = ()=>{ if(playStoryBtn) playStoryBtn.textContent = '停止朗读'; };
  u.onend = ()=>{ if(playStoryBtn) playStoryBtn.textContent = '朗读故事'; };
  u.onerror = ()=>{ if(playStoryBtn) playStoryBtn.textContent = '朗读故事'; console.warn('TTS error'); };
  try{ window.speechSynthesis.speak(u); }
  catch(e){ console.warn('TTS speak failed', e); }
}

// Warm up voices list (some browsers populate voices asynchronously)
if('speechSynthesis' in window){
  try{ window.speechSynthesis.getVoices(); }catch(e){}
  if(typeof window.speechSynthesis.onvoiceschanged === 'function'){
    window.speechSynthesis.onvoiceschanged = ()=>{ try{ window.speechSynthesis.getVoices(); }catch(e){} };
  }
}

// drag & drop handlers
function onDragStart(ev, el){
  ev.dataTransfer.setData('text/plain', el.id);
  ev.dataTransfer.effectAllowed = 'move';
  // short drag sound on user gesture
  playDrag();
}

function allowDragOver(ev){ ev.preventDefault(); ev.dataTransfer.dropEffect = 'move'; const el = ev.currentTarget; if(el && el.classList) el.classList.add('dragover'); }
function leaveDragOver(ev){ const el = ev.currentTarget; if(el && el.classList) el.classList.remove('dragover'); }

slotA.addEventListener('dragover', allowDragOver);
slotB.addEventListener('dragover', allowDragOver);
slotA.addEventListener('dragleave', leaveDragOver);
slotB.addEventListener('dragleave', leaveDragOver);

slotA.addEventListener('drop', (ev)=>{ ev.preventDefault(); const tgt = ev.currentTarget; if(tgt && tgt.classList) tgt.classList.remove('dragover'); const id = ev.dataTransfer.getData('text/plain'); const el = elements.find(e=>e.id===id); if(el) setSlot('A', el); playDrop(); });
slotB.addEventListener('drop', (ev)=>{ ev.preventDefault(); const tgt = ev.currentTarget; if(tgt && tgt.classList) tgt.classList.remove('dragover'); const id = ev.dataTransfer.getData('text/plain'); const el = elements.find(e=>e.id===id); if(el) setSlot('B', el); playDrop(); });

// story slot drag & drop
if(storySlot){
  storySlot.addEventListener('dragover', allowDragOver);
  storySlot.addEventListener('dragleave', leaveDragOver);
  storySlot.addEventListener('drop', (ev)=>{
    ev.preventDefault(); const tgt = ev.currentTarget; if(tgt && tgt.classList) tgt.classList.remove('dragover');
    const id = ev.dataTransfer.getData('text/plain'); const el = elements.find(e=>e.id===id);
    if(el){ storyElement = el; updateSelectionUI(); renderElements(); playDrop(); }
  });
}

// dropSlot (垃圾槽) — allow dragging an element here to delete it
const dropSlotEl = document.getElementById('dropSlot');
if(dropSlotEl){
  dropSlotEl.addEventListener('dragover', allowDragOver);
  dropSlotEl.addEventListener('dragleave', leaveDragOver);
  dropSlotEl.addEventListener('drop', (ev)=>{
    ev.preventDefault(); const tgt = ev.currentTarget; if(tgt && tgt.classList) tgt.classList.remove('dragover');
    const id = ev.dataTransfer.getData('text/plain'); const el = elements.find(e=>e.id===id);
    if(!el){ playFail(); return; }
    const ok = confirm(`确认永久粉碎 “${el.name}” 吗？此操作不可撤销。`);
    if(!ok) return;
    const removed = deleteElementById(el.id);
    if(removed){ playDrop(); resultBox.textContent = `已粉碎：${removed.name}`; }
    else { playFail(); resultBox.textContent = '粉碎失败：未找到元素'; }
  });
  // also support click on the slot to delete the preferred target (story/detail/A/B)
  dropSlotEl.addEventListener('click', ()=>{
    const target = storyElement || window.currentDetail || selA || selB;
    if(!target){ alert('请先选择一个要粉碎的元素（故事槽、右侧详情或槽位）。'); return; }
    const ok = confirm(`确认永久粉碎 “${target.name}” 吗？此操作不可撤销。`);
    if(!ok) return;
    const removed = deleteElementById(target.id);
    if(removed){ resultBox.textContent = `已粉碎：${removed.name}`; playSuccess(); }
    else{ resultBox.textContent = '粉碎失败：未找到元素'; playFail(); }
  });
}

combineBtn.addEventListener('click', async ()=>{
  if(!selA || !selB){ alert('请先将两个元素放入槽位 A 与 B'); return; }
  combineBtn.disabled = true; resultBox.textContent = '合成中…';
  // small start click sound
  playClick();
  // play a brief visual pulse
  resultBox.classList.add('particle-anim','play');
  setTimeout(()=>{ resultBox.classList.remove('play'); }, 700);
  try{
    const apiKey = apiKeyInput.value.trim();
    let created = null;
    if(!apiKey){
      resultBox.textContent = '合成失败：未提供 API 密钥。';
      playFail();
      return;
    }
    // Validate API key characters to avoid fetch header encoding errors in some browsers
    if(containsNonLatin1(apiKey)){
      resultBox.textContent = '合成失败：提供的 API 密钥包含非 Latin-1 字符，这会导致浏览器无法设置请求头。请使用仅包含 ASCII/Latin-1 字符的密钥，或通过后端代理转发请求。';
      console.warn('API key contains non-Latin-1 characters; aborting fetch to avoid header encoding error.');
      playFail();
      return;
    }
  // pick model from header input or default
  const modelToUse = (modelInput && modelInput.value && modelInput.value.trim())?modelInput.value.trim():DEFAULT_MODEL;
  // proceed with the API call (use elementPrompt parsed from prompts.txt)
  const sysPrompt = window.elementPrompt || promptsText;
  created = await combineWithAI_API(apiKey, modelToUse, selA, selB, sysPrompt);

    if(created){
      // 将 created 添加到元素列表（避免重复）
        // normalize rarity: support numeric 0-1 or textual labels
        const cr = (created.rarity===undefined)?0.01:created.rarity;
        const crInfo = getRarityTier(cr);
        created.rarity = crInfo.value;
        if(!elements.find(e=>e.id===created.id)){
          elements.push({id:created.id, name:created.name, rarity: created.rarity, description: created.description});
        }
        // set current detail to the created element and render
        window.currentDetail = created;
        renderElements();
        // animate fly from slots to result and show particle burst
        await animateCombineVisuals(selA, selB);
        playSuccess();
        showDetails(created);
        // set result section rarity color class
        if(resultSection){
          const rinfo = getRarityTier(created.rarity||0.01);
          const cls = rinfo.key;
          resultSection.classList.remove('common','uncommon','rare','legendary');
            resultSection.classList.remove('epic');
            resultSection.classList.add(cls);
        }
    }else{
      resultBox.textContent = '合成失败：AI 无返回或解析失败。';
      playFail();
    }
  }catch(e){
    resultBox.textContent = '合成出错：'+e;
    playFail();
  }finally{ combineBtn.disabled=false; }
});

function formatCreated(obj){
  const rinfo = getRarityTier(obj.rarity || 0.01); // Normalize rarity to tier info
  const badgeClass = rinfo.key;
  return `<div style="display:flex;align-items:center;justify-content:space-between">
    <strong style="font-size:18px">${escapeHtml(obj.name)}</strong>
    <span class="badge ${badgeClass}">${escapeHtml(rinfo.label)}</span>
  </div>
  <p style="margin-top:8px">${escapeHtml(obj.description || '无描述')}</p>
  <pre style="margin-top:8px">${escapeHtml(JSON.stringify(obj, null, 2))}</pre>`;
}

// show details of an element or created item in the right pane
function showDetails(obj){
  if(!obj) return;
  // show only the raw JSON (pretty-printed) in the details box
  try{
    const jsonText = JSON.stringify(obj, null, 2);
    // render inside a <pre> to preserve indentation reliably
    resultBox.innerHTML = `<pre class="detail-json">${escapeHtml(jsonText)}</pre>`;
  }catch(e){
    resultBox.textContent = String(obj);
  }
  // mark focused element in list
  window.currentDetail = obj;
  renderElements();
  // keep rarity class on the result section for styling (optional)
  if(resultSection){
    const rinfo = getRarityTier(obj.rarity || 0.01);
    const cls = rinfo.key;
    resultSection.classList.remove('common','uncommon','rare','legendary','epic');
    resultSection.classList.add(cls);
  }
}

function escapeHtml(s){ return String(s).replace(/[&<>\"]/g, c=>({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c]); }


// Visual helpers
function createParticle(x,y,color){
  const p = document.createElement('div');
  p.className = 'particle';
  p.style.left = (x-4)+'px';
  p.style.top = (y-4)+'px';
  p.style.width = '8px';
  p.style.height = '8px';
  p.style.background = color || '#fff';
  const dx = (Math.random()*200 - 100) + 'px';
  const dy = (Math.random()*200 - 120) + 'px';
  p.style.setProperty('--dx', dx);
  p.style.setProperty('--dy', dy);
  p.style.animation = `particleMove ${600 + Math.floor(Math.random()*300)}ms cubic-bezier(.2,.8,.2,1) forwards`;
  document.body.appendChild(p);
  setTimeout(()=>p.remove(), 1000);
}

function particleBurstAt(x,y,count,color){
  for(let i=0;i<count;i++) createParticle(x,y,color);
}

function animateFlyFromTo(sourceEl, targetRect){
  return new Promise(resolve=>{
    let srcRect = sourceEl.getBoundingClientRect();
    const clone = sourceEl.cloneNode(true);
    clone.classList.add('flying-clone');
    clone.style.left = srcRect.left + 'px';
    clone.style.top = srcRect.top + 'px';
    clone.style.width = srcRect.width + 'px';
    clone.style.height = srcRect.height + 'px';
    clone.style.transform = 'translate(0,0) scale(1)';
    document.body.appendChild(clone);
    // ensure layout
    requestAnimationFrame(()=>{
      const dx = (targetRect.left + targetRect.width/2) - (srcRect.left + srcRect.width/2);
      const dy = (targetRect.top + targetRect.height/2) - (srcRect.top + srcRect.height/2);
      clone.style.transform = `translate(${dx}px, ${dy}px) scale(0.5)`;
      clone.style.opacity = '0.0';
    });
    clone.addEventListener('transitionend', ()=>{ clone.remove(); resolve(); }, {once:true});
    // safety timeout
    setTimeout(()=>{ if(clone.parentElement) clone.remove(); resolve(); }, 1200);
  });
}

async function animateCombineVisuals(a,b){
  try{
    const tgtRect = resultBox.getBoundingClientRect();
    const srcA = elementsList.querySelector(`[data-id="${a.id}"]`);
    const srcB = elementsList.querySelector(`[data-id="${b.id}"]`);
    const anims = [];
    if(srcA) anims.push(animateFlyFromTo(srcA, tgtRect));
    if(srcB) anims.push(animateFlyFromTo(srcB, tgtRect));
    // wait for both or at least one
    await Promise.allSettled(anims);
    // burst particles at result center
    const cx = Math.round(tgtRect.left + tgtRect.width/2);
    const cy = Math.round(tgtRect.top + tgtRect.height/2);
    particleBurstAt(cx, cy, 18, '#ffd');
  }catch(e){
    // ignore visual errors
    console.warn('visual animate error', e);
  }
}

async function combineWithAI_API(apiKey, model, a, b, systemPrompt){
  // 构建用户消息，要求AI返回纯 JSON 对象
  const userMessage = `\n元素A: ${a.name}\n元素B: ${b.name}`;

  const messages = [
    {role:'system', content: systemPrompt},
    {role:'user', content: userMessage}
  ];

  // Note: using user-provided API key and API base input to call the API.
  const apiBaseToUse = (apiBaseInput && apiBaseInput.value && apiBaseInput.value.trim())?apiBaseInput.value.trim():API_BASE;
  // simple sanity check
  if(!apiBaseToUse.startsWith('http')) throw new Error('无效的 API Base URL: '+apiBaseToUse);
  const resp = await fetch(apiBaseToUse,{
    method:'POST',
    headers:{ 'Content-Type':'application/json', 'Authorization': `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages, max_tokens:300, temperature:0.8 })
  });

  if(!resp.ok){
    const txt = await resp.text();
    throw new Error('AI 请求失败: '+resp.status+" " + txt);
  }

  const j = await resp.json();
  const content = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  if(!content) throw new Error('AI 未返回文本');

  // 尝试从 content 中提取 JSON（允许前后有说明）
  const json = extractJSON(content);
  if(!json) throw new Error('无法从AI响应中解析到 JSON');
  // 确保 id/name
  if(!json.id) json.id = (json.name || (a.name+'_'+b.name)).toLowerCase().replace(/\s+/g,'_');
  if(!json.name) json.name = json.id;
  return json;
}

function extractJSON(text){
  // 找到第一个 { 和最后一个 }
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if(first===-1 || last===-1 || last<=first) return null;
  const sub = text.slice(first, last+1);
  try{ return JSON.parse(sub); }catch(e){
    // 尝试宽松修正（例如单引号）
    try{ return JSON.parse(sub.replace(/\'/g,'"')); }catch(e2){ return null; }
  }
}

// 启动
loadFiles();

function deleteElementById(id){
  const idx = elements.findIndex(e=>e.id === id);
  if(idx === -1) return false;
  const removed = elements.splice(idx,1)[0];
  // clear any references in slots/details
  if(selA && selA.id === id) selA = null;
  if(selB && selB.id === id) selB = null;
  if(storyElement && storyElement.id === id) storyElement = null;
  if(window.currentDetail && window.currentDetail.id === id) window.currentDetail = null;
  renderElements();
  updateSelectionUI();
  return removed;
}

// Wire up the 粉碎 (permanent delete) button
if(dropElementBtn){
  dropElementBtn.addEventListener('click', ()=>{
    // prefer story slot element, then current detail, then A/B
    const target = storyElement || window.currentDetail || selA || selB;
    if(!target){ alert('请先在故事槽、右侧详情或槽位中选择要粉碎的元素。'); return; }
    const ok = confirm(`确认永久粉碎 “${target.name}” 吗？此操作不可撤销。`);
    if(!ok) return;
    const removed = deleteElementById(target.id);
    if(removed){
      resultBox.textContent = `已粉碎：${removed.name}`;
      playSuccess();
    }else{
      resultBox.textContent = '粉碎失败：未找到元素';
      playFail();
    }
  });
}

// Expose for debugging
window._game = { elements, loadFiles };
