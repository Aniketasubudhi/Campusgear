
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const money = n => "Rs " + Number(n).toLocaleString("en-IN", { maximumFractionDigits: 0 });
const COND = { POOR: [1, "Poor"], FAIR: [2, "Fair"], GOOD: [3, "Good"], LIKE_NEW: [4, "Like new"], NEW: [5, "New"] };
const EVENT = {
  OWNERSHIP_START: ["New owner"], OWNERSHIP_END: ["Ownership ended"], LOAN_ISSUED: ["Lent out"],
  LOAN_RETURNED: ["Returned"], DAMAGE_CLAIM: ["Damage claim", true], SOLD: ["Sold"]
};
let catalog = [], units = [], nameFilter = null;

async function api(path) {
  const r = await fetch(path);
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    throw new Error(data.error || "Server answered " + r.status);
  }
  return r.json();
}

async function post(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || "Server answered " + r.status);
  return data;
}

let me = null, toastTimer;
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 3500);
}
let isAdmin = false;
const PAGES = [["/", "Home"], ["/browse", "Browse"], ["/market", "For sale"], ["/add", "Add my item", "student"],
  ["/requests", "My requests", "student", "mine-count"], ["/reports", "Reports"], ["/overdue", "Overdue loans", "", "overdue-count"],
  ["/admin", "Admin panel", "admin"]];
function renderNav() {
  const nav = $("#nav"); if (!nav) return;
  const path = location.pathname.replace(/\/$/, "") || "/";
  nav.innerHTML = `<div class="ruler" aria-hidden="true">${[...Array(13).keys()].map(n => `<span>${n}</span>`).join("")}</div>` +
    `<div class="wrap"><a class="brand" href="/">CampusGear</a><nav class="bar-right">` +
    PAGES.filter(p => !p[2] || (p[2] === "admin") === isAdmin).map(([href, label, , cnt]) =>
      `<a class="bar-link" href="${href}"${href === path ? ' aria-current="page"' : ""}>${label}${cnt ? ` <span class="count" id="${cnt}">0</span>` : ""}</a>`).join("") +
    (isAdmin ? "" : `<a class="bar-link bell" href="/notifications"${path === "/notifications" ? ' aria-current="page"' : ""} aria-label="Messages">` +
      `<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>` +
      `<span class="count" id="note-count" hidden>0</span></a>`) +
    `<span class="who-pick">${isAdmin ? '<span class="role-badge">admin</span>' : esc(me_name || "")}</span><button class="bar-link" id="logout-btn" type="button">Log out</button></nav></div>`;
  $("#logout-btn").addEventListener("click", doLogout);
}
let me_name = "";
function setMe(user) {
  me = user && user.user_id ? Number(user.user_id) : null;
  isAdmin = !!(user && user.role === "ADMIN");
  me_name = user ? user.name : "";
  renderNav(); refreshMine(); renderUnits(); refreshOverdue(); refreshNotes();
}
function gateOpen(title, sub, html) {
  $("#gate-card").innerHTML = `<h2>${title}</h2><p class="gate-sub">${sub}</p>` + html;
}
function showLogin() {
  gateOpen("Welcome back", "Log in to borrow, lend and buy on campus.", `<form class="form" id="login-form">
    <label>Student USN, or admin <input name="id" autocomplete="username" required placeholder="1RV24IS001"></label>
    <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
    <p class="form-error" id="login-error" role="alert"></p>
    <button class="solid" type="submit">Log in</button>
    <p class="who">New here? <button class="linkbtn" type="button" id="to-signup">Create an account</button></p>
    <p class="who">Demo accounts. Students: your USN with password campus123. Admin: id admin, password admin123.</p>
  </form>`);
  $("#to-signup").addEventListener("click", showSignup);
  $("#login-form input").focus();
  $("#login-form").addEventListener("submit", async e => {
    e.preventDefault();
    try {
      const u = await post("/api/login", Object.fromEntries(new FormData(e.target)));
      location.href = u.role === "ADMIN" ? "/admin" : "/";
    } catch (err) { $("#login-error").textContent = err.message; }
  });
}
async function showSignup() {
  const depts = await api("/api/departments");
  gateOpen("Create your account", "Takes a minute. Use your USN so classmates can find you.", `<form class="form" id="signup-form">
    <div class="two">
      <label>First name <input name="fname" required maxlength="50"></label>
      <label>Last name <input name="lname" maxlength="50"></label>
    </div>
    <div class="two">
      <label>USN <input name="usn" required maxlength="15" placeholder="1RV24IS001"></label>
      <label>Phone <input name="phone" maxlength="15" inputmode="tel"></label>
    </div>
    <label>Email <input name="email" type="email" required maxlength="100"></label>
    <label>Department <select name="dept_id" required>` +
      depts.map(d => `<option value="${d.dept_id}">${esc(d.dept_name)}</option>`).join("") + `</select></label>
    <label>Password (at least 6 characters) <input name="password" type="password" minlength="6" required autocomplete="new-password"></label>
    <p class="form-error" id="signup-error" role="alert"></p>
    <button class="solid" type="submit">Create account</button>
    <p class="who">Already have an account? <button class="linkbtn" type="button" id="to-login">Log in</button></p>
  </form>`);
  $("#to-login").addEventListener("click", showLogin);
  $("#signup-form").addEventListener("submit", async e => {
    e.preventDefault();
    try {
      const u = await post("/api/signup", Object.fromEntries(new FormData(e.target)));
      location.href = "/";
    } catch (err) { $("#signup-error").textContent = err.message; }
  });
}

/* ---------- admin panel (only the admin can open /admin) ---------- */
const ADMIN_TABS = [["overview", "Overview"], ["users", "Users"], ["items", "Items"], ["requests", "Requests"],
  ["catalogue", "Catalogue"], ["activity", "Activity log"]];
