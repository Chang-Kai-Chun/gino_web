/* 排版工具 — edits <folder>/layout.json and the header fields (<folder>/info.md) of journals (photos_original/proj3/)
   and photo series (photos_original/proj2/series/) through the local server (editor.py).
   Draft blocks are rendered with site/js/journal-render.js, the same code the website uses. */
"use strict";
const $ = (s, r = document) => r.querySelector(s);
const R = window.JournalRender;
const esc = R.esc;
const SLOTS = R.SLOTS;

/* header fields (written to info.md); which ones show depends on the entry kind (fields come from editor.py) */
const META = {
  日期: { label: "日期", ph: "例：2026-06 或 2026-06-12" },
  地點: { label: "地點", ph: "例：台中・東海大學" },
  連結: { label: "外部連結", ph: "填了，卡片會直接連到這個網址" },
  簡介: { label: "簡介", ph: "一兩句話，顯示在卡片上", area: 2 },
  模特兒: { label: "模特兒", ph: "可留空" },
  合作者: { label: "合作者（一行一位）", ph: "妝髮：○○○\n協力：○○○", area: 3 },
};
const splitCredits = (t) => (t || "").split(/[；;\n]/).map((x) => x.trim()).filter(Boolean);

const S = {
  key: null, kind: null, folder: null, fields: [], meta: {}, picPath: "",
  entries: [], photos: [], dims: {}, blocks: [],
  sel: null, editing: null, editStart: null,
  hist: [], fut: [], ver: 0, savedVer: 0, savedAt: "", saving: false,
  libFilter: "all", picks: new Set(), lastPick: null,
};
let uid = 0;
const nid = () => "b" + ++uid;

const LABEL = { h1: "大標", h2: "小標", h3: "小小標", p: "段落", ul: "清單", hr: "分隔線", img: "照片框" };
const FRAMES = [
  ["full", "滿版", '<rect x="0" y="7" width="46" height="18"/>'],
  ["single", "單張置中", '<rect x="15" y="1" width="16" height="30"/>'],
  ["row", "並排", '<rect x="1" y="7" width="21" height="18"/><rect x="24" y="7" width="21" height="18"/>'],
  ["big2", "1大＋2小", '<rect x="1" y="1" width="28" height="30"/><rect x="31" y="1" width="14" height="14"/><rect x="31" y="17" width="14" height="14"/>'],
  ["grid", "2×2 方格", '<rect x="1" y="1" width="21" height="14"/><rect x="24" y="1" width="21" height="14"/><rect x="1" y="17" width="21" height="14"/><rect x="24" y="17" width="21" height="14"/>'],
  ["side", "照片配文字", '<rect x="1" y="3" width="21" height="26"/><rect x="26" y="8" width="19" height="3"/><rect x="26" y="15" width="19" height="3"/><rect x="26" y="22" width="12" height="3"/>'],
];
const FRAME_NAME = Object.fromEntries(FRAMES.map(([k, n]) => [k, n]));

const kindOf = (b) => (b.t === "h" ? "h" + b.l : b.t);
const isText = (b) => b && ["h", "p", "ul"].includes(b.t);
const find = (id) => S.blocks.find((b) => b._id === id);
const idx = (id) => S.blocks.findIndex((b) => b._id === id);
const frameOf = (b) => b.frame || "single";
const thumb = (f, s = "l") => `/api/thumb?j=${encodeURIComponent(S.key)}&s=${s}&f=${encodeURIComponent(f)}`;
const fname = (f) => f.split("/").pop();

/* ---------- text → html (mirrors inline_html in __init__.py) ---------- */
function inline(t) {
  t = t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  t = t.replace(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  t = t.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/\*(.+?)\*/g, "<em>$1</em>");
  return t.replace(/  \n/g, "<br>");
}
const paras = (t) => (t || "").trim().split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
const paraHtml = (t) => paras(t).map((p) => `<p>${inline(p).replace(/\n/g, "<br>")}</p>`).join("");

function dimsOf(im) {
  const d = S.dims[im.f];
  return d ? { f: im.f, w: d.w, h: d.h, pos: im.pos } : { f: im.f, w: 3, h: 2, pos: im.pos, missing: true };
}
const imgURL = (im) => ({ src: thumb(im.f) });

function blockHTML(b) {
  const txt = (b.text || "").trim();
  const c = b.align === "center";
  if (b.t === "h") return R.block({ t: "h", l: b.l, c, x: txt ? inline(txt) : `<span class="ed-placeholder">${LABEL[kindOf(b)]}…</span>` });
  if (b.t === "p") return txt ? paras(txt).map((p) => R.block({ t: "p", c, x: inline(p).replace(/\n/g, "<br>") })).join("") : '<p class="ed-placeholder">輸入段落文字…</p>';
  if (b.t === "ul") {
    const items = txt.split("\n").filter((l) => l.trim()).map((l) => inline(l.replace(/^\s*-\s*/, "")));
    return items.length ? R.block({ t: "ul", items }) : '<ul><li class="ed-placeholder">清單項目…</li></ul>';
  }
  if (b.t === "hr") return R.block({ t: "hr" });
  if (b.t === "img") {
    const frame = frameOf(b);
    let imgs = (b.imgs || []).map((im) => im && dimsOf(im));
    if (!SLOTS[frame]) imgs = imgs.filter(Boolean);
    if (!imgs.length) imgs = [null];
    return R.block({ t: "img", frame, flip: b.flip, cap: b.cap, x: frame === "side" ? paraHtml(b.text) : "", imgs }, imgURL);
  }
  return "";
}

function barHTML(b) {
  const tag = b.t === "img" ? `照片框・${FRAME_NAME[frameOf(b)]}` : LABEL[kindOf(b)];
  return `<div class="ed-bar"><span class="ed-handle" draggable="true" title="拖曳移動">⠿</span>` +
    `<button data-act="up" title="上移（Alt+↑）">↑</button><button data-act="down" title="下移（Alt+↓）">↓</button>` +
    `<button data-act="dup" title="複製">⧉</button><button data-act="del" title="刪除（Delete）">✕</button></div>` +
    `<span class="ed-tag">${tag}</span>`;
}

/* ---------- rendering ---------- */
const cache = new Map(); // block id -> {el, html}

