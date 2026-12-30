/* Applies the saved theme before first paint to avoid a flash. */
(function () {
  try {
    var saved = localStorage.getItem("fishflow.site.theme");
    var prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    var theme = saved === "dark" || saved === "light" ? saved : prefersDark ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", theme);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#0c1a21" : "#f4f1e8");
  } catch (e) {}
})();
