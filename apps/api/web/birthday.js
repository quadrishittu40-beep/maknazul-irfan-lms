/* Birthday wishes: a greeting for the person whose birthday it is, a reminder for staff to wish
   today's celebrants, and a small prompt to add a missing date of birth. Loaded by pwa.js. */
(function () {
  if (window.__bdayOn) return;
  window.__bdayOn = true;

  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function put(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  function api(path, opts) {
    opts = opts || {};
    opts.credentials = "include";
    if (opts.body && typeof opts.body !== "string") {
      opts.body = JSON.stringify(opts.body);
      opts.headers = { "Content-Type": "application/json" };
    }
    return fetch("/api/birthday" + path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || j.success === false) throw new Error(j.message || "Request failed");
        return j.data || j;
      });
    });
  }

  var BASE = "font-family:Arial,sans-serif;color:#fff;background:#064e3b;border:2px solid #d4af37;border-radius:14px;box-shadow:0 8px 28px rgba(0,0,0,.35);";

  function modal(heading, text, seenKey, emoji, closeLabel) {
    var wrap = document.createElement("div");
    wrap.style.cssText = "position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:18px";
    wrap.innerHTML =
      '<div style="' + BASE + 'max-width:380px;width:100%;padding:26px 22px;text-align:center">' +
      '<div style="font-size:46px;line-height:1">' + emoji + '</div>' +
      '<h2 style="margin:10px 0 6px;font-size:22px;color:#e8c65a">' + esc(heading) + '</h2>' +
      '<p style="margin:0 0 10px;font-size:15px;line-height:1.55">' + esc(text) + '</p>' +
      '<p style="margin:0 0 16px;font-size:13px;color:#d8efe4">With warm wishes from everyone at MAKNAZUL IRFAN ACADEMY.</p>' +
      '<button type="button" id="bdayClose" style="background:#d4af37;color:#12261e;border:0;border-radius:30px;padding:11px 28px;font-weight:bold;font-size:15px;cursor:pointer">' + esc(closeLabel || "Aameen, jazakallahu khayran") + '</button>' +
      '</div>';
    document.body.appendChild(wrap);
    wrap.querySelector("#bdayClose").onclick = function () {
      put(seenKey, "1");
      wrap.remove();
    };
  }

  function card(html) {
    var c = document.createElement("div");
    c.style.cssText = BASE + "position:fixed;left:12px;right:12px;bottom:12px;max-width:420px;margin:0 auto;z-index:9999;padding:14px 16px;font-size:14px;line-height:1.5";
    c.innerHTML = html;
    document.body.appendChild(c);
    return c;
  }

  function celebrantsCard(list, today) {
    var key = "bday_staff_" + today;
    if (get(key)) return;
    var c = card("");
    function draw() {
      var rows = list.map(function (p) {
        return '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin:6px 0">' +
          '<span>' + esc(p.name) + ' <span style="color:#e8c65a;font-size:12px">(' + esc(p.role) + ')</span></span>' +
          (p.wished
            ? '<span style="color:#d8efe4;font-size:13px">Wished &#10003;</span>'
            : '<button type="button" data-id="' + esc(p.id) + '" style="background:#d4af37;color:#12261e;border:0;border-radius:20px;padding:6px 14px;font-weight:bold;font-size:13px;cursor:pointer">Send wish</button>') +
          '</div>';
      }).join("");
      c.innerHTML = '<b style="color:#e8c65a">&#127874; Birthdays today</b>' + rows +
        '<div style="text-align:right;margin-top:8px"><button type="button" id="bdayHide" style="background:transparent;color:#d8efe4;border:0;font-size:13px;cursor:pointer;text-decoration:underline">Close</button></div>';
      c.querySelector("#bdayHide").onclick = function () { put(key, "1"); c.remove(); };
      c.querySelectorAll("button[data-id]").forEach(function (b) {
        b.onclick = function () {
          b.disabled = true; b.textContent = "Sending...";
          api("/wish", { method: "POST", body: { userId: b.getAttribute("data-id") } }).then(function () {
            list.forEach(function (p) { if (p.id === b.getAttribute("data-id")) p.wished = true; });
            draw();
          }).catch(function (e) { b.disabled = false; b.textContent = "Send wish"; alert(e.message); });
        };
      });
    }
    draw();
  }

  function dobCard() {
    var skip = Number(get("bday_dob_skip") || 0);
    if (skip && Date.now() - skip < 14 * 86400000) return;
    var c = card(
      '<b style="color:#e8c65a">Add your birthday</b><div style="margin:4px 0 8px;font-size:13px;color:#d8efe4">So we can send you birthday wishes.</div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">' +
      '<input type="date" id="bdayDob" style="padding:8px;border-radius:8px;border:0;font-size:14px;max-width:100%">' +
      '<button type="button" id="bdaySave" style="background:#d4af37;color:#12261e;border:0;border-radius:20px;padding:8px 16px;font-weight:bold;cursor:pointer">Save</button>' +
      '<button type="button" id="bdayNo" style="background:transparent;color:#d8efe4;border:0;font-size:13px;cursor:pointer;text-decoration:underline">Not now</button>' +
      '</div><div id="bdayMsg" style="margin-top:6px;font-size:12px"></div>'
    );
    c.querySelector("#bdayNo").onclick = function () { put("bday_dob_skip", String(Date.now())); c.remove(); };
    c.querySelector("#bdaySave").onclick = function () {
      var v = c.querySelector("#bdayDob").value;
      if (!v) { c.querySelector("#bdayMsg").textContent = "Choose your date of birth."; return; }
      api("/dob", { method: "PUT", body: { dateOfBirth: v } }).then(function () {
        c.innerHTML = '<b style="color:#e8c65a">Saved, jazakallahu khayran.</b>';
        setTimeout(function () { c.remove(); }, 1800);
      }).catch(function (e) { c.querySelector("#bdayMsg").textContent = e.message; });
    };
  }

  function run() {
    api("/me").then(function (d) {
      if (d.isBirthday && !get("bday_seen_" + d.today)) {
        modal("Happy Birthday, " + d.firstName + "!", "Barakallahu feek! May Allah grant you a long life filled with barakah, good health, beneficial knowledge and righteous deeds.", "bday_seen_" + d.today, "&#127881;");
      } else if (d.wish && !get("wish_seen_" + d.wish.id)) {
        var t = d.wish.title || "";
        var emoji = /^Congrat/.test(t) ? "&#127891;" : /^Examin/.test(t) ? "&#128214;" : /vacation/i.test(t) ? "&#127796;" : "&#127775;";
        modal(t, d.wish.message, "wish_seen_" + d.wish.id, emoji, "Aameen");
      }
      if (d.celebrants && d.celebrants.length) celebrantsCard(d.celebrants, d.today);
      else if (d.needsDob) dobCard();
    }).catch(function () {});
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(run, 1200); });
  else setTimeout(run, 1200);
})();
