// Clip Campaign Bot dashboard. Plain JS, no build step.
// Reads JSON "views" and sends "commands". The PC worker applies every command with the
// normal safety checks; this page never posts anything by itself.
"use strict";

const CFG = window.CCB_CONFIG;
const LOCAL = CFG.MODE === "local";
let sb = null;

// ---------- helpers ----------
const $ = (s, r = document) => r.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "class") n.className = v;
    else if (k === "value") n.value = v;
    else if (k === "style") n.style.cssText = v;   // CSSOM: allowed by the strict style-src policy, attributes are not
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false)
    n.append(k.nodeType ? k : document.createTextNode(String(k)));
  return n;
}
const money = (v) => v === null || v === undefined ? "-" : "$" + Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 });
const money2 = (v) => "$" + Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const tokens = (n) => { n = Number(n || 0); return n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n); };
const when = (ts) => ts ? new Date(ts * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
const ago = (ts) => {
  if (!ts) return "";
  const m = Math.max(0, Math.round((Date.now() / 1000 - ts) / 60));
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const mins = (s) => s === null || s === undefined ? "" : `${Math.floor(Math.abs(s) / 60)}:${String(Math.floor(Math.abs(s) % 60)).padStart(2, "0")}`;
function toast(msg, kind = "") {
  const t = h("div", { class: `toast ${kind}` }, msg);
  $("#toasts").append(t);
  setTimeout(() => { t.style.opacity = "0"; setTimeout(() => t.remove(), 300); }, 4200);
}
function pill(text, kind = "") { return h("span", { class: `pill ${kind}` }, text); }

// ---------- data layer ----------
function localToken() {
  const m = location.hash.match(/token=([\w-]+)/);
  if (m) { localStorage.setItem("ccb_token", m[1]); location.hash = "#/home"; }
  return localStorage.getItem("ccb_token") || "";
}

async function view(name, id) {
  if (LOCAL) {
    const r = await fetch(`/api/${name}${id ? "?id=" + encodeURIComponent(id) : ""}`,
      { headers: { "X-CCB-Token": localToken() } });
    if (r.status === 401) throw new Error("Not signed in: open the dashboard with run_dashboard.bat");
    if (!r.ok) throw new Error(`Could not load ${name}`);
    return r.json();
  }
  const key = id ? `${name}:${id}` : name;
  const { data, error } = await sb.from("ccb_views").select("data, updated_at").eq("key", key).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error(`No data yet for ${key}. Is the PC worker running?`);
  window.__syncedAt = data.updated_at;
  return data.data;
}

async function command(kind, payload) {
  if (LOCAL) {
    const r = await fetch("/api/command", { method: "POST",
      headers: { "Content-Type": "application/json", "X-CCB-Token": localToken() },
      body: JSON.stringify({ kind, payload }) });
    const res = await r.json();
    if (!res.ok) { toast(res.error || "Failed", "bad"); return null; }
    return res;
  }
  const { data, error } = await sb.from("ccb_commands").insert({ kind, payload }).select("id").single();
  if (error) { toast(error.message, "bad"); return null; }
  toast("Sent to your PC…");
  for (let i = 0; i < 45; i++) {
    await new Promise((r) => setTimeout(r, 4000));
    const { data: row } = await sb.from("ccb_commands").select("result").eq("id", data.id).single();
    if (row && row.result) {
      if (!row.result.ok) { toast(row.result.error || "Failed", "bad"); return null; }
      return row.result;
    }
  }
  toast("No answer from your PC. Is it on? Check \"Bot last seen\" at the top.", "bad");
  return null;
}

async function previewUrl(rel) {
  // Video stays on the PC: the website never gets clip videos (only text and contact sheets).
  if (!rel || !LOCAL) return null;
  return `/media/previews/${rel.split("/").map(encodeURIComponent).join("/")}?token=${encodeURIComponent(localToken())}`;
}

async function act(btn, kind, payload, okMsg, after) {
  if (btn) btn.disabled = true;
  try {
    const res = await command(kind, payload);
    if (res) { if (okMsg) toast(okMsg, "ok"); if (after) await after(res); else route(); }
  } finally { if (btn) btn.disabled = false; }
}

// ---------- pages ----------
const pages = {};

pages.home = async (main) => {
  const d = await view("home");
  topFlags(d);
  const att = d.attention || [];
  const headline = d.paused ? "Paused" : att.length ? `${att.length} ${att.length === 1 ? "thing needs" : "things need"} you` : "All clear";
  const sub = d.paused ? "Nothing runs until you resume."
    : d.dry_run ? "Test mode: clips are made, nothing is posted." : "Live: approved clips are posted.";
  main.append(
    h("section", { class: "hello" },
      h("div", {}, h("h1", {}, headline), h("p", {}, sub)),
      h("button", { class: `btn ${d.paused ? "primary" : "danger"}`, onclick: (e) =>
        act(e.currentTarget, "setting", { key: "paused", value: !d.paused }, d.paused ? "Resumed" : "Everything paused") },
        d.paused ? "Resume" : "Pause all")),
    h("div", { class: "today" },
      h("div", { class: "col" },
        h("section", { class: "card" }, h("h2", {}, "Needs you"), attentionList(att)),
        h("section", { class: "card" }, h("h2", {}, "Last 7 days"), h("div", { class: "kpis" },
          kpi(d.week.clips_made, "clips made"), kpi(d.week.posted, "posted"),
          kpi(d.week.views ? Number(d.week.views).toLocaleString() : 0, "views"), kpi(money(d.week.earned || 0), "earned")))),
      h("div", { class: "col" }, claudeCard(d.claude), systemCard(d))));
};

function kpi(value, label) { return h("div", { class: "kpi" }, h("b", {}, value), h("span", {}, label)); }

function attentionList(items) {
  if (!items.length) return h("div", { class: "empty" }, h("b", {}, "Nothing needs you right now."),
    "The bot keeps finding and making clips in the background.");
  return h("div", { class: "todo" }, items.map((a) => {
    const when = a.deadline ? h("span", { class: "when" }) : null;
    if (when) {
      const tick = () => { const left = a.deadline - Date.now() / 1000;
        when.textContent = left >= 0 ? `${mins(left)} left to submit` : `Late by ${mins(left)}`; };
      tick(); const t = setInterval(() => { if (!document.body.contains(when)) clearInterval(t); else tick(); }, 1000);
    }
    const ext = /^https?:/.test(a.href);
    return h("a", { href: a.href, class: a.level, target: ext ? "_blank" : null, rel: ext ? "noopener" : null },
      h("span", { class: "n" }, a.count ?? "!"), h("span", {}, a.text, when), h("span", { class: "go" }, "›"));
  }));
}

function claudeCard(m) {
  const cap = Number(m.cap) || 0;
  const pct = cap ? Math.min(100, (m.today / cap) * 100) : 0;
  return h("section", { class: "card" },
    h("div", { class: "row between" }, h("h2", { style: "margin:0" }, "Claude"),
      h("a", { class: "small", href: "https://platform.claude.com/settings/billing", target: "_blank", rel: "noopener" }, "Console")),
    h("div", { class: "hero-num", style: "margin-top:12px" }, money2(m.today), h("small", {}, "today")),
    h("div", { class: `meter ${pct >= 90 ? "hot" : ""}`, role: "meter", "aria-valuenow": m.today, "aria-valuemax": cap, "aria-label": "Claude spend today" },
      h("i", { style: `width:${pct}%` })),
    h("div", { class: "small muted", style: "margin-top:8px" },
      `of ${money2(cap)} a day. ${money2(m.month)} this month, ${tokens(m.tokens_today)} tokens today.`),
    m.credit_out_since
      ? h("div", { class: "row", style: "margin-top:12px" }, pill("Credit used up", "bad"),
          h("span", { class: "small" }, "Top up in the Console. The bot notices by itself."))
      : null);
}

function systemCard(d) {
  const bad = d.canaries.filter((c) => !c.ok);
  return h("section", { class: "card" }, h("h2", {}, "Bot"),
    h("div", { class: "lines" },
      h("div", {}, h("span", {}, "Mode"), h("span", { class: "row" }, pill(d.dry_run ? "Test mode" : "Live", d.dry_run ? "warn" : "ok"),
        h("button", { class: "btn sm", onclick: (e) => {
          if (d.dry_run && !confirm("Turn test mode OFF? Approved clips will then be posted for real.")) return;
          act(e.currentTarget, "setting", { key: "dry_run", value: !d.dry_run }, "Saved");
        } }, d.dry_run ? "Go live" : "Back to test"))),
      h("div", {}, h("span", {}, "PostPeer credits"), d.postpeer_credits
        ? h("span", {}, h("b", {}, d.postpeer_credits.left), h("span", { class: "small muted" }, `  checked ${ago(d.postpeer_credits.checked_at)}`))
        : h("span", { class: "small muted" }, "first check soon")),
      h("div", {}, h("span", {}, "Campaigns joined"), h("b", {}, d.campaigns.joined || 0)),
      h("div", {}, h("span", {}, "Health checks"), bad.length ? pill(`${bad.length} failing`, "bad") : pill(`All ${d.canaries.length} OK`, "ok"))),
    h("details", { style: "margin-top:10px" }, h("summary", {}, "Details and recent alerts"),
      h("table", { class: "table", style: "margin-top:8px" }, d.canaries.map((c) =>
        h("tr", {}, h("td", {}, pill(c.ok ? "OK" : "Failed", c.ok ? "ok" : "bad")), h("td", {}, c.name),
          h("td", { class: "muted small" }, c.detail, h("br"), when(c.ts))))),
      d.notifications.length ? d.notifications.map((n) =>
        h("div", { class: "small", style: "margin-top:6px" }, h("span", { class: "muted" }, when(n.ts) + "  "), n.text))
        : h("div", { class: "muted small" }, "No alerts yet.")));
}

// "Bot last seen": the PC writes a small heartbeat row every two minutes (ccb/sync.py).
// Green while it is fresh; red once the bot has been silent for 5 minutes or more.
function seenPill() {
  const hb = window.__heartbeat;
  const at = hb ? hb.at : (window.__syncedAt ? new Date(window.__syncedAt).getTime() / 1000 : null);
  if (!at) return h("span", { id: "seen-pill", class: "pill" }, "Bot not seen yet");
  const fresh = Date.now() / 1000 - at < 5 * 60;
  const busy = fresh && hb && hb.busy ? " · working" : "";
  return h("span", { id: "seen-pill", class: `pill ${fresh ? "ok" : "bad"}` }, `Bot last seen ${ago(at)}${busy}`);
}
async function refreshSeen() {
  if (LOCAL || !sb) return;
  try {
    const { data } = await sb.from("ccb_views").select("data").eq("key", "heartbeat").maybeSingle();
    if (data) window.__heartbeat = data.data;
  } catch (e) { /* no internet: keep showing the last known time, it ages by itself */ }
  const old = $("#seen-pill");
  if (old) old.replaceWith(seenPill());
}

function topFlags(d) {
  const f = $("#top-flags"); f.replaceChildren();
  if (d.paused) f.append(pill("Paused", "bad"));
  f.append(pill(d.dry_run ? "Test mode" : "Live", d.dry_run ? "warn" : "ok"));
  if (!LOCAL) f.append(seenPill());
  const badge = (tab, n, urgent) => {
    const a = document.querySelector(`#tabs a[data-tab="${tab}"]`);
    if (!a) return;
    a.querySelector(".badge")?.remove();
    if (n) a.append(h("span", { class: `badge ${urgent ? "urgent" : ""}` }, n));
  };
  badge("queue", d.queue.to_review);
  badge("posts", d.queue.to_submit, true);
}

function head(title, sub) { return h("div", { class: "page-head" }, h("h1", {}, title), sub ? h("p", {}, sub) : null); }

let clipAt = 0;   // which clip to show; stays put after approve/reject so the next one slides in
const REJECT_REASONS = ["Boring", "Bad cut", "Wrong moment", "Text is off", "Not for this campaign"];

pages.queue = async (main) => {
  const d = await view("queue");
  const todo = d.edits.filter((e) => ["rendered", "ready", "blocked"].includes(e.status));
  const done = d.edits.filter((e) => e.status === "approved");
  main.append(head("Clips"));
  if (!todo.length) main.append(h("div", { class: "empty card" }, h("b", {}, "All reviewed."), "New clips show up here by themselves."));
  else {
    clipAt = Math.min(clipAt, todo.length - 1);
    main.append(await clipCard(todo[clipAt], d.accounts, clipAt, todo.length, d.posting));
  }
  if (done.length) main.append(h("details", { class: "card" }, h("summary", {}, `Approved, waiting to post (${done.length})`),
    done.map((e) => h("div", { class: "row between", style: "margin-top:10px" },
      h("span", { class: "small" }, e.campaign_title || e.campaign_id),
      h("span", { class: "row" }, e.posts.map((p) => h("span", { class: "row" },
        pill(`${p.platform} ${p.state}`, p.state === "posted" ? "ok" : p.state === "failed" ? "bad" : ""),
        p.state === "queued" && !p.post_now ? h("button", { class: "btn sm", onclick: (ev) =>
          act(ev.currentTarget, "post_now", { post_id: p.id }, "Released") }, "Post now") : null,
        p.state === "queued" ? h("button", { class: "btn sm ghost", onclick: (ev) =>
          act(ev.currentTarget, "cancel_post", { post_id: p.id }, "Cancelled") }, "Cancel") : null)))))));
};

const TT_PRIVACY_LABEL = { PUBLIC_TO_EVERYONE: "Everyone", MUTUAL_FOLLOW_FRIENDS: "Friends",
  FOLLOWER_OF_CREATOR: "Followers" };

// One click from Ahmad posts the clip. TikTok: privacy has NO default, the paid-promotion
// toggle is on and locked, and TikTok's consent text shows before Post is enabled.
function postPanel(e, accounts, posting, blocked) {
  // The website shows no video: a clip is first watched and posted on the PC dashboard.
  if (!LOCAL && e.status !== "approved") return h("p", { class: "small muted" },
    "Watch this clip on your PC dashboard to post it (videos stay on your PC).");
  const ok = (a) => posting.paid_promotion.includes(a.platform);
  const usable = accounts.filter((a) => a.enabled && ok(a));
  const off = accounts.filter((a) => a.enabled && !ok(a));
  const acc = h("select", {}, usable.map((a) => h("option", { value: a.id }, `${a.platform} ${a.username}`)));
  const privacy = h("select", { required: true },
    h("option", { value: "", selected: true, disabled: true }, "Choose who can see this post"),
    posting.tiktok_privacy.map((v) => h("option", { value: v }, TT_PRIVACY_LABEL[v] || v)));
  const btn = h("button", { class: "btn primary", disabled: true }, "Post");
  const isTT = () => (usable.find((a) => a.id === acc.value) || {}).platform === "tiktok";
  const tt = h("div", {},
    h("label", {}, "Who can see this post"), privacy,
    h("label", { class: "row" }, h("input", { type: "checkbox", checked: true, disabled: true }),
      "Paid promotion (branded content): always on"),
    h("p", { class: "small" }, "By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation."),
    h("p", { class: "small muted" }, "PostPeer's docs don't say whether its TikTok app is audited. If it isn't, TikTok " +
      "keeps posts private. Check your first post's visibility on TikTok."));
  const sync = () => {
    tt.hidden = !isTT();
    btn.disabled = blocked || !acc.value || (isTT() && !privacy.value);
  };
  acc.onchange = sync; privacy.onchange = sync; sync();
  btn.onclick = (ev) => act(ev.currentTarget, "post_clip", { edit_id: e.id, account_id: acc.value,
    platform: (usable.find((a) => a.id === acc.value) || {}).platform,
    tiktok_privacy: isTT() ? privacy.value : null, clicked_at: Date.now() / 1000 }, "Posting now");
  return h("div", { class: "post-panel" },
    usable.length ? [h("label", {}, "Post to"), acc, tt, h("div", { class: "actions big" }, btn)]
      : h("p", { class: "small" }, "No account on a platform with a paid-promotion flag (TikTok)."),
    off.length ? h("p", { class: "small muted" }, `Blocked (PostPeer has no paid-promotion flag): ` +
      off.map((a) => `${a.platform} ${a.username}`).join(", ")) : null);
}

async function clipCard(e, accounts, i, total, posting) {
  const comp = e.compliance;
  const blocked = comp && !comp.passed;
  const firstFail = blocked ? comp.checks.find((c) => c.status === "fail") : null;
  const url = await previewUrl(e.preview);
  const caption = h("textarea", { rows: 4 }, e.caption || "");
  const hook = h("input", { value: e.hook || "" });
  const ctx = h("input", { value: e.context_line || "" });
  const post = postPanel(e, accounts, posting, blocked);
  const go = (n) => { clipAt = (i + n + total) % total; route(); };
  const reasons = h("div", { class: "chips", hidden: true }, REJECT_REASONS.map((r) =>
    h("button", { class: "btn sm", onclick: (ev) => act(ev.currentTarget, "reject", { edit_id: e.id, reason: r }, "Rejected") }, r)));
  return h("section", { class: "card clip-one" },
    h("div", { class: "clip-head" },
      h("a", { class: "small", href: e.campaign_url, target: "_blank", rel: "noopener" }, e.campaign_title || e.campaign_id),
      total > 1 ? h("span", { class: "clip-nav" },
        h("button", { class: "btn sm ghost", "aria-label": "Previous clip", onclick: () => go(-1) }, "‹"),
        h("span", { class: "small muted num" }, `${i + 1} of ${total}`),
        h("button", { class: "btn sm ghost", "aria-label": "Next clip", onclick: () => go(1) }, "›")) : null),
    url ? h("video", { src: url, controls: true, playsinline: true, preload: "metadata" })
      : h("div", { class: "empty" }, LOCAL ? "No preview" : "Watch this clip on your PC dashboard (videos stay on your PC)"),
    blocked ? h("div", { class: "row", style: "margin-top:12px" }, pill("Can't post", "bad"),
      h("span", { class: "small" }, firstFail ? firstFail.label : "a rule check failed")) : null,
    post,
    h("div", { class: "actions" },
      h("button", { class: "btn danger", onclick: () => { reasons.hidden = !reasons.hidden; } }, "Reject")),
    reasons,
    h("details", { style: "margin-top:14px" }, h("summary", { class: "small" }, "Edit before posting"),
      h("label", {}, "Caption"), caption,
      h("label", {}, "Text at the start"), hook, h("label", {}, "Context line"), ctx,
      h("div", { class: "row", style: "margin-top:10px" },
        h("button", { class: "btn sm", onclick: (ev) => act(ev.currentTarget, "edit_caption", { edit_id: e.id, caption: caption.value }, "Caption saved") }, "Save caption"),
        h("button", { class: "btn sm", onclick: (ev) => act(ev.currentTarget, "rerender",
          { edit_id: e.id, hook: hook.value, context_line: ctx.value }, "Will re-render on the next run") }, "Re-render")),
      comp ? h("details", { style: "margin-top:10px" }, h("summary", { class: "small" }, `Rule checks (${comp.checks.filter((c) => c.status === "pass").length} of ${comp.checks.length} passed)`),
        h("ul", { class: "checks" }, comp.checks.map((c) =>
          h("li", { class: c.status }, (c.status === "pass" ? "OK: " : c.status === "fail" ? "Fails: " : "Check: ") + c.label)))) : null));
}

pages.posts = async (main) => {
  const d = await view("posts");
  main.append(head("Posts", "Submit each new post on Content Rewards within 30 minutes."));
  if (!d.length) { main.append(h("div", { class: "empty" }, h("b", {}, "Nothing posted yet."), "Approved clips show up here once they go out.")); return; }
  for (const p of d) {
    const due = p.state === "posted" && !p.submitted_at;
    const cd = h("div", { class: "countdown" });
    if (due && p.submit_deadline) {
      const tick = () => {
        const left = p.submit_deadline - Date.now() / 1000;
        cd.textContent = left >= 0 ? `Submit within ${mins(left)}` : `Late by ${mins(left)}`;
        cd.classList.toggle("late", left < 0);
      };
      tick(); const t = setInterval(() => { if (!document.body.contains(cd)) clearInterval(t); else tick(); }, 1000);
    }
    const earn = h("input", { type: "number", step: "0.01", placeholder: "Earnings $", value: p.earnings_cents ? p.earnings_cents / 100 : "" });
    main.append(h("div", { class: "card" },
      h("div", { class: "row between" }, h("b", {}, p.campaign_title || p.campaign_id),
        pill(p.state, p.state === "posted" ? "ok" : ["failed", "unknown"].includes(p.state) ? "bad" : "")),
      h("div", { class: "meta" }, `${p.platform} ${p.username || ""}, ${when(p.posted_at || p.queued_at)}` +
        (p.views ? `, ${p.views.toLocaleString()} views` : "")),
      due ? cd : null,
      p.platform_post_url ? h("div", { class: "row" },
        h("button", { class: "btn primary", onclick: () => navigator.clipboard.writeText(p.platform_post_url).then(() => toast("Link copied", "ok")) }, "Copy post link"),
        h("a", { class: "btn", href: p.campaign_url, target: "_blank", rel: "noopener" }, "Open campaign"),
        h("a", { class: "btn", href: p.platform_post_url, target: "_blank", rel: "noopener" }, "View post")) : null,
      due && p.platform_post_url ? h("button", { class: "btn primary", onclick: (ev) =>
        act(ev.currentTarget, "submitted", { post_id: p.id }, "Marked as submitted") }, "Mark submitted") : null,
      due && !p.platform_post_url ? h("p", { class: "small muted" }, "Waiting for PostPeer to report the public link.") : null,
      trackBox(p),
      p.state === "unknown" ? h("div", {}, h("p", { class: "small" },
        "PostPeer did not confirm this post. Check the account. Only if the video is NOT there:"),
        h("button", { class: "btn", onclick: (ev) => confirm("You checked and the post is NOT live?") &&
          act(ev.target, "retry_post", { post_id: p.id, confirmed_not_live: true }, "Will retry") }, "It's not live, retry")) : null,
      p.state === "failed" ? h("div", {}, h("div", { class: "small muted" }, p.error || ""),
        h("div", { class: "row" },
          h("button", { class: "btn", onclick: (ev) => act(ev.target, "retry_post", { post_id: p.id }, "Will retry") }, "Retry"),
          h("button", { class: "btn ghost", onclick: (ev) => confirm("Give up on this post? Its video file gets deleted.") &&
            act(ev.target, "post_abandon", { post_id: p.id }, "Abandoned") }, "Abandon"))) : null,
      p.state === "posted" && p.track_state && p.track_state !== "posted" ? h("div", { class: "row" }, earn,
        h("button", { class: "btn", onclick: (ev) => earn.value && act(ev.target, "post_result", { post_id: p.id,
          earnings_cents: Math.round(Number(earn.value) * 100) }, "Saved") }, "Save earnings")) : null));
  }
};

const TRACK_NEXT = { submitted: ["pending", "approved", "budget_empty"], pending: ["approved", "budget_empty"],
  approved: ["paid", "budget_empty"] };
const TRACK_LABEL = { posted: "Posted", submitted: "Submitted", pending: "Pending review", approved: "Approved",
  rejected: "Rejected", paid: "Paid", budget_empty: "Budget empty" };

// Content Rewards tracking after Ahmad submitted the link himself.
function trackBox(p) {
  if (p.state !== "posted" || !p.track_state || p.track_state === "posted") return null;
  const next = TRACK_NEXT[p.track_state] || [];
  const views = ["h24", "h72", "d7"].map((k, i) => h("input", { type: "number", min: 0, style: "width:7em",
    placeholder: ["24 h", "72 h", "7 days"][i], value: p[["views_24h", "views_72h", "views_7d"][i]] ?? "" }));
  const reason = h("input", { placeholder: "Reason Content Rewards gave" });
  const appeal = p.appeal_text ? h("div", {}, h("label", {}, "Appeal draft (never resubmit this post)"),
    h("textarea", { rows: 8, readonly: true }, p.appeal_text),
    h("button", { class: "btn sm", onclick: () => navigator.clipboard.writeText(p.appeal_text).then(() => toast("Appeal copied", "ok")) },
      "Copy appeal")) : null;
  return h("div", { class: "track" },
    h("div", { class: "row" }, pill(TRACK_LABEL[p.track_state] || p.track_state,
      p.track_state === "rejected" ? "bad" : ["approved", "paid"].includes(p.track_state) ? "ok" : ""),
      p.reject_reason ? h("span", { class: "small" }, p.reject_reason) : null),
    next.length ? h("div", { class: "row" }, next.map((s) => h("button", { class: "btn sm", onclick: (ev) =>
      act(ev.currentTarget, "post_track", { post_id: p.id, state: s }, TRACK_LABEL[s]) }, TRACK_LABEL[s]))) : null,
    ["submitted", "pending", "approved"].includes(p.track_state) ? h("div", { class: "row" }, reason,
      h("button", { class: "btn sm danger", onclick: (ev) => reason.value.trim() && act(ev.currentTarget, "post_reject",
        { post_id: p.id, reason: reason.value }, "Rejection saved, appeal drafted") }, "Rejected")) : null,
    appeal,
    h("div", { class: "row" }, h("span", { class: "small" }, "Views"), ...views,
      h("button", { class: "btn sm", onclick: (ev) => act(ev.currentTarget, "post_views", { post_id: p.id,
        h24: views[0].value, h72: views[1].value, d7: views[2].value }, "Views saved") }, "Save views")));
}

pages.campaigns = async (main) => {
  const d = await view("campaigns");
  main.append(head("Campaigns", "Best matches first. Join the good ones on Content Rewards, then press I joined."),
    h("div", { class: "actions", style: "margin-bottom:12px" }, h("a", { class: "btn primary", href: "#/add" }, "Add campaign")));
  const q = h("input", { placeholder: "Search title or brand", "aria-label": "Search campaigns", style: "flex:1;min-width:200px" });
  const state = h("select", { style: "width:auto", "aria-label": "Filter" }, [["all", "All"], ["joined", "Joined"], ["shortlisted", "Shortlist"], ["new", "New"], ["ignored", "Ignored"]].map(([v, t]) => h("option", { value: v }, t)));
  const list = h("div");
  const draw = () => {
    const t = q.value.toLowerCase();
    list.replaceChildren(...d.filter((c) => (state.value === "all" || c.owner_state === state.value) &&
      (!t || (c.title + " " + (c.org || "")).toLowerCase().includes(t))).slice(0, 150).map(campaignCard));
  };
  q.oninput = draw; state.onchange = draw;
  main.append(h("div", { class: "row", style: "margin-bottom:14px" }, q, state), list); draw();
};

function campaignCard(c) {
  const facts = [`${money(c.rate)} per 1K views`, c.budget_left !== null ? `${money(c.budget_left)} budget left` : null,
    c.runway_days ? `about ${Math.round(c.runway_days)} days left` : null].filter(Boolean).join(", ");
  return h("div", { class: "card" },
    h("div", { class: "row between" }, h("a", { href: `#/campaign/${c.id}` }, h("b", {}, c.title)),
      pill(c.score === null ? "no score" : `score ${c.score.toFixed(1)}`, c.eligible === false ? "bad" : c.score >= 7 ? "accent" : "")),
    h("div", { class: "meta" }, [c.org, (c.platforms || []).join(", ")].filter(Boolean).join(", ")),
    h("div", { class: "small", style: "margin-top:4px" }, facts),
    (c.why || []).length ? h("details", { style: "margin-top:6px" }, h("summary", { class: "small" }, "Why this score"),
      h("div", { class: "small muted" }, c.why.join("; "))) : null,
    h("div", { class: "actions" }, c.owner_state !== "new" ? pill(c.owner_state, c.owner_state === "joined" ? "ok" : "") : null,
      c.has_rules ? pill("rules stored") : null,
      ...["joined", "shortlisted", "ignored"].filter((s) => s !== c.owner_state).map((s) =>
        h("button", { class: `btn sm ${s === "joined" ? "primary" : ""}`, onclick: (ev) => act(ev.target, "campaign_state", { campaign_id: c.id, state: s }, "Saved") },
          s === "joined" ? "I joined" : s === "shortlisted" ? "Shortlist" : "Ignore")),
      h("a", { class: "btn sm ghost", href: c.url, target: "_blank", rel: "noopener" }, "Open")));
}


const RULES_STATE = { draft: ["Waiting for your approval", "warn"], needs_answers: ["Has questions for you", "warn"],
  approved: ["Approved", "ok"], changed: ["Rules changed: posting paused", "bad"] };

pages.add = async (main) => {
  const f = {};
  const field = (key, label, attrs = {}) => { f[key] = h(attrs.rows ? "textarea" : "input", attrs); return h("div", {}, h("label", {}, label), f[key]); };
  const plats = ["tiktok", "instagram", "youtube", "x"].map((p) => [p, h("input", { type: "checkbox", checked: p !== "x" })]);
  const platform = h("select", {}, h("option", { value: "content_rewards" }, "Content Rewards"), h("option", { value: "vyro" }, "Vyro"));
  main.append(head("Add campaign", "Paste what the campaign page says. The bot never opens Content Rewards or Whop itself."),
    h("div", { class: "card" },
      h("label", {}, "Where it is from"), platform,
      field("name", "Campaign name", { placeholder: "Lacy 30 day" }),
      field("streamers", "Streamer(s), comma separated", { placeholder: "Lacy, Braeden" }),
      field("brand", "Brand (empty = first streamer's name), used in \"Reklam för …\"", {}),
      h("label", {}, "Post to"), h("div", { class: "row" }, plats.map(([p, cb]) => h("label", { class: "row" }, cb, p))),
      h("div", { class: "row" },
        field("pay_per_1k", "Pay per 1,000 views ($)", { type: "number", step: "0.01", min: 0 }),
        field("min_payout", "Min payout ($)", { type: "number", step: "0.01", min: 0 }),
        field("max_per_clip", "Max per clip ($)", { type: "number", step: "0.01", min: 0 })),
      h("div", { class: "row" },
        field("total_budget", "Total budget ($)", { type: "number", step: "1", min: 0 }),
        field("budget_left", "Budget left now ($)", { type: "number", step: "1", min: 0 })),
      field("rules_text", "Requirements (paste the whole rules text)", { rows: 12, placeholder: "Paste the brief, rules and requirements here" }),
      h("button", { class: "btn primary", onclick: (ev) => {
        const form = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value]));
        form.platform = platform.value;
        form.platforms = plats.filter(([, cb]) => cb.checked).map(([p]) => p);
        if (!form.name.trim() || !form.rules_text.trim()) { toast("Add a name and the requirements text", "bad"); return; }
        act(ev.target, "campaign_add", form, "Saved. Checking the rules now…", () => { location.hash = "#/campaigns"; });
      } }, "Save and check the rules")));
};

