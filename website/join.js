/* FishFlow /join: client-side invite link helper (CSP-safe: external script only). */
(function () {
  "use strict";

  var readyBlock = document.getElementById("inviteReadyBlock");
  var emptyBlock = document.getElementById("inviteEmptyBlock");
  var codeText = document.getElementById("inviteCodeText");
  var openBtn = document.getElementById("openAppBtn");
  var copyCodeBtn = document.getElementById("copyCodeBtn");
  var copyLinkBtn = document.getElementById("copyLinkBtn");
  var statusEl = document.getElementById("joinStatus");
  var emptyLabel = document.getElementById("inviteEmptyLabel");
  var deepPreview = document.getElementById("deepLinkPreview");
  var manualInput = document.getElementById("manualCodeInput");
  var useManualBtn = document.getElementById("useManualCodeBtn");

  var currentCode = "";

  function sanitize(raw) {
    return String(raw || "")
      .replace(/[^A-Za-z0-9]/g, "")
      .toUpperCase()
      .slice(0, 12);
  }

  function invitePageUrl(code) {
    return window.location.origin + "/join?code=" + encodeURIComponent(code);
  }

  function setStatus(msg, isError) {
    if (!statusEl) return;
    statusEl.textContent = msg || "";
    statusEl.classList.toggle("is-error", Boolean(isError));
  }

  function syncEmptyLabel() {
    if (!emptyLabel) return;
    var raw = manualInput ? manualInput.value : "";
    var typed = sanitize(raw).length > 0;
    emptyLabel.textContent = typed
      ? "Kode terlalu pendek. Kode undangan terdiri dari 4 sampai 12 huruf atau angka."
      : "Kode belum tercantum di alamat halaman ini";
  }

  function applyCode(raw) {
    var clean = sanitize(raw);
    if (clean.length < 4) {
      currentCode = "";
      if (readyBlock) readyBlock.hidden = true;
      if (emptyBlock) emptyBlock.hidden = false;
      syncEmptyLabel();
      if (manualInput && sanitize(raw).length > 0) {
        setStatus("Kode terlalu pendek atau kosong. Periksa lagi kode undangan Anda.", true);
      } else {
        setStatus("");
      }
      return false;
    }
    currentCode = clean;
    if (emptyBlock) emptyBlock.hidden = true;
    if (readyBlock) readyBlock.hidden = false;
    if (codeText) codeText.textContent = clean;
    if (openBtn) openBtn.setAttribute("href", "fishflow://join/" + encodeURIComponent(clean));
    if (deepPreview) deepPreview.textContent = "fishflow://join/" + clean;
    setStatus("");
    return true;
  }

  function readCodeFromLocation() {
    try {
      var params = new URLSearchParams(window.location.search);
      var q = params.get("code");
      if (q) return q;
      var hash = window.location.hash || "";
      var hm = hash.match(/code=([A-Za-z0-9_-]+)/i);
      if (hm) return hm[1];
      // Support /join/KODE path form too
      var pathMatch = window.location.pathname.match(/\/join\/([A-Za-z0-9]{4,12})\/?$/i);
      if (pathMatch) return pathMatch[1];
    } catch (e) {}
    return "";
  }

  function copyText(text, okMessage) {
    function fallback() {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.className = "clip-helper";
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try {
        ok = document.execCommand("copy");
      } catch (e) {
        ok = false;
      }
      document.body.removeChild(ta);
      setStatus(ok ? okMessage : "Gagal menyalin otomatis, silakan salin manual: " + text, !ok);
    }

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        function () { setStatus(okMessage); },
        fallback
      );
    } else {
      fallback();
    }
  }

  if (openBtn) {
    openBtn.addEventListener("click", function () {
      if (!currentCode) return;
      setStatus("Membuka FishFlow… Jika Windows meminta konfirmasi, klik “Buka / Open”. Pastikan aplikasi sudah terpasang dan pernah dijalankan sekali.");
    });
  }

  if (copyCodeBtn) {
    copyCodeBtn.addEventListener("click", function () {
      if (currentCode) copyText(currentCode, "Kode " + currentCode + " tersalin ke clipboard.");
    });
  }

  if (copyLinkBtn) {
    copyLinkBtn.addEventListener("click", function () {
      if (currentCode) copyText(invitePageUrl(currentCode), "Tautan undangan tersalin. Bagikan ke anggota tim Anda.");
    });
  }

  if (useManualBtn && manualInput) {
    useManualBtn.addEventListener("click", function () {
      if (applyCode(manualInput.value)) {
        try {
          window.history.replaceState(null, "", "/join?code=" + encodeURIComponent(currentCode));
        } catch (e) {}
      } else {
        syncEmptyLabel();
        manualInput.focus();
      }
    });
    manualInput.addEventListener("input", function () {
      if (readyBlock && readyBlock.hidden) syncEmptyLabel();
    });
    manualInput.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") {
        ev.preventDefault();
        useManualBtn.click();
      }
    });
  }

  applyCode(readCodeFromLocation());
})();
