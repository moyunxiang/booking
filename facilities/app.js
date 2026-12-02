"use strict";
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const WD = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

const hkNow = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Hong_Kong", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute };
};
const wd = (d) => WD[new Date(d + "T12:00:00+08:00").getUTCDay()];
const dayLabel = (d, today) => {
  const diff = Math.round((new Date(d) - new Date(today)) / 864e5);
  return `${diff === 0 ? "今天" : diff === 1 ? "明天" : `${+d.slice(5, 7)}/${+d.slice(8)}`} ${wd(d)}`;
};
const toMin = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const fmt = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

// 场地名缩写：Basketball Court A (half court) → A 半场
function courtName(c) {
  const n = c.name.replace(/^(Basketball|Badminton)\s*/i, "");
  if (/outdoor/i.test(n)) return "室外场";
  if (/full court/i.test(n)) return "全场";
  const m = n.match(/Court\s+([A-Z0-9]+)/i);
  if (m) {
    if (/half/i.test(n)) return `${m[1]} 半场`;
    return `${m[1]}${/^\d+$/.test(m[1]) ? " 号场" : " 场"}${/singles/i.test(n) ? "·单打" : ""}`;
  }
  return n;
}
const place = (c) => c.location.replace(/^SPORTS\s*-\s*/i, "");

const q = new URLSearchParams(location.search);
const state = { index: null, type: q.get("t"), data: null };

// —— 网页直接预约（只在存了密钥的浏览器里出现）——
// 密钥由 Mac 上的 `facility/server.py --link` 发到 Bark：打开 …/facilities/#key=<密钥> 一次就存进 localStorage。
const API = localStorage.getItem("fbsApi") || "https://booking-api.moyunxiang.com";  // fbsApi：本机调试时指向 http://127.0.0.1:8793
(() => {
  const m = location.hash.match(/key=([\w-]{20,})/);
  if (m) { localStorage.setItem("fbsKey", m[1]); history.replaceState(null, "", location.pathname + location.search); }
})();
const KEY = localStorage.getItem("fbsKey");
const booked = new Set();  // 本页刚订上的 "date|court|start"，在重新抓取前先当作已订

