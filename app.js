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
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false)
    n.append(k.nodeType ? k : document.createTextNode(String(k)));
  return n;
}
const money = (v) => v === null || v === undefined ? "–" : "$" + Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 });
const when = (ts) => ts ? new Date(ts * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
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
  toast("No answer from your PC. Is it on? Check the \"PC online\" label at the top.", "bad");
  return null;
}

async function previewUrl(rel) {
  if (!rel) return null;
  if (LOCAL) return `/media/previews/${rel.split("/").map(encodeURIComponent).join("/")}?token=${encodeURIComponent(localToken())}`;
  const { data } = await sb.storage.from(CFG.PREVIEWS_BUCKET).createSignedUrl(rel, 3600);
  return data ? data.signedUrl : null;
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
  main.append(
    h("button", { class: `btn big ${d.paused ? "good" : "danger"}`, onclick: (e) =>
      act(e.target, "setting", { key: "paused", value: !d.paused }, d.paused ? "Resumed" : "Everything paused") },
      d.paused ? "RESUME (everything is paused)" : "PAUSE ALL"),
    h("div", { class: "card" },
      h("div", { class: "row between" },
        h("div", {}, h("h3", {}, "Dry-run"),
          h("div", { class: "muted small" }, d.dry_run ? "ON: clips are made and approved, but nothing is posted."
            : "OFF: approved clips are really posted.")),
        h("button", { class: `btn ${d.dry_run ? "" : "danger"}`, onclick: (e) => {
          if (d.dry_run && !confirm("Turn dry-run OFF? Approved clips will then be posted for real.")) return;
          act(e.target, "setting", { key: "dry_run", value: !d.dry_run }, "Saved");
        } }, d.dry_run ? "Turn off" : "Turn back on"))),
    h("div", { class: "grid" },
      stat("Clips to review", d.queue.to_review), stat("Submit now", d.queue.to_submit),
      stat("PostPeer credits", d.postpeer_credits ?? "?"),
      stat("Claude today", money(d.claude.today) + " / " + money(d.claude.cap)),
      stat("Claude this month", money(d.claude.month)),
      stat("Campaigns joined", d.campaigns.joined || 0)),
    h("h2", {}, "Health checks"),
    h("div", { class: "card" }, h("table", { class: "table" }, d.canaries.map((c) =>
      h("tr", {}, h("td", {}, pill(c.ok ? "OK" : "FAIL", c.ok ? "ok" : "bad")), h("td", {}, c.name),
        h("td", { class: "muted small" }, c.detail, h("br"), when(c.ts)))))),
    h("h2", {}, "Recent alerts"),
    h("div", { class: "card" }, d.notifications.length ? d.notifications.map((n) =>
      h("div", { class: "small" }, h("span", { class: "muted" }, when(n.ts) + "  "), n.text)) : h("div", { class: "muted" }, "None yet.")));
};

function stat(label, value) { return h("div", { class: "stat" }, h("b", {}, value), h("span", { class: "muted small" }, label)); }

function topFlags(d) {
  const f = $("#top-flags"); f.replaceChildren();
  if (d.paused) f.append(pill("PAUSED", "bad"));
  f.append(pill(d.dry_run ? "dry-run" : "LIVE", d.dry_run ? "warn" : "ok"));
  if (!LOCAL && window.__syncedAt) {
    const at = new Date(window.__syncedAt);
    const online = Date.now() - at.getTime() < 3 * 60 * 1000;   // the PC refreshes about once a minute
    const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    f.append(online ? pill("PC online", "ok") : pill("PC offline since " + time, "bad"));
  }
}

pages.queue = async (main) => {
  const d = await view("queue");
  if (!d.edits.length) { main.append(h("div", { class: "card muted" }, "No clips waiting. New clips appear here after rendering.")); return; }
  for (const e of d.edits) main.append(await clipCard(e, d.accounts));
};

