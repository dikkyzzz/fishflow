/* Applies the saved theme before first paint (defaults to bright light mode). */
(function () {
  try {
    var saved = localStorage.getItem("fishflow.site.theme");
    var theme = saved === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", theme);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#0b1118" : "#ffffff");
  } catch (e) {}
})();