let adminTab = "overview", adminUsers = [], adminItems = [];
function adminTabs() {
  return `<nav class="admin-tabs" aria-label="Admin sections">` + ADMIN_TABS.map(([k, label]) =>
    `<a href="/admin?tab=${k}"${k === adminTab ? ' aria-current="page"' : ""}>${label}</a>`).join("") + `</nav>`;
}
const when = t => String(t || "").replace("T", " ").slice(0, 16);
async function showAdmin(tab) {
  adminTab = ADMIN_TABS.some(t => t[0] === tab) ? tab : "overview";
  const title = ADMIN_TABS.find(t => t[0] === adminTab)[1];
  let html = "";
  if (adminTab === "overview") {
    const [o, overdue, log] = await Promise.all([api("/api/admin/overview"), api("/api/overdue?user_id=" + me), api("/api/admin/activity")]);
    const tile = (n, label, href, tone) => `<a class="stat ${tone || ""}" href="${href}"><b>${n}</b><span>${label}</span></a>`;
    html = `<div class="stat-grid">
      ${tile(o.students, "students", "/admin?tab=users")}
      ${tile(o.blocked_students, "blocked", "/admin?tab=users", o.blocked_students ? "warn" : "")}
      ${tile(o.items_available + " / " + o.items, "items available", "/admin?tab=items")}
      ${tile(o.items_hidden, "items hidden", "/admin?tab=items")}
      ${tile(o.pending_requests, "requests waiting", "/admin?tab=requests", o.pending_requests ? "tape" : "")}
      ${tile(o.active_loans, "items out on loan", "/reports?r=all_loans")}
      ${tile(o.overdue_loans, "overdue", "/overdue", o.overdue_loans ? "warn" : "")}
      ${tile(money(o.money_outstanding), "still owed", "/reports?r=dues")}
      ${tile(money(o.money_paid), "paid so far", "/reports?r=all_loans")}
      ${tile(o.actions_today, "actions today", "/admin?tab=activity")}
    </div>
    <div class="admin-two">
      <section><h3 class="sub">Overdue right now</h3>` +
      (overdue.length ? `<ul class="reqs">` + overdue.slice(0, 5).map(r =>
        `<li><div><b>${esc(r.serial_no)}, ${esc(r.equipment)}</b><p>${esc(r.borrower)}, ${r.days_late} ${r.days_late === 1 ? "day" : "days"} late, fee so far ${money(r.late_fee_so_far)}</p></div></li>`).join("") + `</ul>`
        : `<p class="empty">Nothing is overdue.</p>`) + `</section>
      <section><h3 class="sub">Latest activity</h3>` +
      (log.length ? `<ul class="reqs">` + log.slice(0, 6).map(a =>
        `<li><div><b>${esc(a.action.replace(/_/g, " ").toLowerCase())}</b><p>${esc(a.who)} · ${esc(when(a.logged_at))}${a.details ? " · " + esc(a.details) : ""}</p></div></li>`).join("") + `</ul>`
        : `<p class="empty">No activity yet.</p>`) + `</section>
    </div>`;
  } else if (adminTab === "users") {
    adminUsers = await api("/api/admin/users");
    html = `<div class="admin-tools"><label>Find a student <input id="adm-find" placeholder="Name or USN"></label></div>
      <div class="scroll"><table class="tbl"><thead><tr><th>USN</th><th>Name</th><th>Department</th><th class="num">Items owned</th><th class="num">Times borrowed</th><th>Access</th><th></th></tr></thead>
      <tbody id="adm-users"></tbody></table></div>
      <p class="hint">Blocking stops a student logging in. Their items and history stay. Reset sets the password back to campus123.</p>`;
  } else if (adminTab === "items") {
    adminItems = await api("/api/admin/items");
    html = `<div class="admin-tools"><label>Show <select id="adm-status">
        <option value="">All items</option><option value="AVAILABLE">Available</option><option value="ON_LOAN">On loan</option>
        <option value="UNAVAILABLE">Hidden</option><option value="SOLD_OUT">Sold</option></select></label></div>
      <div class="scroll"><table class="tbl"><thead><tr><th></th><th>Serial</th><th>Item</th><th>Owner</th><th>Status</th><th class="num">Rent/day</th><th class="num">Lent</th><th></th></tr></thead>
      <tbody id="adm-items"></tbody></table></div>
      <p class="hint">Hiding takes an item off Browse and cancels requests still waiting for it. The owner cannot put it back; only you can.</p>`;
  } else if (adminTab === "requests") {
    const rows = await api("/api/admin/requests");
    html = rows.length ? `<div class="scroll"><table class="tbl"><thead><tr><th>Item</th><th>Borrower</th><th>Owner</th><th>Dates</th><th>Status</th><th></th></tr></thead><tbody>` +
      rows.map(r => `<tr><td><b>${esc(r.serial_no)}</b> ${esc(r.equipment)}${r.purpose ? `<br><small class="why">${esc(r.purpose)}</small>` : ""}</td>
        <td>${esc(r.borrower)}</td><td>${esc(r.owner)}</td><td class="mono">${esc(r.required_from)} to ${esc(r.required_until)}</td>
        <td><span class="pill ${r.status}">${r.status.toLowerCase()}</span></td>
        <td class="num"><button class="linkbtn" type="button" data-admcancel="${r.request_id}">Cancel</button></td></tr>`).join("") +
      `</tbody></table></div><p class="hint">Cancelling is recorded in the activity log. Items already handed over cannot be cancelled here.</p>`
      : `<p class="empty">No requests are waiting.</p>`;
  } else if (adminTab === "catalogue") {
    const c = await api("/api/admin/catalogue");
    html = `<div class="admin-two">
      <section><h3 class="sub">Categories</h3>
        <ul class="reqs">${c.categories.map(x => `<li><b>${esc(x.category_name)}</b><div class="act"><span class="pill">${x.equipment} equipment</span>${
          Number(x.equipment) ? "" : `<button class="linkbtn" type="button" data-catdel="${x.category_id}" data-name="${esc(x.category_name)}">Delete</button>`}</div></li>`).join("")}</ul>
        <p class="hint">Only a category with 0 equipment can be deleted.</p>
        <form class="form" id="adm-cat"><label>New category <input name="name" maxlength="100" required placeholder="Musical instruments"></label>
          <p class="form-error" id="adm-cat-err" role="alert"></p><button class="solid" type="submit">Add category</button></form>
      </section>
      <section><h3 class="sub">Project kits on the Home page</h3>
        <ul class="reqs">${c.projects.map(x => `<li><div><b>${esc(x.type_name)}</b><p>${esc(x.parts || "no parts yet")}</p></div></li>`).join("")}</ul>
        <form class="form" id="adm-proj"><label>New project type <input name="name" maxlength="100" required placeholder="Smart irrigation"></label>
          <fieldset class="parts-pick"><legend>Parts in the kit</legend>` +
          c.equipment.map(e => `<label><input type="checkbox" value="${e.equipment_id}"> ${esc(e.name)} <input type="number" min="1" value="1" aria-label="How many ${esc(e.name)}" data-qty="${e.equipment_id}"></label>`).join("") +
          `</fieldset><p class="form-error" id="adm-proj-err" role="alert"></p><button class="solid" type="submit">Add project kit</button></form>
      </section></div>`;
  } else {
    const only = new URLSearchParams(location.search).get("only") || "";
    const log = await api("/api/admin/activity" + (only ? "?only=" + encodeURIComponent(only) : ""));
    const f = (v, label) => `<a class="fchip" href="/admin?tab=activity${v ? "&only=" + v : ""}"${v === only ? ' aria-current="page"' : ""}>${label}</a>`;
    html = `<div class="admin-tools">${f("", "Everything")}${f("ADMIN_", "Admin actions")}${f("LOAN_", "Loans")}${f("PAYMENT", "Payments")}</div>` +
      (log.length ? `<div class="scroll"><table class="tbl"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>On</th><th>Details</th></tr></thead><tbody>` +
      log.map(a => `<tr><td class="mono">${esc(when(a.logged_at))}</td><td>${esc(a.who)}${a.role === "ADMIN" ? ' <span class="role-badge">admin</span>' : ""}</td>
        <td><b>${esc(a.action.replace(/_/g, " ").toLowerCase())}</b></td><td class="mono">${esc(a.entity || "")} ${a.entity_id ?? ""}</td><td>${esc(a.details || "")}</td></tr>`).join("") +
      `</tbody></table></div>` : `<p class="empty">Nothing logged yet.</p>`);
  }
  openPanel("Admin panel: " + title, adminTabs() + `<div class="admin-body">${html}</div>`);
  if (adminTab === "users") { renderAdminUsers(); on("#adm-find", "input", renderAdminUsers); }
  if (adminTab === "items") { renderAdminItems(); on("#adm-status", "change", renderAdminItems); }
  if (adminTab === "catalogue") {
    on("#adm-cat", "submit", async e => {
      e.preventDefault();
      try { await post("/api/admin/category", { name: e.target.name.value }); toast("Category added."); showAdmin("catalogue"); }
      catch (err) { $("#adm-cat-err").textContent = err.message; }
    });
    on("#adm-proj", "submit", async e => {
      e.preventDefault();
      const parts = [...e.target.querySelectorAll(".parts-pick input[type=checkbox]:checked")].map(c =>
        ({ equipment_id: Number(c.value), qty: Number(e.target.querySelector(`[data-qty="${c.value}"]`).value) || 1 }));
      try { await post("/api/admin/project", { name: e.target.name.value, parts }); toast("Project kit added. It now shows on the Home page."); showAdmin("catalogue"); }
      catch (err) { $("#adm-proj-err").textContent = err.message; }
    });
  }
}
function renderAdminUsers() {
  const q = ($("#adm-find").value || "").toLowerCase();
  $("#adm-users").innerHTML = adminUsers.filter(u => !q || (u.name + " " + u.usn).toLowerCase().includes(q)).map(u =>
    `<tr><td class="mono">${esc(u.usn)}</td><td><b>${esc(u.name)}</b>${u.role === "ADMIN" ? ' <span class="role-badge">admin</span>' : ""}<br><small class="why">${esc(u.email)}</small></td>
      <td>${esc(u.department || "")}</td><td class="num">${u.items_owned}</td><td class="num">${u.times_borrowed}</td>
      <td>${u.is_active ? '<span class="pill APPROVED">allowed</span>' : '<span class="pill REJECTED">blocked</span>'}</td>
      <td class="num">${u.role === "ADMIN" ? "" : `<button class="linkbtn" type="button" data-active="${u.user_id}" data-to="${!u.is_active}">${u.is_active ? "Block" : "Unblock"}</button>
        &nbsp; <button class="linkbtn" type="button" data-reset="${u.user_id}">Reset password</button>`}</td></tr>`).join("")
    || `<tr><td colspan="7" class="empty">No student matches.</td></tr>`;
}
const STATUS_LABEL = { AVAILABLE: "available", ON_LOAN: "on loan", UNAVAILABLE: "hidden", SOLD_OUT: "sold", LOST: "lost" };
function renderAdminItems() {
  const st = $("#adm-status").value;
  $("#adm-items").innerHTML = adminItems.filter(i => !st || i.status === st).map(i =>
    `<tr><td><span class="thumb-sm part">${partSvg(i.equipment, 56)}</span></td><td class="mono">${esc(i.serial_no)}</td>
      <td><b>${esc(i.equipment)}</b><br><small class="why">${esc(i.category)}, ${esc((COND[i.condition] || [0, i.condition])[1])}</small></td>
      <td>${esc(i.owner || "")}</td><td><span class="pill st-${i.status}">${STATUS_LABEL[i.status] || i.status}</span></td>
      <td class="num">${money(i.rent_per_day)}</td><td class="num">${i.times_lent}</td>
      <td class="num">${i.status === "AVAILABLE" ? `<button class="linkbtn" type="button" data-admhide="${i.unit_id}" data-hide="1">Hide</button>`
        : i.status === "UNAVAILABLE" ? `<button class="linkbtn" type="button" data-admhide="${i.unit_id}" data-hide="0">Put back</button>` : ""}</td></tr>`).join("")
    || `<tr><td colspan="8" class="empty">No items with this status.</td></tr>`;
}

