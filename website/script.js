/* FishFlow website: progressive vanilla JS (no trackers, no external requests). */
(function () {
  "use strict";

  /* ---------- Theme toggle ---------- */
  var themeBtn = document.getElementById("themeToggle");
  var themeMeta = document.querySelector('meta[name="theme-color"]');
  function currentTheme() {
    return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  }
  function applyTheme(next) {
    document.documentElement.setAttribute("data-theme", next);
    if (themeBtn) {
      var label = next === "dark" ? "Gunakan tema terang" : "Gunakan tema gelap";
      themeBtn.setAttribute("aria-label", label);
      themeBtn.setAttribute("title", label);
    }
    if (themeMeta) {
      themeMeta.setAttribute("content", next === "dark" ? "#0b1118" : "#ffffff");
    }
  }
  applyTheme(currentTheme());
  if (themeBtn) {
    themeBtn.addEventListener("click", function () {
      var next = currentTheme() === "dark" ? "light" : "dark";
      applyTheme(next);
      try {
        localStorage.setItem("fishflow.site.theme", next);
      } catch (e) {}
    });
  }

  /* ---------- Mobile navigation ---------- */
  var menuBtn = document.getElementById("menuToggle");
  var navLinks = document.getElementById("navLinks");
  function setMenu(open) {
    if (!menuBtn || !navLinks) return;
    navLinks.classList.toggle("is-open", open);
    menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
    menuBtn.setAttribute("aria-label", open ? "Tutup menu navigasi" : "Buka menu navigasi");
  }
  if (menuBtn && navLinks) {
    menuBtn.addEventListener("click", function () {
      setMenu(!navLinks.classList.contains("is-open"));
    });
    navLinks.addEventListener("click", function (ev) {
      if (ev.target && ev.target.tagName === "A") setMenu(false);
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" && navLinks.classList.contains("is-open")) {
        var inside = navLinks.contains(document.activeElement) || document.activeElement === menuBtn;
        setMenu(false);
        if (inside) menuBtn.focus();
      }
    });
  }

  /* ---------- Hero Kanban specimen ---------- */
  var boardRoot = document.getElementById("specBoard");
  if (boardRoot) {
    var sampleModes = {
      personal: {
        statusText: "Tersimpan di Cloud",
        boardLabel: "Papan Pribadi",
        showFilter: false,
        columns: [
          {
            title: "Belum Dikerjakan",
            tasks: [
              { id: "p1", title: "Susun poin rapat evaluasi bulanan", prio: "high", due: "Besok", comments: 0 },
              { id: "p2", title: "Rapikan arsip dokumen proyek", prio: "low", due: "Jumat", comments: 0 }
            ]
          },
          {
            title: "Sedang Dikerjakan",
            tasks: [
              { id: "p3", title: "Revisi draf proposal klien", prio: "med", due: "Hari ini", urgent: true, comments: 1 }
            ]
          },
          {
            title: "Selesai",
            tasks: [
              { id: "p4", title: "Kirim rekap pengeluaran minggu ini", prio: "low", due: "Kemarin", doneProof: true, comments: 0 }
            ]
          }
        ]
      },
      cloud: {
        statusText: "Tersinkron Live",
        boardLabel: "Grup: Tim Produk",
        showFilter: true,
        meName: "Saya",
        columns: [
          {
            title: "Belum Dikerjakan",
            tasks: [
              { id: "c1", title: "Siapkan materi presentasi mingguan", prio: "high", due: "Besok", urgent: true, pic: { name: "Raka", initials: "RK", cls: "a2" }, comments: 2 },
              { id: "c2", title: "Perbarui panduan anggota baru", prio: "low", due: "Jumat", pic: { name: "Saya", initials: "SY", cls: "" }, comments: 1 }
            ]
          },
          {
            title: "Sedang Dikerjakan",
            tasks: [
              { id: "c3", title: "Rapikan tampilan halaman depan", prio: "med", due: "Hari ini", urgent: true, pic: { name: "Nadia", initials: "ND", cls: "a3" }, comments: 4 },
              { id: "c4", title: "Uji coba alur undangan grup", prio: "med", due: "Kamis", pic: { name: "Saya", initials: "SY", cls: "" }, comments: 2 }
            ]
          },
          {
            title: "Selesai",
            tasks: [
              { id: "c5", title: "Rilis FishFlow untuk Windows & Linux", prio: "low", due: "Selesai", doneProof: true, pic: { name: "Saya", initials: "SY", cls: "" }, comments: 3 }
            ]
          }
        ]
      }
    };

    var activeMode = "cloud";
    var onlyMine = false;
    var tabs = Array.prototype.slice.call(document.querySelectorAll(".mode-tab"));
    var filterBtn = document.getElementById("specMyTasks");
    var statusChip = document.getElementById("specStatusChip");
    var colTitle = document.getElementById("specBoardLabel");

    function commentIconSvg() {
      var ns = "http://www.w3.org/2000/svg";
      var svg = document.createElementNS(ns, "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "2");
      svg.setAttribute("aria-hidden", "true");
      var p = document.createElementNS(ns, "path");
      p.setAttribute("d", "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z");
      svg.appendChild(p);
      return svg;
    }

    function renderSpecBoard() {
      var mode = sampleModes[activeMode];
      boardRoot.textContent = "";

      if (statusChip) statusChip.textContent = mode.statusText;
      if (colTitle) colTitle.textContent = mode.boardLabel;
      if (filterBtn) {
        filterBtn.hidden = !mode.showFilter;
        filterBtn.setAttribute("aria-pressed", onlyMine && mode.showFilter ? "true" : "false");
      }

      mode.columns.forEach(function (col) {
        var visibleTasks = col.tasks.filter(function (t) {
          if (activeMode === "cloud" && onlyMine) {
            return t.pic && t.pic.name === mode.meName;
          }
          return true;
        });

        var colEl = document.createElement("div");
        colEl.className = "spec-col";

        var head = document.createElement("div");
        head.className = "spec-col-head";
        var hSpan = document.createElement("span");
        hSpan.textContent = col.title;
        var count = document.createElement("span");
        count.className = "spec-col-count";
        count.textContent = String(visibleTasks.length);
        head.appendChild(hSpan);
        head.appendChild(count);
        colEl.appendChild(head);

        if (!visibleTasks.length) {
          var empty = document.createElement("div");
          empty.className = "spec-empty";
          empty.textContent = "Tidak ada tugas di kolom ini";
          colEl.appendChild(empty);
        }

        visibleTasks.forEach(function (t) {
          var card = document.createElement("article");
          card.className = "spec-card";

          var title = document.createElement("div");
          title.className = "spec-card-title";
          title.textContent = t.title;
          card.appendChild(title);

          var prioLabels = { high: "Tinggi", med: "Sedang", low: "Rendah" };
          var meta = document.createElement("div");
          meta.className = "spec-card-meta";
          var prioEl = document.createElement("span");
          prioEl.className = "spec-prio prio-" + (t.doneProof ? "low" : t.prio);
          prioEl.textContent = t.doneProof ? "✓ Bukti terlampir" : (prioLabels[t.prio] || "Sedang");
          meta.appendChild(prioEl);

          if (!t.doneProof && t.due) {
            var due = document.createElement("span");
            due.className = "spec-due" + (t.urgent ? " urgent" : "");
            due.textContent = t.due;
            meta.appendChild(due);
          }
          card.appendChild(meta);

          if (activeMode === "cloud" || t.comments > 0) {
            var foot = document.createElement("div");
            foot.className = "spec-card-foot";

            if (activeMode === "cloud") {
              var pic = document.createElement("span");
              pic.className = "spec-pic";
              var dot = document.createElement("span");
              dot.className = "avatar-dot" + (t.pic ? (t.pic.cls ? " " + t.pic.cls : "") : " none");
              dot.textContent = t.pic ? t.pic.initials : "+";
              dot.setAttribute("aria-hidden", "true");
              var pName = document.createElement("span");
              pName.textContent = t.pic ? t.pic.name : "Tanpa PIC";
              pic.appendChild(dot);
              pic.appendChild(pName);
              foot.appendChild(pic);
            } else {
              foot.appendChild(document.createElement("span"));
            }

            if (t.comments > 0) {
              var cm = document.createElement("span");
              cm.className = "spec-comments";
              cm.appendChild(commentIconSvg());
              cm.appendChild(document.createTextNode(String(t.comments)));
              foot.appendChild(cm);
            }
            card.appendChild(foot);
          }

          colEl.appendChild(card);
        });

        boardRoot.appendChild(colEl);
      });
    }

    function selectTab(tab, focus) {
      activeMode = tab.getAttribute("data-mode") || "cloud";
      onlyMine = false;
      tabs.forEach(function (t) {
        t.setAttribute("aria-selected", t === tab ? "true" : "false");
        t.setAttribute("tabindex", t === tab ? "0" : "-1");
      });
      if (focus) tab.focus();
      renderSpecBoard();
    }

    tabs.forEach(function (tab, idx) {
      tab.setAttribute("tabindex", tab.getAttribute("aria-selected") === "true" ? "0" : "-1");
      tab.addEventListener("click", function () {
        selectTab(tab, false);
      });
      tab.addEventListener("keydown", function (ev) {
        if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight" && ev.key !== "Home" && ev.key !== "End") return;
        ev.preventDefault();
        var nextIdx = idx;
        if (ev.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
        if (ev.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
        if (ev.key === "Home") nextIdx = 0;
        if (ev.key === "End") nextIdx = tabs.length - 1;
        selectTab(tabs[nextIdx], true);
      });
    });

    if (filterBtn) {
      filterBtn.addEventListener("click", function () {
        onlyMine = !onlyMine;
        renderSpecBoard();
      });
    }

    renderSpecBoard();
  }

  /* ---------- Legal table of contents scrollspy ---------- */
  var tocLinks = Array.prototype.slice.call(document.querySelectorAll(".toc-list a[href^='#']"));
  if (tocLinks.length && "IntersectionObserver" in window) {
    var linkById = {};
    tocLinks.forEach(function (l) {
      linkById[l.getAttribute("href").slice(1)] = l;
    });
    var sections = tocLinks
      .map(function (l) {
        return document.getElementById(l.getAttribute("href").slice(1));
      })
      .filter(Boolean);

    var setActive = function (id) {
      tocLinks.forEach(function (l) {
        if (l === linkById[id]) {
          l.classList.add("is-active");
          l.setAttribute("aria-current", "location");
        } else {
          l.classList.remove("is-active");
          l.removeAttribute("aria-current");
        }
      });
    };

    var pinnedId = "";
    var updateActive = function () {
      if (pinnedId && linkById[pinnedId]) {
        setActive(pinnedId);
        return;
      }
      var offset = 120;
      var current = sections[0];
      sections.forEach(function (s) {
        if (s.getBoundingClientRect().top <= offset) current = s;
      });
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) {
        current = sections[sections.length - 1];
      }
      if (current) setActive(current.id);
    };

    tocLinks.forEach(function (link) {
      link.addEventListener("click", function () {
        pinnedId = link.getAttribute("href").slice(1);
        setActive(pinnedId);
      });
    });
    ["wheel", "touchmove"].forEach(function (evt) {
      window.addEventListener(evt, function () { pinnedId = ""; }, { passive: true });
    });

    var ticking = false;
    window.addEventListener(
      "scroll",
      function () {
        if (ticking) return;
        ticking = true;
        window.requestAnimationFrame(function () {
          ticking = false;
          updateActive();
        });
      },
      { passive: true }
    );
    window.addEventListener("resize", updateActive);
    window.addEventListener("hashchange", updateActive);
    updateActive();
  }
})();
