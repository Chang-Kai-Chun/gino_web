/* Series (攝影專題) cards in justified rows: every card in a row has the same height, widths follow each cover's
   own aspect ratio (no cropping), and the order stays newest → oldest from left to right.
   Used by photography/series.html (all series) and the Series block on photography/index.html (latest 3).
   Data: window.SERIES from data/series.js (written by `uv run gino-web optimize`). */
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const GAP = 16;

  function card(s, w, h) {
    const base = `../images/series/${s.id}`;
    const meta = [s.date, s.place].filter(Boolean).map(esc).join(" · ");
    return `<a class="s-card" href="series-entry.html?id=${encodeURIComponent(s.id)}" style="width:${w.toFixed(1)}px">` +
      `<img src="${base}-800.webp" srcset="${base}-800.webp 800w, ${base}-1600.webp 1600w" sizes="${Math.ceil(w)}px"` +
      ` width="${s.cover.w}" height="${s.cover.h}" style="height:${h.toFixed(1)}px" loading="lazy" alt="${esc(s.title)}">` +
      `<span class="s-title">${esc(s.title)}</span>${meta ? `<span class="s-meta">${meta}</span>` : ""}</a>`;
  }

  /* box: container element; items: series entries; target: preferred row height in px */
  function layout(box, items, target) {
    const W = box.clientWidth;
    if (!W) return;
    const ratio = (s) => s.cover.w / s.cover.h;
    let html = "";
    const emit = (row, h) => {
      html += `<div class="s-row">${row.map((s) => card(s, ratio(s) * h, h)).join("")}</div>`;
    };
    if (W < 560) { // phones: one card per row, full width (tall covers capped at 75% of the screen height)
      for (const s of items) emit([s], Math.min(W / ratio(s), innerHeight * 0.75));
    } else {
      let row = [], sum = 0;
      for (const s of items) {
        row.push(s);
        sum += ratio(s);
        const space = W - GAP * (row.length - 1);
        if (sum * target >= space) { emit(row, space / sum); row = []; sum = 0; }
      }
      if (row.length) emit(row, Math.min(target, (W - GAP * (row.length - 1)) / sum)); // last row: not stretched
    }
    box.innerHTML = html;
  }

  function mount(box, items, target) {
    if (!box) return;
    let lastW = 0;
    const draw = () => {
      if (box.clientWidth === lastW) return;
      lastW = box.clientWidth;
      layout(box, items, target);
    };
    draw();
    let t;
    addEventListener("resize", () => { clearTimeout(t); t = setTimeout(draw, 120); });
  }

  window.SeriesCards = { mount, esc };
})();
