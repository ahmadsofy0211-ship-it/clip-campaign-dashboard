// Clip Campaign Bot dashboard. Plain JS, no build step.
// Reads JSON "views" and sends "commands". The bot applies every command with the
// normal safety checks; this page never posts anything by itself.
//
// The website (hosted) is only for campaigns (Ahmad, 25 Dec 2026): get them, send the rules
// picture, Start clipping or Skip. The bot edits and posts by itself. The other pages (Today,
// Clips, Posts, More) only exist on the local dashboard, which is kept for testing.
"use strict";

const CFG = window.CCB_CONFIG;
const LOCAL = CFG.MODE === "local";
const HOSTED_PAGES = ["campaigns", "campaign", "add"];
const HOME = LOCAL ? "home" : "campaigns";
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
// Where Ahmad finds campaigns to join: Content Rewards' public list. Only a link he opens
// himself in his own browser, in a new tab. The bot never logs in there and never opens Whop.
const FIND_CAMPAIGNS_URL = "https://contentrewards.com/reach";
const findCampaigns = (cls = "btn") =>
  h("a", { class: cls, href: FIND_CAMPAIGNS_URL, target: "_blank", rel: "noopener" }, "Open Content Rewards");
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
  if (m) { localStorage.setItem("ccb_token", m[1]); location.hash = "#/" + HOME; }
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
  if (!data) throw new Error(`No data yet for ${key}. Is the bot running? Check "Bot last seen" at the top.`);
  window.__syncedAt = data.updated_at;
  return data.data;
}

// wait: how many times to look for the answer (every 4 seconds); 0 = send it and go on
// quiet: no "Sent to the bot" message, for small taps that already show their result
async function command(kind, payload, wait = 45, quiet = false) {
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
  if (!wait) return { ok: true };
  if (!quiet) toast("Sent to the bot…");
  for (let i = 0; i < wait; i++) {
    await new Promise((r) => setTimeout(r, 4000));
    const { data: row } = await sb.from("ccb_commands").select("result").eq("id", data.id).single();
    if (row && row.result) {
      if (!row.result.ok) { toast(row.result.error || "Failed", "bad"); return null; }
      return row.result;
    }
  }
  toast("No answer from the bot. Check \"Bot last seen\" at the top.", "bad");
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

// "Bot last seen": the bot writes a small heartbeat row every two minutes (ccb/sync.py).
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
  hostedFlags();
}

// The website's status strip: Paused, Test mode or Live, Bot last seen, and PAUSE ALL. It reads
// the heartbeat row, which also says whether the bot is paused and in test mode.
function hostedFlags() {
  if (LOCAL) return;
  const hb = window.__heartbeat || {};
  const f = $("#top-flags"); f.replaceChildren();
  if (hb.paused) f.append(pill("Paused", "bad"));
  if (hb.at) f.append(pill(hb.dry_run ? "Test mode" : "Live", hb.dry_run ? "warn" : "ok"));
  f.append(seenPill());
  f.append(h("button", { class: `btn small ${hb.paused ? "primary" : "danger"}`, id: "pause-all", onclick: async (e) => {
    const value = !hb.paused;
    await act(e.currentTarget, "setting", { key: "paused", value }, value ? "Everything paused" : "Resumed", async () => {
      window.__heartbeat = { ...hb, paused: value };   // show it now; the next heartbeat confirms it
      hostedFlags();
    });
  } }, hb.paused ? "Resume" : "PAUSE ALL"));
}

