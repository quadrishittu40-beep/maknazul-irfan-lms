(function () {
  // Light / dark mode switch.
  try {
    if (!document.querySelector('script[src="/theme.js"]')) {
      var th = document.createElement("script");
      th.src = "/theme.js";
      document.head.appendChild(th);
    }
  } catch (e) {}

  // Live presence (green "online" signal) on every page that loads this file.
  try {
    if (!window.__presenceOn && !document.querySelector('script[src="/presence.js"]')) {
      var ps = document.createElement("script");
      ps.src = "/presence.js";
      ps.defer = true;
      document.head.appendChild(ps);
    }
  } catch (e) {}

  // Teacher dashboard extras (create tests / add questions).
  try {
    if (/teacher\.html$/i.test(location.pathname) && !document.querySelector('script[src="/teacher-patch.js"]')) {
      var tp = document.createElement("script");
      tp.src = "/teacher-patch.js";
      tp.defer = true;
      document.head.appendChild(tp);
    }
  } catch (e) {}

  // Home page: proprietor profile section.
  try {
    var pg = (location.pathname.split("/").pop() || "").toLowerCase();
    if ((pg === "" || pg === "index.html") && !document.querySelector('script[src="/proprietor.js"]')) {
      var pp = document.createElement("script");
      pp.src = "/proprietor.js";
      pp.defer = true;
      document.head.appendChild(pp);
    }
  } catch (e) {}

  // Birthday wishes (students, teachers, admins) on their dashboards.
  try {
    var bp = (location.pathname.split("/").pop() || "").toLowerCase();
    if (/^(student|teacher|admin)\.html$/.test(bp) && !document.querySelector('script[src="/birthday.js"]')) {
      var bs = document.createElement("script");
      bs.src = "/birthday.js";
      bs.defer = true;
      document.head.appendChild(bs);
    }
  } catch (e) {}

  // Students and teachers can edit their own details on the My Profile page.
  try {
    var ep = (location.pathname.split("/").pop() || "").toLowerCase();
    if (/^(student|teacher)\.html$/.test(ep) && !document.querySelector('script[src="/profile-edit.js"]')) {
      var es = document.createElement("script");
      es.src = "/profile-edit.js";
      es.defer = true;
      document.head.appendChild(es);
    }
  } catch (e) {}

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("/sw.js").catch(function () {});
    });
  }

  var deferred = null;
  var standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true;
  if (standalone) return;

  function makeButton(label, onClick) {
    if (document.getElementById("installAppBtn")) return;
    var b = document.createElement("button");
    b.id = "installAppBtn";
    b.textContent = label;
    b.style.cssText =
      "position:fixed;right:14px;bottom:14px;z-index:9998;background:#064e3b;" +
      "color:#fff;border:2px solid #d4af37;border-radius:30px;padding:11px 18px;" +
      "font:bold 14px Arial,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer";
    b.addEventListener("click", onClick);
    document.body.appendChild(b);
  }

  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    deferred = e;
    makeButton("Install app", function () {
      if (!deferred) return;
      deferred.prompt();
      deferred.userChoice.finally(function () {
        deferred = null;
        var b = document.getElementById("installAppBtn");
        if (b) b.remove();
      });
    });
  });

  window.addEventListener("appinstalled", function () {
    var b = document.getElementById("installAppBtn");
    if (b) b.remove();
  });

  // iPhone/iPad Safari has no install prompt: show a hint.
  var ua = navigator.userAgent;
  var ios = /iPhone|iPad|iPod/.test(ua) && !window.MSStream;
  if (ios) {
    window.addEventListener("load", function () {
      makeButton("Install app", function () {
        alert("To install: tap the Share button, then choose Add to Home Screen.");
      });
    });
  }
})();
