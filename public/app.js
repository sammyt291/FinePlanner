const app = document.querySelector('#app');
const state = { user: null, boards: [], board: null, permission: null, tab: 'board', share: new URLSearchParams(location.search).get('share'), editing: null };
const api = async (url, options = {}) => {
  const res = await fetch(url + (state.share && url.includes('/api/boards/') ? `${url.includes('?') ? '&' : '?'}share=${state.share}` : ''), { headers: { 'Content-Type': 'application/json' }, ...options });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
};
const html = (strings, ...values) => strings.map((s, i) => s + (values[i] ?? '')).join('');
const esc = (value) => String(value ?? '').replace(/[&<>"]/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
const color = (id) => state.board?.colors.find((c) => c.id === id)?.color || '#334155';
const tag = (id) => state.board?.tags.find((t) => t.id === id);
const canEdit = () => ['owner', 'editor'].includes(state.permission);

async function init() {
  try { state.user = (await api('/api/me')).user; } catch {}
  const match = location.pathname.match(/\/board\/([^/]+)/);
  if (match) await loadBoard(match[1]);
  else if (state.user) await loadBoards();
  render();
}
async function loadBoards() { state.boards = (await api('/api/boards')).boards; }
async function loadBoard(id) { const data = await api(`/api/boards/${id}`); state.board = data.board; state.permission = data.permission; }
async function mutate(url, body, method = 'POST') { const data = await api(url, { method, body: JSON.stringify(body) }); if (data.board) state.board = data.board; render(); }

function shell(content) { return html`<header class="header"><div class="logo">FinePlanner</div><div>${state.user ? esc(state.user.username) + ' <button class="secondary" onclick="logout()">Logout</button>' : ''}</div></header><div class="container">${content}</div>`; }
function render() {
  if (!state.user && !state.board) return renderAuth();
  if (state.board) return renderBoard();
  app.innerHTML = shell(html`<div class="panel"><div class="row"><input id="newBoard" placeholder="New board name"><button onclick="createBoard()">Create board</button></div></div><div class="grid">${state.boards.map((b) => html`<button class="secondary" onclick="openBoard('${b.id}')">${esc(b.name)} — ${b.permission}</button>`).join('')}</div>`);
}
function renderAuth() {
  app.innerHTML = html`<section class="auth"><h1>FinePlanner</h1><p class="muted">Self-hosted Kanban boards with Resend email confirmation.</p><div class="tabs"><button class="tab active" onclick="showAuth('login')">Login</button><button class="tab" onclick="showAuth('register')">Register</button><button class="tab" onclick="showAuth('confirm')">Confirm</button></div><div id="authBody"></div></section>`;
  showAuth('login');
}
function showAuth(mode) {
  const body = document.querySelector('#authBody');
  body.innerHTML = mode === 'login' ? html`<div class="grid"><input id="login" placeholder="Email or username"><input id="password" type="password" placeholder="Password"><button onclick="login()">Login</button></div>` : mode === 'register' ? html`<div class="grid"><input id="username" placeholder="Username"><input id="email" placeholder="Email"><input id="password" type="password" placeholder="Password"><button onclick="register()">Send confirmation code</button><p id="dev" class="muted"></p></div>` : html`<div class="grid"><input id="email" placeholder="Email"><input id="code" placeholder="6-digit code"><button onclick="confirmCode()">Confirm and login</button></div>`;
}
function renderBoard() {
  app.innerHTML = shell(html`<div class="tabs"><button class="tab ${state.tab==='board'?'active':''}" onclick="setTab('board')">Board</button><button class="tab ${state.tab==='globals'?'active':''}" onclick="setTab('globals')">Global colors & tags</button><button class="tab ${state.tab==='sharing'?'active':''}" onclick="setTab('sharing')">Sharing</button><button class="secondary" onclick="backHome()">Boards</button></div>${state.tab === 'board' ? boardView() : state.tab === 'globals' ? globalsView() : sharingView()}${state.editing ? settingsModal() : ''}`);
  attachDnD();
}
function boardView() { return html`<h2>${esc(state.board.name)} <span class="muted">${state.permission}</span></h2><div class="board-layout">${state.board.lists.map(listView).join('')}${canEdit() ? '<button class="add-list" onclick="addList()">+ List</button>' : ''}</div>`; }
function listView(list) { return html`<section class="list" data-list="${list.id}" style="border-color:${color(list.colorId)}"><div class="list-head"><h3>${esc(list.title)}</h3>${canEdit()?`<button class="secondary" onclick="editThing('list','${list.id}')">⚙</button>`:''}</div><div class="cards">${list.cards.map((card) => cardView(card)).join('')}</div>${canEdit()?`<div class="row"><input onkeydown="if(event.key==='Enter') addCard('${list.id}', this)" placeholder="Add card"><button onclick="addCard('${list.id}', this.previousElementSibling)">Add</button></div>`:''}</section>`; }
function cardView(card) { return html`<article class="card" draggable="${canEdit()}" data-card="${card.id}" style="border-color:${color(card.colorId)}"><div class="card-title"><strong>${esc(card.title)}</strong>${canEdit()?`<button class="secondary" onclick="editThing('card','${card.id}')">⚙</button>`:''}</div><div>${card.tagIds.map((id) => tag(id)).filter(Boolean).map((t) => `<span class="tag" style="background:${t.color}">${esc(t.name)}</span>`).join('')}</div></article>`; }
function globalsView() { return html`<div class="panel"><h3>Colors</h3><div class="row"><input id="colorName" placeholder="Color name"><input id="colorValue" type="color" value="#38bdf8"><button onclick="addColor()">Add color</button></div><div class="pill-list">${state.board.colors.map((c) => `<span class="tag" style="background:${c.color}">${esc(c.name)}</span>`).join('')}</div></div><div class="panel"><h3>Tags</h3><div class="row"><input id="tagName" placeholder="Tag name"><input id="tagColor" type="color" value="#a78bfa"><button onclick="addTag()">Add tag</button></div><div class="pill-list">${state.board.tags.map((t) => `<span class="tag" style="background:${t.color}">${esc(t.name)} <button class="danger" onclick="deleteTag('${t.id}')">×</button></span>`).join('')}</div></div>`; }
function sharingView() { return html`<div class="panel"><h3>Share by URL</h3><div class="row"><select id="linkPerm"><option value="editor">Editor</option><option value="view">View only</option></select><button onclick="makeLink()">Create share link</button></div><p id="shareOut" class="muted"></p></div><div class="panel"><h3>Share with user</h3><div class="row"><input id="shareLookup" placeholder="Email or username"><select id="sharePerm"><option value="editor">Editor</option><option value="view">View only</option></select><button onclick="shareUser()">Share</button></div></div><div class="panel"><h3>Users with access</h3>${state.board.userShares.map((s) => `<div class="row"><span>${esc(s.userId)}</span><select onchange="changeShare('${s.userId}', this.value)"><option ${s.permission==='editor'?'selected':''} value="editor">Editor</option><option ${s.permission==='view'?'selected':''} value="view">View only</option></select><button class="danger" onclick="revokeShare('${s.userId}')">Revoke</button></div>`).join('') || '<p class="muted">No direct user shares yet.</p>'}</div>`; }
function settingsModal() { const item = findEditing(); return html`<div class="modal" onclick="state.editing=null;render()"><div class="modal-content" onclick="event.stopPropagation()"><h3>Edit ${state.editing.type}</h3><label>Color</label><select id="editColor"><option value="">None</option>${state.board.colors.map((c) => `<option value="${c.id}" ${item.colorId===c.id?'selected':''}>${esc(c.name)}</option>`).join('')}</select><h4>Tags</h4>${state.board.tags.map((t) => `<label><input type="checkbox" value="${t.id}" ${item.tagIds.includes(t.id)?'checked':''}> ${esc(t.name)}</label><br>`).join('')}<br><button onclick="saveSettings()">Save</button></div></div>`; }
function findEditing() { if (state.editing.type === 'list') return state.board.lists.find((l) => l.id === state.editing.id); return state.board.lists.flatMap((l) => l.cards).find((c) => c.id === state.editing.id); }
function attachDnD(){ if(!canEdit()) return; document.querySelectorAll('.card').forEach((card)=>{ card.ondragstart=(e)=>{card.classList.add('dragging'); e.dataTransfer.setData('text/plain', card.dataset.card);}; card.ondragend=()=>card.classList.remove('dragging');}); document.querySelectorAll('.list').forEach((list)=>{ list.ondragover=(e)=>{e.preventDefault(); list.classList.add('over');}; list.ondragleave=()=>list.classList.remove('over'); list.ondrop=(e)=>{e.preventDefault(); list.classList.remove('over'); moveCard(e.dataTransfer.getData('text/plain'), list.dataset.list, list.querySelectorAll('.card:not(.dragging)').length);};}); }
async function login(){ await api('/api/login',{method:'POST',body:JSON.stringify({login:document.querySelector('#login').value,password:document.querySelector('#password').value})}); location.href='/'; }
async function register(){ const d=await api('/api/register',{method:'POST',body:JSON.stringify({username:username.value,email:email.value,password:password.value})}); dev.textContent=d.devCode?`Dev code: ${d.devCode}`:d.message; }
async function confirmCode(){ await api('/api/confirm',{method:'POST',body:JSON.stringify({email:email.value,code:code.value})}); location.href='/'; }
async function logout(){ await api('/api/logout',{method:'POST'}); location.href='/'; }
async function createBoard(){ const b=(await api('/api/boards',{method:'POST',body:JSON.stringify({name:newBoard.value})})).board; openBoard(b.id); }
function openBoard(id){ location.href=`/board/${id}`; } function backHome(){ location.href='/'; } function setTab(t){ state.tab=t; render(); } function editThing(type,id){ state.editing={type,id}; render(); }
async function addList(){ await mutate(`/api/boards/${state.board.id}/lists`,{}); } async function addCard(listId,input){ if(input.value.trim()) await mutate(`/api/boards/${state.board.id}/lists/${listId}/cards`,{title:input.value}); }
async function addColor(){ await mutate(`/api/boards/${state.board.id}/colors`,{name:colorName.value,color:colorValue.value}); } async function addTag(){ await mutate(`/api/boards/${state.board.id}/tags`,{name:tagName.value,color:tagColor.value}); } async function deleteTag(id){ await mutate(`/api/boards/${state.board.id}/tags/${id}`,{},'DELETE'); }
async function saveSettings(){ const tagIds=[...document.querySelectorAll('.modal input:checked')].map((i)=>i.value); const path=state.editing.type==='list'?`lists/${state.editing.id}`:`cards/${state.editing.id}`; state.editing=null; await mutate(`/api/boards/${state.board.id}/${path}`,{colorId:editColor.value,tagIds},'PATCH'); }
async function moveCard(cardId,listId,index){ await mutate(`/api/boards/${state.board.id}/cards/${cardId}/move`,{listId,index}); }
async function makeLink(){ const d=await api(`/api/boards/${state.board.id}/share-link`,{method:'POST',body:JSON.stringify({permission:linkPerm.value})}); shareOut.textContent = location.origin + d.url; }
async function shareUser(){ await mutate(`/api/boards/${state.board.id}/share-user`,{lookup:shareLookup.value,permission:sharePerm.value}); } async function changeShare(id,permission){ await mutate(`/api/boards/${state.board.id}/share-user/${id}`,{permission},'PATCH'); } async function revokeShare(id){ await mutate(`/api/boards/${state.board.id}/share-user/${id}`,{},'DELETE'); }
init().catch((error)=>{ app.innerHTML = `<div class="auth"><h1>Error</h1><p>${esc(error.message)}</p><button onclick="location.href='/'">Home</button></div>`; });