async function api(path, body) {
  const r = await fetch(API + path, {
    method: body ? "POST" : "GET", cache: "no-store",
    headers: { Authorization: `Bearer ${KEY}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Error("密钥不对（重新从 Bark 打开链接）");
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
// 提交任务并等结果（服务器排队执行；登录失效时要先重新登录，可能要一两分钟）
async function runJob(path, body, onWait) {
  const { job } = await api(path, body);
  for (let i = 0; i < 150; i++) {
    await new Promise((ok) => setTimeout(ok, i < 5 ? 1000 : 2000));
    const j = await api(`/api/job/${job}`);
    if (j.status === "done") return j.result;
    if (j.status === "error") throw new Error(j.error);
    onWait?.(j.status, i);
  }
  throw new Error("等太久了，去官网「Booking Records」看看有没有订上");
}

function sheet(html, buttons = []) {
  let el = $("#sheet");
  if (!el) { el = document.createElement("div"); el.id = "sheet"; el.className = "bk-sheet"; document.body.append(el); }
  el.hidden = !html;
  el.innerHTML = `<div class="bk-msg">${html}</div><div class="bk-btns">${buttons.map((b, i) =>
    `<button data-i="${i}" class="${b.cls || ""}">${b.label}</button>`).join("")}</div>`;
  el.onclick = (e) => { const b = e.target.closest("button[data-i]"); if (b) buttons[+b.dataset.i].fn(); };
}
const closeSheet = () => sheet("");

function askBook(d, court, start) {
  const c = state.data.days.find((x) => x.date === d)?.courts.find((x) => x.id === court);
  const label = `${dayLabel(d, hkNow().date)} ${start}–${fmt(toMin(start) + 60)} · ${c ? `${courtName(c)}（${place(c)}）` : `场地 ${court}`}`;
  sheet(`预约 <b>${esc(label)}</b>？`, [
    { label: "确认预约", cls: "go", fn: () => doBook(d, court, start, label) },
    { label: "算了", fn: closeSheet },
  ]);
}

async function doBook(d, court, start, label) {
  sheet(`正在预约 <b>${esc(label)}</b>…`);
  try {
    const r = await runJob("/api/book", { type: state.type, date: d, court, start },
      (st) => sheet(`正在预约 <b>${esc(label)}</b>…${st === "queued" ? "（排队中）" : ""}`));
    if (r.ok) {
      booked.add(`${d}|${court}|${start}`); renderIndoor(); renderDays(); loadMine();
      sheet(`✅ 已订上 <b>${esc(label)}</b><br><small>不去的话记得取消（缺席可能被停预约权）</small>`, [{ label: "好", cls: "go", fn: closeSheet }]);
    } else {
      sheet(`没订上：${esc(r.message)}`, [{ label: "好", fn: closeSheet }]);
    }
  } catch (e) {
    sheet(`出错：${esc(e.message)}`, [{ label: "好", fn: closeSheet }]);
  }
}

async function loadMine() {
  if (!KEY) return;
  $("#mine-sec").hidden = false;
  $("#mine").innerHTML = `<div class="empty">正在读取我的预约…</div>`;
  try {
    const { bookings } = await runJob("/api/bookings");
    state.mine = bookings;
    $("#mine").innerHTML = bookings.length ? `<ul class="lf">${bookings.map((b) =>
      `<li class="hue" style="--h:150"><span class="bar"></span>
        <div><div class="t">${esc(courtName({ name: b.facility }))}<small>${esc(place(b))}</small></div>
        <div class="m">${esc(b.type)} · ${esc(b.date)}</div></div>
        <div class="d">${esc(b.time.split(" - ")[0])}<small>–${esc(b.time.split(" - ")[1] || "")}</small>
        ${b.id ? `<button class="bk-x" data-cancel="${b.id}">取消</button>` : ""}</div></li>`).join("")}</ul>`
      : `<div class="empty">没有即将到来的预约。</div>`;
  } catch (e) {
    $("#mine").innerHTML = `<div class="empty">读取失败：${esc(e.message)}</div>`;
  }
}

function askCancel(id) {
  const b = (state.mine || []).find((x) => x.id === id);
  const label = b ? `${b.date} ${b.time} ${courtName({ name: b.facility })}（${place(b)}）` : `预约 ${id}`;
  sheet(`取消 <b>${esc(label)}</b>？取消后不能恢复。`, [
    { label: "确认取消", cls: "danger", fn: async () => {
      sheet(`正在取消 <b>${esc(label)}</b>…`);
      try {
        const r = await runJob("/api/cancel", { id });
        sheet(r.ok ? `已取消 <b>${esc(label)}</b>` : `没取消掉：${esc(r.message)}`, [{ label: "好", fn: closeSheet }]);
      } catch (e) { sheet(`出错：${esc(e.message)}`, [{ label: "好", fn: closeSheet }]); }
      loadMine();
    } },
    { label: "不取消", fn: closeSheet },
  ]);
}

async function getJSON(url) {
  const r = await fetch(url, { cache: "no-cache" });
  if (!r.ok) throw new Error(`${url} ${r.status}`);
  return r.json();
}

function renderMast() {
  const now = hkNow();
  const t = state.index.types.find((x) => x.key === state.type);
  $("#wd").textContent = t ? t.name : "";
  document.title = `${t ? t.name : "体育设施"}空位`;
  const f = new Date(state.data.fetched_at);
  const ageMin = Math.round((Date.now() - f) / 6e4);
  const age = ageMin < 60 ? `${ageMin} 分钟前` : ageMin < 1440 ? `${Math.floor(ageMin / 60)} 小时前` : `${Math.floor(ageMin / 1440)} 天前`;
  const hk = f.toLocaleString("zh-CN", { timeZone: "Asia/Hong_Kong", hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  $("#fresh").innerHTML = `数据更新 <b>${hk}</b><br>${age}`;
  $("#alert").innerHTML = ageMin > 90
    ? `<div class="alert"><b>数据可能过时</b>：已 ${age}更新，实际情况以官网为准。</div>` : "";
  $("#c-type").innerHTML = state.index.types.map((x) =>
    `<button data-v="${x.key}" class="${x.key === state.type ? "on" : ""}">${esc(x.name)}</button>`).join("")
;
  const last = state.data.days.at(-1)?.date;
  $("#rule").textContent = last ? `每天 08:00 开放 7 天后的预约（目前到 ${+last.slice(5, 7)}/${+last.slice(8)}）` : "";
  $("#foot-upd").textContent = `${state.data.days.length} 天数据`;
}

// 某场地某时段是否已过（今天已经开始的时段不算空位）
const past = (day, start) => { const n = hkNow(); return day < n.date || (day === n.date && toMin(start) + 60 <= n.min); };

function renderIndoor() {
  const rows = [];
  for (const d of state.data.days) for (const c of d.courts) {
    if (!c.indoor || !c.slots) continue;
    for (const s of c.slots) if (s.available && !past(d.date, s.start) && !booked.has(`${d.date}|${c.id}|${s.start}`)) rows.push({ d: d.date, c, s });
  }
  const today = hkNow().date;
  // 有室外场的类型（篮球）只突出室内场；全是室内的（羽毛球）就列所有空位
  const mixed = state.data.days.some((d) => d.courts.some((c) => !c.indoor));
  $("#hl-title").textContent = mixed ? "室内场空位" : "空位";
  $("#sub").href = `subscribe.html?t=${state.type}`;
  if (!rows.length) {
    $("#indoor").innerHTML = `<div class="zcard hue none" style="--h:25"><div class="top"><span class="zn">全部订满</span>
      <span class="cnt"><b>0</b> 个空位</span></div><div class="next">未来 ${state.data.days.length} 天的${mixed ? "室内场" : "场地"}都被订完了。有人取消时这里会出现。</div></div>`;
    return;
  }
  $("#indoor").innerHTML = `<ul class="lf">${rows.map(({ d, c, s }) =>
    `<li class="hue" style="--h:205"><span class="bar"></span>
      <div><div class="t">${esc(courtName(c))}<small>${esc(place(c))}${mixed ? " · 室内" : ""}</small></div>
      <div class="m">${dayLabel(d, today)}</div></div>
      <div class="d">${s.start}<small>–${fmt(toMin(s.start) + 60)}</small>${KEY
        ? `<button class="bk-b" data-book="${d}|${c.id}|${s.start}">预约</button>` : ""}</div></li>`).join("")}</ul>`;
}

function renderDays() {
  const today = hkNow().date;
  const starts = [...new Set(state.data.days.flatMap((d) => d.courts.flatMap((c) => (c.slots || []).map((s) => s.start))))].sort();
  const hours = starts.length ? starts : Array.from({ length: 15 }, (_, i) => fmt((7 + i) * 60));
  $("#days").innerHTML = state.data.days.map((d) => {
    const free = d.courts.reduce((n, c) => n + (c.slots || []).filter((s) => s.available && !past(d.date, s.start)).length, 0);
    const indoorFree = d.courts.filter((c) => c.indoor).reduce((n, c) => n + (c.slots || []).filter((s) => s.available && !past(d.date, s.start)).length, 0);
    const head = `<div class="fh"><b>${dayLabel(d.date, today)}</b><span>${free} 个空时段${indoorFree ? ` · <em>室内 ${indoorFree}</em>` : ""}</span></div>`;
    const axis = `<div class="fr axis"><span class="fl"></span>${hours.map((h) => `<i>${+h.slice(0, 2)}</i>`).join("")}</div>`;
    const rows = [...d.courts].sort((a, b) => b.indoor - a.indoor).map((c) => {  // 室内在前，室外最后
      const by = new Map((c.slots || []).map((s) => [s.start, s.available]));
      const cells = hours.map((h) => {
        const ok = by.get(h) && !past(d.date, h) && !booked.has(`${d.date}|${c.id}|${h}`);
        const bk = ok && KEY ? ` data-book="${d.date}|${c.id}|${h}"` : "";
        return `<i class="${ok ? "ok" : ""}${bk ? " can-book" : ""}"${bk} title="${esc(courtName(c))} ${h}${ok ? (KEY ? " 点击预约" : " 可预约") : ""}"></i>`;
      }).join("");
      return `<div class="fr hue" style="--h:${c.indoor ? 205 : 150}"><span class="fl">${esc(courtName(c))}<small>${esc(place(c))}${c.indoor ? "" : " · 室外"}</small></span>${cells}</div>`;
    }).join("");
    return `<div class="fday ${indoorFree ? "hot" : ""}">${head}<div class="fgrid" style="--n:${hours.length}">${axis}${rows}</div></div>`;
  }).join("");
}

async function load() {
  state.data = await getJSON(`data/${state.type}.json`);
  history.replaceState(null, "", `?t=${state.type}`);
  renderMast(); renderIndoor(); renderDays();
}

async function init() {
  state.index = await getJSON("data/index.json");
  if (!state.index.types.some((x) => x.key === state.type)) state.type = state.index.types[0].key;
  $("#c-type").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]"); if (b) { state.type = b.dataset.v; load(); }
  });
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-book]");
    if (b) { const [d, c, s] = b.dataset.book.split("|"); askBook(d, +c, s); return; }
    const x = e.target.closest("[data-cancel]");
    if (x) askCancel(+x.dataset.cancel);
  });
  await load();
  loadMine();
  setInterval(() => { renderMast(); renderIndoor(); renderDays(); }, 60_000);
}

init().catch((e) => { $("#days").innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`; });