async function doLogout() {
  await post("/api/logout", {}).catch(() => {});
  location.href = "/login";
}
async function refreshOverdue() {
  try { const c = $("#overdue-count"); if (c) c.textContent = (await api("/api/overdue?user_id=" + (me || ""))).length; } catch (e) {}
}
async function refreshNotes() {
  const c = $("#note-count"); if (!c || !me || isAdmin) return;
  try {
    const n = (await api("/api/notifications/count?user_id=" + me)).unread;
    c.textContent = n; c.hidden = !n;
    c.closest("a").setAttribute("aria-label", n ? `Messages, ${n} unread` : "Messages");
  } catch (e) {}
}
async function refreshMine() {
  if (!me || isAdmin || !$("#mine-count")) return;
  const d = await api("/api/my/requests?user_id=" + me);
  const waiting = d.incoming.length;
  $("#mine-count").textContent = waiting;
  $("#mine-count").style.display = waiting ? "" : "none";
}

/* ---------- units list ---------- */
function filterQuery() {
  const p = new URLSearchParams();
  new FormData($("#filters")).forEach((v, k) => { if (v) p.set(k, v); });
  return p.toString();
}

let busy = {}, calStart = "", watching = new Set();
const CAL_DAYS = 14;
const dayAdd = (iso, n) => { const d = new Date(iso + "T00:00:00"); d.setDate(d.getDate() + n); return d.toLocaleDateString("en-CA"); };   // local date, so India does not slip back a day
const dayLabel = iso => new Date(iso + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short" });
async function loadCalendar() {
  const f = $("#filters [name=from]");
  calStart = (f && f.value) || isoDay(0);
  busy = {};
  (await api(`/api/availability?from=${calStart}&days=${CAL_DAYS}`)).forEach(r => {
    (busy[r.unit_id] = busy[r.unit_id] || {})[String(r.day).slice(0, 10)] = r.state;
  });
}
function calStrip(unitId, late) {
  const from = $("#filters [name=from]")?.value, until = $("#filters [name=until]")?.value || from;
  let free = 0;
  const cells = [...Array(CAL_DAYS).keys()].map(i => {
    const d = dayAdd(calStart, i), st = (busy[unitId] || {})[d] || (late ? "OUT" : undefined);   // overdue: nobody knows when it comes back
    const mine = from && d >= from && d <= until;
    if (!st) free++;
    const word = st === "OUT" ? "with a borrower" : st === "BOOKED" ? "booked" : "free";
    return `<i class="${st ? st.toLowerCase() : "free"}${mine ? " mine" : ""}" title="${dayLabel(d)}: ${word}"></i>`;
  }).join("");
  const summary = free === CAL_DAYS ? `free all ${CAL_DAYS} days` : `free ${free} of ${CAL_DAYS} days`;
  return `<div class="cal"><div class="cal-days" role="img" aria-label="Next ${CAL_DAYS} days: ${summary}">${cells}</div>
    <div class="cal-ends"><span>${dayLabel(calStart)}</span><span>${summary}</span><span>${dayLabel(dayAdd(calStart, CAL_DAYS - 1))}</span></div></div>`;
}
/* units that are with a borrower and fit the filters. With dates picked, only free units are listed. */
function outMatching(rows) {
  const f = Object.fromEntries(new FormData($("#filters"))), level = c => (COND[c] || [0])[0];
  if (f.from || f.until) return [];
  return rows.filter(r => (!f.category || r.category === f.category) &&
    (!f.max_rent || Number(r.rent_per_day) <= Number(f.max_rent)) &&
    (!f.min_condition || level(r.condition) >= level(f.min_condition))).map(r => ({ ...r, out: true }));
}
async function loadOutNow() {
  if (!$("#out-now")) return;
  const [rows, w] = await Promise.all([api("/api/out-now"), me && !isAdmin ? api("/api/my/watches?user_id=" + me) : []]);
  watching = new Set(w.map(x => x.equipment_id));
  $("#out-now").innerHTML = rows.length ? rows.map(r => `<li class="out-card">
      <div class="thumb part">${partSvg(r.equipment, 72)}</div>
      <div><b>${esc(r.equipment)}</b><p>${esc(r.serial_no)} · ${r.late ? `<span class="late">late, was due ${dayLabel(r.due_date)}</span>` : `back by ${dayLabel(r.due_date)}`}</p></div>
      ${me && !isAdmin ? watchBtn(r.equipment_id, r.equipment) : ""}
    </li>`).join("") : `<li class="empty">Nothing is out on loan right now.</li>`;
}
function watchBtn(id, name) {
  return watching.has(id)
    ? `<button class="watch on" type="button" data-watch="${id}" data-on="0" aria-pressed="true" title="Stop watching ${esc(name)}">Watching ✓</button>`
    : `<button class="watch" type="button" data-watch="${id}" data-on="1" aria-pressed="false">Notify me when free</button>`;
}
async function loadUnits() {
  if (!$("#units")) return;
  try {
    const [free, out, , w] = await Promise.all([api("/api/equipment?" + filterQuery()), api("/api/out-now"), loadCalendar(),
      me && !isAdmin ? api("/api/my/watches?user_id=" + me) : []]);
    watching = new Set(w.map(x => x.equipment_id));
    units = [...free, ...outMatching(out)];
    renderUnits();
  } catch (e) {
    $("#units").innerHTML = "";
    $("#status").innerHTML = "";
    $("#units").innerHTML = `<li class="empty"><b>Can't reach the server</b>Check that the black terminal window is still running <code>python app.py</code>, then reload this page.</li>`;
  }
}

function renderUnits() {
  if (!$("#units")) return;
  const words = ($("#browse-search") ? $("#browse-search").value : "").toLowerCase().split(/\s+/).filter(Boolean);
  const shown = units.filter(u => (!nameFilter || u.equipment === nameFilter) &&
    words.every(w => [u.equipment, u.serial_no, u.category, u.owner_name].join(" ").toLowerCase().includes(w)));
  const outCount = shown.filter(u => u.out).length, freeCount = shown.length - outCount;
  $("#status").innerHTML = `<span>${freeCount} ${freeCount === 1 ? "unit" : "units"} available${outCount ? `, ${outCount} with a borrower` : ""}</span>` +
    (nameFilter ? `<span class="tag">${esc(nameFilter)} <button type="button" id="clear-name" aria-label="Show all equipment">&times;</button></span>` : "");
  if (!shown.length) {
    $("#units").innerHTML = `<li class="empty"><b>Nothing matches</b>Try a shorter search word, raise the rent limit, lower the condition, or pick different dates.</li>`;
    return;
  }
  $("#units").innerHTML = shown.map(u => {
    const [level, label] = COND[u.condition] || [0, u.condition];
    const bars = [1,2,3,4,5].map(i => `<i class="${i <= level ? "on" : ""}"></i>`).join("");
    const rating = u.owner_rating == null ? "no reviews yet" : `rated ${Number(u.owner_rating).toFixed(1)} out of 5`;
    return `<li class="unit">
      <div class="thumb part">${partSvg(u.equipment, 84)}</div>
      <div class="sn">${esc(u.serial_no)}</div>
      <div class="main"><h3>${esc(u.equipment)}</h3><p class="who">${esc(u.category)}, owned by ${esc(u.owner_name)}, ${rating}</p>${u.out ? `<p class="who">${u.late ? `<span class="late">With a borrower, late: was due ${dayLabel(u.due_date)}</span>` : `<b>With a borrower, back by ${dayLabel(u.due_date)}</b>`}</p>` : ""}</div>
      <div class="cond"><span class="bars" role="img" aria-label="Condition: ${esc(label)}">${bars}</span>${esc(label)}</div>
      <div class="rent"><b>${money(u.rent_per_day).replace("Rs ", "Rs&nbsp;")}</b><span>/day</span></div>
      <div class="acts">
        ${u.out ? (me && !isAdmin && u.owner_id !== me ? watchBtn(u.equipment_id, u.equipment) : "")
          : me ? `<button class="solid" type="button" data-request="${u.unit_id}" data-title="${esc(u.serial_no)}, ${esc(u.equipment)}" data-rent="${u.rent_per_day}">Request</button>`
             : `<button class="solid" type="button" disabled title="Log in first">Request</button>`}
        <button class="linkbtn" type="button" data-history="${u.unit_id}" data-title="${esc(u.serial_no)}, ${esc(u.equipment)}">History</button>
      </div>
      ${calStrip(u.unit_id, u.out && u.late)}
    </li>`;
  }).join("");
}

/* ---------- parts list ---------- */
async function showProject(name, button) {
  document.querySelectorAll(".chip").forEach(c => c.setAttribute("aria-pressed", c === button));
  const rows = await api("/api/suggest?project=" + encodeURIComponent(name));
  if (!rows.length) { $("#bom").hidden = true; return; }
  await renderBom(`${rows[0].project} kit · standard parts from the database`, rows);
}

/* ---------- part drawings (simple line art, no photos needed) ---------- */
const PART_ART = {
  dht: `<rect class="f" x="52" y="6" width="56" height="62" rx="4"/>` +
       [14, 27, 40, 53].map(y => [58, 75, 92].map(x => `<rect class="p" x="${x}" y="${y}" width="10" height="8"/>`).join("")).join("") +
       `<path d="M66 68v24M80 68v24M94 68v24"/>`,
  uss: `<rect class="f" x="8" y="18" width="144" height="54" rx="3"/><circle class="p" cx="44" cy="45" r="21"/><circle cx="44" cy="45" r="13"/><circle cx="44" cy="45" r="5"/>` +
       `<circle class="p" cx="116" cy="45" r="21"/><circle cx="116" cy="45" r="13"/><circle cx="116" cy="45" r="5"/><rect class="p" x="72" y="24" width="16" height="9" rx="4.5"/><path d="M68 72v18M76 72v18M84 72v18M92 72v18"/>`,
  ard: `<rect class="f" x="16" y="10" width="136" height="80" rx="6"/><rect class="p" x="4" y="20" width="28" height="20"/><rect class="p" x="6" y="60" width="20" height="20" rx="2"/>` +
       `<rect class="p" x="48" y="15" width="98" height="8"/><rect class="p" x="68" y="78" width="78" height="8"/><rect class="p" x="72" y="54" width="62" height="14" rx="1"/><circle cx="44" cy="50" r="4"/>`,
  esp: `<rect class="f" x="42" y="4" width="76" height="92" rx="4"/><rect class="p" x="54" y="20" width="52" height="40" rx="3"/><path d="M56 12h8v-4h8v4h8v-4h8v4h8v-4h8"/>` +
       `<rect class="p" x="70" y="84" width="20" height="12"/><path d="M48 18v62M112 18v62" stroke-dasharray="1 7"/><circle cx="64" cy="72" r="3"/><circle cx="96" cy="72" r="3"/>`,
  mul: `<rect class="f" x="50" y="2" width="60" height="96" rx="10"/><rect class="p" x="58" y="10" width="44" height="22" rx="2"/><path d="M64 21h10M78 21h18"/>` +
       `<circle class="p" cx="80" cy="56" r="15"/><path d="M80 56l8-10"/><circle class="p" cx="64" cy="86" r="3.5"/><circle class="p" cx="80" cy="86" r="3.5"/><circle class="p" cx="96" cy="86" r="3.5"/>`,
  brd: `<rect class="f" x="8" y="16" width="144" height="68" rx="4"/><rect class="p" x="8" y="47" width="144" height="6"/>` +
       `<path d="M20 26h120M20 34h120M20 42h120M20 58h120M20 66h120M20 74h120" stroke-dasharray="0.1 8" stroke-width="3.5"/><path d="M30 30c10-14 30-14 40 0" stroke-width="2"/>`,
  rpi: `<rect class="f" x="10" y="12" width="132" height="78" rx="6"/><rect class="p" x="22" y="17" width="94" height="8"/><rect class="p" x="46" y="44" width="28" height="28"/>` +
       `<rect class="p" x="124" y="22" width="30" height="16"/><rect class="p" x="124" y="44" width="30" height="16"/><rect class="p" x="124" y="66" width="30" height="18"/>`,
  cam: `<path class="f" d="M22 30h28l8-12h44l8 12h28a6 6 0 0 1 6 6v48a6 6 0 0 1-6 6H22a6 6 0 0 1-6-6V36a6 6 0 0 1 6-6z"/>` +
       `<circle class="p" cx="80" cy="58" r="26"/><circle class="f" cx="80" cy="58" r="17"/><circle class="p" cx="80" cy="58" r="8"/><rect class="p" x="24" y="22" width="14" height="8"/>`,
  tri: `<rect class="f" x="58" y="10" width="44" height="18" rx="3"/><rect class="p" x="76" y="28" width="8" height="22"/><path d="M80 50L40 96M80 50l40 46M80 50v46"/>`,
  sol: `<rect class="f" x="10" y="42" width="72" height="50" rx="6"/><rect class="p" x="20" y="52" width="32" height="14" rx="2"/><circle class="p" cx="64" cy="74" r="10"/>` +
       `<path d="M100 88L146 22" stroke-width="7"/><path d="M146 22l6-8"/><path d="M82 70c8 0 10 12 18 18"/>`,
  chip: `<rect class="f" x="44" y="18" width="72" height="64" rx="6"/><path d="M56 10v8M72 10v8M88 10v8M104 10v8M56 82v8M72 82v8M88 82v8M104 82v8M36 34h8M36 50h8M36 66h8M116 34h8M116 50h8M116 66h8"/>`
};
function partKind(name) {
  const n = String(name || "").toLowerCase();
  if (n.includes("dht")) return "dht";
  if (n.includes("ultrasonic") || n.includes("hc-sr04")) return "uss";
  if (n.includes("arduino")) return "ard";
  if (n.includes("esp32") || n.includes("esp8266")) return "esp";
  if (n.includes("multimeter")) return "mul";
  if (n.includes("breadboard")) return "brd";
  if (n.includes("raspberry")) return "rpi";
  if (n.includes("camera") || n.includes("dslr") || n.includes("canon") || n.includes("nikon")) return "cam";
  if (n.includes("tripod")) return "tri";
  if (n.includes("solder")) return "sol";
  return "chip";
}
function partSvg(name, w = 140) {
  return `<svg viewBox="0 0 160 100" width="${w}" height="${Math.round(w * 100 / 160)}" role="img" aria-label="Drawing of ${esc(name)}">${PART_ART[partKind(name)]}</svg>`;
}

/* ---------- the kit laid out on the mat ---------- */
let kit = [], kitTitle = "";
const TILTS = ["-1.2deg", "0.8deg", "-0.4deg", "1.1deg", "-0.8deg", "0.5deg"];
function kitDays() {
  const f = $("#kit-from").value, u = $("#kit-until").value;
  if (!f || !u || u < f) return 0;
  return Math.round((new Date(u) - new Date(f)) / 86400000) + 1;
}
async function renderBom(title, rows) {
  kitTitle = title;
  kit = rows.map(r => ({ ...r, on: r.units_available > 0, got: Math.min(r.qty_needed, r.units_available) }));
  $("#bom-title").textContent = `${title} · ${rows.length} ${rows.length === 1 ? "part" : "parts"}`;
  $("#bom-rows").innerHTML = kit.map((r, i) => {
    const shortBy = r.qty_needed - r.units_available;
    const stock = r.units_available === 0 ? "None free right now"
      : `${r.units_available} on campus · ${r.units_available > 1 ? "from " : ""}${money(r.cheapest_rent)}/day`;
    return `<article class="kit-card${r.on ? "" : " off"}" style="--tilt:${TILTS[i % TILTS.length]}; --i:${i}" id="kit-${i}">
      <div class="well part">${partSvg(r.equipment, 140)}</div>
      <div class="top"><h3>${esc(r.equipment)}</h3><span class="qty">×${r.qty_needed}</span></div>
      <p class="stock">${stock}</p>
      ${r.reason ? `<p class="why">${esc(r.reason)}</p>` : ""}
      ${shortBy > 0 && r.units_available > 0 ? `<p class="badge-short">Short by ${shortBy} right now</p>` : ""}
      <div class="foot">
        <label class="pick"><input type="checkbox" data-kit="${i}" ${r.on ? "checked" : ""} ${r.units_available ? "" : "disabled"}> In my kit</label>
        ${r.units_available ? `<button class="linkbtn" type="button" data-find="${esc(r.equipment)}">See units</button>`
          : (catalog.find(c => c.name === r.equipment) && !isAdmin ? watchBtn(catalog.find(c => c.name === r.equipment).equipment_id, r.equipment) : "")}
      </div>
    </article>`;
  }).join("");
  if (!$("#kit-from").value) { $("#kit-from").value = isoDay(1); $("#kit-until").value = isoDay(4); }
  $("#kit-from").min = $("#kit-until").min = isoDay(0);
  $("#slip-result").textContent = "";
  renderSlip();
  $("#bom").hidden = false;

  // "students who borrowed X also borrowed ..."
  $("#bom-foot").textContent = "";
  const top = [...rows].sort((a, b) => b.times_borrowed - a.times_borrowed)[0];
  const item = catalog.find(c => c.name === top.equipment);
  if (item && top.times_borrowed > 0) {
    const also = (await api("/api/also-borrowed/" + item.equipment_id)).slice(0, 3);
    if (also.length) $("#bom-foot").textContent =
      `Students who borrowed ${top.equipment} also borrowed ` + also.map(a => `${a.equipment} (${a.students})`).join(", ") + ".";
  }
}
function renderSlip() {
  const on = kit.filter(r => r.on && r.got > 0);
  const perDay = on.reduce((s, r) => s + r.got * Number(r.cheapest_rent), 0);
  const days = kitDays(), count = on.reduce((s, r) => s + r.got, 0);
  $("#slip-sub").textContent = kitTitle;
  $("#slip-lines").innerHTML = on.length ? on.map(r =>
    `<li><span>${esc(r.equipment)} ×${r.got}</span><span>${money(r.got * r.cheapest_rent)}</span>` +
    (r.got < r.qty_needed ? `<small>${r.qty_needed - r.got} more needed, none free</small>` : "") + `</li>`).join("")
    : `<li><span>Tick the parts you want</span><span></span></li>`;
  $("#slip-sum").innerHTML = `<dt>Per day</dt><dd>${money(perDay)}</dd>
    <dt>Days</dt><dd>${days ? "× " + days : "pick dates"}</dd>
    <dt class="total">Total</dt><dd class="total">${days ? money(perDay * days) : "-"}</dd>`;
  const btn = $("#kit-send");
  btn.disabled = !count || !days || isAdmin;
  btn.textContent = count ? `Request ${count} ${count === 1 ? "part" : "parts"}` : "Request the kit";
  $("#slip-note").textContent = isAdmin ? "The admin account cannot borrow. Log in as a student."
    : "Uses the cheapest free unit of each part. Each owner approves their own.";
}
async function sendKit() {
  const btn = $("#kit-send"); btn.disabled = true;
  const parts = kit.filter(r => r.on && r.got > 0).map(r => ({ equipment: r.equipment, qty: r.got }));
  try {
    const r = await post("/api/request-kit", { borrower_id: me, from: $("#kit-from").value, until: $("#kit-until").value,
      purpose: kitTitle.split(" · ")[0], parts });
    $("#slip-result").innerHTML = `<b>Sent ${r.sent.length} ${r.sent.length === 1 ? "request" : "requests"}.</b><br>` +
      r.sent.map(s => `${esc(s.serial_no)} to ${esc(s.owner_name)}`).join("<br>") +
      (r.short.length ? `<br>Not free on these dates: ${r.short.map(s => esc(s.equipment)).join(", ")}` : "") +
      `<br><a href="/requests">Track them in My requests</a>`;
    toast("Kit requested. The owners will see it in My requests.");
  } catch (err) { $("#slip-result").textContent = err.message; }
  renderSlip();
}

/* ---------- pages ---------- */
function openPanel(title, html) {
  $("#panel-title").textContent = title;
  $("#panel-body").innerHTML = html;
}

/* ---------- dialogs ---------- */
function openDialog(title, html) {
  $("#dlg-title").textContent = title;
  $("#dlg-body").innerHTML = html;
  $("#dlg").style.width = "";
  if (!$("#dlg").open) $("#dlg").showModal();
}

const HIST_GROUPS = [
  ["Lent out", ["LOAN_ISSUED"]],
  ["Returned", ["LOAN_RETURNED"]],
  ["Sold and bought", ["SOLD"]],
  ["Damage claims", ["DAMAGE_CLAIM"]],
  ["Ownership", ["OWNERSHIP_START", "OWNERSHIP_END"]],
];
async function showHistory(unitId, title) {
  const events = await api(`/api/unit/${unitId}/history`);
  const line = e => {
    const [label, bad] = EVENT[e.event_type] || [e.event_type];
    return `<li><time datetime="${esc(e.event_date)}">${esc(e.event_date)}</time>
      <div><span class="kind ${bad ? "bad" : ""}">${esc(label)}</span><p>${esc(e.details)}</p></div></li>`;
  };
  const known = HIST_GROUPS.flatMap(g => g[1]);
  const groups = HIST_GROUPS.concat([["Other", null]]).map(([name, types]) => ({
    name, list: events.filter(e => types ? types.includes(e.event_type) : !known.includes(e.event_type))
  })).filter(g => g.list.length);
  if (!groups.length) return openDialog(title, `<p class="empty">No history yet.</p>`);
  openDialog(title, `<div class="hist-tabs" role="tablist">` + groups.map((g, i) =>
    `<button type="button" role="tab" data-tab="${i}" aria-selected="${i === 0}">${g.name} (${g.list.length})</button>`).join("") +
    `</div>` + groups.map((g, i) => `<ol class="timeline" data-pane="${i}" ${i ? "hidden" : ""}>${g.list.map(line).join("")}</ol>`).join(""));
  $("#dlg-body").querySelector(".hist-tabs").addEventListener("click", e => {
    const t = e.target.closest("[data-tab]"); if (!t) return;
    $("#dlg-body").querySelectorAll("[data-tab]").forEach(x => x.setAttribute("aria-selected", x === t));
    $("#dlg-body").querySelectorAll("[data-pane]").forEach(x => x.hidden = x.dataset.pane !== t.dataset.tab);
  });
}

async function showOverdue() {
  const rows = await api("/api/overdue?user_id=" + (me || ""));
  openPanel("Overdue loans", rows.length ? `<ol class="timeline">` + rows.map(r =>
    `<li><time>Due ${esc(r.due_date)}</time><div><span class="kind bad">${esc(r.serial_no)}, ${esc(r.equipment)}</span>
     <p>${r.i_am_borrower ? "You are" : esc(r.borrower) + " is"} ${r.days_late} ${r.days_late === 1 ? "day" : "days"} late. Late fee so far: ${money(r.late_fee_so_far)}.</p></div></li>`).join("") + `</ol>`
    : `<p class="empty">${me ? "None of your loans are overdue." : "Choose who you are to see your overdue loans."}</p>`);
}

function isoDay(plus) {
  const d = new Date(); d.setDate(d.getDate() + plus);
  return d.toLocaleDateString("en-CA");   // 2026-11-12
}

function showRequestForm(unitId, title, rent) {
  openDialog("Request " + title, `<form class="form" id="req-form">
    <div class="two">
      <label>From <input type="date" name="from" required min="${isoDay(0)}" value="${isoDay(1)}"></label>
      <label>Until <input type="date" name="until" required min="${isoDay(0)}" value="${isoDay(3)}"></label>
    </div>
    <label>What is it for? <input name="purpose" maxlength="200" placeholder="Weather station for IoT lab"></label>
    <p class="form-error" id="req-error" role="alert"></p>
    <button class="solid" type="submit">Send request (Rs ${Number(rent)} per day)</button>
  </form>`);
  $("#req-form").addEventListener("submit", async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      await post("/api/request", { borrower_id: me, unit_id: unitId, from: f.from, until: f.until, purpose: f.purpose });
      $("#dlg").close(); toast("Request sent. The owner has to approve it."); refreshMine();
    } catch (err) { $("#req-error").textContent = err.message; }
  });
}

