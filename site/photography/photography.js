const photos = (window.PHOTOS || {}).proj2 || {};
const CATS = [
  ["stages", "Stages"],
  ["events", "Events"],
  ["sports", "Sports"],
  ["portrait", "Portrait"],
  ["daily", "Daily"],
  ["projects", "Projects"],
];
const src = (cat, name, size) => `../images/proj2/${cat}/${name}-${size}.webp`;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function caption(item) {
  const c = el("div", "caption");
  c.append(el("div", "t", item ? item.title : ""), el("div", "y", item ? item.subtitle : ""));
  return c;
}

// Lightbox
const lb = document.getElementById("lightbox");
const lbImg = lb.querySelector("img");
const openLightbox = (url) => { lbImg.src = url; lb.hidden = false; };
lb.addEventListener("click", () => (lb.hidden = true));
document.addEventListener("keydown", (e) => { if (e.key === "Escape") lb.hidden = true; });

// Hero: crossfades to the selected category's cover
const heroLayers = [document.getElementById("hero-a"), document.getElementById("hero-b")];
const heroCap = document.getElementById("hero-cap");
const heroEl = document.querySelector(".p-hero");
let heroFront = 0;
let heroUrl = "";

function setHero(cat) {
  const items = photos[cat] || [];
  const pick = items.find((p) => p.cover) || items[0];
  if (!pick) {
    heroCap.textContent = "";
    return; // nothing to show: keep the previous image
  }
  heroCap.textContent = [pick.title, pick.subtitle].filter(Boolean).join(" · ");
  const url = src(cat, pick.name, pick.cover ? 2400 : 1600);
  if (url === heroUrl) return;
  heroUrl = url;
  const loader = new Image();
  loader.onload = () => {
    if (url !== heroUrl) return; // a newer selection won the race
    const ratio = loader.naturalWidth / loader.naturalHeight;
    // hero height follows the photo's ratio so nothing is cropped; verticals are letterboxed
    heroEl.style.setProperty("--r", ratio);
    const next = heroLayers[1 - heroFront];
    next.style.backgroundImage = `url(${url})`;
    next.style.backgroundSize = ratio < 1 ? "contain" : "cover";
    next.classList.add("on");
    heroLayers[heroFront].classList.remove("on");
    heroFront = 1 - heroFront;
  };
  loader.src = url;
}

// Window listeners of the current view, dropped when another category is shown
let viewCleanup = [];
function onResize(fn) {
  window.addEventListener("resize", fn);
  viewCleanup.push(() => window.removeEventListener("resize", fn));
}

// Looping card carousel (wraps around). Horizontals show previous / current / next;
// verticals show as many neighbours as fit on screen.
function buildCarousel(cat, items, vertical = false) {
  const wrap = el("div", vertical ? "carousel v" : "carousel");
  const viewport = el("div", "cv");
  const prev = el("button", "arrow prev", "‹");
  const next = el("button", "arrow next", "›");
  const dots = el("div", "dots");
  const cap = el("div");
  const n = items.length;
  let idx = 0;

  const slides = items.map((p, i) => {
    const s = el("div", "slide");
    const img = new Image();
    img.src = src(cat, p.name, vertical ? 800 : 1600);
    img.alt = p.title;
    s.append(img);
    s.addEventListener("click", () => (i === idx ? openLightbox(src(cat, p.name, 1600)) : go(i)));
    viewport.append(s);
    return s;
  });
  const dotEls = items.map((_, i) => {
    const d = el("button");
    d.setAttribute("aria-label", `第 ${i + 1} 張`);
    d.addEventListener("click", () => go(i));
    dots.append(d);
    return d;
  });

  function update() {
    // how many neighbours are visible on each side of the active card
    const range = vertical
      ? Math.min(3, Math.max(1, Math.ceil((viewport.clientWidth - slides[0].offsetWidth) / 2 / (slides[0].offsetWidth || 1))))
      : 1;
    const base = 0.3; // horizontals: neighbours are dimmed
    slides.forEach((s, i) => {
      // shortest signed distance from the active card, so the ends wrap around
      let d = ((i - idx) % n + n) % n;
      if (d > n / 2) d -= n;
      s.style.transform = `translateX(${d * 100}%)`;
      const a = Math.abs(d);
      // verticals: the middle three are fully clear, further ones fade out
      const fade = vertical ? (a <= 1 ? 1 : Math.max(0.15, 0.5 - (a - 2) * 0.2)) : Math.max(0.15, base - (a - 1) * 0.2);
      s.style.opacity = d === 0 ? 1 : a <= range ? fade : 0;
      s.style.pointerEvents = a > range ? "none" : "auto";
      s.style.zIndex = d === 0 ? 2 : 1;
      s.classList.toggle("active", d === 0);
    });
    dotEls.forEach((d, i) => d.classList.toggle("on", i === idx));
    cap.replaceChildren(caption(items[idx]));
  }
  function go(k) {
    idx = ((k % n) + n) % n;
    update();
  }
  prev.addEventListener("click", () => go(idx - 1));
  next.addEventListener("click", () => go(idx + 1));

  let startX = null;
  viewport.addEventListener("pointerdown", (e) => (startX = e.clientX));
  viewport.addEventListener("pointerup", (e) => {
    if (startX !== null && Math.abs(e.clientX - startX) > 50) go(idx + (e.clientX < startX ? 1 : -1));
    startX = null;
  });

  viewport.append(prev, next);
  wrap.append(viewport, dots, cap);
  update();
  requestAnimationFrame(update); // measure again once attached
  onResize(update);
  return wrap;
}