function intakeCard(id, d) {
  const i = d.intake;
  if (!i) return null;
  const [label, kind] = RULES_STATE[i.rules_state] || [i.rules_state, ""];
  const answers = i.unclear.map((q) => [q, h("input", { placeholder: "Your answer" })]);
  const left = h("input", { type: "number", step: "1", min: 0, value: i.budget_left ?? "" });
  const tos = h("input", { type: "checkbox" });
  const repaste = h("textarea", { rows: 6 }, i.rules_text || "");
  return h("div", {},
    h("div", { class: "card" },
      h("div", { class: "row between" }, h("b", {}, "Rules check"), pill(label, kind)),
      h("div", { class: "small muted" }, `Brand on screen: "Reklam för ${i.brand || ""}". ` +
        (i.banned_elements.length ? `Switched off for this campaign: ${i.banned_elements.join(", ")}.` : "")),
      answers.length ? h("div", {}, h("b", {}, "Questions for you"), ...answers.map(([q, inp]) => h("div", {}, h("label", {}, q), inp)),
        h("button", { class: "btn", onclick: (ev) => act(ev.target, "campaign_answer", { campaign_id: id,
          answers: Object.fromEntries(answers.map(([q, inp]) => [q, inp.value]).filter(([, v]) => v.trim())) }, "Answers saved") }, "Save answers")) : null,
      i.rules_state !== "approved" && !answers.length ? h("button", { class: "btn primary", onclick: (ev) =>
        act(ev.target, "campaign_approve", { campaign_id: id }, "Approved: posting allowed") }, "Approve these rules") : null),
    h("div", { class: "card" },
      h("label", {}, "Rules text (paste again if the campaign changed it; a change pauses posting and re-checks every clip)"), repaste,
      h("button", { class: "btn", onclick: (ev) => act(ev.target, "rules_paste", { campaign_id: id, text: repaste.value }, "Rules saved") }, "Save rules text")),
    h("div", { class: "card" },
      h("label", {}, `Budget left ($)${i.budget_left_at ? ", last updated " + when(i.budget_left_at) : ""}`), left,
      h("button", { class: "btn", onclick: (ev) => act(ev.target, "budget_left", { campaign_id: id, amount: Number(left.value) }, "Saved") }, "Update budget left")),
    h("div", { class: "card" },
      h("b", {}, "Where footage comes from"), h("p", { class: "small" }, i.explainer),
      i.live_buffer_opt_in
        ? h("div", {}, pill("Stream downloads ON for this campaign", "warn"),
            h("button", { class: "btn sm", onclick: (ev) => act(ev.target, "live_buffer", { campaign_id: id, on: false }, "Downloads off") }, "Switch off"))
        : h("div", {}, h("p", { class: "small" }, h("b", {}, "Warning: "), i.tos_warning),
            h("label", { class: "row" }, tos, "I accept this risk for this campaign"),
            h("button", { class: "btn sm danger", onclick: (ev) => { if (!tos.checked) { toast("Tick the box first", "bad"); return; }
              act(ev.target, "live_buffer", { campaign_id: id, on: true, accept_tos: true }, "Downloads on for this campaign"); } },
              "Allow stream downloads"))));
}