const CONDS = [["NEW","New"],["LIKE_NEW","Like new"],["GOOD","Good"],["FAIR","Fair"],["POOR","Poor"]];

/* the borrower's rating and track record, shown to the owner before they approve */
function trustLine(r) {
  const n = Number(r.review_count), done = Number(r.loans_done), late = Number(r.late_returns);
  const record = done ? `${done} ${done === 1 ? "loan" : "loans"} returned${late ? `, ${late} late` : ", none late"}` : "no loans yet";
  if (!n) return `<p class="trust new">New borrower: no ratings yet, ${record}</p>`;
  const avg = Number(r.avg_rating);
  return `<p class="trust ${avg < 3 ? "low" : "good"}">Rated ${avg.toFixed(1)} out of 5 by ${n} ${n === 1 ? "person" : "people"}, ${record}</p>`;
}

async function showMine() {
  const [d, l, items, dues] = await Promise.all([api("/api/my/requests?user_id=" + me), api("/api/my/loans?user_id=" + me), api("/api/my/items?user_id=" + me), api("/api/my/dues?user_id=" + me)]);
  const range = r => `${esc(r.required_from)} to ${esc(r.required_until)}`;
  const list = (rows, empty) => rows.length ? `<ul class="reqs">${rows.join("")}</ul>` : `<p class="empty">${empty}</p>`;

  const inc = list(d.incoming.map(r =>
    `<li><div><b>${esc(r.serial_no)}, ${esc(r.equipment)}</b><p>${esc(r.borrower)}, ${range(r)}${r.purpose ? ", " + esc(r.purpose) : ""}</p>${trustLine(r)}</div>` +
    (r.status === "PENDING"
      ? `<div class="act"><button class="linkbtn" type="button" data-reject="${r.request_id}">Turn down</button>` +
        `<button class="solid" type="button" data-approve="${r.request_id}">Approve</button></div>`
      : `<button class="solid" type="button" data-issue="${r.request_id}">Hand over</button>`) + `</li>`),
    "Nobody is waiting on you.");

  const out = list(l.lent_out.map(x =>
    `<li><div><b>${esc(x.serial_no)}, ${esc(x.equipment)}</b><p>With ${esc(x.borrower)}, due ${esc(x.due_date)}` +
    (x.days_late ? `, <span class="late">${x.days_late} ${x.days_late === 1 ? "day" : "days"} late</span>` : "") + `</p></div>
     <div class="act"><select aria-label="Condition on return" id="cond-${x.loan_id}">` +
     CONDS.map(([v, t]) => `<option value="${v}" ${v === x.condition_before ? "selected" : ""}>${t}</option>`).join("") +
     `</select><button class="solid" type="button" data-return="${x.loan_id}">Mark returned</button></div>` +
    (x.extension_id ? `<div class="ext-ask"><p><b>${esc(x.borrower)} asks to keep it until ${dayLabel(x.asked_until)}</b>${x.ask_reason ? ": " + esc(x.ask_reason) : ""}</p>
       <div class="act"><button class="linkbtn" type="button" data-extans="${x.extension_id}" data-ok="0">Say no</button>
       <button class="solid" type="button" data-extans="${x.extension_id}" data-ok="1">Allow</button></div></div>` : "") + `</li>`),
    "None of your items are out.");

  const hold = list(l.holding.map(x =>
    `<li><div><b>${esc(x.serial_no)}, ${esc(x.equipment)}</b><p>From ${esc(x.issued_at)}, due ${esc(x.due_date)}, ${money(x.rent_rate)} per day</p></div>` +
    `<div class="act">` +
    (x.days_late ? `<span class="late">${x.days_late} ${x.days_late === 1 ? "day" : "days"} late, ${money(x.late_fee_so_far)} so far</span>` : `<span class="pill APPROVED">on time</span>`) +
    (x.extension_id ? `<span class="pill PENDING">asked until ${dayLabel(x.asked_until)}</span>`
      : `<button class="linkbtn" type="button" data-extend="${x.loan_id}" data-due="${x.due_date}" data-max="${x.can_extend_until || ""}" data-title="${esc(x.serial_no)}, ${esc(x.equipment)}">Ask for more days</button>`) +
    `</div></li>`),
    "You are not holding anything.");

  const parts = x => [x.rent_due > 0 ? "rent " + money(x.rent_due) : "", x.late_fee_due > 0 ? "late fee " + money(x.late_fee_due) : "", x.other_due > 0 ? "other " + money(x.other_due) : ""].filter(Boolean).join(", ");
  const owe = list(dues.owe.map(x =>
    `<li><div><b>${esc(x.serial_no)}, ${esc(x.equipment)}</b><p>Returned ${esc(x.returned_at)}. ${parts(x)}. Pay the owner in cash or UPI, then ask them to confirm it here.</p></div><b class="late">${money(x.total_due)}</b></li>`),
    "You don't owe anything.");
  const collect = list(dues.collect.map(x =>
    `<li><div><b>${esc(x.serial_no)}, ${esc(x.equipment)}</b><p>${esc(x.borrower)} owes ${parts(x)}.</p></div>
     <div class="act"><b>${money(x.total_due)}</b>` +
    (x.late_fee_due > 0 ? `<button class="linkbtn" type="button" data-waive="${x.loan_id}">Waive late fee</button>` : "") +
    `<button class="solid" type="button" data-pay="${x.loan_id}">Mark paid</button></div></li>`),
    "Nobody owes you anything.");

  const STATE = { AVAILABLE: ["on the site", "APPROVED"], ON_LOAN: ["on loan", "PENDING"], UNAVAILABLE: ["hidden", "CANCELLED"] };
  const gear = list(items.map(u => {
    const [label, cls] = STATE[u.status] || [u.status.toLowerCase(), ""];
    const act = u.status === "AVAILABLE" ? `<button class="linkbtn" type="button" data-remove="${u.unit_id}">Remove</button>`
      : u.status === "UNAVAILABLE" ? `<button class="solid" type="button" data-restore="${u.unit_id}">Put back</button>` : "";
    return `<li><div><b>${esc(u.serial_no)}, ${esc(u.equipment)}</b><p>${money(u.rent_per_day)} per day</p></div><div class="act"><span class="pill ${cls}">${label}</span>${act}</div></li>`;
  }), "You have not added any equipment yet. Use Add my item.");

  const mine = list(d.mine.map(r =>
    `<li><div><b>${esc(r.serial_no)}, ${esc(r.equipment)}</b><p>${range(r)}, owner ${esc(r.owner_name)}</p></div><span class="pill ${r.status}">${r.status.toLowerCase()}</span></li>`),
    "You haven't requested anything yet. Press Request on any unit.");

  const people = await api("/api/my/reviews?user_id=" + me);
  const rate = list(people.map(p =>
    `<li><div><b>${esc(p.name)}</b></div><div class="act"><select id="rate-${p.user_id}" aria-label="Rating for ${esc(p.name)}">` +
    [5,4,3,2,1].map(n => `<option value="${n}" ${p.rating === n ? "selected" : ""}>${n} out of 5</option>`).join("") +
    `</select><button class="solid" type="button" data-rate="${p.user_id}">Rate</button></div></li>`),
    "Nobody yet. You can rate people after a loan or a sale is complete.");

  openPanel("My requests",
    `<h3 class="sub">Asked of you</h3>${inc}<h3 class="sub">Your items out on loan</h3>${out}` +
    `<h3 class="sub">Money to collect</h3>${collect}<h3 class="sub">Money you owe</h3>${owe}` +
    `<h3 class="sub">You are holding</h3>${hold}<h3 class="sub">My equipment</h3>${gear}<h3 class="sub">Requests you made</h3>${mine}` +
    `<h3 class="sub">Rate people you dealt with</h3>${rate}`);
}