// First photo in the middle, then right, left, right, ... outwards
function centerOut(items) {
  const left = [];
  const right = [];
  items.slice(1).forEach((p, i) => (i % 2 === 0 ? right : left).push(p));
  return [...left.reverse(), items[0], ...right];
}

const BIG_VERTICALS = ["stages", "portrait", "daily"];

// Vertical photos: one centred row when they fit, otherwise a scrolling carousel
function buildVerticalSection(cat, items) {
  const box = el("div", "vsection");
  let mode = "";
  function layout() {
    const avail = box.clientWidth - 40;
    const perRow = window.matchMedia("(max-width: 700px)").matches ? 3 : Math.floor((avail + 12) / (170 + 12));
    // Stages, Portrait and Daily always use the large carousel; other categories only when a row is too small
    const next = !BIG_VERTICALS.includes(cat) && items.length <= perRow ? "row" : "carousel";
    if (next === mode) return;
    mode = next;
    box.replaceChildren(next === "row" ? buildVerticals(cat, centerOut(items)) : buildCarousel(cat, items, true));
  }
  requestAnimationFrame(layout);
  onResize(layout);
  return box;
}

// One row of vertical photos
function buildVerticals(cat, items) {
  const grid = el("div", "vgrid");
  items.forEach((p) => {
    const f = el("figure");
    const img = new Image();
    img.src = src(cat, p.name, 800);
    img.alt = p.title;
    img.loading = "lazy";
    img.addEventListener("click", () => openLightbox(src(cat, p.name, 1600)));
    const fc = el("figcaption");
    fc.append(el("b", null, p.title), document.createTextNode(p.subtitle));
    f.append(img, fc);
    grid.append(f);
  });
  return grid;
}

// Projects: text on the left, YouTube on the right (loads the player only after a click)
function buildProjects() {
  const list = el("div", "projects");
  (window.PROJECTS || []).forEach((p) => {
    const row = el("article", "project");

    const info = el("div", "p-info");
    info.append(el("h3", null, p.title));
    const credits = el("div", "p-credits");
    p.credits.forEach((line) => credits.append(el("p", null, line || " ")));
    info.append(credits);

    const media = el("div", "p-media");
    const frame = el("button", "p-frame");
    frame.setAttribute("aria-label", `播放：${p.videoTitle}`);
    const thumb = new Image();
    thumb.src = `https://i.ytimg.com/vi/${p.videoId}/hqdefault.jpg`;
    thumb.alt = p.videoTitle;
    thumb.loading = "lazy";
    frame.append(thumb, el("span", "play", "▶"));
    frame.addEventListener("click", () => {
      const iframe = document.createElement("iframe");
      iframe.src = `https://www.youtube-nocookie.com/embed/${p.videoId}?autoplay=1&rel=0`;
      iframe.title = p.videoTitle;
      iframe.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture";
      iframe.allowFullscreen = true;
      frame.replaceWith(iframe);
    });
    const cap = el("div", "caption");
    cap.append(el("div", "t", p.videoTitle), el("div", "y", p.meta));
    media.append(frame, cap);

    row.append(info, media);
    list.append(row);
  });
  return list;
}

const tabs = document.getElementById("tabs");
const view = document.getElementById("view");

// Back to the cover at the top of the page
function buildBack() {
  const wrap = el("div", "back-wrap");
  const b = el("button", "back", "↑ Back");
  b.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
  wrap.append(b);
  return wrap;
}

function show(cat) {
  viewCleanup.forEach((fn) => fn());
  viewCleanup = [];
  tabs.querySelectorAll("button").forEach((b) =>
    b.setAttribute("aria-selected", String(b.dataset.cat === cat)));
  setHero(cat);
  view.replaceChildren();
  view.classList.remove("in");
  void view.offsetWidth; // restart the fade-in
  view.classList.add("in");

  if (cat === "projects") {
    view.append(buildProjects(), buildBack());
    return;
  }

  const items = photos[cat] || [];
  const rest = items.filter((p) => !p.cover);
  if (!rest.length) {
    view.append(el("p", "empty", items.length ? "" : "（照片整理中）"));
    return;
  }
  const horizontals = rest.filter((p) => p.w >= p.h);
  const verticals = rest.filter((p) => p.w < p.h);
  if (horizontals.length) view.append(buildCarousel(cat, horizontals));
  if (verticals.length) {
    if (horizontals.length) view.append(el("hr", "divider"));
    view.append(buildVerticalSection(cat, verticals));
  }
  view.append(buildBack());
}

CATS.forEach(([cat, label]) => {
  const b = el("button", null, label);
  b.dataset.cat = cat;
  b.setAttribute("role", "tab");
  b.addEventListener("click", () => show(cat));
  tabs.append(b);
});
show("stages");
