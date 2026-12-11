/* Renders one journal block to HTML. Shared by journal/entry.html and the local layout editor
   (uv run gino-web editor), so the editor draft looks exactly like the site.

   Block format (text fields are already HTML):
     {t:"h", l:1|2|3, x, c?}     heading (c = centered)
     {t:"p", x, c?}              paragraph
     {t:"ul", items:[...]}       list
     {t:"hr"}                    divider
     {t:"img", frame?, flip?, imgs:[{w,h,pos?,cap?} | null], cap?, x?}
       frame: full | single | row | big2 | grid | side  (default: single for 1 photo, row otherwise)
   img(im, sizes) -> {src, srcset?} gives the image URLs. */
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const SLOTS = { full: 1, single: 1, side: 1, big2: 3, grid: 4 };

  function frameOf(b) {
    return b.frame || (b.imgs.length === 1 ? "single" : "row");
  }

  function pic(im, i, img, sizes, style, alt) {
    if (!im) return `<figure class="j-empty" data-slot="${i}"></figure>`;
    const u = img(im, sizes);
    const pos = im.pos ? `object-position:${im.pos};` : "";
    return `<figure data-slot="${i}"${style ? ` style="${style}"` : ""}><img src="${u.src}"${u.srcset ? ` srcset="${u.srcset}" sizes="${sizes}"` : ""} width="${im.w}" height="${im.h}" loading="lazy" alt="${esc(alt || im.cap || "")}"${pos ? ` style="${pos}"` : ""}></figure>`;
  }

  function captions(b) {
    const caps = [];
    if (b.cap) caps.push(b.cap);
    for (const im of b.imgs) if (im && im.cap) caps.push(im.cap);
    return caps.map((c) => `<figcaption>${esc(c)}</figcaption>`).join("");
  }

  function imgBlock(b, img) {
    const frame = frameOf(b);
    const n = SLOTS[frame];
    const imgs = n ? Array.from({ length: n }, (_, i) => b.imgs[i] || null) : b.imgs;
    const flip = b.flip ? " flip" : "";
    let inner;
    if (frame === "row" || frame === "single") {
      const one = imgs.length === 1;
      inner = `<div class="j-row">` + imgs.map((im, i) => {
        if (!im) return `<figure class="j-empty" data-slot="${i}" style="flex:1 1 0"></figure>`;
        const style = one ? `flex:0 1 auto;width:min(100%,${(im.w / im.h * 85).toFixed(2)}vh)` : `flex:${(im.w / im.h * 100).toFixed(2)} 1 0`;
        return pic(im, i, img, one ? "(max-width: 800px) 92vw, 760px" : `${Math.round(100 / imgs.length)}vw`, style);
      }).join("") + `</div>`;
    } else if (frame === "full") {
      inner = `<div class="j-full">${pic(imgs[0], 0, img, "(max-width: 1140px) 100vw, 1100px")}</div>`;
    } else if (frame === "big2") {
      inner = `<div class="j-big2${flip}">` + imgs.map((im, i) => pic(im, i, img, i === 0 ? "(max-width: 600px) 92vw, 500px" : "(max-width: 600px) 46vw, 250px")).join("") + `</div>`;
    } else if (frame === "grid") {
      inner = `<div class="j-grid">` + imgs.map((im, i) => pic(im, i, img, "(max-width: 600px) 46vw, 380px")).join("") + `</div>`;
    } else if (frame === "side") {
      inner = `<div class="j-side${flip}">${pic(imgs[0], 0, img, "(max-width: 600px) 92vw, 380px")}<div class="j-side-text">${b.x || ""}</div></div>`;
    }
    return `<div class="j-block j-f-${frame}">${inner}${captions(b)}</div>`;
  }

  function block(b, img) {
    const c = b.c ? " j-c" : "";
    if (b.t === "p") return `<p${b.c ? ' class="j-c"' : ""}>${b.x}</p>`;
    if (b.t === "h") return b.l === 3 ? `<h4 class="j-h3${c}">${b.x}</h4>` : `<h2 class="j-h${b.l === 1 ? " j-h1" : ""}${c}">${b.x}</h2>`;
    if (b.t === "ul") return "<ul>" + b.items.map((i) => `<li>${i}</li>`).join("") + "</ul>";
    if (b.t === "hr") return `<hr class="j-hr">`;
    if (b.t === "img") return imgBlock(b, img);
    return "";
  }

  window.JournalRender = { block, frameOf, SLOTS, esc };
})();