/* ---------- ask for more days ---------- */
function showExtend(btn) {
  const due = btn.dataset.due, limit = btn.dataset.max;
  const max = [dayAdd(due, 30), limit].filter(Boolean).sort()[0];
  openDialog("Keep it longer", `<form class="form" id="ext-form">
    <p class="hint" style="margin:0">${esc(btn.dataset.title)} is due back on <b>${dayLabel(due)}</b>.
      ${limit ? `Someone has booked it after that, so you can ask for up to <b>${dayLabel(limit)}</b>.` : "You can ask for up to 30 more days."}</p>
    <label>Keep it until <input type="date" name="new_due_date" required min="${dayAdd(due, 1)}" max="${max}" value="${[dayAdd(due, 3), max].sort()[0]}"></label>
    <label>Why (the owner sees this) <input name="reason" maxlength="200" placeholder="Our demo moved to Friday"></label>
    <p class="form-error" id="ext-err" role="alert"></p>
    <button class="solid" type="submit">Ask the owner</button>
  </form>`);
  if (limit && limit <= due) {
    $("#ext-form").innerHTML = `<p class="empty" style="padding:0">The next booking starts the day after it is due, so it cannot be kept longer. Return it on time.</p>`;
    return;
  }
  $("#ext-form").addEventListener("submit", async e => {
    e.preventDefault();
    try {
      await post("/api/extension", { borrower_id: me, loan_id: Number(btn.dataset.extend), ...Object.fromEntries(new FormData(e.target)) });
      $("#dlg").close(); toast("Asked. The owner will see it in My requests."); showMine();
    } catch (err) { $("#ext-err").textContent = err.message; }
  });
}

