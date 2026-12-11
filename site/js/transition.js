// Fade out before following an internal link; the next page fades in via CSS.
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[href]");
  if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (a.target === "_blank" || a.hasAttribute("download")) return;
  if (a.protocol !== location.protocol || a.host !== location.host) return;
  if (a.pathname === location.pathname && a.search === location.search) return; // same page / hash jump
  e.preventDefault();
  document.body.classList.add("leaving");
  setTimeout(() => (location.href = a.href), 300);
});
// Returning via back/forward cache would otherwise show a blank page
window.addEventListener("pageshow", (e) => {
  if (e.persisted) document.body.classList.remove("leaving");
});