async function clipCard(e, accounts) {
  const comp = e.compliance;
  const url = await previewUrl(e.preview);
  const caption = h("textarea", { rows: 5 }, e.caption || "");
  const hook = h("input", { value: e.hook || "" });
  const ctx = h("input", { value: e.context_line || "" });
  const picks = accounts.filter((a) => a.enabled).map((a) =>
    h("label", { class: "row" }, h("input", { type: "checkbox", value: a.id, checked: a.platform !== "youtube" || true }),
      `${a.platform} ${a.username}`, a.native_english_pct === null ? pill("audience % missing", "warn") : pill(`${a.native_english_pct}% EN`)));
  const reason = h("input", { placeholder: "Why reject? (helps the bot learn)" });
  const chosen = () => picks.map((l) => l.querySelector("input")).filter((i) => i.checked).map((i) => i.value);
  const editable = ["rendered", "ready", "blocked"].includes(e.status);
  const prov = e.provenance || {};
  return h("div", { class: "card" },
    h("div", { class: "row between" },
      h("a", { href: e.campaign_url, target: "_blank", rel: "noopener" }, e.campaign_title || e.campaign_id),
      pill(e.status, e.status === "blocked" ? "bad" : e.status === "approved" ? "ok" : "")),
    h("div", { class: "muted small" }, `${prov.channel || ""} · ${prov.platform || ""} ${prov.video_id || ""} · ` +
      `${Math.round(prov.start_s || 0)}s–${Math.round(prov.end_s || 0)}s · template ${e.template} · ${Math.round(e.duration_s || 0)} s`),
    h("div", { class: "clip" },
      url ? h("video", { src: url, controls: true, playsinline: true, preload: "metadata" }) : h("div", { class: "muted" }, "No preview"),
      h("div", {},
        comp ? h("div", {}, h("h3", {}, comp.passed ? "Checks passed" : "Blocked by checks"),
          h("ul", { class: "checks" }, comp.checks.map((c) =>
            h("li", { class: c.status }, (c.status === "pass" ? "✓ " : c.status === "fail" ? "✗ " : "? ") + c.label +
              (c.detail ? ` (${c.detail})` : ""))))) : h("div", { class: "muted" }, "Not checked yet."),
        editable ? h("div", {},
          h("label", {}, "Post caption (hashtags included)"), caption,
          h("div", { class: "row" }, h("button", { class: "btn", onclick: (ev) =>
            act(ev.target, "edit_caption", { edit_id: e.id, caption: caption.value }, "Caption saved") }, "Save caption")),
          h("label", {}, "Hook (first 2 s) and context line: changing them re-renders the clip"), hook, ctx,
          h("button", { class: "btn", onclick: (ev) => act(ev.target, "rerender",
            { edit_id: e.id, hook: hook.value, context_line: ctx.value }, "Will re-render on the next run") }, "Re-render with this text"),
          h("label", {}, "Post to"), ...picks,
          h("div", { class: "row" },
            h("button", { class: "btn primary", disabled: comp && !comp.passed, onclick: (ev) =>
              act(ev.target, "approve", { edit_id: e.id, account_ids: chosen(), caption: caption.value }, "Approved") }, "Approve"),
            h("button", { class: "btn good", disabled: comp && !comp.passed, onclick: (ev) =>
              act(ev.target, "approve", { edit_id: e.id, account_ids: chosen(), caption: caption.value, post_now: true },
                "Approved: posts go out on the next run") }, "Approve & post now")),
          h("label", {}, "Reject"), reason,
          h("button", { class: "btn danger", onclick: (ev) =>
            act(ev.target, "reject", { edit_id: e.id, reason: reason.value || "no reason" }, "Rejected") }, "Reject"))
        : h("div", {}, h("h3", {}, "Posts"), e.posts.map((p) => h("div", { class: "row" },
            pill(p.platform), pill(p.state, p.state === "posted" ? "ok" : p.state === "failed" ? "bad" : ""),
            p.state === "queued" && !p.post_now ? h("button", { class: "btn", onclick: (ev) =>
              act(ev.target, "post_now", { post_id: p.id }, "Released") }, "Post now") : null,
            p.state === "queued" ? h("button", { class: "btn danger", onclick: (ev) =>
              act(ev.target, "cancel_post", { post_id: p.id }, "Cancelled") }, "Cancel") : null))))));
}