function footageCard(id) {
  const link = h("input", { placeholder: "Drive or Dropbox link, direct video link, or a file path on this PC" });
  return h("div", { class: "card" },
    h("label", {}, "Add footage the campaign provides"), link,
    h("div", { class: "small muted" }, "The bot finds 3-5 moments and shows them under Sources. You pick one; only that one is cut and rendered."),
    h("button", { class: "btn", onclick: (ev) => { if (!link.value.trim()) { toast("Paste a link or path", "bad"); return; }
      act(ev.target, "footage_add", { campaign_id: id, link: link.value.trim() }, "Queued: finding moments (this can take a few minutes)"); } },
      "Find moments"));
}

pages.campaign = async (main, id) => {
  const d = await view("campaign", id);
  const c = d.campaign, r = d.rules;
  const json = h("textarea", { rows: 16, class: "mono" }, r ? JSON.stringify(r.checklist, null, 2) : "");
  main.append(...[
    h("h1", {}, c.title), h("div", { class: "meta", style: "margin-bottom:16px" }, [c.org, c.status].filter(Boolean).join(", ") + ". ",
      c.url ? h("a", { href: c.url, target: "_blank", rel: "noopener" }, "Content Rewards page") : null),
    d.renewal ? h("div", { class: "card" }, h("b", {}, "Looks like a renewal of: " + d.renewal.title),
      h("button", { class: "btn", onclick: (ev) => act(ev.target, "rules_reuse", { campaign_id: id, from_campaign_id: d.renewal.campaign_id }, "Rules copied; check them") }, "Reuse its rules")) : null,
    d.watched_pages.some((p) => p.changed) ? h("div", { class: "card" }, pill("Rules page changed", "warn"),
      d.watched_pages.filter((p) => p.changed).map((p) => h("div", { class: "small" }, h("a", { href: p.url, target: "_blank", rel: "noopener" }, p.url)))) : null,
    h("h2", {}, "Rules"),
    intakeCard(id, d),
    r ? h("div", { class: "card" },
      h("div", { class: "row" }, pill(`read by ${r.parsed_by}`), pill(r.owner_confirmed ? "confirmed by you" : "not confirmed", r.owner_confirmed ? "ok" : "warn")),
      h("ul", {}, r.summary.map((s) => h("li", { class: "small" }, s))),
      // questions and Approve live in the rules-check card above (intakeCard)
      null)
      : h("div", { class: "card muted" }, "No rules yet. Paste them below."),
    r ? h("details", { class: "card" }, h("summary", {}, "Edit the checklist (advanced)"), json,
      h("button", { class: "btn", onclick: (ev) => { let v; try { v = JSON.parse(json.value); } catch { toast("That is not valid JSON", "bad"); return; }
        act(ev.target, "rules_save", { campaign_id: id, checklist: v }, "Checklist saved and confirmed"); } }, "Save checklist")) : null,
    h("h2", {}, "Footage"),
    footageCard(id),
    h("h2", {}, "Sources"),
    d.sources.length ? d.sources.map((s) => h("div", { class: "card" },
      h("div", { class: "row between" }, s.platform === "file"
        ? h("b", {}, (s.video_id || "").startsWith("pick:") ? "Picked window" : "Provided footage")
        : h("a", { href: s.url, target: "_blank", rel: "noopener" }, `${s.channel} on ${s.platform}`), pill(s.status, s.status === "rejected" ? "bad" : "")),
      h("div", { class: "small" }, s.title), h("div", { class: "muted small" }, `${when(s.published_at)}, ${Math.round((s.duration_s || 0) / 60)} min`),
      ...Object.entries(s.detail || {}).filter(([k]) => k.endsWith("_check") || k === "rejected").map(([, v]) => pill(String(v), "warn")),
      s.moments.length ? h("table", { class: "table" }, s.moments.map((m) => h("tr", {},
        h("td", {}, m.status === "proposed"
          ? h("button", { class: "btn sm primary", onclick: (ev) => act(ev.target, "moment_pick", { moment_id: m.id },
              "Picked: cutting it and queuing the render") }, "Pick this")
          : pill(m.status, m.status === "selected" ? "ok" : "")),
        h("td", {}, `${mins(m.start_s)}-${mins(m.end_s)}`, m.score !== null && m.score !== undefined ? h("div", { class: "muted small" }, `score ${Math.round(m.score)}`) : null),
        h("td", {}, h("b", {}, m.hook || ""), h("div", { class: "muted small" }, m.reason || ""))))) : null))
      : h("div", { class: "card muted" }, "No sources found yet.")].flat().filter((x) => x !== null && x !== undefined));
};