function blockEl(b) {
  let c = cache.get(b._id);
  if (!c) {
    const el = document.createElement("div");
    el.className = "ed-b";
    el.dataset.id = b._id;
    c = { el, html: null };
    cache.set(b._id, c);
  }
  if (S.editing !== b._id) {
    const html = barHTML(b) + `<div class="ed-body">${blockHTML(b)}</div>`;
    if (c.html !== html) {
      c.el.innerHTML = html;
      c.html = html;
    }
  }
  c.el.classList.toggle("sel", S.sel === b._id);
  return c.el;
}

function gapEl(i) {
  const g = document.createElement("div");
  g.className = "ed-gap";
  g.dataset.at = i;
  g.innerHTML = '<button title="在這裡插入">+</button>';
  return g;
}

function render({ panel = true } = {}) {
  const canvas = $("#canvas");
  const top = canvas.scrollTop; // re-rendering must never move the view
  const frag = document.createDocumentFragment();
  S.blocks.forEach((b, i) => {
    frag.appendChild(gapEl(i));
    frag.appendChild(blockEl(b));
  });
  frag.appendChild(gapEl(S.blocks.length));
  $("#draft").replaceChildren(frag);
  canvas.scrollTop = top;
  const ids = new Set(S.blocks.map((b) => b._id));
  for (const id of cache.keys()) if (!ids.has(id)) cache.delete(id);
  renderLib();
  if (panel) renderPanel();
  updateStatus();
  $("#undo").disabled = !S.hist.length;
  $("#redo").disabled = !S.fut.length;
}

function refreshBlock(b) {
  blockEl(b);
  renderLib();
}

function setFullWidth() {
  const paper = $("#paper");
  $("#draft").style.setProperty("--j-full-w", Math.min(1100, paper.clientWidth - 40) + "px");
}

/* ---------- history & dirty state ---------- */
const snapshot = () => JSON.stringify(S.blocks);

function markDirty() {
  S.ver++;
  updateStatus();
}

function change(fn) {
  finishEdit(false);
  S.hist.push(snapshot());
  if (S.hist.length > 300) S.hist.shift();
  S.fut = [];
  fn();
  if (S.sel && !find(S.sel)) S.sel = null;
  markDirty();
  render();
}

function undo() {
  finishEdit(false);
  if (!S.hist.length) return;
  S.fut.push(snapshot());
  S.blocks = JSON.parse(S.hist.pop());
  if (S.sel && !find(S.sel)) S.sel = null;
  markDirty();
  render();
}

function redo() {
  finishEdit(false);
  if (!S.fut.length) return;
  S.hist.push(snapshot());
  S.blocks = JSON.parse(S.fut.pop());
  if (S.sel && !find(S.sel)) S.sel = null;
  markDirty();
  render();
}

function updateStatus() {
  const st = $("#status");
  const dirty = S.ver !== S.savedVer;
  st.classList.toggle("dirty", dirty);
  st.textContent = S.saving ? "儲存中…" : dirty ? "● 尚未儲存" : S.savedAt ? `已儲存 ${S.savedAt}` : "";
}

/* ---------- selection & inline text editing ---------- */
function select(id) {
  if (S.sel === id) return;
  finishEdit(false);
  S.sel = id;
  render();
}

function autosize(ta) {
  const canvas = $("#canvas");
  const top = canvas.scrollTop; // collapsing to "auto" for a moment must not move the view
  ta.style.height = "auto";
  ta.style.height = ta.scrollHeight + "px";
  canvas.scrollTop = top;
}

function startEdit(id) {
  const b = find(id);
  if (!isText(b) || S.editing === id) return;
  finishEdit(false);
  S.editing = id;
  S.editStart = snapshot();
  const c = cache.get(id);
  const body = c.el.querySelector(".ed-body");
  const k = kindOf(b);
  const ph = { h1: "大標", h2: "小標", h3: "小小標", p: "輸入段落文字…（空一行＝分段）", ul: "每行一個清單項目" }[k];
  body.innerHTML = `<div class="ed-edit-wrap ${k}${b.align === "center" ? " center" : ""}"><textarea class="ed-edit" rows="1" placeholder="${ph}"></textarea></div>`;
  c.html = null;
  const ta = body.querySelector("textarea");
  ta.value = b.text || "";
  autosize(ta);
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(ta.value.length, ta.value.length);
  ta.addEventListener("input", () => {
    b.text = ta.value;
    autosize(ta);
    markDirty();
  });
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Escape" || (e.key === "Enter" && b.t === "h")) {
      e.preventDefault();
      ta.blur();
    }
  });
  ta.addEventListener("blur", () => finishEdit());
}