pages.posts = async (main) => {
  const d = await view("posts");
  if (!d.length) { main.append(h("div", { class: "card muted" }, "Nothing posted yet.")); return; }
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
    const crStatus = h("select", {}, ["pending", "approved", "rejected", "not_submitted"].map((s) =>
      h("option", { value: s, selected: s === p.cr_status }, s)));
    const earn = h("input", { type: "number", step: "0.01", placeholder: "Earnings $", value: p.earnings_cents ? p.earnings_cents / 100 : "" });
    main.append(h("div", { class: "card" },
      h("div", { class: "row between" }, h("b", {}, p.campaign_title || p.campaign_id),
        pill(p.state, p.state === "posted" ? "ok" : ["failed", "unknown"].includes(p.state) ? "bad" : "")),
      h("div", { class: "muted small" }, `${p.platform} ${p.username || ""} · ${when(p.posted_at || p.queued_at)}` +
        (p.views ? ` · ${p.views.toLocaleString()} views` : "")),
      due ? cd : null,
      p.platform_post_url ? h("div", { class: "row" },
        h("button", { class: "btn primary", onclick: () => navigator.clipboard.writeText(p.platform_post_url).then(() => toast("Link copied", "ok")) }, "Copy post link"),
        h("a", { class: "btn", href: p.campaign_url, target: "_blank", rel: "noopener" }, "Open campaign"),
        h("a", { class: "btn", href: p.platform_post_url, target: "_blank", rel: "noopener" }, "View post")) : null,
      due ? h("label", { class: "row" }, h("input", { type: "checkbox", onchange: (ev) =>
        act(ev.target, "submitted", { post_id: p.id }, "Marked as submitted") }), "I submitted it in Content Rewards") : null,
      p.state === "unknown" ? h("div", {}, h("p", { class: "small" },
        "PostPeer did not confirm this post. Check the account. Only if the video is NOT there:"),
        h("button", { class: "btn", onclick: (ev) => confirm("You checked and the post is NOT live?") &&
          act(ev.target, "retry_post", { post_id: p.id, confirmed_not_live: true }, "Will retry") }, "It's not live, retry")) : null,
      p.state === "failed" ? h("div", {}, h("div", { class: "small muted" }, p.error || ""),
        h("button", { class: "btn", onclick: (ev) => act(ev.target, "retry_post", { post_id: p.id }, "Will retry") }, "Retry")) : null,
      p.state === "posted" ? h("div", { class: "row" }, crStatus, earn,
        h("button", { class: "btn", onclick: (ev) => act(ev.target, "post_result", { post_id: p.id, cr_status: crStatus.value,
          ...(earn.value ? { earnings_cents: Math.round(Number(earn.value) * 100) } : {}) }, "Saved") }, "Save result")) : null));
  }
};

pages.campaigns = async (main) => {
  const d = await view("campaigns");
  const q = h("input", { placeholder: "Search title or org" });
  const state = h("select", {}, ["all", "joined", "shortlisted", "new", "ignored"].map((s) => h("option", { value: s }, s)));
  const list = h("div");
  const draw = () => {
    const t = q.value.toLowerCase();
    list.replaceChildren(...d.filter((c) => (state.value === "all" || c.owner_state === state.value) &&
      (!t || (c.title + " " + (c.org || "")).toLowerCase().includes(t))).slice(0, 150).map(campaignCard));
  };
  q.oninput = draw; state.onchange = draw;
  main.append(h("div", { class: "row" }, q, state), list); draw();
};

