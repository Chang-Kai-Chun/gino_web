/* 網站工具 — the tabs around the layout editor (editor.js):
   照片 (photo_name.md), 更新網站 (optimize), 預覽 (site/), 發布 (git commit + push + GitHub Pages status).
   Server side: tools.py through editor.py. Uses editor.js globals: S (layout state), save(), toast(). */
"use strict";
(() => {
  const q = (s, r = document) => r.querySelector(s);
  const h = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function api(path, body) {
    const opt = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
    let r;
    try {
      r = await fetch(path, opt);
    } catch {
      throw new Error("連不到網站工具（是不是已經關閉了？請重新雙擊「網站工具.bat」）");
    }
    let j = {};
    try { j = await r.json(); } catch { /* not json */ }
    if (!r.ok) throw new Error(j.error || `錯誤 ${r.status}`);
    return j;
  }
  const layoutDirty = () => S.key && S.ver !== S.savedVer;
  async function saveLayout() { if (layoutDirty()) await save(); }

  /* ---------- tabs ---------- */
  let tab = "layout";
  const loaders = {};
  function show(t) {
    if (t !== "layout") saveLayout();
    tab = t;
    document.body.classList.toggle("tl-other", t !== "layout");
    q("#tabs").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.tab === t));
    document.querySelectorAll(".tl-page").forEach((p) => (p.hidden = p.dataset.page !== t));
    sessionStorage.setItem("tl-tab", t);
    loaders[t]?.();
  }
  q("#tabs").onclick = (e) => { const t = e.target.closest("button")?.dataset.tab; if (t) show(t); };

  // the layout editor's shortcuts (Delete, Ctrl+Z, …) must not act on the hidden draft while another tab is open
  document.addEventListener("keydown", (e) => {
    if (tab === "layout") return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (tab === "photos") savePhotos();
    }
    e.stopImmediatePropagation();
  }, true);

  /* ---------- 照片 ---------- */
  const SEC = [["cover", "封面", "1 張，顯示在類別卡片與最上方"], ["land", "橫幅", "由上到下就是網站上的順序"], ["port", "直幅", "第一張放正中間，接著先右、再左，由中間向外擴散；張數要是奇數"]];
  const P = { cats: null, cur: null, dirty: false, saving: false };
  const pcat = () => P.cats.find((c) => c.key === P.cur);
  const pthumb = (c, f) => `/api/pthumb?c=${encodeURIComponent(c)}&f=${encodeURIComponent(f)}`;
  const orient = (r) => (r.file ? (r.h > r.w ? "直幅" : "橫幅") : "");

  async function loadPhotos(force) {
    if (P.cats && !force) return renderPhotos();
    try {
      const d = await api("/api/photos");
      P.cats = d.cats;
      P.dirty = false;
      if (!P.cur || !pcat()) P.cur = (P.cats.find((c) => c.unlisted.length) || P.cats[0]).key;
      renderPhotos();
    } catch (err) { toast(err.message); }
  }
  loaders.photos = () => loadPhotos();

  function setPDirty(v) {
    P.dirty = v;
    const st = q("#pstatus");
    st.textContent = P.saving ? "儲存中…" : v ? "尚未儲存" : P.savedAt ? `已儲存 ${P.savedAt}` : "";
    st.classList.toggle("dirty", v);
  }

  function renderPhotos() {
    q("#pcats").innerHTML = P.cats.map((c) => {
      const n = c.cover.length + c.land.length + c.port.length;
      const miss = SEC.reduce((a, [s]) => a + c[s].filter((r) => !r.file).length, 0);
      return `<button data-c="${c.key}" class="${c.key === P.cur ? "on" : ""}"><span>${h(c.label)} <small>${n} 張</small></span>` +
        `<span>${c.unlisted.length ? `<span class="tl-new" title="還沒放上網站的照片">${c.unlisted.length}</span>` : ""}${miss ? `<span class="tl-new" title="找不到照片檔">!</span>` : ""}</span></button>`;
    }).join("");
    const c = pcat();
    q("#ptitle").textContent = `照片・${c.label}`;
    let html = "";
    for (const [s, name, note] of SEC) {
      const rows = c[s];
      let extra = "";
      if (s === "port" && rows.length && rows.length % 2 === 0) extra = `<span style="color:#c0392b">（目前 ${rows.length} 張是偶數，第一張無法剛好在正中間）</span>`;
      html += `<div class="tl-sec"><h3>${name}</h3><p class="tl-note">${note}${extra}</p>`;
      html += rows.length ? rows.map((r, i) => rowHTML(c, s, r, i, rows.length)).join("")
        : `<div class="tl-empty">${s === "cover" ? "還沒有封面：在下方照片按「設為封面」" : "（沒有照片）"}</div>`;
      html += "</div>";
    }
    html += `<div class="tl-sec"><h3>還沒放上網站的照片（${c.unlisted.length}）</h3>` +
      `<p class="tl-note">photos_original/proj2/${c.key}/ 裡有、但還沒寫進照片說明的照片。按「加入」會依照片長寬放到橫幅或直幅的最後面。</p>`;
    html += c.unlisted.length ? `<div class="tl-pool">${c.unlisted.map((r, i) =>
      `<div class="tl-tile" data-i="${i}"><img loading="lazy" src="${pthumb(c.key, r.file)}" alt="">` +
      `<div class="tl-fn">${h(r.f)}<br><small>${orient(r)}</small></div>` +
      `<button data-a="add">加入</button><button data-a="cover">設為封面</button></div>`).join("")}</div>`
      : `<div class="tl-empty">全部的照片都已經放上網站了</div>`;
    html += "</div>";
    q("#pbody").innerHTML = html;
    setPDirty(P.dirty);
  }

  function rowHTML(c, s, r, i, n) {
    const img = r.file ? `<img loading="lazy" src="${pthumb(c.key, r.file)}" alt="">` : `<div class="tl-thumb-miss">找不到<br>照片檔</div>`;
    const info = r.file ? `<small>${orient(r)}${s !== "cover" && orient(r) !== SEC.find((x) => x[0] === s)[1] ? "（放在這張表也可以）" : ""}</small>`
      : `<small class="bad">photos_original 裡找不到這個檔名</small>`;
    return `<div class="tl-row" data-s="${s}" data-i="${i}">${img}<div class="tl-fn">${h(r.f)}<br>${info}</div>` +
      `<input data-k="title" value="${h(r.title)}" placeholder="標題">` +
      `<input data-k="sub" value="${h(r.sub)}" placeholder="副標題（例：國立中興大學, 2025）">` +
      `<div class="tl-rowbtns">${s === "cover" ? "" : `<button data-a="up" ${i ? "" : "disabled"} title="往前">↑</button><button data-a="down" ${i < n - 1 ? "" : "disabled"} title="往後">↓</button>`}` +
      `<button data-a="out" title="${r.file ? "不放上網站（照片檔不會被刪除）" : "從照片說明移除"}">✕</button></div></div>`;
  }

  q("#pcats").onclick = (e) => {
    const k = e.target.closest("button")?.dataset.c;
    if (!k) return;
    P.cur = k;
    renderPhotos();
    q(".tl-pmain").scrollTop = 0;
  };
  q("#pbody").addEventListener("input", (e) => {
    const row = e.target.closest(".tl-row");
    if (!row || !e.target.dataset.k) return;
    pcat()[row.dataset.s][+row.dataset.i][e.target.dataset.k] = e.target.value;
    setPDirty(true);
  });
  q("#pbody").addEventListener("click", (e) => {
    const a = e.target.closest("button")?.dataset.a;
    if (!a) return;
    const c = pcat();
    const row = e.target.closest(".tl-row");
    const tile = e.target.closest(".tl-tile");
    if (row) {
      const list = c[row.dataset.s];
      const i = +row.dataset.i;
      if (a === "up" || a === "down") {
        const j = a === "up" ? i - 1 : i + 1;
        [list[i], list[j]] = [list[j], list[i]];
      } else if (a === "out") {
        const [r] = list.splice(i, 1);
        if (r.file) c.unlisted.unshift(r);
      }
    } else if (tile) {
      const [r] = c.unlisted.splice(+tile.dataset.i, 1);
      if (a === "cover") {
        c.unlisted.unshift(...c.cover.filter((x) => x.file));
        c.cover = [r];
      } else {
        c[r.h > r.w ? "port" : "land"].push(r);
      }
    }
    setPDirty(true);
    renderPhotos();
  });

  async function savePhotos() {
    if (!P.cats || P.saving) return true;
    P.saving = true;
    setPDirty(P.dirty);
    try {
      const body = { cats: P.cats.map((c) => ({ key: c.key, ...Object.fromEntries(SEC.map(([s]) => [s, c[s].map((r) => ({ f: r.f, title: r.title, sub: r.sub }))])) })) };
      const j = await api("/api/photos", body);
      P.savedAt = j.saved;
      P.saving = false;
      setPDirty(false);
      return true;
    } catch (err) {
      P.saving = false;
      setPDirty(true);
      toast("儲存失敗：" + err.message);
      return false;
    }
  }
  q("#psave").onclick = savePhotos;

  // save everything that is open before optimize / publish
  async function saveAll() {
    await saveLayout();
    if (P.dirty && !(await savePhotos())) return false;
    if (layoutDirty()) { toast("排版還沒存好，請稍後再試"); return false; }
    return true;
  }

  /* ---------- background jobs ---------- */
  async function follow(name, pre) {
    pre.hidden = false;
    for (;;) {
      const j = await api(`/api/job?name=${name}`);
      pre.textContent = j.lines.join("\n");
      pre.scrollTop = pre.scrollHeight;
      if (!j.running) return j;
      await sleep(600);
    }
  }

  /* ---------- 更新網站 ---------- */
  let optimizing = false;
  function remHTML(rem) {
    return rem.length
      ? `<div class="tl-box warn"><p><b>[提醒]（${rem.length}）</b>：不處理也能更新，但這些內容可能不會出現在網站上</p><ul>${rem.map((r) => `<li>${h(r)}</li>`).join("")}</ul></div>`
      : `<div class="tl-box good"><p>✓ 沒有提醒</p></div>`;
  }
  async function loadUpdate() {
    if (optimizing) return;
    try {
      const st = await api("/api/state");
      const parts = [];
      if (st.stale.count) parts.push(`<div class="tl-box warn"><p>網站上次更新之後，有 <b>${st.stale.count}</b> 個檔案修改過：</p><ul>${st.stale.examples.map((x) => `<li>${h(x)}</li>`).join("")}${st.stale.count > st.stale.examples.length ? "<li>…</li>" : ""}</ul></div>`);
      else parts.push(`<div class="tl-box good"><p>✓ 網站檔案已是最新（上次更新後沒有修改）</p></div>`);
      q("#ustate").innerHTML = parts.join("");
      if (st.last && !q("#urem").innerHTML) q("#urem").innerHTML = `<h3>上次更新（${h(st.last.time)}）</h3>` + remHTML(st.last.reminders);
      if (st.running === "optimize") runOptimize(true);
    } catch (err) { q("#ustate").innerHTML = `<div class="tl-box bad"><p>${h(err.message)}</p></div>`; }
  }
  loaders.update = loadUpdate;

  async function runOptimize(attach) {
    if (optimizing) return null;
    if (!attach && !(await saveAll())) return null;
    optimizing = true;
    const btn = q("#urun");
    btn.disabled = true;
    btn.textContent = "更新中…";
    q("#urem").innerHTML = "";
    try {
      if (!attach) await api("/api/optimize", {});
      const j = await follow("optimize", q("#ulog"));
      const rem = j.result?.reminders || [];
      q("#urem").innerHTML = j.ok ? `<h3>更新完成</h3>` + remHTML(rem)
        : `<div class="tl-box bad"><p>更新失敗，請看下面的訊息${j.error ? "：" + h(j.error) : ""}</p></div>`;
      toast(j.ok ? (rem.length ? `網站已更新，有 ${rem.length} 則提醒` : "網站已更新") : "更新失敗");
      pvLoaded = false;
      return j;
    } catch (err) {
      q("#urem").innerHTML = `<div class="tl-box bad"><p>${h(err.message)}</p></div>`;
      return null;
    } finally {
      optimizing = false;
      btn.disabled = false;
      btn.textContent = "開始更新";
      if (tab === "update") loadUpdate();
    }
  }
  q("#urun").onclick = () => runOptimize(false);

  /* ---------- 預覽 ---------- */
  let pvLoaded = false;
  let liveUrl = "";
  api("/api/info").then((d) => (liveUrl = d.live)).catch(() => {});
  loaders.preview = () => {
    if (pvLoaded) return;
    const f = q("#pvframe");
    if (f.src && f.contentWindow?.location.pathname.startsWith("/site/")) f.contentWindow.location.reload();
    else f.src = "/site/index.html";
    pvLoaded = true;
  };
  q("#pvmode").onclick = (e) => {
    const v = e.target.closest("button")?.dataset.v;
    if (!v) return;
    q("#pvmode").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
    q(".tl-pvframe").classList.toggle("phone", v === "phone");
  };
  q("#pvreload").onclick = () => q("#pvframe").contentWindow.location.reload();
  q("#pvhome").onclick = () => (q("#pvframe").src = "/site/index.html");
  q("#pvtab").onclick = () => {
    let p = "/site/index.html";
    try { p = q("#pvframe").contentWindow.location.href; } catch { /* keep home */ }
    open(p, "_blank");
  };
  q("#pvlive").onclick = () => (liveUrl ? open(liveUrl, "_blank") : toast("找不到線上網站的網址"));

  /* ---------- 發布 ---------- */
  let publishing = false;
  async function loadPublish() {
    if (publishing) return;
    q("#gbody").innerHTML = `<p class="tl-note">讀取中…</p>`;
    try {
      const [g, st] = await Promise.all([api("/api/git"), api("/api/state")]);
      const warns = [];
      if (layoutDirty() || P.dirty) warns.push(`<p>排版或照片說明還沒儲存，發布時會先自動儲存。</p>`);
      if (st.stale.count) warns.push(`<p>網站上次更新之後有 <b>${st.stale.count}</b> 個檔案修改過，這些修改要先「更新網站」才會發布出去。</p><button data-g="optimize" class="ed-primary">先更新網站</button>`);
      if (st.last?.reminders.length) warns.push(`<p>上次更新有 ${st.last.reminders.length} 則 [提醒]（可以到「更新網站」查看），仍可發布。</p>`);
      if (g.branch !== "main") warns.push(`<p>目前在分支「${h(g.branch)}」，不是 main，發布後網站不會更新。</p>`);
      q("#gwarn").innerHTML = warns.length ? `<div class="tl-box warn">${warns.join("")}</div>` : "";
      if (!g.files.length && !g.ahead) {
        q("#gbody").innerHTML = `<div class="tl-box good"><p>✓ 沒有需要發布的修改，線上網站已經是最新的。</p>${liveUrl ? `<button data-g="live">開啟線上網站</button>` : ""}</div>`;
        return;
      }
      const files = g.files.slice(0, 400).map((f) => `<li><b>${h(f.st)}</b> ${h(f.path)}</li>`).join("") + (g.files.length > 400 ? `<li>…還有 ${g.files.length - 400} 個</li>` : "");
      q("#gbody").innerHTML =
        (g.files.length ? `<h3>這次的修改</h3><div class="tl-box"><ul>${g.summary.map((s) => `<li>${h(s)}</li>`).join("") || "<li>更新網站</li>"}</ul></div>` +
          `<details class="tl-files"><summary>共 ${g.files.length} 個檔案（點開看清單）</summary><ul>${files}</ul></details>` : "") +
        (g.ahead ? `<div class="tl-box warn"><p>有 ${g.ahead} 個已 commit 但還沒上傳的版本，會一起上傳。</p></div>` : "") +
        `<div class="tl-msg"><input id="gmsg" value="${h(g.message)}" title="版本說明（自動產生，可以修改）"><button id="gpub" class="ed-primary tl-big">發布</button></div>` +
        `<p class="tl-note">版本說明是自動產生的，可以直接修改。</p>`;
      q("#gpub").onclick = () => publish(g);
    } catch (err) { q("#gbody").innerHTML = `<div class="tl-box bad"><p>${h(err.message)}</p></div>`; }
  }
  loaders.publish = loadPublish;

  document.addEventListener("click", async (e) => {
    const g = e.target.closest("[data-g]")?.dataset.g;
    if (g === "live" && liveUrl) open(liveUrl, "_blank");
    if (g === "optimize") {
      show("update");
      await runOptimize(false);
    }
  });

  async function publish(g) {
    const msg = q("#gmsg").value.trim() || g.message;
    const n = g.files.length;
    if (!confirm(`確定要發布嗎？\n\n${msg}\n\n${n ? `共 ${n} 個檔案，` : ""}會上傳到 GitHub 並更新線上網站。`)) return;
    if (!(await saveAll())) return;
    publishing = true;
    q("#gpub").disabled = true;
    q("#gpub").textContent = "發布中…";
    q("#gdeploy").innerHTML = "";
    try {
      await api("/api/publish", { message: msg });
      const j = await follow("publish", q("#glog"));
      if (!j.ok) {
        q("#gdeploy").innerHTML = `<div class="tl-box bad"><p>發布失敗，請看上面的訊息。</p></div>`;
        return;
      }
      toast("已上傳到 GitHub");
      watchDeploy(j.result.sha);
    } catch (err) {
      q("#gdeploy").innerHTML = `<div class="tl-box bad"><p>${h(err.message)}</p></div>`;
    } finally {
      publishing = false;
      const b = q("#gpub");
      if (b) { b.disabled = false; b.textContent = "發布"; }
    }
  }

  async function watchDeploy(sha) {
    const box = q("#gdeploy");
    const t0 = Date.now();
    await sleep(5000);
    while (Date.now() - t0 < 8 * 60 * 1000) {
      let d;
      try { d = await api(`/api/deploy?sha=${sha}`); } catch (err) { d = { error: err.message }; }
      const link = d.url ? ` <a href="${h(d.url)}" target="_blank" rel="noopener">看 GitHub 上的紀錄</a>` : "";
      if (d.error) {
        box.innerHTML = `<div class="tl-box warn"><p>${h(d.error)}。可以稍後到 GitHub 的 Actions 頁面確認。</p></div>`;
        return;
      }
      if (d.status === "completed") {
        box.innerHTML = d.conclusion === "success"
          ? `<div class="tl-box good"><p>✓ 線上網站已更新完成${link}</p><button data-g="live" class="ed-primary">開啟線上網站</button><p class="tl-note">如果看到的還是舊版，按 Ctrl+F5 強制重新整理。</p></div>`
          : `<div class="tl-box bad"><p>GitHub 發布失敗（${h(d.conclusion)}）${link}</p></div>`;
        if (tab === "publish") loadPublish();
        return;
      }
      box.innerHTML = `<div class="tl-box"><p>GitHub 正在發布網站…（${Math.round((Date.now() - t0) / 1000)} 秒）${link}</p></div>`;
      await sleep(8000);
    }
    box.innerHTML = `<div class="tl-box warn"><p>等了 8 分鐘還沒完成，請到 GitHub 的 Actions 頁面確認。</p></div>`;
  }

  /* ---------- 關閉工具 ---------- */
  q("#quit").onclick = async () => {
    if (optimizing || publishing) return toast("還在更新或發布中，請等它完成");
    if (P.dirty && confirm("照片說明還沒儲存，要先儲存嗎？")) await savePhotos();
    await saveLayout();
    if (!confirm("要關閉網站工具嗎？")) return;
    try { await api("/api/shutdown", {}); } catch { /* already gone */ }
    S.savedVer = S.ver; // nothing left to save on unload
    P.dirty = false;
    document.body.innerHTML = `<div class="tl-closed"><p>網站工具已關閉，可以關掉這個分頁。<br>要再使用時，雙擊專案資料夾裡的「網站工具.bat」。</p></div>`;
  };

  window.addEventListener("beforeunload", (e) => {
    if (P.dirty) { e.preventDefault(); e.returnValue = ""; }
  });

  const start = new URLSearchParams(location.search).get("tab") || sessionStorage.getItem("tl-tab");
  if (start && start !== "layout" && q(`#tabs [data-tab="${start}"]`)) show(start);
})();
