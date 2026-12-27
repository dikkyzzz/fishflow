/* Applies saved theme before first paint to avoid flash. */
(function () {
  try {
    var t = localStorage.getItem("fishflow.site.theme");
    if (t === "dark") document.documentElement.setAttribute("data-theme", "dark");
  } catch (e) {}
})();