function campaignCard(c) {
  return h("div", { class: "card" },
    h("div", { class: "row between" }, h("a", { href: `#/campaign/${c.id}` }, h("b", {}, c.title)),
      pill(c.score === null ? "no score" : `score ${c.score.toFixed(1)}`, c.eligible === false ? "bad" : "")),
    h("div", { class: "muted small" }, [c.org, c.category, c.pay_type, (c.platforms || []).join(", ")].filter(Boolean).join(" · ")),
    h("div", { class: "small" }, `Rate ${money(c.rate)}/1K · max ${money(c.max_payout)} · budget left ${money(c.budget_left)} of ${money(c.budget)}` +
      (c.runway_days ? ` · runway ${Math.round(c.runway_days)} d` : "") + (c.creators ? ` · ${c.creators} creators` : "")),
    (c.why || []).length ? h("div", { class: "small muted" }, c.why.join("; ")) : null,
    h("div", { class: "row" }, pill(c.owner_state, c.owner_state === "joined" ? "ok" : ""), c.has_rules ? pill("rules stored") : null,
      ...["shortlisted", "joined", "ignored"].filter((s) => s !== c.owner_state).map((s) =>
        h("button", { class: "btn", onclick: (ev) => act(ev.target, "campaign_state", { campaign_id: c.id, state: s }, "Saved") },
          s === "joined" ? "I joined" : s === "shortlisted" ? "Shortlist" : "Ignore")),
      h("a", { class: "btn", href: c.url, target: "_blank", rel: "noopener" }, "Open")));
}

pages.campaign = async (main, id) => {
  const d = await view("campaign", id);
  const c = d.campaign, r = d.rules;
  const paste = h("textarea", { rows: 6, placeholder: "Paste the brief, rules page text and requirements here" });
  const json = h("textarea", { rows: 16, class: "mono" }, r ? JSON.stringify(r.checklist, null, 2) : "");
  main.append(
    h("h1", {}, c.title), h("div", { class: "muted" }, `${c.org || ""} · ${c.status || ""} · `, h("a", { href: c.url, target: "_blank", rel: "noopener" }, "Content Rewards page")),
    d.renewal ? h("div", { class: "card" }, h("b", {}, "Looks like a renewal of: " + d.renewal.title),
      h("button", { class: "btn", onclick: (ev) => act(ev.target, "rules_reuse", { campaign_id: id, from_campaign_id: d.renewal.campaign_id }, "Rules copied; check them") }, "Reuse its rules")) : null,
    d.watched_pages.some((p) => p.changed) ? h("div", { class: "card" }, pill("Rules page changed", "warn"),
      d.watched_pages.filter((p) => p.changed).map((p) => h("div", { class: "small" }, h("a", { href: p.url, target: "_blank", rel: "noopener" }, p.url)))) : null,
    h("h2", {}, "Rules"),
    r ? h("div", { class: "card" },
      h("div", { class: "row" }, pill(`read by ${r.parsed_by}`), pill(r.owner_confirmed ? "confirmed by you" : "not confirmed", r.owner_confirmed ? "ok" : "warn")),
      h("ul", {}, r.summary.map((s) => h("li", { class: "small" }, s))),
      (r.checklist.unclear || []).length ? h("div", {}, h("b", {}, "Unclear, please check:"), h("ul", {}, r.checklist.unclear.map((u) => h("li", { class: "small" }, u)))) : null,
      !r.owner_confirmed ? h("button", { class: "btn primary", onclick: (ev) => act(ev.target, "rules_confirm", { campaign_id: id }, "Confirmed") }, "These rules are right") : null)
      : h("div", { class: "card muted" }, "No rules yet. Paste them below."),
    h("div", { class: "card" }, h("label", {}, "Paste rules text (added to what is stored, then read again)"), paste,
      h("button", { class: "btn", onclick: (ev) => act(ev.target, "rules_paste", { campaign_id: id, text: paste.value }, "Rules read") }, "Read these rules")),
    r ? h("details", { class: "card" }, h("summary", {}, "Edit the checklist (advanced)"), json,
      h("button", { class: "btn", onclick: (ev) => { let v; try { v = JSON.parse(json.value); } catch { toast("That is not valid JSON", "bad"); return; }
        act(ev.target, "rules_save", { campaign_id: id, checklist: v }, "Checklist saved and confirmed"); } }, "Save checklist")) : null,
    h("h2", {}, "Sources"),
    d.sources.length ? d.sources.map((s) => h("div", { class: "card" },
      h("div", { class: "row between" }, h("a", { href: s.url, target: "_blank", rel: "noopener" }, `${s.platform} · ${s.channel}`), pill(s.status, s.status === "rejected" ? "bad" : "")),
      h("div", { class: "small" }, s.title), h("div", { class: "muted small" }, `${when(s.published_at)} · ${Math.round((s.duration_s || 0) / 60)} min`),
      ...Object.entries(s.detail || {}).filter(([k]) => k.endsWith("_check") || k === "rejected").map(([, v]) => pill(String(v), "warn")),
      s.moments.length ? h("table", { class: "table" }, s.moments.map((m) => h("tr", {},
        h("td", {}, pill(m.status, m.status === "selected" ? "ok" : "")), h("td", {}, `${Math.round(m.start_s)}s`),
        h("td", {}, h("b", {}, m.hook || ""), h("div", { class: "muted small" }, m.reason || ""))))) : null))
      : h("div", { class: "card muted" }, "No sources found yet."));
};

