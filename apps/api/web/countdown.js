/* Countdown to the dates in the Academic Calendar: resumption, examinations, vacation and other events.
   Drop <div id="dateCountdown"></div> into a page and load this script. */
(function () {
  var box = document.getElementById("dateCountdown");
  if (!box) return;

  var KIND = {
    RESUMPTION: { label: "Resumption", color: "#064e3b", bg: "#e8f7ed" },
    CLOSING: { label: "Vacation begins", color: "#8a4b00", bg: "#fff1dc" },
    EXAM: { label: "Examination", color: "#a12626", bg: "#fdeaea" },
    HOLIDAY: { label: "Vacation / holiday", color: "#8a6a00", bg: "#fff4d6" },
    EVENT: { label: "Event", color: "#1d4e89", bg: "#e6f0fb" }
  };

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }
  function day(v) { return String(v || "").slice(0, 10); }
  function num(d) { var p = d.split("-"); return Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000; }
  function pretty(d) {
    return new Date(num(d) * 86400000).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });
  }
  function todayLagos() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }
  function plural(n, w) { return n + " " + w + (n === 1 ? "" : "s"); }

  function build(events) {
    var today = num(todayLagos());
    var items = [];
    events.forEach(function (e) {
      var s = day(e.startDate), en = e.endDate ? day(e.endDate) : s;
      var ds = num(s) - today, de = num(en) - today;
      var k = KIND[e.type] || KIND.EVENT;
      if (de < 0) return; // already over
      var big, small;
      if (ds > 0) {
        if (ds > 366) return;
        big = ds; small = ds === 1 ? "day to go (tomorrow)" : "days to go";
      } else if (e.type === "RESUMPTION" || e.type === "HOLIDAY") {
        if (de === 0) { big = 0; small = "ends today"; }
        else { big = de; small = (e.type === "RESUMPTION" ? "days until term ends" : "days of vacation left"); }
      } else {
        if (ds === 0) { big = 0; small = "starts today"; }
        else if (de === 0) { big = 0; small = "last day today"; }
        else { big = de; small = "days left (in progress)"; }
      }
      items.push({ ds: ds, de: de, big: big, small: small, k: k, title: e.title, term: e.term, s: s, en: en, type: e.type });
    });
    items.sort(function (a, b) { return (a.ds > 0 ? a.ds : 0) - (b.ds > 0 ? b.ds : 0) || a.de - b.de; });
    return items.slice(0, 6);
  }

  function render(items) {
    if (!items.length) { box.innerHTML = ""; return; }
    box.innerHTML =
      '<div style="margin:0 0 18px"><div style="font-weight:bold;color:#064e3b;margin:0 0 8px;font-size:15px">Important dates</div>' +
      '<div style="display:flex;flex-wrap:wrap;gap:10px">' +
      items.map(function (i) {
        return '<div style="flex:1;min-width:190px;background:' + i.k.bg + ';border-left:5px solid ' + i.k.color + ';border-radius:10px;padding:11px 13px">' +
          '<div style="font-size:11px;font-weight:bold;letter-spacing:.4px;text-transform:uppercase;color:' + i.k.color + '">' + esc(i.k.label) + "</div>" +
          '<div style="margin:3px 0"><span style="font-size:26px;font-weight:bold;color:' + i.k.color + '">' + i.big + '</span> <span style="font-size:13px;color:#33433a">' + esc(i.small) + "</span></div>" +
          '<div style="font-size:13px;font-weight:bold;color:#17251e">' + esc(i.title) + "</div>" +
          '<div style="font-size:12px;color:#5b6b62">' + esc(pretty(i.s)) + (i.en !== i.s ? " to " + esc(pretty(i.en)) : "") + (i.term ? " &middot; " + esc(i.term) : "") + "</div></div>";
      }).join("") + "</div></div>";
  }

  var cache = null;
  function paint() { if (cache) render(build(cache)); }

  fetch("/api/plan/calendar", { credentials: "include" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      if (!d) return;
      var list = d.events || (d.data && d.data.events) || (Array.isArray(d.data) ? d.data : null) || (Array.isArray(d) ? d : []);
      cache = list;
      paint();
      setInterval(paint, 600000);
    })
    .catch(function () {});
})();