/* ---------- messages ---------- */
const NOTE_ICON = { REQUEST_NEW: "inbox", REQUEST_APPROVED: "ok", REQUEST_REJECTED: "no", REQUEST_CANCELLED: "no",
  EXTENSION_ASKED: "clock", EXTENSION_APPROVED: "ok", EXTENSION_REJECTED: "no", WATCH_FREE: "bell",
  DUE_SOON: "clock", OVERDUE: "warn", OWNER_OVERDUE: "warn" };
const ICON_SVG = {
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5h13L22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6z"/>',
  ok: '<path d="M20 6L9 17l-5-5"/>', no: '<path d="M18 6L6 18M6 6l12 12"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>',
  warn: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/>'
};
function ago(seconds) {
  const m = Math.round(Number(seconds) / 60);
  if (m < 1) return "just now"; if (m < 60) return m + " min ago";
  const h = Math.round(m / 60); if (h < 24) return h + (h === 1 ? " hour ago" : " hours ago");
  const d = Math.round(h / 24); return d === 1 ? "yesterday" : d + " days ago";
}
async function showNotifications() {
  const [d, w] = await Promise.all([api("/api/notifications?user_id=" + me), api("/api/my/watches?user_id=" + me)]);
  openPanel("Messages", `<div class="note-head"><p>${d.unread ? `<b>${d.unread} unread</b>` : "All read"}</p>
      ${d.unread ? `<button class="linkbtn" type="button" id="read-all">Mark all as read</button>` : ""}</div>` +
    (d.items.length ? `<ul class="notes">` + d.items.map(n => {
      const ic = NOTE_ICON[n.kind] || "bell";
      return `<li class="msg ${n.read_at ? "" : "unread"} ic-${ic}">
        <span class="msg-ic" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON_SVG[ic]}</svg></span>
        <div><p>${esc(n.message)}</p><small>${ago(n.age_seconds)}</small></div>
        ${n.link ? `<a class="linkbtn" href="${esc(n.link)}" data-note="${n.notification_id}">Open</a>` : ""}
      </li>`; }).join("") + `</ul>`
      : `<p class="empty"><b>No messages yet</b>You'll hear here when someone asks for your item, answers your request, or an item you're waiting for comes back.</p>`) +
    `<h3 class="sub">Items you're waiting for</h3>` +
    (w.length ? `<ul class="reqs">` + w.map(x => `<li><div><b>${esc(x.equipment)}</b><p>We'll message you as soon as one is free.</p></div>
        <button class="linkbtn" type="button" data-watch="${x.equipment_id}" data-on="0">Stop waiting</button></li>`).join("") + `</ul>`
      : `<p class="empty">None. On Browse, press "Notify me when free" on an item that is out on loan.</p>`));
  on("#read-all", "click", async () => { await post("/api/notifications/read", { user_id: me }); showNotifications(); refreshNotes(); });
}

