const preference = localStorage.getItem("sendock-theme") ?? "system";
const media = matchMedia("(prefers-color-scheme: dark)");
function setTheme(mode) {
  document.documentElement.dataset.theme =
    mode === "system" ? (media.matches ? "dark" : "light") : mode;
}
setTheme(preference);
media.addEventListener("change", () => setTheme(localStorage.getItem("sendock-theme") ?? "system"));
