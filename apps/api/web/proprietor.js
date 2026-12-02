/* Home page: "Meet the Proprietor" section (placed before the call-to-action). */
(function () {
  "use strict";
  var page = (location.pathname.split("/").pop() || "index.html").toLowerCase();
  if (page !== "" && page !== "index.html") return;
  function run() {
    if (document.getElementById("proprietor")) return;
    var anchor = document.querySelector("section.cta");
    if (!anchor) return;
    var css = document.createElement("style");
    css.textContent =
      "#proprietor{background:#fff;padding:60px 5%}" +
      "#proprietor .wrap{max-width:900px;margin:auto;display:flex;gap:32px;align-items:center;justify-content:center;flex-wrap:wrap}" +
      "#proprietor img{width:240px;max-width:80%;aspect-ratio:3/4;object-fit:cover;border-radius:16px;border:4px solid #d4af37;box-shadow:0 8px 24px rgba(0,0,0,.18)}" +
      "#proprietor .txt{flex:1;min-width:260px;max-width:520px}" +
      "#proprietor .tag{color:#b8932a;font-weight:bold;font-size:13px;letter-spacing:1px}" +
      "#proprietor h2{color:#075c3b;font-size:28px;margin:6px 0 4px}" +
      "#proprietor .role{color:#555;font-weight:bold;margin-bottom:14px}" +
      "#proprietor p{color:#555;line-height:1.7}" +
      "#proprietor ul.q{list-style:none;padding:0;margin:14px 0 0}#proprietor ul.q li{background:#f3f7f5;border-left:4px solid #d4af37;border-radius:6px;padding:9px 12px;margin-bottom:8px;color:#17251e;font-size:14px;text-align:left}" +
      "@media(max-width:600px){#proprietor .txt{text-align:center}}";
    document.head.appendChild(css);
    var s = document.createElement("section");
    s.id = "proprietor";
    s.innerHTML =
      '<div class="wrap"><img src="assets/proprietor.jpg" alt="Ustadh Abdul Q&#257;dir Shittu Adeshina">' +
      '<div class="txt"><div class="tag">MEET THE PROPRIETOR</div>' +
      "<h2>Ustadh Abdul Q&#257;dir Shittu Adeshina</h2>" +
      '<div class="role">Proprietor, MAKNAZUL IRFAN ACADEMY</div>' +
      "<p>An Islamic and Arabic educator who has dedicated his life to Islamic and Arabic teaching.</p>" +
      '<ul class="q"><li>Idadiyyah and Thanawiyyah certificates in Arabic and Islamic Studies</li>' +
      "<li>B.A.Ed Islamic Studies, Lagos State University</li>" +
      "<li>Skilled technician and AI professional</li></ul>" +
      "</div></div>";
    anchor.parentNode.insertBefore(s, anchor);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run); else run();
})();