/* ---------- add my item ---------- */
async function showAddItem() {
  const [cat, cats] = await Promise.all([api("/api/catalog"), api("/api/categories")]);
  const opt = (v, t) => `<option value="${esc(v)}">${esc(t)}</option>`;
  openPanel("Add my item", `<form class="form" id="add-form">
    <label>Equipment
      <select name="equipment_id" id="add-eq">
        ${cat.map(c => opt(c.equipment_id, c.name)).join("")}
        <option value="">Something else (new type)</option>
      </select></label>
    <div id="add-new" hidden class="form">
      <label>Name of the new equipment <input name="new_name" maxlength="100" placeholder="Jumper wires"></label>
      <label>Category <select name="category_id">${cats.map(c => opt(c.category_id, c.category_name)).join("")}</select></label>
      <label>Short description <input name="description" maxlength="200" placeholder="Optional"></label>
    </div>
    <label>Serial number <input name="serial_no" maxlength="50" placeholder="Leave empty and one is made for you"></label>
    <label>Condition
      <select name="condition">
        <option value="NEW">New</option><option value="LIKE_NEW">Like new</option>
        <option value="GOOD" selected>Good</option><option value="FAIR">Fair</option><option value="POOR">Poor</option>
      </select></label>
    <div class="two">
      <label>Rent per day (Rs) <input name="rent" type="number" min="0" step="1" required></label>
      <label>Late fee per day (Rs) <input name="late_fee" type="number" min="0" step="1" required></label>
    </div>
    <p class="hint">Borrowers pay the rent for each day they keep it, plus the late fee for each day after the due date.</p>
    <p class="form-error" id="add-error" role="alert"></p>
    <button class="solid" type="submit">Add item</button>
  </form>`);
  const sel = $("#add-eq"), box = $("#add-new");
  sel.addEventListener("change", () => { box.hidden = sel.value !== ""; });
  $("#add-form").addEventListener("submit", async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      const r = await post("/api/add-item", { ...f, owner_id: me });
      toast("Item added. It is now listed in Browse."); setTimeout(() => location.href = "/browse", 900);
    } catch (err) { $("#add-error").textContent = err.message; }
  });
}

/* ---------- marketplace ---------- */
async function showMarket() {
  const rows = await api("/api/listings");
  const items = rows.length ? `<ul class="reqs">` + rows.map(r => {
    const [, label] = COND[r.condition] || [0, r.condition];
    const rating = r.seller_rating == null ? "no reviews yet" : `rated ${Number(r.seller_rating).toFixed(1)}`;
    const action = !me ? `<span class="who">Choose who you are to buy</span>`
      : r.seller_id === me ? `<span class="pill PENDING">your listing</span>`
      : r.unit_status === "ON_LOAN" ? `<span class="pill">on loan</span>`
      : `<button class="solid" type="button" data-buy="${r.listing_id}">Buy for ${money(r.price)}</button>`;
    return `<li><div><b>${esc(r.serial_no)}, ${esc(r.equipment)}</b><p>${money(r.price)}, ${esc(label)}, seller ${esc(r.seller_name)} (${rating})${r.description ? ", " + esc(r.description) : ""}</p></div>${action}</li>`;
  }).join("") + `</ul>` : `<p class="empty">Nothing is for sale right now.</p>`;

  let sellForm = "";
  if (me) {
    const mine = await api("/api/my/units?user_id=" + me);
    sellForm = mine.length ? `<h3 class="sub">Sell one of your items</h3><form class="form" id="sell-form">
      <label>Item <select name="unit_id" style="width:100%;padding:8px 10px;border:1.5px solid var(--ink);background:#fff;border-radius:3px">` +
      mine.map(u => `<option value="${u.unit_id}">${esc(u.serial_no)}, ${esc(u.equipment)}${u.status === "ON_LOAN" ? " (on loan)" : ""}</option>`).join("") + `</select></label>
      <div class="two"><label>Price in Rs <input name="price" type="number" min="0" step="1" required></label>
      <label>Note <input name="description" maxlength="200" placeholder="Barely used"></label></div>
      <p class="form-error" id="sell-error" role="alert"></p>
      <button class="solid" type="submit">Put up for sale</button></form>`
      : `<h3 class="sub">Sell one of your items</h3><p class="empty">You have nothing that can be listed.</p>`;
  }
  openPanel("For sale", items + sellForm);
  const f = $("#sell-form");
  if (f) f.addEventListener("submit", async e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    try {
      await post("/api/sell", { seller_id: me, unit_id: Number(v.unit_id), price: v.price, description: v.description });
      toast("Listed for sale."); showMarket();
    } catch (err) { $("#sell-error").textContent = err.message; }
  });
}

async function showReports(key) {
  const list = await api("/api/reports");
  const buttons = `<div class="report-pick">` + list.map(r =>
    `<button type="button" data-report="${r.key}" aria-pressed="${r.key === key}">${esc(r.title)}</button>`).join("") + `</div>`;
  if (!key) { openPanel("Reports", buttons + `<p class="empty">Pick a question to see the answer and the SQL behind it.</p>`); return; }
  const rep = await api("/api/report/" + key);
  const head = rep.columns.map(c => `<th>${esc(c.replace(/_/g, " "))}</th>`).join("");
  const body = rep.rows.map(r => `<tr>${rep.columns.map(c => `<td>${esc(r[c] ?? "")}</td>`).join("")}</tr>`).join("");
  openPanel(rep.title, buttons + `<div class="report-out">` +
    (rep.rows.length ? `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>` : `<p class="empty">Nothing to show.</p>`) +
    `</div>`);
}

function showReceipt(res) {
  const name = { RENT: "Rent", LATE_FEE: "Late fee" };
  openDialog("Item returned", `<table class="receipt"><tbody>` +
    res.charges.map(c => `<tr><td>${name[c.charge_type] || esc(c.charge_type)}</td><td class="num">${money(c.amount)}</td></tr>`).join("") +
    `<tr><td>Borrower pays</td><td class="num">${money(res.total)}</td></tr></tbody></table>
     <p class="who">The item is available for others again. When the borrower has paid you in cash or UPI, record it.</p>
     <button class="solid" type="button" data-pay="${res.loan_id}">Mark paid</button>
     <div class="rate-now" id="rate-now">
       <h3 class="sub">How was ${esc(res.borrower)} as a borrower?</h3>
       <p class="who">Your rating is shown to other owners when ${esc(res.borrower)} asks to borrow.</p>
       <div class="act"><select id="rn-score" aria-label="Rating out of 5">
         <option value="5">5 out of 5, excellent</option><option value="4">4 out of 5, good</option>
         <option value="3">3 out of 5, okay</option><option value="2">2 out of 5, poor</option>
         <option value="1">1 out of 5, bad</option></select>
         <input id="rn-note" maxlength="200" placeholder="Note (optional)">
         <button class="solid" type="button" data-rate-now="${res.borrower_id}">Rate</button></div>
     </div>`);
}