pages.more = async (main) => {
  main.append(head("More"), h("div", { class: "links" },
    h("a", { href: "#/accounts" }, "Accounts", h("span", {}, "audience % and daily limits")),
    h("a", { href: "#/results" }, "Results", h("span", {}, "views and earnings per campaign")),
    h("a", { href: "#/settings" }, "Settings", h("span", {}, "spend cap, posting hours, log"))),
    !LOCAL ? h("button", { class: "btn ghost", onclick: async () => { await sb.auth.signOut(); location.reload(); } }, "Sign out") : null);
};

pages.accounts = async (main) => {
  const d = await view("accounts");
  main.append(head("Accounts", "The audience % comes from each app's analytics (US, UK, CA, AU, NZ)."));
  for (const a of d) {
    const pct = h("input", { type: "number", min: 0, max: 100, value: a.native_english_pct ?? "" });
    const niche = h("input", { value: a.niche || "" });
    const cap = h("input", { type: "number", min: 0, max: 10, value: a.daily_cap });
    const on = h("input", { type: "checkbox", checked: !!a.enabled });
    main.append(h("div", { class: "card" }, h("div", { class: "row between" }, h("b", {}, `${a.platform} ${a.username}`),
      h("span", { class: "muted small" }, `${a.posts_24h} posts in 24 h`)),
      h("label", {}, "Audience in US/UK/CA/AU/NZ, % (from the app's analytics)"), pct,
      h("label", {}, "Niche"), niche, h("label", {}, "Max posts per day"), cap,
      h("label", { class: "row" }, on, "Use this account"),
      h("button", { class: "btn primary", onclick: (ev) => act(ev.target, "account", { account_id: a.id,
        native_english_pct: pct.value === "" ? null : Number(pct.value), niche: niche.value, daily_cap: Number(cap.value), enabled: on.checked ? 1 : 0 }, "Saved") }, "Save")));
  }
};