function topFlags(d) {
  if (!LOCAL) return hostedFlags();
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
const PLATFORM_NAME = { tiktok: "TikTok", instagram: "Instagram", youtube: "YouTube", x: "X" };
// Platforms where PostPeer cannot set the paid-promotion setting: the bot posts, then Ahmad
// switches it on in the platform's own app (steps on the Posts page) before he submits the link.
const MANUAL_NOTE = {
  instagram: "After posting, you switch on the paid partnership label in the Instagram app. The Posts page shows the taps. Do it before you submit the link.",
  youtube: "The video is uploaded as private. You switch on paid promotion and make it public in the YouTube app. The Posts page shows the taps.",
};
// A channel the bot uploads to directly (no PostPeer): it sets the label itself.
const directNote = (a) => a.first_private
  ? "First clip on this channel: it goes up as private, with paid promotion on. You check it once and make it public. The Posts page shows the taps."
  : "Goes straight to YouTube: public, with paid promotion on.";
const audienceText = (m) => `${m.tier1_pct}% of viewers in US, UK, CA, AU, NZ (${m.views.toLocaleString()} views with a known country)`;

// One click from Ahmad posts the clip. TikTok: who-can-see has NO default and only offers what
// TikTok allows the account, the paid-promotion toggle is on and locked, and TikTok's consent
// text shows before Post is enabled. In test mode nothing is sent unless "for real" is switched
// on, and then only this one post.
function postPanel(e, accounts, posting, blocked) {
  // The website shows no video: a clip is first watched and posted on the PC dashboard.
  if (!LOCAL && e.status !== "approved") return h("p", { class: "small muted" },
    "Watch this clip on your PC dashboard to post it (videos stay on your PC).");
  const manual = posting.manual_paid_promotion || [];
  const ok = (a) => posting.paid_promotion.includes(a.platform) || manual.includes(a.platform);
  const usable = accounts.filter((a) => a.enabled && ok(a));
  const off = accounts.filter((a) => a.enabled && !ok(a));
  const acc = h("select", {}, usable.map((a) => h("option", { value: a.id }, `${PLATFORM_NAME[a.platform] || a.platform} ${a.username}`)));
  const chosen = () => usable.find((a) => a.id === acc.value) || {};
  const privacy = h("select", { required: true });
  const fillPrivacy = () => privacy.replaceChildren(
    h("option", { value: "", selected: true, disabled: true }, "Choose who can see this post"),
    ...(chosen().tiktok_privacy || posting.tiktok_privacy).map((v) => h("option", { value: v }, TT_PRIVACY_LABEL[v] || v)));
  const real = h("input", { type: "checkbox", style: "flex:none;margin-top:2px" });
  const btn = h("button", { class: "btn primary", disabled: true }, "Post");
  const isTT = () => chosen().platform === "tiktok";
  const tt = h("div", {},
    h("label", {}, "Who can see this post"), privacy,
    h("label", { class: "row" }, h("input", { type: "checkbox", checked: true, disabled: true }),
      "Paid promotion (branded content): always on"),
    h("p", { class: "small" }, "By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation."),
    h("p", { class: "small muted" }, "Pick Everyone for a campaign post: only a public post gets views that count."));
  const note = h("p", { class: "small" });
  const test = posting.dry_run ? h("div", {},
    h("label", { class: "row", style: "flex-wrap:nowrap;align-items:flex-start" }, real,
      h("span", {}, "Post this one for real")),
    h("div", { class: "small muted" }, "Test mode is on: nothing is sent. Switch this on to really post this one clip. Test mode stays on for everything else.")) : null;
  const sync = () => {
    tt.hidden = !isTT();
    note.textContent = chosen().direct ? directNote(chosen()) : MANUAL_NOTE[chosen().platform] || ""; note.hidden = !note.textContent;
    btn.disabled = blocked || !acc.value || (isTT() && !privacy.value);
    btn.textContent = !posting.dry_run || real.checked ? "Post for real" : "Post (test only)";
  };
  acc.onchange = () => { fillPrivacy(); sync(); }; privacy.onchange = sync; real.onchange = sync; fillPrivacy(); sync();
  btn.onclick = () => act(btn, "post_clip", { edit_id: e.id, account_id: acc.value, platform: chosen().platform,
    tiktok_privacy: isTT() ? privacy.value : null, clicked_at: Date.now() / 1000, real_once: real.checked }, null, (res) => {
      toast(res.result && res.result.real ? "Posting for real now. The link shows up on the Posts page."
        : "Test only: nothing was sent.", "ok");
      location.hash = "#/posts";
    });
  return h("div", { class: "post-panel" },
    usable.length ? [h("label", {}, "Post to"), acc, tt, note, test, h("div", { class: "actions big" }, btn)]
      : h("p", { class: "small" }, "No account connected on a platform the bot can post to."),
    off.length ? h("p", { class: "small muted" }, "Blocked: " +
      off.map((a) => `${PLATFORM_NAME[a.platform] || a.platform} ${a.username}`).join(", ")) : null);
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
    (e.edit_summary || []).length ? h("p", { class: "small muted", style: "margin-top:10px" },
      e.edit_summary.join(" · ")) : null,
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

const POST_STATE = { queued: "Waiting to go out", sending: "Sending", posted: "Posted", failed: "Failed",
  unknown: "Not confirmed", cancelled: "Cancelled", dry_run: "Test only, not sent" };

pages.posts = async (main) => {
  const d = await view("posts");
  const dry = (await view("home")).dry_run;
  main.append(head("Posts", "Submit each new post on Content Rewards within 30 minutes."));
  if (!d.length) { main.append(h("div", { class: "empty" }, h("b", {}, "Nothing posted yet."), "Approved clips show up here once they go out.")); return; }
  for (const p of d) {
    const due = p.state === "posted" && !p.submitted_at && !p.refused;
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
        pill(p.refused ? "Not accepted" : POST_STATE[p.state] || p.state, p.refused ? "bad" : p.state === "posted" ? "ok" : ["failed", "unknown"].includes(p.state) ? "bad" : "")),
      h("div", { class: "meta" }, `${PLATFORM_NAME[p.platform] || p.platform} ${p.username || ""}, ${when(p.posted_at || p.queued_at)}` +
        (p.views ? `, ${p.views.toLocaleString()} views` : "")),
      p.audience ? h("div", { class: "meta" }, audienceText(p.audience)) : null,
      p.refused ? h("p", { class: "small" }, h("b", {}, "YouTube did not accept this video. There is nothing to submit."),
        " Open YouTube Studio to see why.") : null,
      due ? cd : null,
      // Instagram / YouTube: the paid-promotion setting is switched on by hand BEFORE the link is
      // submitted. Until Ahmad confirms, there is no Copy link and no Mark submitted.
      p.needs_paid_label ? h("div", { style: "margin-top:10px" },
        h("b", {}, p.paid_label_title || `First: switch on paid promotion in the ${PLATFORM_NAME[p.platform] || p.platform} app`),
        h("ol", { class: "small" }, p.paid_label_steps.map((s) => h("li", {}, s))),
        h("div", { class: "row" },
          p.platform_post_url ? h("a", { class: "btn", href: p.platform_post_url, target: "_blank", rel: "noopener" }, "Open the post") : null,
          h("button", { class: "btn primary", onclick: (ev) =>
            act(ev.currentTarget, "paid_label_on", { post_id: p.id }, "Good. Now copy the link and submit it.") }, "Paid promotion is on")),
        h("div", { class: "small muted", style: "margin-top:6px" }, "Only tap this when the label really shows on the post.")) : null,
      p.platform_post_url && !p.needs_paid_label && !p.refused ? h("div", { class: "row" },
        h("button", { class: "btn primary", onclick: () => navigator.clipboard.writeText(p.platform_post_url).then(() => toast("Link copied", "ok")) }, "Copy post link"),
        h("a", { class: "btn", href: p.campaign_url, target: "_blank", rel: "noopener" }, "Open campaign"),
        h("a", { class: "btn", href: p.platform_post_url, target: "_blank", rel: "noopener" }, "View post")) : null,
      due && p.platform_post_url && !p.needs_paid_label ? h("button", { class: "btn primary", onclick: (ev) =>
        act(ev.currentTarget, "submitted", { post_id: p.id }, "Marked as submitted") }, "Mark submitted") : null,
      due && !p.platform_post_url ? h("p", { class: "small muted" }, "Waiting for the public link.") : null,
      trackBox(p),
      p.state === "unknown" ? h("div", {}, h("p", { class: "small" },
        `${String(p.account_id).startsWith("yt:") ? "YouTube" : "PostPeer"} did not confirm this post. Check the account. Only if the video is NOT there:`),
        h("button", { class: "btn", onclick: (ev) => confirm("You checked and the post is NOT live?") &&
          act(ev.target, "retry_post", { post_id: p.id, confirmed_not_live: true }, "Will retry") }, "It's not live, retry")) : null,
      p.state === "failed" ? h("div", {}, h("div", { class: "small muted" }, p.error || ""),
        h("div", { class: "row" },
          dry ? h("button", { class: "btn", onclick: (ev) => confirm("Test mode is on. Try this one post again FOR REAL?") &&
              act(ev.target, "retry_post", { post_id: p.id, real_once: true, clicked_at: Date.now() / 1000 }, "Trying again for real") }, "Retry for real")
            : h("button", { class: "btn", onclick: (ev) => act(ev.target, "retry_post", { post_id: p.id }, "Will retry") }, "Retry"),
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

// ---------- campaigns: you join them on Content Rewards, add them here; the bot rates them ----------
const RATING = { good: ["Good", "ok"], ok: ["OK", "warn"], bad: ["Not worth it", "bad"], checking: ["Still reading", ""] };
function ratingKind(v) { return RATING[(v || {}).label] || RATING.checking; }
function verdictPill(v) { const [text, kind] = ratingKind(v); return pill(text, kind); }
function ratingBig(v) {
  const [text, kind] = ratingKind(v);
  const has = v && v.rating !== null && v.rating !== undefined && v.label !== "checking";
  return h("div", { class: `rate ${kind}` }, h("b", {}, has ? String(v.rating) : "…"), h("span", {}, text));
}

pages.campaigns = async (main) => {
  const d = await view("campaigns");
  // The bot reads Reach's public list, Claude picks the good ones, and they show up under
  // "Recommended for you". It joins nothing: joining stays Ahmad's own tap on Content Rewards.
  // Both lists are read once a day by themselves; each button does that read right now.
  const checkNow = (label, payload, cls) => h("button", { class: cls, onclick: async (e) => {
    const btn = e.currentTarget, text = btn.textContent;
    btn.disabled = true; btn.textContent = "Checking… this takes about a minute";
    try {
      const res = await command("check_in", payload, 60, true);
      if (res) { toast(res.result.message, res.result.recommended.length ? "ok" : ""); route(); }
    } finally { btn.disabled = false; btn.textContent = text; }
  } }, label);
  const checkIn = checkNow("Check for new campaigns", {}, "btn");
  main.append(head("Campaigns", "Join one, send a picture of its rules, and the bot does the rest."));
  // Two programs, kept apart (Ahmad, 25 Dec 2026: on one long page they looked like one mixed list).
  // A switch at the top; only the chosen program's campaigns are shown, and the choice is remembered.
  const programs = [
    { id: "reach", name: "Reach", from: "Content Rewards", rows: d.filter((c) => c.program !== "vyro"),
      sub: "The bot reads Reach's list once a day and recommends the good ones. Press Check for new campaigns to do it now. You join on Content Rewards.",
      actions: () => [h("a", { class: "btn primary", href: "#/add" }, "Add campaign"), checkIn, findCampaigns()] },
    { id: "vyro", name: "Vyro", from: "MrBeast's clipping platform", rows: d.filter((c) => c.program === "vyro"),
      sub: "The bot reads Vyro's public list once a day and rates each campaign. Press Check Vyro now to do it now. You join in the Vyro app.",
      actions: () => [checkNow("Check Vyro now", { program: "vyro" }, "btn primary")] },
  ];
  let chosen = localStorage.getItem("ccb_program") === "vyro" ? "vyro" : "reach";
  const tabs = h("div", { class: "prog-tabs", role: "tablist" });
  const panel = h("div");
  const draw = () => {
    tabs.replaceChildren(...programs.map((p) => h("button", { class: `prog-tab ${p.id === chosen ? "on" : ""}`, role: "tab",
      "aria-selected": p.id === chosen ? "true" : "false", onclick: () => { chosen = p.id; localStorage.setItem("ccb_program", p.id); draw(); } },
      h("span", { class: "prog-name" }, p.name), h("span", { class: "prog-from" }, p.from),
      h("span", { class: "prog-count" }, programSummary(p.rows, p.id === "vyro")))));
    const p = programs.find((x) => x.id === chosen);
    const acts = p.actions();
    // replaceChildren would print a missing part as the word "null": leave such parts out
    panel.replaceChildren(...[
      h("p", { class: "prog-sub" }, p.sub),
      acts.length ? h("div", { class: "actions", style: "margin:0 0 18px" }, ...acts) : null,
      programSection(p.rows, p.id === "vyro")].filter(Boolean));
  };
  draw();
  main.append(tabs, panel);
};

// "4 recommended · 1 clipping": what is in a program right now, for its tab.
function programSummary(rows, isVyro) {
  const n = (g) => rows.filter((c) => c.group === g).length;
  const parts = [[n("suggested"), isVyro ? "open now" : "recommended"], [n("waiting"), "waiting for you"], [n("active"), "clipping"]]
    .filter(([k]) => k).map(([k, word]) => `${k} ${word}`);
  return parts.length ? parts.join(" · ") : "nothing right now";
}

function programSection(rows, isVyro) {
  const by = (g) => rows.filter((c) => c.group === g).sort((x, y) => (y.rating ?? -1) - (x.rating ?? -1));
  const note = (text, top) => h("div", { class: "small muted", style: `margin:${top} 0 10px` }, text);
  const box = h("section", { class: "prog" });
  if (!rows.length) {
    box.append(h("div", { class: "empty" }, h("b", {}, "Nothing here yet."),
      isVyro ? "The bot reads Vyro's list a few times a day. Open campaigns show up here with a rating."
        : "Press Check for new campaigns: the ones the bot recommends show up here."));
    return box;
  }
  box.append(...[
    campaignGroup("section", "h3", isVyro ? "Open on Vyro now" : "Recommended for you", isVyro ? by("suggested") : rows.filter((c) => c.group === "suggested"),
      isVyro ? vyroCard : suggestedCard, isVyro ? note("Best rated first. Join one in the Vyro app, then tap I joined.", "-6px") : null),
    campaignGroup("section", "h3", "Waiting for you", by("waiting"), campaignCard, note("Look at each one, then Start clipping or Skip.", "-6px")),
    campaignGroup("section", "h3", "Active", by("active"), campaignCard),
    isVyro ? campaignGroup("details", "summary", "Locked", by("locked"), vyroCard,
      note("Vyro takes no new clips for these. They can open again.", "6px")) : null,
    campaignGroup("details", "summary", "Finished", by("finished"), campaignCard,
      note("Budget used up, paused or past the end date. No new clips are made for these.", "6px"))].filter(Boolean));
  return box;
}

// One group of cards with its count, each card with a trash button. An empty group is hidden.
function campaignGroup(tag, headTag, title, rows, card, note) {
  const count = h("span");
  const cards = rows.map((c) => trashable(c, card(c), recount));
  const box = h(tag, { class: tag === "details" ? "fin" : null }, h(headTag, {}, `${title} (`, count, ")"), note || null, ...cards);
  function recount() {
    const n = cards.filter((x) => !x.hidden).length;
    count.textContent = String(n); box.hidden = !n;
  }
  recount();
  return box;
}

// Trash: one tap takes the campaign off the list at once, with Undo. Nothing is deleted. A
// campaign the bot is clipping for asks for a second tap, because its clips stop.
const trashed = new Set();      // still shown by the PC's last update, already gone here
function trashIcon() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg"), path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6");
  svg.append(path);
  return svg;
}
function trashable(c, card, recount) {
  const btn = h("button", { class: "trash", type: "button", title: "Trash", "aria-label": `Trash ${c.title}` }, trashIcon());
  const box = h("div", { class: "cwrap" }, card, btn);
  box.hidden = trashed.has(c.id);
  const show = (on) => { if (on) trashed.delete(c.id); else trashed.add(c.id); box.hidden = !on; recount(); };
  const calm = () => { delete btn.dataset.sure; btn.replaceChildren(trashIcon()); };
  btn.onclick = async () => {
    if (c.group === "active" && !btn.dataset.sure) {
      btn.dataset.sure = "1"; btn.replaceChildren("Stop and trash?");
      setTimeout(calm, 5000);
      return;
    }
    calm(); show(false);
    undoToast(`Trashed: ${c.title}`, async () => {
      show(true);
      if (!await command("campaign_state", { campaign_id: c.id, state: c.owner_state }, 45, true)) show(false);
    });
    if (!await command("campaign_remove", { campaign_id: c.id }, 45, true)) show(true);
  };
  return box;
}
function undoToast(msg, undo) {
  const t = h("div", { class: "toast ok undo" }, h("span", {}, msg),
    h("button", { class: "btn sm", type: "button", onclick: () => { t.remove(); undo(); } }, "Undo"));
  $("#toasts").append(t);
  setTimeout(() => t.remove(), 9000);
}

function campaignFacts(c) {
  const has = (v) => v !== null && v !== undefined;
  const tile = (name, value, extra) => h("div", { class: "cc-tile" }, h("div", { class: "cc-l" }, name),
    h("div", { class: "cc-v" }, value), extra || null);
  const pct = c.budget_left_pct;
  const bar = has(pct) ? h("div", { class: "cc-bar" }, h("i", { class: pct < 10 ? "bad" : pct < 30 ? "warn" : "ok", style: `width:${pct}%` })) : null;
  const usd = (x) => Number.isInteger(x) ? money(x) : money2(x);
  return h("div", { class: "cc-tiles" },
    tile("Pay per 1,000", has(c.pay_per_1k) && c.pay_per_1k > 0 ? money2(c.pay_per_1k) : c.pay_type === "pool" ? "prize pool" : "not stated"),
    tile("Pays from", has(c.threshold_views) ? `${c.threshold_views.toLocaleString()} views` : has(c.min_payout) && c.min_payout > 0 ? usd(c.min_payout) : "not stated"),
    tile("Max per clip", has(c.max_per_clip) && c.max_per_clip > 0 ? money(c.max_per_clip) : "no limit"),
    tile("Budget left", has(c.budget_left_now) ? money(Math.round(c.budget_left_now)) : "unknown", bar));
}
const platformChips = (c) => (c.platforms || []).map((p) => h("span", { class: "chip" }, PLATFORM_NAME[p] || p[0].toUpperCase() + p.slice(1)));

// Recommended in a check-in: he joins it on Content Rewards, then sends a picture of the rules.
const joinLink = (url) => h("a", { class: "btn primary", href: url, target: "_blank", rel: "noopener" }, "Join on Content Rewards");
function suggestedCard(c) {
  return h("div", { class: "card" },
    h("b", { class: "cc-title" }, c.title),
    c.advice ? h("div", { class: "small cc-why" }, c.advice) : null,
    campaignFacts(c),
    h("div", { class: "row", style: "gap:6px;margin-top:10px" }, ...platformChips(c)),
    h("div", { class: "actions" }, joinLink(c.url), h("a", { class: "btn", href: `#/campaign/${c.id}` }, "I joined: send the rules")));
}

// A campaign on Vyro's public list he has not joined: its rating from the public page, then join it in the Vyro app.
function vyroCard(c) {
  const v = { label: c.rating_label, rating: c.rating };
  const why = c.locked ? "Locked: Vyro takes no new clips for it." : (c.rating_label === "bad" ? "Not worth it: " : "") + (c.reason || "");
  const ends = c.ends ? `Ends ${new Date(c.ends * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : null;
  return h("div", { class: `card cc${c.locked ? " done" : ""}` },
    h("div", { class: "cc-top" }, ratingBig(v),
      h("div", { style: "min-width:0;flex:1" }, h("b", { class: "cc-title" }, c.title),
        h("div", { class: "small muted" }, [c.org, ends].filter(Boolean).join(" · ")),
        h("div", { class: `small cc-why ${c.rating_label === "bad" ? "bad" : ""}` }, why))),
    campaignFacts(c),
    h("div", { class: "row", style: "gap:6px;margin-top:10px" }, ...platformChips(c)),
    c.locked ? null : h("div", { class: "actions" },
      h("a", { class: "btn primary", href: c.url, target: "_blank", rel: "noopener" }, "Open on Vyro"),
      h("a", { class: "btn", href: `#/campaign/${c.id}` }, "I joined")));
}

// One card per campaign: the rating first, one line why, then the facts that matter.
function campaignCard(c) {
  const v = c.group === "finished" ? { label: "bad", rating: 0 } : { label: c.rating_label, rating: c.rating };
  const state = c.group === "finished" ? pill("Finished")
    : c.group === "active" ? pill("Clipping", "ok")
    : c.rules_state === "changed" ? pill("Rules changed: look again", "bad") : pill("Waiting for you", "warn");
  const why = c.group === "finished" ? "Finished: no new clips are made." : c.rating_label === "checking" ? "The AI is still reading the rules."
    : (c.rating_label === "bad" ? "Not worth it: " : "") + (c.reason || "");
  return h("a", { class: `card cc${c.group === "finished" ? " done" : ""}`, href: `#/campaign/${c.id}` },
    h("div", { class: "cc-top" }, ratingBig(v),
      h("div", { style: "min-width:0;flex:1" }, h("b", { class: "cc-title" }, c.title),
        h("div", { class: `small cc-why ${c.rating_label === "bad" && c.group !== "finished" ? "bad" : ""}` }, why))),
    c.group === "finished" ? null : campaignFacts(c),
    h("div", { class: "row between", style: "margin-top:10px" }, h("div", { class: "row", style: "gap:6px" }, ...platformChips(c)), state));
}

// One box, two ways: the campaign's link, or everything the page says.
pages.add = async (main) => {
  const box = h("textarea", { rows: 10, "aria-label": "Campaign link or page text",
    placeholder: "https://contentrewards.com/c/campaigns/…  or everything the campaign page says" });
  const go = h("button", { class: "btn primary" }, "Add");
  const isLink = (t) => /^(https?:\/\/|www\.)?[\w.-]+\.[a-z]{2,}\/\S*$/i.test(t) && !/\s/.test(t);
  go.onclick = async () => {
    const text = box.value.trim();
    if (!text) { toast("Paste the campaign link or the page text first", "bad"); return; }
    go.disabled = true; go.textContent = "Reading the campaign… about a minute";
    const res = isLink(text) ? await command("campaign_add_link", { link: text }) : await command("campaign_paste", { text });
    if (res && res.result) { location.hash = `#/campaign/${res.result.campaign_id}`; return; }
    go.disabled = false; go.textContent = "Add";
  };
  main.append(head("Add campaign", "Join the campaign on Content Rewards first. Then paste it here."),
    h("div", { class: "card" }, h("label", { style: "margin-top:0" }, "Paste the campaign link or the whole campaign page"), box,
      h("div", { class: "small muted", style: "margin-top:8px" },
        "A link: the bot reads that one public page, logged out. Pasted text: use this for rules you only see after joining. The bot never logs in to Content Rewards and never opens Whop."),
      h("div", { class: "actions" }, go, findCampaigns())));
};

// The rating block: the number, why, and each part with its own word.
function ratingCard(id, d) {
  const v = d.verdict || { label: "checking", reason: "", parts: [] }, i = d.intake || {};
  const [, kind] = ratingKind(v);
  const views = h("input", { type: "number", min: 100, step: 100, value: Math.round(v.typical_views || 3000), style: "width:110px", "aria-label": "Your usual views per clip" });
  const parts = (v.parts || []).map((p) => h("div", { class: "part" },
    h("div", { class: "row between", style: "flex-wrap:nowrap" }, h("b", {}, p.name), pill(p.word === "good" ? "Good" : p.word === "ok" ? "OK" : "Bad", p.word === "good" ? "ok" : p.word === "ok" ? "warn" : "bad")),
    h("div", { class: "small muted" }, p.text)));
  return h("div", { class: "card" },
    h("div", { class: "cc-top" }, ratingBig(v),
      h("div", { style: "min-width:0;flex:1" }, h("b", {}, "Rating"),
        h("div", { class: kind === "bad" ? "cc-why bad" : "" , style: "margin-top:2px" }, i.verdict_line || v.reason || ""))),
    (v.red_flags || []).length ? h("div", { class: "small cc-warn" }, "⚠ " + v.red_flags.join(" · ")) : null,
    parts.length ? h("div", { class: "parts" }, ...parts) : null,
    v.label !== "checking" ? h("div", { class: "row small muted", style: "margin-top:12px" }, h("span", {}, "Your usual views per clip"), views,
      h("button", { class: "btn sm", onclick: (ev) => act(ev.currentTarget, "setting", { key: "typical_views", value: Number(views.value) }, "Saved. Ratings updated.") }, "Save")) : null,
    i.reading ? h("div", { class: "actions" }, h("button", { class: "btn", onclick: (ev) =>
      act(ev.target, "campaign_recheck", { campaign_id: id }, "Checked again") }, "Check again")) : null);
}

function removeButton(id) {
  const b = h("button", { class: "btn sm ghost" }, "Remove from my list");
  b.onclick = () => { if (b.dataset.sure) { act(b, "campaign_remove", { campaign_id: id }, "Removed", () => { location.hash = "#/campaigns"; }); return; }
    b.dataset.sure = "1"; b.textContent = "Tap again to remove"; };
  return h("div", { style: "margin-top:18px" }, b);
}

// ---------- a picture of the rules ----------
// A screenshot is cut into parts here, small enough to send (one command may hold 200,000
// characters) and sharp enough to read. The PC puts them together again.
const PART_SIDE = 1500, PART_OVERLAP = 80, PART_CHARS = 180000, MAX_PARTS = 8;

async function cutPicture(file) {
  const img = new Image(), url = URL.createObjectURL(file);
  try {
    await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error("That file is not a picture. Send a screenshot.")); img.src = url; });
    const scale = Math.min(1, PART_SIDE / img.naturalWidth);
    const w = Math.round(img.naturalWidth * scale), tall = Math.round(img.naturalHeight * scale), parts = [];
    for (let top = 0; top < tall; top += PART_SIDE - PART_OVERLAP) {
      const high = Math.min(PART_SIDE, tall - top);
      if (top && high <= PART_OVERLAP) break;                       // already on the part before
      let data = "", shrink = 1, q = 0.85;
      do {
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(w * shrink)); c.height = Math.max(1, Math.round(high * shrink));
        const x = c.getContext("2d");
        x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
        x.drawImage(img, 0, top / scale, img.naturalWidth, high / scale, 0, 0, c.width, c.height);
        data = c.toDataURL("image/jpeg", q).split(",")[1] || "";
        if (q > 0.5) q -= 0.15; else shrink *= 0.85;
      } while (data.length > PART_CHARS);
      parts.push(data);
    }
    return parts;
  } finally { URL.revokeObjectURL(url); }
}