function finishEdit(rerender = true) {
  if (!S.editing) return;
  const b = find(S.editing);
  S.editing = null;
  if (b && b.t === "p") {
    const t = (b.text || "").trim();
    let m;
    if ((m = t.match(/^(#{1,3})\s+([\s\S]*)$/))) Object.assign(b, { t: "h", l: m[1].length, text: m[2].trim() });
    else if (/^-{3,}$/.test(t)) { b.t = "hr"; delete b.text; delete b.align; }
    else if (t && t.split("\n").every((l) => /^\s*- /.test(l))) { b.t = "ul"; delete b.align; }
  }
  if (S.editStart !== null && S.editStart !== snapshot()) {
    S.hist.push(S.editStart);
    S.fut = [];
    markDirty();
  }
  S.editStart = null;
  if (rerender) render();
}

/* ---------- block operations ---------- */
function newBlock(kind) {
  const _id = nid();
  if (/^h[123]$/.test(kind)) return { _id, t: "h", l: +kind[1], text: "" };
  if (kind === "p" || kind === "ul") return { _id, t: kind, text: "" };
  if (kind === "hr") return { _id, t: "hr" };
  return { _id, t: "img", frame: "single", imgs: [], cap: "" };
}

function insertBlock(kind, at) {
  const b = newBlock(kind);
  change(() => {
    S.blocks.splice(at, 0, b);
    S.sel = b._id;
  });
  if (isText(b)) startEdit(b._id);
}

function act(a, id) {
  const i = idx(id);
  if (i < 0) return;
  if (a === "up" && i > 0) change(() => S.blocks.splice(i - 1, 0, S.blocks.splice(i, 1)[0]));
  else if (a === "down" && i < S.blocks.length - 1) change(() => S.blocks.splice(i + 1, 0, S.blocks.splice(i, 1)[0]));
  else if (a === "dup") {
    const copy = { ...JSON.parse(JSON.stringify(S.blocks[i])), _id: nid() };
    change(() => {
      S.blocks.splice(i + 1, 0, copy);
      S.sel = copy._id;
    });
  } else if (a === "del") {
    change(() => {
      S.blocks.splice(i, 1);
      S.sel = S.blocks[Math.min(i, S.blocks.length - 1)]?._id ?? null;
    });
  }
}

function insertAt() {
  const i = idx(S.sel);
  return i < 0 ? S.blocks.length : i + 1;
}

function pad(b) {
  const n = SLOTS[frameOf(b)];
  if (n) while (b.imgs.length < n) b.imgs.push(null);
}

function setFrame(b, f) {
  change(() => {
    const photos = (b.imgs || []).filter(Boolean);
    b.frame = f;
    b.imgs = photos;
    pad(b);
    if (!["big2", "side"].includes(f)) delete b.flip;
  });
}

/* remove the photo at slot from block src. big2/grid keep an empty cell; other frames close the gap.
   When a photo is dragged out and leaves a frame with nothing in it (no photo, caption or text), the frame goes too. */
function takeCell(src, slot, removeEmpty = true) {
  const im = src.imgs[slot];
  const frame = frameOf(src);
  if (frame === "big2" || frame === "grid") src.imgs[slot] = null;
  else src.imgs.splice(slot, 1);
  if (removeEmpty && !src.imgs.some(Boolean) && !src.cap && !(src.text || "").trim() && frame !== "big2" && frame !== "grid") {
    S.blocks.splice(S.blocks.indexOf(src), 1);
  }
  return im;
}

/* ---------- photo library ---------- */
const tiles = new Map();

function usedCount() {
  const n = {};
  for (const b of S.blocks) if (b.t === "img") for (const im of b.imgs || []) if (im) n[im.f] = (n[im.f] || 0) + 1;
  return n;
}

function buildLib() {
  const lib = $("#lib");
  lib.replaceChildren();
  tiles.clear();
  for (const p of S.photos) {
    const t = document.createElement("div");
    t.className = "ed-tile";
    t.draggable = true;
    t.dataset.f = p.f;
    t.title = `${fname(p.f)}（${p.w}×${p.h}）`;
    t.innerHTML = `<img src="${thumb(p.f, "s")}" loading="lazy" alt=""><span class="ed-badge" hidden></span><span class="ed-name">${esc(fname(p.f))}</span>`;
    lib.appendChild(t);
    tiles.set(p.f, t);
  }
}

function renderLib() {
  const used = usedCount();
  const cover = coverFile();
  let nUsed = 0;
  for (const [f, t] of tiles) {
    const u = used[f] || 0;
    if (u) nUsed++;
    t.classList.toggle("used", !!u);
    t.classList.toggle("pick", S.picks.has(f));
    t.classList.toggle("cover", f === cover);
    const badge = t.querySelector(".ed-badge");
    badge.hidden = !u;
    badge.textContent = u > 1 ? `✓×${u}` : "✓";
    t.hidden = (S.libFilter === "unused" && u) || (S.libFilter === "used" && !u);
  }
  $("#libcount").textContent = S.photos.length ? `${S.photos.length} 張・已用 ${nUsed}` : "";
  const pic = esc(S.picPath ? `${S.picPath}/` : "pic/");
  $("#libhint").innerHTML = S.photos.length
    ? `拖到草稿＝新增照片框；拖到框裡的格子＝放入／替換；拖到照片左右側＝並排。Ctrl／Shift 可多選後一起拖。雙擊＝加在選取區塊後面。<br>新照片請放進 <b>${pic}</b> 再按 ↻。`
    : `這篇還沒有照片。請把照片放進 <b>${pic}</b>，再按上方 ↻。`;
}

function pickedFiles() {
  return S.photos.filter((p) => S.picks.has(p.f)).map((p) => p.f);
}

/* ---------- header fields (info.md) ---------- */
function coverFile() {
  const c = (S.meta["封面"] || "").trim();
  if (!c) return null;
  const p = S.photos.find((x) => x.f === c) || S.photos.find((x) => fname(x.f) === fname(c));
  return p ? p.f : null;
}

function renderMeta() {
  const field = (k) => {
    const d = META[k];
    if (!S.fields.includes(k) || !d) return "";
    const v = esc(S.meta[k] || "");
    const input = d.area
      ? `<textarea data-k="${k}" rows="${d.area}" placeholder="${esc(d.ph)}">${v}</textarea>`
      : `<input type="text" data-k="${k}" value="${v}" placeholder="${esc(d.ph)}">`;
    return `<label class="ed-m-f${d.area ? " wide" : ""}"><span>${d.label}</span>${input}</label>`;
  };
  $("#meta").innerHTML = `<div class="ed-m-head">${S.kind === "series" ? "攝影專題" : "札記"}・表頭資料<small>（存檔時一起寫入 info.md）</small></div>
    <input type="text" class="ed-m-title" data-k="標題" value="${esc(S.meta["標題"] || "")}" placeholder="標題（必填）">
    <div class="ed-m-grid">${Object.keys(META).map(field).join("")}</div>
    <div class="ed-m-cover" id="metacover"></div>
    <p class="ed-m-id" id="metaid"></p>`;
  renderCover();
  renderMetaState();
}

function renderCover() {
  const el = $("#metacover");
  if (!el) return;
  const c = (S.meta["封面"] || "").trim();
  const f = coverFile();
  const clear = `<button data-cover="clear">移除封面</button>`;
  el.innerHTML = !c
    ? `<div class="ed-m-cover-empty">把照片庫或草稿裡的一張照片拖到這裡＝設為封面<br><small>沒設定就用排版裡的第一張</small></div>`
    : f
      ? `<img src="${thumb(f, "s")}" alt=""><div><b>封面</b><br>${esc(fname(f))}<br>${clear}</div>`
      : `<div><b>封面</b>「${esc(c)}」不在 pic/ 裡${S.kind === "proj3" ? "（網站仍會依檔名在札記資料夾裡找）" : "，網站會改用第一張"}<br>${clear}</div>`;
}

function renderMetaState() {
  const title = (S.meta["標題"] || "").trim();
  $(".ed-m-title")?.classList.toggle("need", !title);
  document.title = `排版｜${title || S.folder || ""}`;
  $("#warn").textContent = title ? "" : "標題還沒填（必填）：表頭資料不會存，也不會上網站";
  const id = S.meta["代號"];
  $("#metaid").textContent = id ? `網址代號：${id}（固定不變，資料夾改名也不影響）` : "網址代號：第一次存檔時自動產生";
}

const metaOut = () => Object.fromEntries(S.fields.filter((k) => k !== "代號").map((k) => [k, S.meta[k] || ""]));

/* ---------- side panel ---------- */
const HELP = `<h3>使用方式</h3>
<ul class="ed-help">
<li>左邊照片庫拖照片到草稿，就會新增照片框</li>
<li>點區塊選取；點文字可以直接編輯</li>
<li>區塊左側 ⠿ 拖曳換位置，或 <kbd>Alt</kbd>+<kbd>↑</kbd><kbd>↓</kbd></li>
<li>區塊之間的 <b>+</b> 可插入新區塊</li>
<li>草稿裡的照片可以拖到別的格子交換，拖回照片庫＝移除</li>
<li><kbd>Ctrl</kbd>+<kbd>S</kbd> 儲存（每 30 秒也會自動存）</li>
<li><kbd>Ctrl</kbd>+<kbd>Z</kbd> 復原、<kbd>Ctrl</kbd>+<kbd>Y</kbd> 重做、<kbd>Delete</kbd> 刪除區塊</li>
</ul>
<p class="ed-note" style="margin-top:14px">草稿最上方是表頭資料（標題必填）；封面＝把照片拖到表頭的封面格。</p>
<p class="ed-note" style="margin-top:8px">存檔會寫入 <b>layout.json</b> 和 <b>info.md</b>。要更新網站，請執行 <b>uv run gino-web optimize</b>。</p>`;

function renderPanel() {
  const p = $("#panel");
  const b = find(S.sel);
  if (!b) { p.innerHTML = HELP; return; }
  const actions = `<div class="ed-row" style="display:flex;gap:6px"><button data-act="dup">複製區塊</button><button data-act="del" class="ed-danger">刪除區塊</button></div>`;
  if (b.t === "hr") { p.innerHTML = `<h3>分隔線</h3><p class="ed-note ed-row">置中的細短線，用來分隔段落或天數。</p>${actions}`; return; }
  if (isText(b)) {
    const k = kindOf(b);
    p.innerHTML = `<h3>文字區塊</h3>
      <div class="ed-row"><label>類型</label><div class="ed-seg" id="pkind">${["h1", "h2", "h3", "p", "ul"].map((x) => `<button data-k="${x}" class="${x === k ? "on" : ""}">${LABEL[x]}</button>`).join("")}</div></div>
      ${b.t === "ul" ? "" : `<div class="ed-row"><label>對齊</label><div class="ed-seg" id="palign"><button data-a="left" class="${b.align === "center" ? "" : "on"}">靠左</button><button data-a="center" class="${b.align === "center" ? "on" : ""}">置中</button></div></div>`}
      <p class="ed-note ed-row">直接點草稿上的文字編輯。<br>**粗體**、*斜體*、[文字](https://網址)<br>段落內空一行＝分段；在段落開頭打「## 」會變小標、「- 」變清單、「---」變分隔線。</p>${actions}`;
    p.querySelectorAll("#pkind button").forEach((btn) => btn.onclick = () => change(() => {
      const x = btn.dataset.k;
      if (x[0] === "h") Object.assign(b, { t: "h", l: +x[1] });
      else { b.t = x; delete b.l; }
      if (b.t === "ul") delete b.align;
    }));
    p.querySelectorAll("#palign button").forEach((btn) => btn.onclick = () => change(() => {
      if (btn.dataset.a === "center") b.align = "center"; else delete b.align;
    }));
  } else {
    renderImgPanel(p, b, actions);
  }
  p.querySelectorAll("[data-act]").forEach((btn) => btn.onclick = () => act(btn.dataset.act, b._id));
}

function renderImgPanel(p, b, actions) {
  const frame = frameOf(b);
  const n = SLOTS[frame];
  const crop = frame === "big2" || frame === "grid";
  const count = n ? Math.max(n, b.imgs.length) : b.imgs.length;
  const rows = [];
  for (let i = 0; i < count; i++) {
    const im = b.imgs[i];
    const extra = n && i >= n;
    const label = n ? (extra ? "多出（不會顯示）" : `第 ${i + 1} 格`) : `第 ${i + 1} 張`;
    let thumbHtml = `<div class="ed-focus" style="aspect-ratio:3/2;display:grid;place-items:center;font-size:11px;color:var(--muted)">空格</div>`;
    if (im) {
      const d = dimsOf(im);
      const [x, y] = (im.pos || "50% 50%").split(" ").map(parseFloat);
      thumbHtml = `<div class="ed-focus${crop ? " crop" : ""}" style="aspect-ratio:${d.w}/${d.h}" title="${crop ? "點一下設定裁切的中心點" : ""}"><img src="${thumb(im.f, "s")}" alt="">${crop ? `<span class="ed-dot" style="left:${x}%;top:${y}%"></span>` : ""}</div>`;
    }
    rows.push(`<div class="ed-photo${extra ? " extra" : ""}" data-i="${i}">${thumbHtml}
      <div class="ed-pmeta"><span>${label}${im ? `<br>${esc(fname(im.f))}${S.dims[im.f] ? "" : ' <b class="ed-danger">找不到檔案</b>'}` : ""}</span>
      <div class="ed-pbtns"><button data-pa="up" title="往前">↑</button><button data-pa="down" title="往後">↓</button>${im ? `<button data-pa="rm" title="移除">✕</button>` : ""}${crop && im?.pos ? `<button data-pa="center" title="裁切中心回到正中間">置中</button>` : ""}</div></div></div>`);
  }
  const flipLabel = frame === "big2" ? ["大圖在左", "大圖在右"] : ["照片在左", "照片在右"];
  p.innerHTML = `<h3>照片框</h3>
    <div class="ed-row"><label>框型</label><div class="ed-frames">${FRAMES.map(([k, name, svg]) => `<button data-frame="${k}" class="${k === frame ? "on" : ""}"><svg viewBox="0 0 46 32">${svg}</svg>${name}</button>`).join("")}</div></div>
    ${frame === "big2" || frame === "side" ? `<div class="ed-row"><label>位置</label><div class="ed-seg" id="pflip"><button data-v="0" class="${b.flip ? "" : "on"}">${flipLabel[0]}</button><button data-v="1" class="${b.flip ? "on" : ""}">${flipLabel[1]}</button></div></div>` : ""}
    <div class="ed-row"><label>照片${crop ? "（點縮圖設定裁切中心）" : ""}</label><div class="ed-photos">${rows.join("") || '<p class="ed-note">還沒有照片：從照片庫拖進草稿的框裡。</p>'}</div>
      ${frame === "row" ? '<p class="ed-note" style="margin-top:8px">並排的照片會等高，寬度依照片比例分配。拖照片到框裡照片的左側或右側可以加進這排。</p>' : ""}
      ${frame === "big2" ? '<p class="ed-note" style="margin-top:8px">第 1 格是大圖。整個框是 3：2，格子會裁切；手機上大圖在上、兩張小圖在下。</p>' : ""}
      ${frame === "grid" ? '<p class="ed-note" style="margin-top:8px">四格都是 3：2，會裁切。</p>' : ""}
      ${frame === "full" ? '<p class="ed-note" style="margin-top:8px">比文字欄更寬（最寬 1100px），手機上等於螢幕寬。</p>' : ""}
      ${frame === "single" ? '<p class="ed-note" style="margin-top:8px">寬度最多到文字欄，直幅高度最多 85% 螢幕高。拖照片到它的左右側＝變成並排。</p>' : ""}
    </div>
    <div class="ed-row"><label>圖說（顯示在整個框下方）</label><input type="text" id="pcap" placeholder="可留空"></div>
    ${frame === "side" ? `<div class="ed-row"><label>旁邊的文字（空一行＝分段）</label><textarea id="ptext"></textarea></div>` : ""}
    ${actions}`;

  p.querySelectorAll("[data-frame]").forEach((btn) => btn.onclick = () => btn.dataset.frame !== frame && setFrame(b, btn.dataset.frame));
  p.querySelectorAll("#pflip button").forEach((btn) => btn.onclick = () => change(() => { if (btn.dataset.v === "1") b.flip = true; else delete b.flip; }));
  p.querySelectorAll(".ed-photo").forEach((row) => {
    const i = +row.dataset.i;
    row.querySelectorAll("[data-pa]").forEach((btn) => btn.onclick = () => {
      const a = btn.dataset.pa;
      const j = a === "up" ? i - 1 : i + 1;
      if (a === "rm") change(() => takeCell(b, i, false));
      else if (a === "center") change(() => delete b.imgs[i].pos);
      else if (j >= 0 && j < count) change(() => {
        pad(b);
        while (b.imgs.length <= Math.max(i, j)) b.imgs.push(null);
        [b.imgs[i], b.imgs[j]] = [b.imgs[j], b.imgs[i]];
        if (!n) b.imgs = b.imgs.filter(Boolean);
      });
    });
    const focus = row.querySelector(".ed-focus.crop");
    if (focus) focus.onclick = (e) => {
      const r = focus.getBoundingClientRect();
      const x = Math.round(Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)));
      const y = Math.round(Math.min(100, Math.max(0, ((e.clientY - r.top) / r.height) * 100)));
      change(() => (b.imgs[i].pos = `${x}% ${y}%`));
    };
  });
  live($("#pcap"), () => b.cap || "", (v) => (b.cap = v), b);
  if ($("#ptext")) live($("#ptext"), () => b.text || "", (v) => (b.text = v), b);
}

/* panel inputs update the draft as you type; one undo step per focus */
function live(input, get, set, b) {
  input.value = get();
  let start = null;
  input.addEventListener("focus", () => (start = snapshot()));
  input.addEventListener("input", () => {
    set(input.value);
    markDirty();
    refreshBlock(b);
  });
  input.addEventListener("blur", () => {
    if (start !== null && start !== snapshot()) {
      S.hist.push(start);
      S.fut = [];
      $("#undo").disabled = false;
    }
    start = null;
  });
}

/* ---------- drag & drop ---------- */
let drag = null;

function clearMarks() {
  document.querySelectorAll(".drop-on,.drop-before,.drop-after").forEach((el) => el.classList.remove("drop-on", "drop-before", "drop-after"));
  $("#ind").style.display = "none";
  $("#libpane").classList.remove("drop");
}

function endDrag() {
  clearMarks();
  document.querySelectorAll(".ed-b.dragging").forEach((el) => el.classList.remove("dragging"));
  drag = null;
}

function gapIndex(y) {
  const els = [...$("#draft").querySelectorAll(":scope > .ed-b")];
  for (let i = 0; i < els.length; i++) {
    const r = els[i].getBoundingClientRect();
    if (y < r.top + r.height / 2) return i;
  }
  return els.length;
}

function showInd(at) {
  const els = [...$("#draft").querySelectorAll(":scope > .ed-b")];
  const paper = $("#paper").getBoundingClientRect();
  const draft = $("#draft").getBoundingClientRect();
  let y;
  if (!els.length) y = draft.top + 4;
  else if (at < els.length) y = els[at].getBoundingClientRect().top - 10;
  else y = els[els.length - 1].getBoundingClientRect().bottom + 10;
  const ind = $("#ind");
  const z = zoom; // #ind lives inside the zoomed paper: convert screen px back to paper px
  Object.assign(ind.style, { display: "block", top: (y - paper.top) / z + "px", left: (draft.left - paper.left) / z + "px", width: draft.width / z + "px" });
}

function dropTarget(e) {
  if (drag.kind !== "block") {
    const cov = e.target.closest && e.target.closest("#metacover");
    if (cov) return { type: "cover", el: cov };
    const fig = e.target.closest && e.target.closest("#draft figure[data-slot]");
    if (fig) {
      const b = find(fig.closest(".ed-b").dataset.id);
      const slot = +fig.dataset.slot;
      const frame = frameOf(b);
      if ((frame === "row" || frame === "single") && !fig.classList.contains("j-empty")) {
        const r = fig.getBoundingClientRect();
        const rel = (e.clientX - r.left) / r.width;
        if (frame === "single" && rel > 0.3 && rel < 0.7) return { type: "cell", b, slot, fig, mode: "on" };
        return { type: "cell", b, slot, fig, mode: rel < 0.5 ? "before" : "after" };
      }
      return { type: "cell", b, slot, fig, mode: "on" };
    }
  }
  return { type: "gap", at: gapIndex(e.clientY) };
}

function applyDrop(t) {
  const d = drag;
  if (t.type === "cover") {
    const f = d.kind === "photos" ? d.files[0] : find(d.id)?.imgs[d.slot]?.f;
    if (!f) return;
    S.meta["封面"] = f;
    markDirty();
    renderCover();
    renderLib();
    toast(`封面：${fname(f)}`);
    return;
  }
  if (t.type === "gap") {
    if (d.kind === "block") {
      const i = idx(d.id);
      if (t.at === i || t.at === i + 1) return;
      change(() => {
        const [b] = S.blocks.splice(i, 1);
        S.blocks.splice(t.at > i ? t.at - 1 : t.at, 0, b);
      });
    } else if (d.kind === "photos") {
      const b = { _id: nid(), t: "img", frame: d.files.length > 1 ? "row" : "single", imgs: d.files.map((f) => ({ f })), cap: "" };
      change(() => {
        S.blocks.splice(t.at, 0, b);
        S.sel = b._id;
      });
    } else if (d.kind === "cell") {
      const src = find(d.id);
      const nb = { _id: nid(), t: "img", frame: "single", imgs: [src.imgs[d.slot]], cap: "" };
      change(() => {
        S.blocks.splice(t.at, 0, nb);
        takeCell(src, d.slot);
        S.sel = nb._id;
      });
    }
    return;
  }
  const b = t.b;
  const frame = frameOf(b);
  if (d.kind === "photos") {
    const ims = d.files.map((f) => ({ f }));
    change(() => {
      if (t.mode === "on") {
        if (frame === "single" && ims.length > 1) { b.frame = "row"; b.imgs = ims; }
        else if (SLOTS[frame]) { pad(b); ims.forEach((im, k) => { if (t.slot + k < SLOTS[frame]) b.imgs[t.slot + k] = im; }); }
        else b.imgs.splice(t.slot, 1, ...ims);
      } else {
        if (frame === "single") { b.frame = "row"; b.imgs = b.imgs.filter(Boolean).slice(0, 1); }
        b.imgs.splice(t.slot + (t.mode === "after" ? 1 : 0), 0, ...ims);
      }
      S.sel = b._id;
    });
  } else if (d.kind === "cell") {
    const src = find(d.id);
    if (src === b && d.slot === t.slot && t.mode === "on") return;
    change(() => {
      const moving = src.imgs[d.slot];
      if (t.mode === "on") {
        pad(b);
        const prev = b.imgs[t.slot] || null;
        b.imgs[t.slot] = moving;
        if (prev) src.imgs[d.slot] = prev;
        else if (src !== b) takeCell(src, d.slot);
        else src.imgs[d.slot] = null;
      } else {
        let at = t.slot + (t.mode === "after" ? 1 : 0);
        if (src === b) {
          b.imgs.splice(d.slot, 1);
          if (d.slot < at) at--;
        } else {
          takeCell(src, d.slot);
        }
        if (frameOf(b) === "single") { b.frame = "row"; b.imgs = b.imgs.filter(Boolean).slice(0, 1); at = Math.min(at, b.imgs.length); }
        b.imgs.splice(at, 0, moving);
      }
      S.sel = b._id;
    });
  }
}

/* ---------- saving & loading ---------- */
function cleanBlocks() {
  return S.blocks.map(({ _id, ...b }) => {
    const out = { t: b.t };
    if (b.t === "h") out.l = b.l;
    if (b.t === "img") {
      out.frame = frameOf(b);
      if (b.flip) out.flip = true;
      out.imgs = (b.imgs || []).map((im) => (im ? (im.pos ? { f: im.f, pos: im.pos } : { f: im.f }) : null));
      if (b.cap) out.cap = b.cap;
      if (out.frame === "side" && b.text) out.text = b.text;
    } else if (b.t !== "hr") {
      out.text = b.text || "";
      if (b.align === "center" && b.t !== "ul") out.align = "center";
    }
    return out;
  });
}

const saveBody = () => JSON.stringify({ blocks: cleanBlocks(), info: metaOut() });

async function save() {
  if (!S.key || S.saving || !currentEntry()?.editable) return;
  const ver = S.ver;
  S.saving = true;
  updateStatus();
  try {
    const r = await fetch(`/api/save?j=${encodeURIComponent(S.key)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: saveBody(),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.status);
    S.savedVer = ver;
    S.savedAt = j.saved;
    if (j.info) {
      S.meta["代號"] = j.info["代號"];
      const e = currentEntry();
      const title = (S.meta["標題"] || "").trim();
      if (e && title && e.title !== title) {
        e.title = title;
        const opt = [...$("#journal").options].find((o) => o.value === S.key);
        if (opt) opt.textContent = title;
      }
    }
    renderMetaState();
  } catch (err) {
    toast("儲存失敗：" + err.message + "（排版工具的終端機還開著嗎？）");
  } finally {
    S.saving = false;
    updateStatus();
  }
}

const currentEntry = () => S.entries.find((e) => e.key === S.key);

async function loadEntries() {
  S.entries = await (await fetch("/api/entries")).json();
  const sel = $("#journal");
  const note = { markdown: "（index.md 文章，不用排版工具）", pdf: "（PDF）", new: "（新）", layout: "" };
  const empty = { 札記: "photos_original/proj3", 攝影專題: "photos_original/proj2/series" };
  sel.innerHTML = Object.keys(empty).map((g) => {
    const list = S.entries.filter((e) => e.group === g);
    const opts = list.length
      ? list.map((e) => `<option value="${esc(e.key)}"${e.editable ? "" : " disabled"}>${esc(e.title)}${note[e.state]}</option>`).join("")
      : `<option disabled>（${empty[g]} 裡還沒有資料夾）</option>`;
    return `<optgroup label="${g}">${opts}</optgroup>`;
  }).join("");
  const want = decodeURIComponent((location.hash.match(/j=([^&]+)/) || [])[1] || "");
  const first = S.entries.find((e) => (e.key === want || e.folder === want) && e.editable)
    || S.entries.find((e) => e.state === "layout") || S.entries.find((e) => e.editable);
  if (first) await openEntry(first.key);
  else $("#warn").textContent = "沒有可以用排版工具編輯的札記或專題";
}

async function openEntry(key) {
  if (S.ver !== S.savedVer) await save();
  const r = await fetch(`/api/entry?j=${encodeURIComponent(key)}`);
  const d = await r.json();
  if (!r.ok) return toast(d.error || "讀取失敗");
  Object.assign(S, { key: d.key, kind: d.kind, folder: d.folder, fields: d.fields, picPath: d.pic });
  S.meta = { ...d.info };
  if (S.meta["合作者"]) S.meta["合作者"] = splitCredits(S.meta["合作者"]).join("\n");
  setPhotos(d.photos);
  S.blocks = (d.layout.blocks || []).map((b) => ({ ...b, imgs: b.imgs ? [...b.imgs] : undefined, _id: nid() }));
  Object.assign(S, { sel: null, editing: null, editStart: null, hist: [], fut: [], ver: 0, savedVer: 0, savedAt: "" });
  S.picks.clear();
  cache.clear();
  history.replaceState(null, "", "#j=" + encodeURIComponent(d.key));
  $("#journal").value = d.key;
  buildLib();
  renderMeta();
  render();
  const missing = S.blocks.flatMap((b) => (b.imgs || []).filter((im) => im && !S.dims[im.f]));
  if (missing.length) toast(`有 ${missing.length} 張照片在 pic/ 找不到`);
}

function setPhotos(list) {
  S.photos = list;
  S.dims = Object.fromEntries(list.map((p) => [p.f, p]));
}

async function reloadPhotos() {
  const before = new Set(S.photos.map((p) => p.f));
  const d = await (await fetch(`/api/entry?j=${encodeURIComponent(S.key)}`)).json();
  setPhotos(d.photos);
  buildLib();
  for (const c of cache.values()) c.html = null;
  renderCover();
  render();
  const added = d.photos.filter((p) => !before.has(p.f)).length;
  toast(`照片庫已更新：${d.photos.length} 張${added ? `（新增 ${added} 張）` : ""}`);
}

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("on"), 2600);
}

/* ---------- add menu ---------- */
function openMenu(anchor, at) {
  const m = $("#menu");
  m.innerHTML = Object.entries(LABEL).map(([k, v]) => `<button data-k="${k}">${v}</button>`).join("");
  const r = anchor.getBoundingClientRect();
  Object.assign(m.style, { display: "block", left: r.left + r.width + 6 + "px", top: Math.min(r.top - 8, innerHeight - 280) + "px" });
  m.onclick = (e) => {
    const k = e.target.dataset.k;
    if (!k) return;
    m.style.display = "none";
    insertBlock(k, at);
  };
}

/* ---------- zoom & column widths (remembered per browser) ---------- */
const PREF_KEY = "gino-editor-layout";
const DEFAULTS = { zoom: 0.75, lib: 250, panel: 300 };
let prefs = { ...DEFAULTS };
let zoom = DEFAULTS.zoom;
try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREF_KEY) || "{}")); } catch { /* storage unavailable */ }
const savePrefs = () => { try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch { /* ignore */ } };

function setZoom(z, keep = true) {
  z = Math.round(Math.min(1.5, Math.max(0.4, z)) * 100) / 100;
  const canvas = $("#canvas");
  const ratio = canvas.scrollHeight ? canvas.scrollTop / canvas.scrollHeight : 0;
  zoom = z;
  $("#paper").style.setProperty("--zoom", z);
  $("#zoomval").textContent = Math.round(z * 100) + "%";
  canvas.scrollTop = ratio * canvas.scrollHeight;
  setFullWidth();
  if (keep) { prefs.zoom = z; savePrefs(); }
}

function fitZoom() {
  const phone = $("#paper").classList.contains("phone");
  const need = phone ? 440 : 760 + 2 * 72 + 20; // article + paper padding
  setZoom(Math.floor(($("#canvas").clientWidth / need) * 100) / 100);
}

function setColumns(lib, panel) {
  const main = $(".ed-main");
  const total = main.clientWidth - 12;
  lib = Math.max(160, Math.min(lib, total - panel - 400));
  panel = Math.max(220, Math.min(panel, total - lib - 400));
  prefs.lib = Math.round(lib);
  prefs.panel = Math.round(panel);
  main.style.setProperty("--lib-w", prefs.lib + "px");
  main.style.setProperty("--panel-w", prefs.panel + "px");
  setFullWidth();
}

function initLayoutControls() {
  setColumns(prefs.lib, prefs.panel);
  setZoom(prefs.zoom, false);
  $("#zoom").onclick = (e) => {
    const a = e.target.dataset.z;
    if (a === "in") setZoom(zoom + 0.1);
    else if (a === "out") setZoom(zoom - 0.1);
    else if (a === "reset") setZoom(1);
    else if (a === "fit") fitZoom();
  };
  $("#canvas").addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setZoom(zoom + (e.deltaY < 0 ? 0.1 : -0.1));
  }, { passive: false });
  document.querySelectorAll(".ed-split").forEach((sp) => {
    sp.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      sp.setPointerCapture(e.pointerId);
      sp.classList.add("on");
      document.body.classList.add("ed-resizing");
      const main = $(".ed-main").getBoundingClientRect();
      const move = (ev) => {
        if (sp.dataset.side === "lib") setColumns(ev.clientX - main.left - 3, prefs.panel);
        else setColumns(prefs.lib, main.right - ev.clientX - 3);
      };
      const up = () => {
        sp.removeEventListener("pointermove", move);
        sp.removeEventListener("pointerup", up);
        sp.classList.remove("on");
        document.body.classList.remove("ed-resizing");
        savePrefs();
      };
      sp.addEventListener("pointermove", move);
      sp.addEventListener("pointerup", up);
    });
    sp.addEventListener("dblclick", () => {
      if (sp.dataset.side === "lib") setColumns(DEFAULTS.lib, prefs.panel);
      else setColumns(prefs.lib, DEFAULTS.panel);
      savePrefs();
    });
  });
  window.addEventListener("resize", () => setColumns(prefs.lib, prefs.panel));
}

/* ---------- wiring ---------- */
function init() {
  const draft = $("#draft");
  const canvas = $("#canvas");
  const lib = $("#lib");

  // pressing a block/panel button must not blur the text being edited first: the blur re-renders
  // the block, replaces the button under the mouse, and the click would be lost
  const keepFocus = (e) => { if (e.target.closest(".ed-bar button, .ed-gap > button, #panel button, #addbar button")) e.preventDefault(); };
  draft.addEventListener("mousedown", keepFocus);
  $("#panel").addEventListener("mousedown", keepFocus);
  $("#addbar").addEventListener("mousedown", keepFocus);

  draft.addEventListener("click", (e) => {
    const gapBtn = e.target.closest(".ed-gap > button");
    if (gapBtn) { e.stopPropagation(); return openMenu(gapBtn, +gapBtn.parentNode.dataset.at); }
    const el = e.target.closest(".ed-b");
    if (!el) return;
    const btn = e.target.closest(".ed-bar button");
    if (btn) return act(btn.dataset.act, el.dataset.id);
    if (e.target.closest("textarea")) return;
    if (e.target.closest("a")) e.preventDefault();
    const id = el.dataset.id;
    select(id);
    if (isText(find(id))) startEdit(id);
  });
  canvas.addEventListener("click", (e) => {
    // a click on text swaps that text for a textarea, so the clicked node may already be detached
    if (!e.target.isConnected || e.target.closest(".ed-b, .ed-add, .ed-gap")) return;
    select(null);
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#menu, .ed-gap")) $("#menu").style.display = "none";
  });
  $("#addbar").addEventListener("click", (e) => {
    const k = e.target.dataset.add;
    if (k) insertBlock(k, insertAt());
  });

  /* library */
  lib.addEventListener("click", (e) => {
    const t = e.target.closest(".ed-tile");
    if (!t) { S.picks.clear(); return renderLib(); }
    const f = t.dataset.f;
    if (e.shiftKey && S.lastPick) {
      const fs = S.photos.map((p) => p.f).filter((x) => !tiles.get(x).hidden);
      const [a, z] = [fs.indexOf(S.lastPick), fs.indexOf(f)].sort((x, y) => x - y);
      if (a >= 0) fs.slice(a, z + 1).forEach((x) => S.picks.add(x));
    } else if (e.ctrlKey || e.metaKey) {
      S.picks.has(f) ? S.picks.delete(f) : S.picks.add(f);
    } else {
      S.picks = new Set([f]);
    }
    S.lastPick = f;
    renderLib();
  });
  lib.addEventListener("dblclick", (e) => {
    const t = e.target.closest(".ed-tile");
    if (!t) return;
    const b = { _id: nid(), t: "img", frame: "single", imgs: [{ f: t.dataset.f }], cap: "" };
    const at = insertAt();
    change(() => { S.blocks.splice(at, 0, b); S.sel = b._id; });
    cache.get(b._id)?.el.scrollIntoView({ block: "center", behavior: "smooth" });
  });
  lib.addEventListener("dragstart", (e) => {
    const t = e.target.closest(".ed-tile");
    if (!t) return;
    finishEdit();
    const f = t.dataset.f;
    drag = { kind: "photos", files: S.picks.has(f) && S.picks.size > 1 ? pickedFiles() : [f] };
    e.dataTransfer.effectAllowed = "copyMove";
    e.dataTransfer.setData("text/plain", drag.files.join("\n"));
  });
  const libpane = $("#libpane");
  libpane.addEventListener("dragover", (e) => {
    if (drag?.kind !== "cell") return;
    e.preventDefault();
    clearMarks();
    libpane.classList.add("drop");
  });
  libpane.addEventListener("drop", (e) => {
    if (drag?.kind !== "cell") return;
    e.preventDefault();
    const d = drag;
    change(() => takeCell(find(d.id), d.slot));
    endDrag();
  });

  /* draft drags */
  draft.addEventListener("dragstart", (e) => {
    const h = e.target.closest(".ed-handle");
    if (h) {
      finishEdit();
      const el = h.closest(".ed-b");
      drag = { kind: "block", id: el.dataset.id };
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", "block");
      e.dataTransfer.setDragImage(el, 24, 16);
      requestAnimationFrame(() => el.classList.add("dragging"));
      return;
    }
    const fig = e.target.tagName === "IMG" && e.target.closest("figure[data-slot]");
    if (fig) {
      finishEdit();
      drag = { kind: "cell", id: fig.closest(".ed-b").dataset.id, slot: +fig.dataset.slot };
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", "photo");
      return;
    }
    e.preventDefault();
  });
  canvas.addEventListener("dragover", (e) => {
    if (!drag) return;
    e.preventDefault();
    clearMarks();
    const t = dropTarget(e);
    if (t.type === "cell") t.fig.classList.add("drop-" + t.mode);
    else if (t.type === "cover") t.el.classList.add("drop-on");
    else showInd(t.at);
  });
  canvas.addEventListener("dragleave", (e) => {
    if (!canvas.contains(e.relatedTarget)) clearMarks();
  });
  canvas.addEventListener("drop", (e) => {
    if (!drag) return;
    e.preventDefault();
    applyDrop(dropTarget(e));
    endDrag();
  });
  document.addEventListener("dragend", endDrag);
  /* files dragged from Explorer: don't let the browser open them */
  window.addEventListener("dragover", (e) => { if (!drag) e.preventDefault(); });
  window.addEventListener("drop", (e) => {
    if (drag) return;
    e.preventDefault();
    if (e.dataTransfer.files.length) toast(`請把照片放進 ${S.picPath}/ 資料夾，再按照片庫的 ↻`);
  });

  /* toolbar */
  $("#save").onclick = save;
  $("#undo").onclick = undo;
  $("#redo").onclick = redo;
  $("#reload").onclick = reloadPhotos;
  $("#journal").onchange = (e) => openEntry(e.target.value);

  /* header fields */
  const meta = $("#meta");
  meta.addEventListener("input", (e) => {
    const k = e.target.dataset.k;
    if (!k) return;
    S.meta[k] = e.target.value;
    markDirty();
    if (k === "標題") renderMetaState();
  });
  meta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.tagName === "INPUT") e.target.blur();
  });
  meta.addEventListener("click", (e) => {
    if (e.target.dataset.cover !== "clear") return;
    S.meta["封面"] = "";
    markDirty();
    renderCover();
    renderLib();
  });
  $("#viewmode").onclick = (e) => {
    const v = e.target.dataset.v;
    if (!v) return;
    $("#viewmode").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
    $("#paper").classList.toggle("phone", v === "phone");
    setFullWidth();
  };
  $("#libfilter").onclick = (e) => {
    const f = e.target.dataset.f;
    if (!f) return;
    S.libFilter = f;
    $("#libfilter").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.f === f));
    renderLib();
  };

  document.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === "s") { e.preventDefault(); return save(); }
    if (mod && key === "0") { e.preventDefault(); return setZoom(1); }
    if (e.target.closest("input, textarea, select")) return;
    if (mod && key === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (mod && key === "y") { e.preventDefault(); redo(); }
    else if (e.key === "Delete" && S.sel) act("del", S.sel);
    else if (e.key === "Escape") select(null);
    else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && S.sel) { e.preventDefault(); act(e.key === "ArrowUp" ? "up" : "down", S.sel); }
    else if (e.key === "Enter" && isText(find(S.sel))) { e.preventDefault(); startEdit(S.sel); }
  });

  setInterval(() => { if (S.ver !== S.savedVer && !drag) save(); }, 30000);
  window.addEventListener("beforeunload", (e) => {
    if (S.ver !== S.savedVer) {
      navigator.sendBeacon(`/api/save?j=${encodeURIComponent(S.key)}`, new Blob([saveBody()], { type: "application/json" }));
    }
  });
  initLayoutControls();
  renderPanel();
  loadEntries();
}

init();