pages.results = async (main) => {
  const d = await view("results");
  main.append(head("Results"));
  const table = (rows, cols) => rows.length ? h("table", { class: "table" }, h("tr", {}, cols.map((c) => h("th", {}, c[0]))),
    rows.map((r) => h("tr", {}, cols.map((c) => h("td", {}, c[2] ? c[2](r[c[1]]) : r[c[1]] ?? ""))))) : h("div", { class: "muted" }, "No posts yet.");
  main.append(h("div", { class: "card" }, h("h2", {}, "Per campaign"), table(d.per_campaign,
      [["Campaign", "title"], ["Posts", "posts"], ["Approved", "approved"], ["Views", "views"], ["Earned", "earnings", money]])),
    h("div", { class: "card" }, h("h2", {}, "Per streamer"), table(d.per_streamer,
      [["Streamer", "streamer"], ["Posts", "posts"], ["Views", "views"], ["Earned", "earnings", money]])),
    h("div", { class: "card" }, h("h2", {}, "Why clips were rejected"), table(d.reject_reasons, [["Reason", "reject_reason"], ["Times", "n"]])));
};

pages.settings = async (main) => {
  const d = await view("logs");
  const s = d.settings;
  const cap = h("input", { type: "number", step: "0.1", min: 0, max: 100, value: s.daily_cap_usd });
  const ah = s.active_hours || { start: 9, end: 23, tz: "Europe/Stockholm" };
  const start = h("input", { type: "number", min: 0, max: 23, value: ah.start });
  const end = h("input", { type: "number", min: 1, max: 24, value: ah.end });
  const auto = h("input", { type: "checkbox", checked: !!s.auto_post_active_hours });
  main.append(head("Settings"), h("div", { class: "card" },
    h("label", {}, "Claude spend cap per day ($)"), cap,
    h("button", { class: "btn", onclick: (ev) => act(ev.target, "setting", { key: "daily_cap_usd", value: Number(cap.value) }, "Saved") }, "Save cap"),
    h("label", { class: "row" }, auto, "Post approved clips automatically during active hours (otherwise only when I press Post now)"),
    h("div", { class: "row" }, h("div", {}, h("label", {}, "From hour"), start), h("div", {}, h("label", {}, "To hour"), end)),
    h("button", { class: "btn", onclick: async (ev) => {
      await act(ev.target, "setting", { key: "auto_post_active_hours", value: auto.checked }, null, async () => {});
      await act(ev.target, "setting", { key: "active_hours", value: { start: Number(start.value), end: Number(end.value), tz: ah.tz } }, "Saved"); } }, "Save posting hours")),
    h("h2", {}, "Recent actions"), h("div", { class: "card" }, h("table", { class: "table" }, d.commands.map((c) =>
      h("tr", {}, h("td", { class: "small" }, when(c.created_at)), h("td", {}, c.kind),
        h("td", { class: "small" }, c.result ? (c.result.ok ? "ok" : c.result.error) : "waiting"))))),
    h("h2", {}, "Claude usage"), h("div", { class: "card" }, h("table", { class: "table" }, d.claude_usage.map((u) =>
      h("tr", {}, h("td", { class: "small" }, when(u.ts)), h("td", {}, u.purpose), h("td", { class: "small" }, u.model), h("td", {}, money(u.cost_usd)))))),
    h("h2", {}, "Log"), h("div", { class: "log" }, d.log.join("\n")));
};

