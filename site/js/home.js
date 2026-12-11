// Experience: open the detail dialog (UCL exchange)
const opener = document.querySelector("[data-modal]");
const modal = document.getElementById(opener.dataset.modal);

function openModal() {
  modal.hidden = false;
  document.body.style.overflow = "hidden";
  modal.querySelector(".modal-close").focus();
}
function closeModal() {
  modal.hidden = true;
  document.body.style.overflow = "";
  opener.focus();
}
opener.addEventListener("click", openModal);
modal.addEventListener("click", (e) => {
  if (e.target === modal || e.target.closest(".modal-close")) closeModal();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !modal.hidden) closeModal();
});