pages.more = async (main) => {
  main.append(h("div", { class: "card" }, h("a", { href: "#/accounts" }, "Accounts and audience %")),
    h("div", { class: "card" }, h("a", { href: "#/results" }, "Results and earnings")),
    h("div", { class: "card" }, h("a", { href: "#/settings" }, "Settings and logs")),
    !LOCAL ? h("button", { class: "btn", onclick: async () => { await sb.auth.signOut(); location.reload(); } }, "Sign out") : null);
};

pages.accounts = async (main) => {
  const d = await view("accounts");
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
  const table = (rows, cols) => rows.length ? h("table", { class: "table" }, h("tr", {}, cols.map((c) => h("th", {}, c[0]))),
    rows.map((r) => h("tr", {}, cols.map((c) => h("td", {}, c[2] ? c[2](r[c[1]]) : r[c[1]] ?? ""))))) : h("div", { class: "muted" }, "No posts yet.");
  main.append(h("h2", {}, "Per campaign"), h("div", { class: "card" }, table(d.per_campaign,
      [["Campaign", "title"], ["Posts", "posts"], ["Approved", "approved"], ["Views", "views"], ["Earned", "earnings", money]])),
    h("h2", {}, "Per streamer"), h("div", { class: "card" }, table(d.per_streamer,
      [["Streamer", "streamer"], ["Posts", "posts"], ["Views", "views"], ["Earned", "earnings", money]])),
    h("h2", {}, "Why clips were rejected"), h("div", { class: "card" }, table(d.reject_reasons, [["Reason", "reject_reason"], ["Times", "n"]])));
};

pages.settings = async (main) => {
  const d = await view("logs");
  const s = d.settings;
  const cap = h("input", { type: "number", step: "0.1", min: 0, max: 5, value: s.claude_daily_cap_usd });
  const ah = s.active_hours || { start: 9, end: 23, tz: "Europe/Stockholm" };
  const start = h("input", { type: "number", min: 0, max: 23, value: ah.start });
  const end = h("input", { type: "number", min: 1, max: 24, value: ah.end });
  const auto = h("input", { type: "checkbox", checked: !!s.auto_post_active_hours });
  main.append(h("h2", {}, "Settings"), h("div", { class: "card" },
    h("label", {}, "Claude spend cap per day ($)"), cap,
    h("button", { class: "btn", onclick: (ev) => act(ev.target, "setting", { key: "claude_daily_cap_usd", value: Number(cap.value) }, "Saved") }, "Save cap"),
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
  const tab = { campaign: "campaigns", accounts: "more", results: "more", settings: "more" }[name] || name;
  document.querySelectorAll("#tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === tab));
  const main = $("#main");
  const fresh = h("div");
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
}
start();
