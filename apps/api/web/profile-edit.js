/* "Edit my details" form for students and teachers, placed on their My Profile page. Loaded by pwa.js. */
(function () {
  if (window.__profEdit) return;
  window.__profEdit = true;

  function esc(t) { return String(t == null ? "" : t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  function api(method, body) {
    return fetch("/api/profile/me", {
      method: method,
      credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || j.success === false) throw new Error(j.message || "Request failed");
        return j.data || j;
      });
    });
  }

  var F = "width:100%;box-sizing:border-box;padding:10px;border:1px solid #cfd8d3;border-radius:8px;font-size:15px;font-family:inherit;background:#fff;color:#12261e";
  var L = "display:block;font-size:13px;font-weight:bold;color:#064e3b;margin:12px 0 4px";

  function field(label, id, value, type, extra) {
    return '<label style="' + L + '" for="' + id + '">' + label + '</label>' +
      '<input id="' + id + '" type="' + (type || "text") + '" value="' + esc(value) + '" style="' + F + '" ' + (extra || "") + '>';
  }

  function build(d) {
    var isTeacher = d.role === "TEACHER";
    var html =
      '<h3 style="margin:0 0 4px;color:#064e3b">Edit my details</h3>' +
      '<p style="margin:0 0 6px;font-size:13px;color:#5b6b64">Your email' + (isTeacher ? "" : ", ID number, level and class") + ' can only be changed by the school office.</p>' +
      '<div style="font-size:13px;color:#334;margin:6px 0 2px"><b>Email:</b> ' + esc(d.email) +
      (d.matricNumber ? ' &nbsp; <b>ID:</b> ' + esc(d.matricNumber) : "") +
      (d.level ? ' &nbsp; <b>Level:</b> ' + esc(d.level) : "") +
      (d.class ? ' &nbsp; <b>Class:</b> ' + esc(d.class) : "") + '</div>' +
      field("First name", "pe_first", d.firstName) +
      field("Last name", "pe_last", d.lastName) +
      field("Phone number", "pe_phone", d.phone, "tel") +
      field("Date of birth", "pe_dob", d.dateOfBirth, "date");
    if (!isTeacher) {
      html += '<label style="' + L + '" for="pe_gender">Gender</label>' +
        '<select id="pe_gender" style="' + F + '"><option value="">Not set</option><option value="MALE"' + (d.gender === "MALE" ? " selected" : "") + '>Male</option><option value="FEMALE"' + (d.gender === "FEMALE" ? " selected" : "") + '>Female</option></select>';
    } else {
      html += field("Specialization", "pe_spec", d.specialization) +
        field("Qualification", "pe_qual", d.qualification) +
        '<label style="' + L + '" for="pe_bio">About me</label>' +
        '<textarea id="pe_bio" rows="4" maxlength="1000" style="' + F + ';resize:vertical">' + esc(d.bio) + '</textarea>';
    }
    html += '<div style="margin-top:14px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">' +
      '<button type="button" id="pe_save" style="background:#064e3b;color:#fff;border:0;border-radius:8px;padding:11px 22px;font-weight:bold;font-size:15px;cursor:pointer">Save changes</button>' +
      '<span id="pe_msg" style="font-size:13px"></span></div>';
    return html;
  }

  function mount() {
    if (document.getElementById("profileEditCard")) return;
    var anchor = document.getElementById("idCardMount") || document.getElementById("avatarMount");
    var content = document.getElementById("profileContent");
    var host = anchor || content;
    if (!host || !host.parentNode) return false;

    var card = document.createElement("div");
    card.id = "profileEditCard";
    card.style.cssText = "background:#fff;border-radius:12px;padding:20px;margin:0 0 20px;box-shadow:0 4px 15px rgba(0,0,0,.06);max-width:560px";
    card.innerHTML = '<div style="font-size:14px;color:#5b6b64">Loading your details...</div>';
    if (anchor) host.parentNode.insertBefore(card, anchor.nextSibling);
    else host.parentNode.insertBefore(card, host);

    api("GET").then(function (d) {
      card.innerHTML = build(d);
      var msg = card.querySelector("#pe_msg");
      card.querySelector("#pe_save").onclick = function () {
        var btn = this;
        var body = {
          firstName: card.querySelector("#pe_first").value.trim(),
          lastName: card.querySelector("#pe_last").value.trim(),
          phone: card.querySelector("#pe_phone").value.trim(),
          dateOfBirth: card.querySelector("#pe_dob").value
        };
        var g = card.querySelector("#pe_gender");
        if (g) body.gender = g.value;
        var sp = card.querySelector("#pe_spec");
        if (sp) {
          body.specialization = sp.value.trim();
          body.qualification = card.querySelector("#pe_qual").value.trim();
          body.bio = card.querySelector("#pe_bio").value.trim();
        }
        if (!body.firstName || !body.lastName) { msg.style.color = "#b91c1c"; msg.textContent = "First name and last name are required."; return; }
        btn.disabled = true; btn.textContent = "Saving...";
        msg.textContent = "";
        api("PATCH", body).then(function () {
          msg.style.color = "#047857";
          msg.textContent = "Saved. Refresh to see your new name everywhere.";
        }).catch(function (e) {
          msg.style.color = "#b91c1c";
          msg.textContent = e.message;
        }).then(function () { btn.disabled = false; btn.textContent = "Save changes"; });
      };
    }).catch(function () { card.remove(); });
    return true;
  }

  function start() {
    var tries = 0;
    (function tick() {
      if (mount() !== false) return;
      if (++tries < 20) setTimeout(tick, 500);
    })();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