// ---------- router ----------
async function route() {
  const [, name = "home", id] = (location.hash || "#/home").replace(/^#/, "").split("/");
  const tab = { campaign: "campaigns", add: "campaigns", accounts: "more", results: "more", settings: "more" }[name] || name;
  document.querySelectorAll("#tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === tab));
  const main = $("#main");
  const fresh = h("div");
  if (!main.firstChild || main.dataset.page !== name) main.replaceChildren(h("div", {}, h("div", { class: "skeleton" }), h("div", { class: "skeleton" })));
  main.dataset.page = name;
  try {
    await (pages[name] || pages.home)(fresh, id && decodeURIComponent(id));
    main.replaceChildren(fresh);
    if (name !== "home") view("home").then(topFlags).catch(() => {});
  } catch (e) {
    main.replaceChildren(h("div", { class: "card" }, h("b", {}, "Could not load this page."), h("div", { class: "muted" }, e.message)));
  }
}
window.addEventListener("hashchange", () => { if (!/token=/.test(location.hash)) route(); });

async function start() {
  if (LOCAL) {
    localToken();
    $("#app").hidden = false;
    return route();
  }
  if (!CFG.SUPABASE_URL) {
    document.body.replaceChildren(h("div", { class: "login" }, h("div", { class: "card login-card" },
      h("h1", {}, "Not set up yet"), h("p", {}, "Fill in SUPABASE_URL and SUPABASE_ANON_KEY in docs/config.js (see README)."))));
    return;
  }
  sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
  const { data: { session } } = await sb.auth.getSession();
  if (!session) {
    $("#login").hidden = false;
    $("#login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const { error } = await sb.auth.signInWithPassword({ email: $("#login-email").value.trim(), password: $("#login-password").value });
      if (error) $("#login-msg").textContent = "Sign-in failed."; else location.reload();
    });
    return;
  }
  $("#app").hidden = false;
  route();
  refreshSeen();
  setInterval(refreshSeen, 30 * 1000);
}
start();