async function sendPictures(id, files) {
  const parts = [];
  for (const f of files) parts.push(...await cutPicture(f));
  if (parts.length > MAX_PARTS) throw new Error("That is too much for one go. Send fewer or shorter pictures.");
  const batch = crypto.randomUUID().replace(/-/g, "");
  let res = null;
  for (let n = 1; n <= parts.length; n++) {
    res = await command("campaign_rules_add", { campaign_id: id, picture: parts[n - 1], batch, n, of: parts.length }, n < parts.length ? 0 : 90);
    if (!res) return null;                                          // command() already said why
  }
  if (!(res.result || {}).read) throw new Error("A part of the picture did not arrive. Send it again.");
  return res;
}

function pictureBox(id) {
  const files = [];
  const pick = h("input", { type: "file", accept: "image/*", multiple: true, "aria-label": "Choose pictures of the rules" });
  const list = h("div", { class: "pics" });
  const send = h("button", { class: "btn primary", disabled: true }, "Send the rules");
  const draw = () => {
    list.replaceChildren(...files.map((f, i) => h("button", { class: "pic", title: "Take it away",
      "aria-label": `Take away picture ${i + 1}`, onclick: () => { URL.revokeObjectURL(f.url); files.splice(i, 1); draw(); } },
      h("img", { src: f.url, alt: `Picture ${i + 1}` }), h("span", {}, "×"))));
    send.disabled = !files.length;
  };
  const add = (found) => { for (const file of found) if (/^image\//.test(file.type)) files.push({ file, url: URL.createObjectURL(file) }); draw(); };
  pick.onchange = () => { add(pick.files); pick.value = ""; };
  const box = h("div", {}, h("label", { class: "btn pick" }, "Choose pictures", pick), list,
    h("div", { class: "small muted", style: "margin-top:8px" }, "Several pictures are fine. On a computer you can also copy a screenshot and press Ctrl+V here."),
    h("div", { class: "actions" }, send));
  const paste = (ev) => {
    if (!document.body.contains(box)) { document.removeEventListener("paste", paste); return; }
    const found = [...((ev.clipboardData || {}).files || [])];
    if (found.length) { ev.preventDefault(); add(found); }
  };
  document.addEventListener("paste", paste);
  send.onclick = async () => {
    send.disabled = pick.disabled = true; send.textContent = "Reading the rules… one or two minutes";
    try {
      if (await sendPictures(id, files.map((f) => f.file))) { toast("Done. The rules are in and the campaign has its score.", "ok"); route(); return; }
    } catch (e) { toast(e.message, "bad"); }
    send.disabled = pick.disabled = false; send.textContent = "Send the rules";
  };
  return box;
}

// A recommended campaign: join it, send its rules, done.
function joinScreen(id, d) {
  const skip = h("button", { class: "btn" }, "Not for me");
  skip.onclick = () => act(skip, "campaign_skip", { campaign_id: id }, "Skipped", () => { location.hash = "#/campaigns"; });
  if (d.suggested.vyro) {                         // Vyro: the bot already has the public rules; he only joins
    const joined = h("button", { class: "btn primary" }, "I joined it");
    joined.onclick = () => act(joined, "campaign_add_link", { link: d.suggested.link }, "Reading the rules…");
    return [
      h("h1", {}, d.campaign.title),
      d.suggested.why ? h("p", { class: "meta", style: "margin-bottom:16px" }, d.suggested.why) : null,
      h("div", { class: "card" }, h("b", {}, "1. Join it in the Vyro app"),
        h("div", { class: "small muted", style: "margin-top:4px" }, "Open it, sign in to Vyro and join the campaign there. Check that it is not marked \"Not available in your region\"."),
        h("div", { class: "actions" }, h("a", { class: "btn primary", href: d.suggested.link, target: "_blank", rel: "noopener" }, "Open on Vyro"), skip)),
      h("div", { class: "card" }, h("b", {}, "2. Tell the bot"),
        h("div", { class: "small muted", style: "margin:4px 0 12px" }, "The bot already read this campaign's rules, pay, budget and footage link from Vyro's public page. Tap the button and it gives the campaign a score."),
        h("div", { class: "actions" }, joined)),
      h("details", { class: "card" }, h("summary", {}, "The brief says more? Send a picture of it"),
        h("div", { class: "small muted", style: "margin:8px 0 12px" }, "Only needed when the brief in the Vyro app has rules the public page does not show. A picture also counts as \"I joined\"."),
        pictureBox(id)),
    ];
  }
  return [
    h("h1", {}, d.campaign.title),
    d.suggested.why ? h("p", { class: "meta", style: "margin-bottom:16px" }, d.suggested.why) : null,
    h("div", { class: "card" }, h("b", {}, "1. Join it"),
      h("div", { class: "small muted", style: "margin-top:4px" }, "Open it and press Join Campaign there."),
      h("div", { class: "actions" }, joinLink(d.suggested.link), skip)),
    h("div", { class: "card" }, h("b", {}, "2. Send a picture of the rules"),
      h("div", { class: "small muted", style: "margin:4px 0 12px" }, "Take a screenshot of all the rules. The bot reads them, follows them and gives the campaign a score."),
      pictureBox(id)),
  ];
}

function moreRulesCard(id) {
  const box = h("textarea", { rows: 5, placeholder: "Paste rules you only see after joining (for example from the rules page)" });
  return h("details", { class: "card" }, h("summary", {}, "Add more rules for this campaign"),
    h("label", {}, "A picture of the rules"), pictureBox(id),
    h("label", { style: "margin-top:18px" }, "Or the text"), box,
    h("div", { class: "small muted", style: "margin-top:6px" }, "The bot adds them, checks the rules again and updates the rating."),
    h("div", { class: "actions" }, h("button", { class: "btn", onclick: (ev) => { if (!box.value.trim()) { toast("Paste the rules text first", "bad"); return; }
      act(ev.target, "campaign_rules_add", { campaign_id: id, text: box.value }, "Added. Reading the rules again…"); } }, "Add these rules")));
}

// The ONE screen after a paste (and again after changed rules): verdict, unclear items, facts,
// rules, the downloads switch, Start clipping / Skip. Start only works once every unclear
// item has an answer or is ignored.
// The name after "Reklam för". By link it starts as whoever runs the campaign (often an agency),
// so Ahmad can correct it to the streamer or brand the clip really advertises.
function brandRow(id, i) {
  const box = h("input", { value: i.brand || "", "aria-label": "Name shown after Reklam för", style: "flex:1;min-width:120px" });
  return h("div", { style: "margin-top:12px" },
    h("label", {}, 'Every clip says "Reklam för …" on screen and in the caption. Name to show:'),
    h("div", { class: "row" }, box, h("button", { class: "btn sm", onclick: (ev) => { if (!box.value.trim()) { toast("Type a name", "bad"); return; }
      act(ev.target, "campaign_brand", { campaign_id: id, brand: box.value.trim() }, "Saved"); } }, "Save")));
}

function confirmScreen(id, d) {
  const i = d.intake, v = d.verdict || { label: "checking", reason: "", reasons: [] };
  // while the AI has not read the rules, there are no real questions yet (only a code-only reading)
  const items = (i.reading ? [] : i.unclear).map((q) => ({ q, ignored: false,
    input: h("input", { placeholder: "Your answer", "aria-label": q, style: "flex:1;min-width:150px" }) }));
  // ONE switch for all campaigns; asked here only when this campaign's footage needs it and it is still off
  const askDownloads = !!i.footage_needs_downloads && !i.downloads_on;
  const downloads = h("input", { type: "checkbox", checked: false, style: "flex:none;margin-top:2px" });
  const low = !!i.needs_confirm, dead = !i.reading && !i.can_start && !!i.start_blocked_by && v.rating === 0;
  const start = h("button", { class: low ? "btn danger" : "btn primary" }, low ? "Start anyway" : "Start clipping");
  const skip = h("button", { class: "btn" }, "Skip");
  const hint = h("div", { class: "small muted", style: "margin-top:8px" });
  const refresh = () => {
    const open = items.filter((s) => !s.ignored && !s.input.value.trim()).length;
    start.disabled = i.reading || open > 0 || dead;
    hint.textContent = i.reading ? "The AI is still reading the rules. Press Check again in a minute."
      : dead ? i.start_blocked_by
      : low && !open ? `Rated ${v.rating} of 100, under your limit of ${v.min_rating}. Start anyway only if you are sure.`
      : open ? `Answer or ignore ${open} unclear item${open === 1 ? "" : "s"} to start.` : "";
  };
  const unclear = items.length ? h("div", { class: "card" },
    h("b", {}, items.length === 1 ? "1 thing is unclear" : `${items.length} things are unclear`),
    h("div", { class: "small muted" }, "Type an answer, or press Ignore to keep the stricter reading."),
    ...items.map((s) => {
      const ign = h("button", { class: "btn sm" }, "Ignore");
      ign.onclick = () => { s.ignored = !s.ignored; s.input.disabled = s.ignored; ign.textContent = s.ignored ? "Ignored (undo)" : "Ignore"; refresh(); };
      s.input.oninput = refresh;
      return h("div", {}, h("label", {}, s.q), h("div", { class: "row" }, s.input, ign));
    })) : null;
  const fact = (value, label) => h("div", {}, h("b", {}, value), h("span", {}, label));
  const or = (x, f) => x === null || x === undefined ? "not stated" : f(x);
  const rules = ((d.rules && d.rules.summary) || []).filter((line) => !line.startsWith("UNCLEAR:"));
  start.onclick = () => act(start, "campaign_start", { campaign_id: id, start_anyway: low,
    answers: Object.fromEntries(items.filter((s) => !s.ignored && s.input.value.trim()).map((s) => [s.q, s.input.value.trim()])),
    ignore: items.filter((s) => s.ignored).map((s) => s.q), allow_downloads: askDownloads && downloads.checked }, null, (res) => {
      const r = res.result || {};
      toast(r.footage_queued ? "Started. The bot is finding the best moments."
        : r.footage_needs_downloads ? "Started. You switched off fetching from Twitch, Kick and YouTube: switch it on again on this page."
        : "Started. Add footage on this page.", "ok");
      route();
    });
  skip.onclick = () => act(skip, "campaign_skip", { campaign_id: id }, "Skipped", () => { location.hash = "#/campaigns"; });
  refresh();
  return [
    h("h1", {}, d.campaign.title),
    i.rules_state === "changed" ? h("div", { class: "card" }, pill("Rules changed", "bad"),
      h("div", { class: "small", style: "margin-top:6px" }, "Posting for this campaign is paused until you tap Start clipping again.")) : null,
    ratingCard(id, d),
    unclear,
    h("div", { class: "card" }, h("b", {}, "Facts"),
      h("div", { class: "facts", style: "margin-top:10px;padding-top:0;border-top:0" },
        fact(or(i.pay_per_1k, money2), "per 1,000 views"),
        fact(or(i.budget_left, money), i.total_budget !== null ? `budget left of ${money(i.total_budget)}` : "budget left"),
        fact(or(i.min_payout, money), "minimum payout"),
        fact(or(i.max_per_clip, money), "most one clip can earn"),
        fact((i.post_platforms || []).join(", ") || "not stated", "platforms that count"),
        fact((i.streamers || []).join(", ") || "not stated", "streamer")),
      brandRow(id, i)),
    h("div", { class: "card" }, h("b", {}, "Rules"),
      rules.length && !i.reading ? h("ul", { class: "checks" }, rules.map((line) => h("li", { class: "pass" }, line)))
        : h("div", { class: "small muted" }, "The AI has not read the rules yet.")),
    askDownloads ? h("div", { class: "card" },
      h("label", { class: "row", style: "flex-wrap:nowrap;align-items:flex-start;margin-top:0" }, downloads,
        h("span", {}, "You switched this off: let the bot fetch short parts from Twitch, Kick and YouTube again")),
      h("div", { class: "small muted" }, "The bot never downloads a whole stream: only the few short parts the viewers clipped or replayed most. " + i.tos_warning)) : null,
    h("div", { class: "actions big" }, start, skip),
    hint,
    moreRulesCard(id),
    removeButton(id),
  ];
}

function intakeCard(id, d) {
  const i = d.intake;
  if (!i) return null;
  const left = h("input", { type: "number", step: "1", min: 0, value: i.budget_left ?? "" });
  const tos = h("input", { type: "checkbox" });
  const repaste = h("textarea", { rows: 6 }, i.rules_text || "");
  return h("div", {},
    h("div", { class: "card" },
      h("div", { class: "row between" }, h("b", {}, "Rules check"), pill("Approved by you", "ok")),
      h("div", { class: "small muted" }, `Every clip says "Reklam för ${i.brand || ""}". ` +
        (i.banned_elements.length ? `Switched off for this campaign: ${i.banned_elements.join(", ")}.` : ""))),
    h("details", { class: "card" }, h("summary", {}, "The campaign changed its rules"),
      h("label", {}, "Paste the whole campaign page again. A change pauses posting for this campaign and brings back the Start clipping screen."), repaste,
      h("button", { class: "btn", onclick: (ev) => act(ev.target, "rules_paste", { campaign_id: id, text: repaste.value }, "Saved. Reading the new rules…") }, "Save changed rules")),
    h("div", { class: "card" },
      h("label", {}, `Budget left ($)${i.budget_left_at ? ", last updated " + when(i.budget_left_at) : ""}`), left,
      h("button", { class: "btn", onclick: (ev) => act(ev.target, "budget_left", { campaign_id: id, amount: Number(left.value) }, "Saved") }, "Update budget left")),
    h("div", { class: "card" },
      h("b", {}, "Where footage comes from"), h("p", { class: "small" }, i.explainer),
      i.downloads_on
        ? h("details", {}, h("summary", { class: "small muted" }, "Stop the bot fetching from Twitch, Kick and YouTube"),
            h("p", { class: "small" }, i.tos_warning),
            h("button", { class: "btn sm", onclick: (ev) => act(ev.target, "setting", { key: "stream_downloads", value: false }, "Stopped for all campaigns") }, "Stop for all campaigns"))
        : h("div", {}, pill("You stopped fetching from Twitch, Kick and YouTube", "warn"),
            h("button", { class: "btn sm", onclick: (ev) => act(ev.target, "setting", { key: "stream_downloads", value: true }, "On again. The bot is finding the best moments.") },
              "Switch on again"))));
}

function footageCard(id) {
  const link = h("input", { placeholder: LOCAL ? "Channel link, video or clip link, Drive link, or a file path on this PC"
    : "Channel link, video or clip link, or Drive link" });
  return h("div", { class: "card" },
    h("label", {}, "Add footage"), link,
    h("div", { class: "small muted" }, "The bot finds the best moments, picks the good ones, edits them and posts them by itself. From a channel or a long video it takes only short parts, never the whole stream."),
    h("button", { class: "btn", onclick: (ev) => { if (!link.value.trim()) { toast("Paste a link or path", "bad"); return; }
      act(ev.target, "footage_add", { campaign_id: id, link: link.value.trim() }, "Queued: finding and editing the best moments (a few minutes)"); } },
      "Find moments"));
}

pages.campaign = async (main, id) => {
  const d = await view("campaign", id);
  const c = d.campaign, r = d.rules;
  if (c.status === "ended") {                     // finished: kept for the record, nothing runs
    main.append(h("h1", {}, c.title), h("div", { class: "card" }, pill("Finished"),
      h("div", { style: "margin-top:6px" }, (d.verdict || {}).reason || "This campaign is over."),
      h("div", { class: "small muted", style: "margin-top:6px" }, "No new clips are made for it. Clips you already posted stay in Posts.")),
      removeButton(id));
    return;
  }
  if (d.suggested) {                              // recommended: join it and send the rules
    main.append(...joinScreen(id, d).filter(Boolean));
    return;
  }
  if (d.intake && d.intake.needs_tap) {           // waiting for Start clipping / Skip: only that screen
    main.append(...confirmScreen(id, d).filter((x) => x !== null && x !== undefined));
    return;
  }
  if (c.owner_state === "ignored") {
    main.append(h("h1", {}, c.title), h("div", { class: "card" }, pill("Skipped"),
      h("div", { class: "small", style: "margin-top:6px" }, "Nothing runs for this campaign."),
      h("div", { class: "actions" }, h("button", { class: "btn", onclick: (ev) =>
        act(ev.target, "campaign_state", { campaign_id: id, state: "new" }, "Back on your list") }, "Look at it again"))));
    return;
  }
  main.append(h("h1", {}, c.title), ratingCard(id, d));
  const json = h("textarea", { rows: 16, class: "mono" }, r ? JSON.stringify(r.checklist, null, 2) : "");
  main.append(...[
    h("div", { class: "meta", style: "margin-bottom:16px" }, [c.org, c.status].filter(Boolean).join(", ") + ". ",
      c.url ? h("a", { href: c.url, target: "_blank", rel: "noopener" }, c.program === "vyro" ? "Vyro page" : "Content Rewards page") : null),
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
    ...(d.footage || []).map((f) => h("div", { class: "card" },
      h("div", { class: "row between" }, h("b", {}, f.state === "failed" ? "The bot could not use this footage" : "Working on footage"),
        pill(f.state === "failed" ? "Stopped" : "Working", f.state === "failed" ? "bad" : "")),
      h("div", { class: "small", style: "margin-top:6px" }, f.message),
      h("div", { class: "muted small", style: "overflow-wrap:anywhere" }, f.link))),
    h("h2", {}, "Sources"),
    d.sources.length ? d.sources.map((s) => h("div", { class: "card" },
      h("div", { class: "row between" }, s.platform === "file"
        ? h("b", {}, (s.video_id || "").startsWith("pick:") ? "Picked window" : s.detail && s.detail.batch ? "Short part of the stream" : "Provided footage")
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
      : h("div", { class: "card muted" }, "No sources found yet."),
    moreRulesCard(id), removeButton(id)].flat().filter((x) => x !== null && x !== undefined));
};

pages.more = async (main) => {
  main.append(head("More"), h("div", { class: "links" },
    h("a", { href: "#/accounts" }, "Accounts", h("span", {}, "which channels, and daily limits")),
    h("a", { href: "#/results" }, "Results", h("span", {}, "views and earnings per campaign")),
    h("a", { href: "#/settings" }, "Settings", h("span", {}, "spend cap, posting hours, log"))),
    !LOCAL ? h("button", { class: "btn ghost", onclick: async () => { await sb.auth.signOut(); location.reload(); } }, "Sign out") : null);
};

pages.accounts = async (main) => {
  const d = await view("accounts");
  main.append(head("Accounts", "The channels the bot may post to."));
  for (const a of d) {
    const niche = h("input", { value: a.niche || "" });
    const cap = h("input", { type: "number", min: 0, max: 10, value: a.daily_cap });
    const on = h("input", { type: "checkbox", checked: !!a.enabled });
    main.append(h("div", { class: "card" }, h("div", { class: "row between" }, h("b", {}, `${a.platform} ${a.username}`),
      h("span", { class: "muted small" }, `${a.posts_24h} posts in 24 h`)),
      a.measured_audience ? h("p", { class: "small" }, `Measured by the bot: ${audienceText(a.measured_audience)}, ` +
        `${a.measured_audience.clips} ${a.measured_audience.clips === 1 ? "clip" : "clips"}.` +
        (a.measured_audience.enough ? "" : " Too few views to trust yet.")) : null,
      a.direct && !a.measured_audience ? h("p", { class: "small muted" }, "The bot shows where this channel's viewers live here, about 3 days after the first clip.") : null,
      h("label", {}, "Niche"), niche, h("label", {}, "Max posts per day"), cap,
      h("label", { class: "row" }, on, "Use this account"),
      h("button", { class: "btn primary", onclick: (ev) => act(ev.target, "account", { account_id: a.id,
        niche: niche.value, daily_cap: Number(cap.value), enabled: on.checked ? 1 : 0 }, "Saved") }, "Save")));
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
  let [, name = HOME, id] = (location.hash || "#/" + HOME).replace(/^#/, "").split("/");
  if (!LOCAL && !HOSTED_PAGES.includes(name)) { name = HOME; id = undefined; }   // the website is only for campaigns
  const tab = { campaign: "campaigns", add: "campaigns", accounts: "more", results: "more", settings: "more" }[name] || name;
  document.querySelectorAll("#tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === tab));
  const main = $("#main");
  const fresh = h("div");
  if (!main.firstChild || main.dataset.page !== name) main.replaceChildren(h("div", {}, h("div", { class: "skeleton" }), h("div", { class: "skeleton" })));
  main.dataset.page = name;
  try {
    await (pages[name] || pages[HOME])(fresh, id && decodeURIComponent(id));
    main.replaceChildren(fresh);
    if (!LOCAL) hostedFlags();
    else if (name !== "home") view("home").then(topFlags).catch(() => {});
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
  document.body.classList.add("hosted");     // no tab bar: there is only one page
  $("#app").hidden = false;
  route();
  refreshSeen();
  setInterval(refreshSeen, 30 * 1000);
}
start();