/* ---------- wiring ---------- */
document.addEventListener("click", e => {
  const t = e.target;
  if (t.dataset.active) post("/api/admin/active", { user_id: Number(t.dataset.active), active: t.dataset.to === "true" })
      .then(() => { toast(t.dataset.to === "true" ? "Student unblocked." : "Student blocked. They can no longer log in."); showAdmin("users"); }).catch(err => toast(err.message));
  if (t.dataset.admhide) post("/api/admin/item-hidden", { unit_id: Number(t.dataset.admhide), hide: t.dataset.hide === "1" })
      .then(r => { toast(t.dataset.hide === "1" ? "Item hidden" + (r.cancelled ? `, ${r.cancelled} waiting request(s) cancelled.` : ".") : "Item is back on the site."); showAdmin("items"); })
      .catch(err => toast(err.message));
  if (t.dataset.catdel) {
    if (!t.dataset.sure) { t.dataset.sure = "1"; t.textContent = "Sure? Delete"; setTimeout(() => { delete t.dataset.sure; t.textContent = "Delete"; }, 4000); return; }
    post("/api/admin/category-delete", { category_id: Number(t.dataset.catdel) })
      .then(() => { toast(t.dataset.name + " deleted."); showAdmin("catalogue"); })
      .catch(err => { toast(err.message); showAdmin("catalogue"); });
  }
  if (t.dataset.admcancel) {
    if (t.dataset.sure !== "1") { t.dataset.sure = "1"; t.textContent = "Sure? Cancel it"; t.classList.add("late"); return; }
    post("/api/admin/cancel-request", { request_id: Number(t.dataset.admcancel), reason: "Cancelled by admin" })
      .then(() => { toast("Request cancelled."); showAdmin("requests"); }).catch(err => toast(err.message));
  }
  if (t.dataset.reset) post("/api/admin/reset", { user_id: Number(t.dataset.reset) })
      .then(r => toast("Password reset to " + r.password + ".")).catch(err => toast(err.message));
  if (t.dataset.report) showReports(t.dataset.report).catch(err => toast(err.message));
  if (t.dataset.request) showRequestForm(t.dataset.request, t.dataset.title, t.dataset.rent);
  if (t.dataset.extend) showExtend(t);
  if (t.dataset.extans) post("/api/extension/answer", { owner_id: me, extension_id: Number(t.dataset.extans), approve: t.dataset.ok === "1" })
      .then(() => { toast(t.dataset.ok === "1" ? "Allowed. The new due date is saved." : "Told them no. The due date stays."); showMine(); })
      .catch(err => toast(err.message));
  if (t.dataset.watch) post("/api/watch", { user_id: me, equipment_id: Number(t.dataset.watch), on: t.dataset.on === "1" })
      .then(() => {
        toast(t.dataset.on === "1" ? "Done. We'll message you when one is free." : "Stopped waiting for it.");
        if (t.dataset.on === "1") watching.add(Number(t.dataset.watch)); else watching.delete(Number(t.dataset.watch));
        if ($("#out-now")) { loadOutNow(); renderUnits(); }
        else if (document.body.dataset.page === "notifications") showNotifications();
        else t.outerHTML = watchBtn(Number(t.dataset.watch), "");
      }).catch(err => toast(err.message));
  if (t.dataset.note) {
    e.preventDefault();
    post("/api/notifications/read", { user_id: me, notification_id: Number(t.dataset.note) })
      .catch(() => {}).finally(() => { location.href = t.getAttribute("href"); });
  }
  if (t.dataset.approve) post("/api/approve", { request_id: Number(t.dataset.approve), owner_id: me })
      .then(() => { toast("Approved."); showMine(); refreshMine(); })
      .catch(err => toast(err.message));
  if (t.dataset.reject) post("/api/reject", { request_id: Number(t.dataset.reject), owner_id: me })
      .then(() => { toast("Request turned down. The student has been told."); showMine(); refreshMine(); })
      .catch(err => toast(err.message));
  if (t.dataset.issue) post("/api/issue", { request_id: Number(t.dataset.issue), owner_id: me })
      .then(() => { toast("Handed over. The item is now on loan."); showMine(); refreshMine(); loadUnits(); })
      .catch(err => toast(err.message));
  if (t.dataset.return) post("/api/return", { loan_id: Number(t.dataset.return), owner_id: me, condition: $("#cond-" + t.dataset.return).value })
      .then(res => { showReceipt(res); refreshMine(); loadUnits(); })
      .catch(err => toast(err.message));
  if (t.dataset.buy) post("/api/buy", { listing_id: Number(t.dataset.buy), buyer_id: me })
      .then(() => { toast("Purchased. The item is now yours."); showMarket(); refreshMine(); loadUnits(); })
      .catch(err => toast(err.message));
  if (t.dataset.rateNow) post("/api/review", { reviewer_id: me, reviewee_id: Number(t.dataset.rateNow),
        rating: $("#rn-score").value, comment: $("#rn-note").value })
      .then(() => { $("#rate-now").innerHTML = `<p class="who"><b>Rating noted.</b> Thank you.</p>`; toast("Your rating is noted."); })
      .catch(err => toast(err.message));
  if (t.dataset.rate) post("/api/review", { reviewer_id: me, reviewee_id: Number(t.dataset.rate), rating: $("#rate-" + t.dataset.rate).value })
      .then(() => {
        // show "Rating noted" for 2 seconds, then the button is ready to rate again
        toast("Your rating is noted.");
        t.textContent = "Rating noted"; t.disabled = true;
        setTimeout(() => { t.textContent = "Rate"; t.disabled = false; }, 2000);
      })
      .catch(err => toast(err.message));
  if (t.dataset.remove) {
    if (t.dataset.sure !== "1") {   // first click only asks; second click removes
      t.dataset.sure = "1"; t.textContent = "Sure? Remove"; t.classList.add("late"); return;
    }
    post("/api/remove-item", { owner_id: me, unit_id: Number(t.dataset.remove) })
      .then(r => { toast(r.result === "DELETED" ? "Item deleted." : "Item hidden from the list. Its history is kept."); showMine(); refreshMine(); loadUnits(); })
      .catch(err => toast(err.message));
  }
  if (t.dataset.restore) post("/api/restore-item", { owner_id: me, unit_id: Number(t.dataset.restore) })
      .then(() => { toast("Item is back on the site."); showMine(); loadUnits(); })
      .catch(err => toast(err.message));
  if (t.dataset.pay) post("/api/pay", { owner_id: me, loan_id: Number(t.dataset.pay) })
      .then(r => { if ($("#dlg").open) $("#dlg").close(); toast("Payment of " + money(r.paid) + " recorded."); showMine(); })
      .catch(err => toast(err.message));
  if (t.dataset.waive) post("/api/waive", { owner_id: me, loan_id: Number(t.dataset.waive) })
      .then(r => { toast("Late fee of " + money(r.waived) + " waived."); showMine(); })
      .catch(err => toast(err.message));
  if (t.dataset.history) showHistory(t.dataset.history, t.dataset.title);
  if (t.dataset.find) location.href = "/browse?find=" + encodeURIComponent(t.dataset.find);
  if (t.id === "clear-name") { nameFilter = null; renderUnits(); }
});
const on = (sel, ev, fn) => { const el = $(sel); if (el) el.addEventListener(ev, fn); };
on("#filters", "submit", e => { e.preventDefault(); loadUnits(); });
on("#reset", "click", () => { HTMLFormElement.prototype.reset.call($("#filters")); $("#browse-search").value = ""; nameFilter = null; loadUnits(); });
on("#browse-search", "input", renderUnits);
on("#smart", "submit", async e => {
  e.preventDefault();
  const text = $("#smart-text").value.trim(), note = $("#smart-note"), go = $("#smart-go");
  if (!text) { note.textContent = "Type what you are building first."; return; }
  go.disabled = true; note.textContent = "Working out what you need...";
  try {
    const r = await api("/api/smart?text=" + encodeURIComponent(text));
    const chip = [...document.querySelectorAll(".chip")].find(c => c.textContent === r.project);
    if (!r.project || !chip) {
      note.textContent = "That doesn't match any project type yet. Pick one below, or describe it differently." + (r.reason ? " (Gemini problem: " + r.reason + ")" : "");
      $("#bom").hidden = true;
      document.querySelectorAll(".chip").forEach(c => c.setAttribute("aria-pressed", "false"));
    } else {
      note.textContent = (r.source === "gemini"
        ? (r.parts && r.parts.length ? "Gemini picked these parts for your " + r.project + " project. Stock and prices come from the database."
                                     : "Gemini matched this to " + r.project + ". Parts below come from the database.")
        : "Matched by keywords to " + r.project + ". Showing the standard kit for that type.")
        + (r.reason ? " (Gemini problem: " + r.reason + ")" : "");
      if (r.parts && r.parts.length) {
        document.querySelectorAll(".chip").forEach(c => c.setAttribute("aria-pressed", c === chip));
        await renderBom(`${r.project} kit · picked by Gemini, stock from the database`, r.parts);
      } else {
        await showProject(r.project, chip);
      }
      $("#bom").scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  } catch (err) { note.textContent = "Search failed. Check that the server is running."; }
  go.disabled = false;
});
on("#bom-rows", "change", e => {
  const i = e.target.dataset.kit; if (i === undefined) return;
  kit[i].on = e.target.checked; $("#kit-" + i).classList.toggle("off", !e.target.checked); renderSlip();
});
on("#kit-from", "change", renderSlip);
on("#kit-until", "change", renderSlip);
on("#kit-send", "click", sendKit);
on("#dlg-close", "click", () => $("#dlg").close());
on("#dlg", "click", e => { if (e.target.id === "dlg") $("#dlg").close(); });

(async function init() {
  const page = document.body.dataset.page;
  let u = null;
  try { u = await api("/api/me"); } catch (e) {}
  if (page === "login") {
    if (u && u.user_id) { location.replace("/"); return; }
    showLogin(); return;
  }
  if (!u || !u.user_id) { location.replace("/login"); return; }
  if (document.body.dataset.role === "admin" && u.role !== "ADMIN") { location.replace("/"); return; }
  if (document.body.dataset.role === "student" && u.role === "ADMIN") { location.replace("/"); return; }
  setMe(u);
  const q = new URLSearchParams(location.search);
  try {
    if (page === "home") {
      const [types, cat] = await Promise.all([api("/api/project-types"), api("/api/catalog")]);
      catalog = cat;
      $("#chips").innerHTML = types.map(t => `<button class="chip" type="button" aria-pressed="false">${esc(t.type_name)}</button>`).join("");
      $("#chips").addEventListener("click", e => { if (e.target.classList.contains("chip")) showProject(e.target.textContent, e.target); });
    } else if (page === "browse") {
      const cats = await api("/api/categories");
      $("#filters [name=category]").insertAdjacentHTML("beforeend", cats.map(c => `<option>${esc(c.category_name)}</option>`).join(""));
      nameFilter = q.get("find");
      await Promise.all([loadUnits(), loadOutNow()]);
    } else if (page === "market") await showMarket();
    else if (page === "requests") await showMine();
    else if (page === "add") await showAddItem();
    else if (page === "reports") await showReports(q.get("r") || (isAdmin ? "users" : "lent_out"));
    else if (page === "overdue") await showOverdue();
    else if (page === "notifications") await showNotifications();
    else if (page === "admin") await showAdmin(q.get("tab") || "overview");
  } catch (e) { toast(e.message); }
})();

