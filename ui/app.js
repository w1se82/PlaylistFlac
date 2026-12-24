"use strict";
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (sec) => sec ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}` : "?";
// enkelvoud of meervoud, in de taal van de interface: plural(3, "bron", "bronnen")
const plural = (n, one, many) => `${n} ${n === 1 ? t(one) : t(many)}`;
const EQ = '<span class="eq live" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>';
const PORTS = Array.from({ length: 10 }, (_, i) => 47821 + i);
// Mac of Windows: alleen voor de teksten (mappen, starten, Python)
const MAC = /Mac/i.test(navigator.platform || navigator.userAgent);
const LINUX = !MAC && /Linux/i.test(navigator.platform || navigator.userAgent) && !/Android/i.test(navigator.userAgent);
const SEP = MAC || LINUX ? "/" : "\\";

/* =====================================================================
   Los geopend (file://): de tool zoeken of starten, dan doorsturen.
   ===================================================================== */

function pingPort(port) {
  // een plaatje laden mag ook vanaf een los bestand; lukt het, dan draait de tool
  return new Promise((resolve) => {
    const img = new Image();
    const t = setTimeout(() => { img.src = ""; resolve(false); }, 700);
    img.onload = () => { clearTimeout(t); resolve(true); };
    img.onerror = () => { clearTimeout(t); resolve(false); };
    img.src = `http://localhost:${port}/ping.gif?${Date.now()}`;
  });
}
async function findServer() {
  const hits = await Promise.all(PORTS.map(pingPort));
  const i = hits.indexOf(true);
  return i < 0 ? null : PORTS[i];
}

async function launcher() {
  const box = $("#launch");
  box.hidden = false;
  const show = (title, text, extra = "") => {
    box.innerHTML = `<div class="empty">${EQ}<h1>${title}</h1><p>${text}</p>${extra}</div>`;
  };
  show(t("PlaylistFlac zoeken..."), t("Even kijken of hij al draait."));
  let port = await findServer();
  if (port) { location.replace(`http://localhost:${port}/`); return; }

  const startBtn = `<div class="actions"><button class="btn primary" id="go">${t("PlaylistFlac starten")}</button></div>`;
  show(t("PlaylistFlac starten..."), t("Je browser vraagt misschien of hij PlaylistFlac mag openen. Kies Openen; met Altijd toestaan hoeft dat voortaan niet meer."), startBtn);
  const go = () => { location.href = "playlistflac://start"; };
  $("#go").onclick = go;
  go();

  const t0 = Date.now();
  let helped = false;
  while (Date.now() - t0 < 120000) {
    await new Promise((r) => setTimeout(r, 1000));
    port = await findServer();
    if (port) { location.replace(`http://localhost:${port}/`); return; }
    if (!helped && Date.now() - t0 > 7000) {
      helped = true;
      show(t("Gebeurt er niets?"), t("De allereerste keer kan deze pagina PlaylistFlac nog niet zelf starten. Dubbelklik dan eenmalig op <code>{file}</code> in de map van PlaylistFlac. Daarna start deze pagina hem voortaan vanzelf.", { file: MAC ? "app/Start.command" : LINUX ? "app/Start.sh" : "app\\Start.cmd" }), startBtn);
      $("#go").onclick = go;
    }
  }
}

/* =====================================================================
   De app zelf (geserveerd door PlaylistFlac op localhost).
   ===================================================================== */

const S = {
  app: null,        // /api/state
  current: null,    // index van de open playlist
  view: null,       // /api/playlist
  counts: {},       // index -> aantal te doen (voor de zijbalk)
  sel: {},          // uri -> Set(labels) voor de open playlist
  selByKey: {},
  wasRunning: false,
  dismissed: null,  // starttijd van een weggeklikte taakmelding
  polling: false,
};

async function api(path, body) {
  // index.html?demo: verzonnen playlists, geen server nodig (ui/demo.js)
  if (window.demoApi) return window.demoApi(path, body);
  const opt = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  const r = await fetch(path, opt);
  let data = null;
  try { data = await r.json(); } catch { /* leeg */ }
  if (!r.ok) throw new Error((data && data.error) || `Fout ${r.status}`);
  return data;
}

// updateknop: kijkt bij het starten op GitHub; een klik werkt bij en herstart de tool
const UPD = { latest: null };
async function checkUpdate(byClick) {
  const b = $("#upd");
  b.disabled = true;
  if (byClick) b.textContent = t("Controleren...");
  try {
    const u = await api("/api/update");
    UPD.latest = u.newer ? u.latest : null;
    b.classList.toggle("new", !!u.newer);
    b.textContent = u.newer ? t("Bijwerken naar {v}", { v: u.latest }) : byClick ? t("Je hebt de nieuwste versie") : t("Controleren op updates");
  } catch {
    b.textContent = byClick ? t("Controleren mislukt, opnieuw?") : t("Controleren op updates");
  }
  b.disabled = false;
}
async function installUpdate() {
  const b = $("#upd");
  const from = S.app.version;
  b.disabled = true;
  b.textContent = t("Bijwerken...");
  try {
    await api("/api/update", {});
  } catch (e) {
    b.textContent = e.message;
    b.disabled = false;
    return;
  }
  b.textContent = t("Opnieuw starten...");
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const st = await api("/api/state");
      if (st.version !== from) { location.reload(); return; }
    } catch { /* de nieuwe versie start nog */ }
  }
  b.textContent = t("Start PlaylistFlac opnieuw");
}
$("#upd").onclick = () => (UPD.latest ? installUpdate() : checkUpdate(true));

async function boot() {
  try {
    S.app = await api("/api/state");
  } catch {
    translateDom();
    $("#app").hidden = false;
    rescueAnalyse(), $("#main").innerHTML = `<div class="empty"><h1>${t("PlaylistFlac draait niet")}</h1><p>${t("Open index.html opnieuw om hem te starten.")}</p></div>`;
    return;
  }
  // de taal die de server kiest (instelling, of die van je browser); dan pas de vaste teksten vertalen
  setLang(S.app.lang);
  translateDom();
  renderLangPick();
  $("#app").hidden = false;
  renderRail();
  checkUpdate(false);
  if (!S.app.setup.ready) { renderEmpty(); openOnboarding(); return; }
  if (!S.app.playlists.length) { renderEmpty(); poll(); return; }
  const start = S.app.task && S.app.running ? S.app.task.index : 0;
  await openPlaylist(start ?? 0);
  poll();
  // tellers in de zijbalk vullen voor de andere playlists
  for (const p of S.app.playlists) {
    if (p.index === S.current) continue;
    try {
      const v = await api(`/api/playlist?i=${p.index}`);
      S.counts[p.index] = v.counts.kiezen + v.counts.zoeken;
      p.name = v.name; p.cover = v.cover;
      renderRail();
    } catch { /* dan geen teller */ }
  }
  // het getal bij Analyseren in de zijbalk
  if ((S.app.setup.analyse || {}).installed) await loadAnaOverzicht();
}

/* ---------- zijbalk ---------- */

function renderRail() {
  $("#lists").innerHTML = S.app.playlists.map((p) => {
    const n = S.counts[p.index];
    const img = p.cover ? `<img src="${esc(p.cover)}" alt="">` : `<span class="ph" aria-hidden="true">${esc((p.name || "?")[0])}</span>`;
    const badge = n === undefined ? "" : `<span class="badge ${n ? "" : "zero"}" title="${t("{n} te doen", { n })}">${n}</span>`;
    return `<li><button class="pl" data-i="${p.index}" aria-current="${p.index === S.current}">${img}<span class="nm">${esc(p.name || t("Laden..."))}</span>${badge}</button></li>`;
  }).join("");
  const u = S.app.setup.user;
  $("#who").textContent = u ? `Soulseek: ${u}` : "";
  if (S.app.version) $("#ver").textContent = `PlaylistFlac ${S.app.version}`;
  $("#logo-eq").classList.toggle("live", !!S.app.running);
  $("#ana-nav").setAttribute("aria-current", S.screen === "analyse");
  const nAna = S.anaOv ? S.anaOv.reduce((n, p) => n + anaMissing(p.anaDoen), 0) : 0;
  $("#ana-nav-n").hidden = !nAna; $("#ana-nav-n").textContent = nAna;
  $("#ana-nav-n").title = t("{n} tracks nog niet geanalyseerd", { n: nAna });
  $("#ana-nav-n").className = "badge" + (nAna ? "" : " zero");
}
$("#ana-nav").onclick = () => openAnalyse(null);
$("#lists").addEventListener("click", (e) => {
  const b = e.target.closest(".pl");
  if (b) openPlaylist(+b.dataset.i);
});

/* ---------- playlist laden ---------- */

// wat er vanzelf aangevinkt staat: wat je al hebt, anders de aanrader
function defaultSel(t) {
  const disk = t.groups.filter((g) => g.disk).map((g) => g.label);
  return new Set(disk.length ? disk : [t.groups[0].label]);
}

// andere soort aanrader voor deze playlist; wat je zelf hebt aangevinkt blijft staan
$("#main").addEventListener("change", async (e) => {
  if (e.target.id !== "pl-soort") return;
  const v = S.view;
  try {
    await api("/api/playlist/soort", { index: v.index, soort: e.target.value });
    for (const x of v.tracks) {
      if (x.status !== "kiezen" || !S.sel[x.uri]) continue;
      if ([...S.sel[x.uri]].sort().join("|") === [...defaultSel(x)].sort().join("|")) delete S.sel[x.uri];
    }
    await openPlaylist(v.index);
  } catch (err) { alert(err.message); }
});

async function openPlaylist(i, refresh = false) {
  if (S.view) S.selByKey[S.view.key] = S.sel;
  S.current = i;
  S.screen = "playlist";
  renderRail();
  if (!S.view || S.view.index !== i) rescueAnalyse(), $("#main").innerHTML = `<div class="empty">${EQ}<h1>${t("Ophalen bij Spotify...")}</h1></div>`;
  try {
    S.view = await api(`/api/playlist?i=${i}${refresh ? "&ververs=1" : ""}`);
  } catch (e) {
    S.view = null;
    rescueAnalyse(), $("#main").innerHTML = `<div class="empty"><h1>${t("Deze playlist lukt niet")}</h1><p class="error">${esc(e.message)}</p>
      <div class="actions"><button class="btn" data-act="retry">${t("Opnieuw proberen")}</button><button class="btn quiet" data-act="remove">${t("Uit de lijst halen")}</button></div></div>`;
    $("#bar").hidden = true;
    return;
  }
  const p = S.app.playlists.find((x) => x.index === i);
  if (p) { p.name = S.view.name; p.cover = S.view.cover; }
  S.counts[i] = S.view.counts.kiezen + S.view.counts.zoeken;
  S.sel = S.selByKey[S.view.key] || {};
  // standaard staat de aanrader aangevinkt, of bij opnieuw kiezen wat je al hebt
  for (const t of S.view.tracks) {
    if (t.status === "kiezen" && !S.sel[t.uri]) S.sel[t.uri] = defaultSel(t);
    if (t.status !== "kiezen") delete S.sel[t.uri];
  }
  renderRail();
  render();
}

/* ---------- hoofdscherm ---------- */

// nummers die je opnieuw kiest terwijl de oude versie er nog is (en die niet net bezig zijn)
const hadTracks = (v) => v.tracks.filter((x) => x.had && x.status !== "wachtrij");
const keepBtn = (x) => x.had ? `<button class="btn quiet" data-act="keep" data-uri="${esc(x.uri)}">${t("Oude houden")}</button>` : "";

function render() {
  if (S.screen === "analyse") return renderAnaScreen();
  const v = S.view;
  if (!v) return;
  const c = v.counts;
  const busy = S.app.running;
  const by = (st) => v.tracks.filter((t) => t.status === st);
  const had = hadTracks(v);
  const cover = v.cover ? `<img class="cover" src="${esc(v.cover)}" alt="">` : `<div class="cover"></div>`;
  const glow = v.cover ? `<img src="${esc(v.cover)}" alt="">` : "";
  const stat = (n, label, cls = "") => n ? `<span class="stat ${cls}"><b>${n}</b>${t(label)}</span>` : "";

  let html = `<div class="stage"><div class="glow" aria-hidden="true">${glow}</div>
    <header class="head">${cover}<div>
      <h1>${esc(v.name)}</h1>
      <div class="stats">
        <span class="stat"><b>${c.total}</b>${t("op Spotify")}</span>
        ${stat(c.binnen, "binnen", "ok")}${stat(c.kiezen, "klaar om te kiezen", "hot")}${stat(c.zoeken, "nog niet gezocht", "hot")}${stat(c.wachtrij, "in de wachtrij", "hot")}
        ${stat(c.nietgevonden, "niet gevonden")}${stat(c.overgeslagen, "overgeslagen")}<span id="ana-stat"></span>
      </div>
      ${limitNotice(v)}
      <label class="soort"><span>${t("Aanrader")}</span><select id="pl-soort">
        <option value="dj">${t("Dj-versies (extended eerst)")}</option>
        <option value="origineel" ${v.soort === "origineel" ? "selected" : ""}>${t("Origineel, zoals op Spotify")}</option></select></label>
      <div class="actions">
        ${c.zoeken ? `<button class="btn primary" data-act="search-new">${t(busy ? "In de wachtrij: zoek {n}" : "Zoek {n} op Soulseek", { n: plural(c.zoeken, "nieuw nummer", "nieuwe nummers") })}</button>` : ""}
        <button class="btn" data-act="ana-open">${t("Analyseren")}</button>
        <button class="btn" data-act="open">${t("Map openen")}</button>
        ${c.binnen ? `<button class="btn quiet" data-act="redo-all">${t("Alles opnieuw kiezen")}</button>` : ""}
        ${had.length ? `<button class="btn quiet" data-act="keep-all">${had.length === 1 ? t("Houd de versie die ik had") : t("Houd de {n} versies die ik had", { n: had.length })}</button>` : ""}
        <button class="btn quiet" data-act="refresh">${t("Opnieuw ophalen")}</button>
        <button class="btn quiet" data-act="remove">${t("Uit de lijst halen")}</button>
      </div>
    </div></header></div>
    <div id="task"></div>`;

  const wacht = by("wachtrij");
  if (wacht.length) {
    html += `<section><h2>${t("In de wachtrij")} <span class="num">${wacht.length}</span></h2>
      <p class="hint">${t("Deze nummers komen aan de beurt zodra wat ervoor staat klaar is.")}</p>
      <div class="rows">${wacht.map((x) => row(x, `<span class="v" style="color:var(--cyan)">${t(x.versie === "downloaden" ? "wordt gedownload" : "wordt gezocht")}</span>`)).join("")}</div></section>`;
  }
  const kiezen = by("kiezen");
  if (kiezen.length) {
    html += `<section><h2>${t("Kies je versies")} <span class="num">${kiezen.length}</span></h2>
      <p class="hint">${t("De aanrader staat al aangevinkt. Klik versies aan of uit; meerdere per nummer mag.")}</p>
      <div class="legend"><span><i class="k-sel"></i>${t("gekozen")}</span><span><i class="k-spot"></i>${t("lengte op Spotify")}</span><span><b class="k-star">&#9733;</b>${t("aanrader")}</span></div>
      ${kiezen.map(trackBlock).join("")}</section>`;
  }
  const zoeken = by("zoeken");
  if (zoeken.length) {
    html += `<section><h2>${t("Nog niet gezocht")} <span class="num">${zoeken.length}</span></h2>
      <p class="hint">${t("Nieuw op de playlist. Zoeken laat per nummer zien welke versies er op Soulseek zijn.")}</p>
      <div class="rows">${zoeken.map((x) => row(x)).join("")}</div></section>`;
  }
  const niet = by("nietgevonden");
  if (niet.length) {
    html += `<section><h2>${t("Niet gevonden")} <span class="num">${niet.length}</span></h2>
      <p class="hint">${t("Op Soulseek komt en gaat het aanbod met wie er online is. Later opnieuw zoeken levert vaak nog wat op.")}</p>
      <div class="actions" style="margin-bottom:14px"><button class="btn" data-act="search-missing">${niet.length === 1 ? t("Dit nummer opnieuw zoeken") : t("Deze {n} opnieuw zoeken", { n: niet.length })}</button></div>
      <div class="rows">${niet.map((x) => row(x, "", `<span>${keepBtn(x)}<button class="btn quiet" data-act="skip" data-uri="${esc(x.uri)}">${t("Overslaan")}</button></span>`)).join("")}</div></section>`;
  }
  html += analyseBlock(v.analyse);
  const binnen = by("binnen");
  if (binnen.length) {
    html += `<section><details class="fold"><summary>${t("Binnen")} <span class="num">${binnen.length}</span></summary>
      <div class="rows">${binnen.map((x) => row(x, `<span class="v" title="${esc(x.bestand)}">${esc(tx(x.versie))}</span>`,
        `<button class="btn quiet" data-act="reset" data-uri="${esc(x.uri)}">${t("Opnieuw kiezen")}</button>`)).join("")}</div></details></section>`;
  }
  const over = by("overgeslagen");
  if (over.length) {
    html += `<section><details class="fold skipped"><summary>${t("Overgeslagen")} <span class="num">${over.length}</span></summary>
      <div class="rows">${over.map((x) => row(x, "", `<button class="btn quiet" data-act="reset" data-uri="${esc(x.uri)}">${t("Toch kiezen")}</button>`)).join("")}</div></details></section>`;
  }
  if (!kiezen.length && !zoeken.length && !niet.length && v.tracks.length) {
    html += `<section><h2>${t("Alles is binnen")}</h2><p class="hint">${t("Zet je nieuwe nummers op de playlist in Spotify, dan staan ze hier de volgende keer klaar.")}</p></section>`;
  }
  rescueAnalyse(), $("#main").innerHTML = html;
  placeAnalyse();
  renderAnaStat();
  renderTask();
  renderBar();
}

// Melding als Spotify maar 100 nummers gaf, met de weg naar de hele lijst.
function limitNotice(v) {
  if (!v.limited) return "";
  const sp = S.app.setup.spotify || {};
  if (sp.loggedIn) {
    return `<div class="limit"><p>${t("Je ziet de eerste 100 nummers. {note} Voor de rest: een CSV-export, zie README.nl.md.", { note: esc(v.note || t("De hele lijst ophalen via je Spotify-account lukte niet.")) })}</p></div>`;
  }
  return `<div class="limit"><p>${t("Spotify laat zonder koppeling maar de eerste 100 nummers zien. Met een Spotify-koppeling (vereist Premium) haal je de hele playlist op.")}</p>
    <button class="btn" data-act="spotify">${t(sp.app ? "Inloggen met Spotify" : "Spotify koppelen")}</button></div>`;
}

const PLAY = '<svg viewBox="0 0 14 14"><path d="M3 1.5v11l9-5.5z"/></svg>';
const PAUSE = '<svg viewBox="0 0 14 14"><path d="M3 1.5h3v11H3zM8 1.5h3v11H8z"/></svg>';
function playBtn(t) {
  return `<button class="play" data-act="play" data-src="${esc(t.preview || "")}" ${t.preview ? "" : "disabled"}
    aria-pressed="false" aria-label="${tr(t.preview ? "Fragment beluisteren" : "Geen fragment beschikbaar")}">${PLAY}</button>`;
}

function trackBlock(t) {
  const max = Math.max(t.length || 0, ...t.groups.map((g) => g.length || 0)) * 1.08 || 1;
  const minPct = Math.min(100, (60 / max) * 100);   // afstand tussen de minuutstreepjes
  const chosen = S.sel[t.uri] || new Set();
  const vers = t.groups.map((g, i) => {
    const on = chosen.has(g.label);
    const w = g.length ? (g.length / max) * 100 : 0;
    const tick = t.length ? `<span class="tick" style="left:${(t.length / max) * 100}%"></span>` : "";
    const src = g.disk ? `<b title="${esc(g.disk)}">${tr("al op schijf")}</b>` : `${plural(g.sources, "bron", "bronnen")}${g.free ? `, <b>${tr("{n} vrij", { n: g.free })}</b>` : ""}`;
    return `<button class="ver ${g.label ? "" : "plain"}" data-act="toggle" data-uri="${esc(t.uri)}" data-label="${esc(g.label)}"
        aria-pressed="${on}" title="${esc(g.example)}">
      <span class="box" aria-hidden="true"></span>
      <span class="vname">${esc(tx(g.display))}${i === 0 && g.sources ? `<span class="star" title="${tr("aanrader")}">&#9733;</span>` : ""}</span>
      <span class="lenbar" aria-hidden="true" style="--min:${minPct}%"><span class="slot"><span class="fill" style="width:${w}%"></span></span>${tick}${g.length ? `<span class="cap${t.length && Math.abs(g.length - t.length) <= 3 ? " same" : ""}" style="left:${w}%"></span>` : ""}</span>
      <span class="len">${fmt(g.length)}</span>
      <span class="src">${src}</span>
      <span class="q">${esc(g.quality)}</span>
    </button>`;
  }).join("");
  return `<article class="track">
    <div class="track-head">${playBtn(t)}
      <div><h3>${esc(t.base)}</h3><div class="by">${esc(t.artists || t.artist)}${t.version ? ` <span class="tag">${esc(t.version)}</span>` : ""}</div></div>
      <span class="spot" title="${tr("Lengte op Spotify")}">Spotify ${fmt(t.length)}</span>
    </div>
    <div class="versions">${vers}</div>
    <div class="track-foot">
      <button class="btn quiet" data-act="none" data-uri="${esc(t.uri)}">${tr("Niets aanvinken")}</button>
      <button class="btn quiet" data-act="skip" data-uri="${esc(t.uri)}">${tr("Overslaan")}</button>
      <button class="btn quiet" data-act="research" data-uri="${esc(t.uri)}">${tr("Opnieuw zoeken")}</button>
      ${keepBtn(t)}
    </div>
  </article>`;
}

// Sectie met de uitkomst van de laatste analyse: wat je moet nalopen bovenaan.
const ANA_KLEUR = { rood: "#ff5050", oranje: "#ff9a3d", geel: "#ffd23f", groen: "#3ddc84", blauw: "#4a8cff", violet: "#a070ff", magenta: "#ff4fd8" };
function analyseBlock(a) {
  if (!a || !a.tracks || !a.tracks.length) return "";
  const tracks = [].concat(a.tracks);
  const nalopen = (t) => [].concat(t.let_op || []).some((n) => n.niveau === 2);
  const one = (t) => {
    const notes = [].concat(t.let_op || []).sort((x, y) => y.niveau - x.niveau);
    const cues = [].concat(t.cues || []);
    const f = [];
    if (t.bpm) f.push(`<b>${Number(t.bpm).toFixed(Math.abs(t.bpm - Math.round(t.bpm)) > 0.001 ? 3 : 0)}</b> BPM`);
    if (t.key) f.push(`key <b>${esc(t.key)}</b>`);
    if (t.energy) f.push(`<span class="ana-dot" style="background:${ANA_KLEUR[t.kleur] || "var(--muted)"}"></span>energy <b>${t.energy}</b>`);
    if (cues.length) f.push(`<span title="${esc(cues.map(tx).join(", "))}"><b>${cues.length}</b> cues</span>`);
    return `<div class="ana-row${nalopen(t) ? " warn" : ""}">
      <div class="ana-top"><span class="n" title="${esc(t.bestand)}">${esc(t.bestand.replace(/\.[^.]+$/, ""))}</span>${f.map((x) => `<span class="f">${x}</span>`).join("")}</div>
      ${notes.length ? `<ul class="ana-notes">${notes.map((n) => `<li class="n${n.niveau}">${esc(tr(n.tekst))}</li>`).join("")}</ul>` : ""}
    </div>`;
  };
  const warn = tracks.filter(nalopen), rest = tracks.filter((t) => !nalopen(t));
  return `<section><details class="fold" id="ana-report"><summary>${t("Laatste analyse")} <span class="num">${tracks.length}</span>${warn.length ? ` <span class="ana-warn">${t("{n} om na te lopen", { n: warn.length })}</span>` : ""}</summary>
    <p class="ana-meta" style="margin-top:10px">${t("Zet in de voorkeuren van Traktor eerst het schrijven van tags naar bestanden uit, anders herschrijft hij je muziekbestanden. Dan in deze volgorde: eerst de map met bestanden in Traktor slepen, Traktor afsluiten zodat hij de collectie opslaat, en pas daarna de .nml importeren; anders raakt hij de covers kwijt. Kies bij het importeren <b>Playlist</b>, niet File, anders komen de cues niet binnen.")}</p>
    <p class="ana-meta">${t("Laatste analyse {datum}: {n} tracks", { datum: esc(a.datum || ""), n: tracks.length })}${warn.length ? `, <b style="color:var(--sun)">${t("{n} om na te lopen", { n: warn.length })}</b>` : t(", niets bijzonders")}. ${t("Geel = even controleren in Traktor of rekordbox, grijs = ter info.")}</p>
    ${warn.map(one).join("")}
    ${rest.length ? `<details class="fold" ${warn.length ? "" : "open"} style="margin-top:12px"><summary style="font-size:16px">${t("Zonder bijzonderheden")} <span class="num">${rest.length}</span></summary>${rest.map(one).join("")}</details>` : ""}
  </details></section>`;
}

function row(t, extra = "", action = "") {
  return `<div class="row">${playBtn(t)}
    <div class="t"><div>${esc(t.base)}${t.version ? ` <span class="tag">${esc(t.version)}</span>` : ""}</div><div class="by">${esc(t.artists || t.artist)}</div></div>
    ${extra || "<span></span>"}${action || "<span></span>"}</div>`;
}

function selectedPicks() {
  const picks = [];
  for (const [uri, set] of Object.entries(S.sel)) for (const label of set) picks.push({ uri, label });
  return picks;
}

function renderBar() {
  const v = S.view;
  const bar = $("#bar");
  if (!v || !v.counts.kiezen || S.screen === "analyse") { bar.hidden = true; return; }
  const picks = selectedPicks();
  const tracks = Object.values(S.sel).filter((s) => s.size).length;
  // wat al op schijf staat wordt niet opnieuw gedownload
  const onDisk = new Set(v.tracks.flatMap((x) => x.groups.filter((g) => g.disk).map((g) => x.uri + "|" + g.label)));
  const have = picks.filter((p) => onDisk.has(p.uri + "|" + p.label)).length, fresh = picks.length - have;
  bar.hidden = false;
  $("#bar-text").innerHTML = picks.length
    ? t("<b>{n}</b> {files} van {tracks} aangevinkt", { n: picks.length, files: t(picks.length === 1 ? "bestand" : "bestanden"), tracks: plural(tracks, "nummer", "nummers") }) + (have ? `, ${t("{n} al op schijf", { n: have })}` : "")
    : t("Nog niets aangevinkt");
  const b = $("#bar-btn");
  // loopt er al iets, dan gaat het achteraan in de wachtrij
  b.textContent = have && !fresh ? t("Keuze bewaren") : S.app.running || (S.app.queue || []).length
    ? t("In de wachtrij: {n}", { n: plural(fresh, "bestand", "bestanden") })
    : t("Download {n}", { n: plural(fresh, "bestand", "bestanden") });
  b.disabled = !picks.length;
}

/* ---------- taak (zoeken / downloaden) ---------- */

function renderTask() {
  const el = $("#task");
  if (!el) return;
  const t = S.app.task;
  const queue = S.app.queue || [];
  if ((!t || (t.state !== "bezig" && S.dismissed === t.started)) && !queue.length) { el.innerHTML = ""; return; }
  if (!t) { el.innerHTML = `<div class="task live">${queueBlock(queue, false)}</div>`; return; }
  const running = t.state === "bezig";
  const total = t.total || 0, done = t.done || 0;
  let title, now = "";
  if (t.type === "zoeken") {
    if (t.phase === "inloggen") title = tr("Inloggen op Soulseek");
    else if (t.phase === "zoeken") title = tr("Zoeken: {done} van {total} klaar", { done, total });
    else title = tr("Verbinden met Soulseek");
    if (t.current) now = tr("Nu: {x}", { x: t.current });
  } else if (t.type === "installeren") {
    title = tr("Analyse installeren: stap {i} van {n}", { i: Math.min(total, done + 1), n: total });
  } else if (t.phase === "wav") {
    title = tr("AIFF maken: {done} van {total} klaar", { done, total });
    if (t.current) now = tr("Nu: {x}", { x: t.current });
  } else if (t.type === "wav") {
    title = tr("rekordbox-export voorbereiden");
  } else if (t.type === "covers") {
    title = total ? tr("Coverart: {done} van {total} klaar", { done, total }) : tr("Coverart voorbereiden");
    if (t.current) now = tr("Nu: {x}", { x: t.current });
  } else if (t.type === "analyseren") {
    title = total ? tr("Analyseren: {done} van {total} klaar", { done, total }) : tr("Analyse voorbereiden");
    if (t.current) now = tr("Nu: {x}", { x: t.current });
  } else {
    title = t.phase === "downloaden" ? tr("Downloaden: {done} van {total} binnen", { done, total }) : tr("Verbinden met Soulseek");
    if (t.round > 1) title += tr(", poging {n}", { n: t.round });
  }
  const doneTitle = { zoeken: "Zoeken klaar", downloaden: "Downloaden klaar", installeren: "Analyse geïnstalleerd", analyseren: "Analyse klaar", wav: "AIFF voor rekordbox klaar", covers: "Coverart klaar" };
  if (!running) title = tr(t.state === "klaar" ? (doneTitle[t.type] || "Klaar")
                     : t.state === "gestopt" ? "Gestopt" : "Er ging iets mis");
  if (S.view && t.index !== S.view.index && t.name && t.type !== "installeren" && t.type !== "wav") title += ` (${t.name})`;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const busyBar = running && !(t.phase === "zoeken" || t.phase === "downloaden" || (t.phase === "analyseren" && total) || (t.phase === "wav" && total) || (t.phase === "covers" && total) || t.type === "installeren");
  const file = running && t.type === "downloaden" && t.file && t.file.title
    ? `<div class="file"><span>${esc(t.file.title)}</span><span class="num">${esc(t.file.status || "")}</span>
        <div class="meter"><i style="width:${Math.min(100, t.file.pct || 0)}%"></i></div></div>` : "";
  // het log blijft meescrollen, tenzij je zelf omhoog hebt gescrold om iets terug te lezen
  const old = el.querySelector(".log");
  const follow = !old || old.scrollTop + old.clientHeight >= old.scrollHeight - 12;
  const keep = old ? old.scrollTop : 0;
  const lines = (t.log || []).map((l) => {
    // groen of rood, in beide talen (de server schrijft het log in de taal van de interface)
    const cls = /\b(Binnen|Geanalyseerd|Ingelogd|bereikbaar|klaar|Done|Analysed|Logged in|reachable|ready)\b/.test(l) ? "ok"
      : /\b(Mislukt|Niet gelukt|niet bereikbaar|gestopt|afgebroken|reageerde|Failed|not reachable|stopped|aborted|did not respond)\b/i.test(l) ? "bad" : "";
    return cls ? `<span class="${cls}">${esc(l)}</span>` : esc(l);
  }).join("\n");
  const foot = running
    ? `<span></span><span class="actions">${queue.length ? `<button class="btn quiet" data-act="cancel-all">${tr("Alles stoppen")}</button>` : ""}<button class="btn" data-act="cancel">${tr("Stoppen")}</button></span>`
    : `<span></span><span class="actions">${t.type === "analyseren" && t.state === "klaar" ? `<button class="btn" data-act="export-dir">${tr("Exportmap openen")}</button>` : ""}${t.type === "wav" && t.state === "klaar" ? `<button class="btn" data-act="wav-xml">${tr("XML tonen")}</button>` : ""}<button class="btn quiet" data-act="dismiss">${tr("Sluiten")}</button></span>`;
  el.innerHTML = `<div class="task ${running ? "live" : t.state === "klaar" ? "done" : "err"}" role="status">
    <div class="task-top">${running ? EQ : ""}<h2>${esc(title)}</h2><span class="clock" id="clock"></span></div>
    ${running ? `<p class="now">${esc(now)}</p><div class="meter ${busyBar ? "busy" : ""}"><i style="${busyBar ? "" : `width:${pct}%`}"></i></div>${file}`
              : `<p class="msg ${t.state === "fout" ? "error" : ""}">${esc(t.message || "")}</p>`}
    <p class="log-title">${tr("Wat er gebeurt")}</p>
    <div class="log" aria-live="off">${lines || tr("Nog niets.")}</div>
    ${queueBlock(queue, running)}
    <div class="task-foot">${foot}</div>
  </div>`;
  const log = el.querySelector(".log");
  log.scrollTop = follow ? log.scrollHeight : keep;
  tickClock();
}

function queueBlock(queue, running) {
  if (!queue.length) return "";
  const what = (q) => q.type === "downloaden" ? plural(q.count, "bestand downloaden", "bestanden downloaden")
    : q.type === "analyseren" ? t("analyseren en exporteren") : q.type === "installeren" ? t("installeren") : q.type === "wav" ? t("AIFF voor rekordbox maken")
    : plural(q.count, "nummer zoeken", "nummers zoeken");
  return `<div class="queue"><p class="log-title">${t(running ? "Hierna in de wachtrij" : "In de wachtrij")}</p><ol>
    ${queue.map((q, i) => `<li><span><span class="n">${i + 1}</span><b>${esc(tx(q.name))}</b>: ${what(q)}</span>
      <button class="btn quiet" data-act="unqueue" data-id="${q.id}">${t("Uit wachtrij")}</button></li>`).join("")}</ol></div>`;
}

function tickClock() {
  const c = document.getElementById("clock");
  const t = S.app && S.app.task;
  if (!c || !t || !t.started) return;
  if (t.state !== "bezig") { c.textContent = ""; return; }
  const s = Math.max(0, Math.round((Date.now() - new Date(t.started)) / 1000));
  c.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
setInterval(tickClock, 1000);

async function poll() {
  // altijd maar een lus: een nieuwe aanroep vervangt de geplande
  clearTimeout(S.pollTimer);
  if (S.polling) return;
  S.polling = true;
  try {
    S.app = await api("/api/state");
  } catch {
    S.polling = false;
    const el = $("#task");
    if (el) el.innerHTML = `<div class="task err"><div class="task-top"><h2>${t("Geen verbinding met PlaylistFlac")}</h2></div><p class="msg">${t("Is het venster van PlaylistFlac gesloten? Open index.html opnieuw.")}</p></div>`;
    S.pollTimer = setTimeout(poll, 3000);
    return;
  }
  if (S.spWaiting) {
    const sp = S.app.setup.spotify || {};
    renderSpStatus();
    if (sp.loggedIn || (sp.login && sp.login.state === "fout")) {
      S.spWaiting = false;
      // net gekoppeld: de open playlist opnieuw ophalen, nu met de hele lijst
      if (sp.loggedIn && S.view) await openPlaylist(S.current, true);
    }
  }
  const running = S.app.running;
  // met een wachtrij kan taak 1 klaar zijn en taak 2 al lopen: let op de starttijd
  const started = S.app.task && S.app.task.started;
  const switched = S.lastStarted && started && started !== S.lastStarted;
  S.lastStarted = started || S.lastStarted;
  if (switched) {
    if (S.screen === "analyse") await loadAnaOverzicht();
    else if (S.view) await openPlaylist(S.current);
    for (const p of S.app.playlists) {
      if (p.index === S.current) continue;
      try { const v = await api(`/api/playlist?i=${p.index}`); S.counts[p.index] = v.counts.kiezen + v.counts.zoeken; } catch {}
    }
    renderRail(); render();
  } else if (S.wasRunning && !running) {
    // taak net klaar: lijst en tellers opnieuw laden
    const i = S.app.task ? S.app.task.index : S.current;
    if (S.screen === "analyse" || ((S.app.setup.analyse || {}).installed && S.anaOv)) await loadAnaOverzicht();
    if (i === S.current && S.screen !== "analyse") await openPlaylist(S.current);
    else {
      try { const v = await api(`/api/playlist?i=${i}`); S.counts[i] = v.counts.kiezen + v.counts.zoeken; } catch {}
      renderRail(); render();
    }
  } else if (S.wasRunning !== running) {
    renderRail(); render();
  } else {
    renderTask(); renderBar();
  }
  // venster open terwijl Python of de analyse geinstalleerd wordt: bijwerken
  if (S.screen === "analyse" && !(S.app.setup.analyse || {}).installed && !$("#ana-setup").hidden) renderAnalyse();
  S.wasRunning = running;
  S.polling = false;
  S.pollTimer = setTimeout(poll, running ? 700 : S.spWaiting ? 1000 : 4000);
}

/* ---------- acties ---------- */

$("#main").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const act = b.dataset.act, uri = b.dataset.uri, v = S.view;
  try {
    if (act === "toggle") {
      const set = S.sel[uri] || (S.sel[uri] = new Set());
      set.has(b.dataset.label) ? set.delete(b.dataset.label) : set.add(b.dataset.label);
      b.setAttribute("aria-pressed", set.has(b.dataset.label));
      renderBar();
    } else if (act === "none") {
      S.sel[uri] = new Set();
      b.closest(".track").querySelectorAll(".ver").forEach((x) => x.setAttribute("aria-pressed", "false"));
      renderBar();
    } else if (act === "play") {
      togglePlay(b);
    } else if (act === "search-new") {
      await startSearch(v.tracks.filter((t) => t.status === "zoeken").map((t) => t.uri));
    } else if (act === "search-missing") {
      await startSearch(v.tracks.filter((t) => t.status === "nietgevonden").map((t) => t.uri));
    } else if (act === "research") {
      await startSearch([uri]);
    } else if (act === "skip" || act === "reset") {
      await api("/api/choice", { index: v.index, uri, action: act === "skip" ? "overslaan" : "terug" });
      await openPlaylist(v.index);
    } else if (act === "redo-all") {
      // opnieuw zoeken hoort erbij: de bronnen van de vorige keer zijn vaak offline
      const uris = v.tracks.filter((x) => x.status === "binnen").map((x) => x.uri);
      if (!uris.length) return;
      if (!confirm(t("{n} opnieuw zoeken en kiezen? Wat je al hebt staat straks aangevinkt en wordt niet opnieuw gedownload. Kies je een andere versie, dan wordt alleen die gedownload; het oude bestand blijft in de map staan.", { n: plural(uris.length, "nummer", "nummers") }))) return;
      await api("/api/choice", { index: v.index, uris, action: "terug" });
      await startSearch(uris);
    } else if (act === "keep" || act === "keep-all") {
      await api("/api/choice", { index: v.index, uris: act === "keep" ? [uri] : hadTracks(v).map((x) => x.uri), action: "houden" });
      await openPlaylist(v.index);
    } else if (act === "open") {
      await api("/api/open", { index: v.index });
    } else if (act === "ana-open") {
      await openAnalyse([v.index]);
    } else if (act === "ana-all" || act === "ana-none") {
      S.anaSel = new Set(act === "ana-none" ? [] : (S.anaOv || []).filter((p) => anaMissing(p.anaDoen)).map((p) => p.index));
      renderAnaRows();
    } else if (act === "cov-check") {
      const indexes = [...(S.anaSel || [])].filter((i) => (S.anaOv || []).some((p) => p.index === i && (p.anaDoen || []).length));
      if (!indexes.length) return;
      S.covSel = {};
      await enqueue("/api/covers/check", { indexes });
    } else if (act === "cov-add") {
      const i = +b.dataset.i, imgs = [...(S.covSel[covKey(i)] || [])];
      if (!imgs.length) return;
      const p = (S.covOv || []).find((x) => x.index === i);
      if (!confirm(t("{n} covers in de muziekbestanden van {name} zetten? Eerst gaat er een kopie naar data{sep}cover-backup.", { n: imgs.length, name: p ? p.name : "", sep: SEP }))) return;
      await enqueue("/api/covers/add", { index: i, imgs });
    } else if (act === "refresh" || act === "retry") {
      await openPlaylist(S.current, true);
    } else if (act === "remove") {
      const name = v ? v.name : t("deze playlist");
      if (!confirm(t("{name} uit PlaylistFlac halen? De muziek die al binnen is blijft gewoon staan.", { name }))) return;
      await api("/api/playlists/remove", { index: S.current });
      S.view = null; S.app = await api("/api/state"); S.counts = {};
      if (S.app.playlists.length) await openPlaylist(0); else { renderRail(); renderEmpty(); }
    } else if (act === "cancel") {
      await api("/api/cancel", {});
      poll();
    } else if (act === "cancel-all") {
      if (!confirm(t("De huidige taak stoppen en de hele wachtrij leegmaken?"))) return;
      await api("/api/cancel", { all: true });
      await openPlaylist(S.current);
      poll();
    } else if (act === "unqueue") {
      await api("/api/queue/remove", { id: +b.dataset.id });
      S.app = await api("/api/state");
      await openPlaylist(S.current);
    } else if (act === "export-dir") {
      await api("/api/reveal", { what: "export" });
    } else if (act === "wav-xml") {
      await api("/api/reveal", { what: "wav" });
    } else if (act === "dismiss") {
      S.dismissed = S.app.task && S.app.task.started;
      renderTask();
    } else if (act === "spotify") {
      if (S.app.setup.spotify.app) await spotifyLogin();
      else { openSettings(); $("#sp-how").open = true; $("#sp").scrollIntoView({ block: "start" }); }
    } else if (act === "add") {
      openAdd();
    } else if (act === "onboard") {
      openOnboarding();
    }
  } catch (err) {
    alert(err.message);
  }
});

// Zoeken en downloaden gaan via de wachtrij: draait er al iets, dan komt het
// erachter. Daarna de playlist opnieuw laden, zodat die nummers onder
// "In de wachtrij" staan.
async function enqueue(path, body) {
  S.dismissed = null;
  await api(path, body);
  S.app = await api("/api/state");
  await openPlaylist(S.current);
  poll();
}

async function startSearch(uris) {
  if (!uris.length) return;
  await enqueue("/api/search", { index: S.view.index, uris });
}

$("#bar-btn").addEventListener("click", async () => {
  const picks = selectedPicks();
  if (!picks.length) return;
  try {
    await enqueue("/api/download", { index: S.view.index, picks });
  } catch (err) { alert(err.message); }
});

/* ---------- fragment afspelen ---------- */

const audio = $("#audio");
let playing = null;
function togglePlay(b) {
  if (playing === b && !audio.paused) { audio.pause(); return; }
  if (playing) { playing.innerHTML = PLAY; playing.setAttribute("aria-pressed", "false"); }
  playing = b;
  audio.src = b.dataset.src;
  audio.play().catch(() => {});
  b.innerHTML = PAUSE; b.setAttribute("aria-pressed", "true");
}
audio.addEventListener("pause", () => { if (playing) { playing.innerHTML = PLAY; playing.setAttribute("aria-pressed", "false"); } });

/* ---------- leeg / eerste keer ---------- */

function renderEmpty() {
  $("#bar").hidden = true;
  const ready = S.app.setup.ready;
  rescueAnalyse(), $("#main").innerHTML = `<div class="empty">${EQ}
    <h1>${t(ready ? "Welke playlist gaan we vullen?" : "Eerst even instellen")}</h1>
    <p>${t(ready ? "Plak de link van een openbare Spotify-playlist. PlaylistFlac zoekt de nummers op Soulseek en laat per nummer zien welke versies er zijn."
               : "Een Soulseek-account en een muziekmap, dan kun je los. Duurt een minuut.")}</p>
    <div class="actions"><button class="btn primary" data-act="${ready ? "add" : "onboard"}">${t(ready ? "Playlist toevoegen" : "Instellen")}</button></div></div>`;
}

/* ---------- account bedenken / controleren ---------- */

const randomFrom = (chars, n) => Array.from(crypto.getRandomValues(new Uint32Array(n)), (x) => chars[x % chars.length]).join("");
const newAccount = () => ({
  user: "flacsync-" + randomFrom("abcdefghijkmnpqrstuvwxyz23456789", 6),
  pass: randomFrom("ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789", 18),
});
function checkAccount(user, pass, hasPassword) {
  if (!user) return t("Vul een Soulseek-naam in, of laat er een bedenken.");
  if (!pass && !hasPassword) return t("Vul een wachtwoord in.");
  if (/[#\s]/.test(pass)) return t("Gebruik in het wachtwoord geen spaties of #.");
  return "";
}
async function afterSettingsSaved() {
  renderRail();
  if (S.view) await openPlaylist(S.current);
  else if (S.app.playlists.length) await openPlaylist(0);
  else renderEmpty();
  poll();
}

/* ---------- tandwiel: instellingen wijzigen ---------- */

function openSettings() {
  const s = S.app.setup;
  $("#f-user").value = s.user || "";
  $("#f-pass").value = "";
  $("#f-pass").placeholder = s.hasPassword ? t("Laat leeg om niet te veranderen") : "";
  $("#f-dir").value = s.musicDir || (MAC || LINUX ? "~/Music" : "~\\Music");
  $("#f-flac").checked = s.alleenFlac;
  $("#f-tim").checked = !!s.timSelector; timSync("f");
  $("#f-names").checked = s.netteNamen;
  $("#f-pref").value = s.voorkeur || "";
  $("#f-spid").value = ""; $("#f-spsec").value = "";
  $("#f-spid").placeholder = s.spotify && s.spotify.hasId ? t("Ingevuld; laat leeg om niet te veranderen") : "";
  $("#f-spsec").placeholder = s.spotify && s.spotify.app ? t("Ingevuld; laat leeg om niet te veranderen") : "";
  $("#f-taal").value = s.taal || "auto";
  $("#sp-how").open = !(s.spotify && s.spotify.app);
  renderSpStatus();
  $("#set-err").textContent = "";
  $("#dlg-settings").showModal();
}

/* ---------- Spotify koppelen (optioneel) ---------- */

function renderSpStatus() {
  const sp = (S.app && S.app.setup.spotify) || {};
  const el = $("#sp-status");
  if (!el) return;
  const login = sp.login || {};
  const waiting = login.state === "wachten" && Date.now() - new Date(login.at) < 6 * 60 * 1000;
  let cls = "", text, btn = "";
  if (sp.loggedIn) {
    cls = "on"; text = t("Gekoppeld als <b>{user}</b>. Hele playlists worden opgehaald.", { user: esc(sp.user || t("jij")) });
    btn = `<button type="button" class="btn quiet" id="sp-logout">${t("Uitloggen")}</button>`;
  } else if (waiting) {
    cls = "wait"; text = t("Wachten op Spotify. Geef in het tabblad dat net openging toestemming.");
  } else if (sp.app) {
    text = login.state === "fout" ? `<span class="error">${esc(login.message)}</span>` : t("Klaar om in te loggen.");
    btn = `<button type="button" class="btn primary" id="sp-login">${t("Inloggen met Spotify")}</button>`;
  } else {
    text = t("Niet gekoppeld. Vul de gegevens van je Spotify-app in en klik Opslaan.");
  }
  el.className = `sp-status ${cls}`;
  el.innerHTML = `<span><span class="dot"></span>${text}</span>${btn}`;
  const li = $("#sp-login"); if (li) li.onclick = spotifyLogin;
  const lo = $("#sp-logout"); if (lo) lo.onclick = async () => {
    await api("/api/spotify/logout", {}); S.app = await api("/api/state"); renderSpStatus();
    if (S.view) await openPlaylist(S.current, true);
  };
}

async function spotifyLogin() {
  try {
    await api("/api/spotify/login", {});
    S.app = await api("/api/state");
    S.spWaiting = true;
    renderSpStatus();
    poll();
  } catch (err) { alert(err.message); }
}
$("#settings").onclick = () => S.app.setup.ready ? openSettings() : openOnboarding();
$("#set-cancel").onclick = () => $("#dlg-settings").close();
$("#set-intro-again").onclick = () => { $("#dlg-settings").close(); openOnboarding(); };
$("#f-gen").onclick = () => { const a = newAccount(); $("#f-user").value = a.user; $("#f-pass").value = a.pass; };
$("#form-settings").addEventListener("submit", async (e) => {
  e.preventDefault();
  const user = $("#f-user").value.trim(), pass = $("#f-pass").value.trim();
  const problem = checkAccount(user, pass, S.app.setup.hasPassword);
  if (problem) { $("#set-err").textContent = problem; return; }
  $("#set-save").disabled = true;
  try {
    const hadApp = S.app.setup.spotify && S.app.setup.spotify.app;
    const oldTaal = S.app.setup.taal || "auto";
    S.app = await api("/api/settings", {
      user, pass, musicDir: $("#f-dir").value.trim(), alleenFlac: $("#f-flac").checked, timSelector: $("#f-tim").checked,
      netteNamen: $("#f-names").checked, voorkeur: $("#f-pref").value.trim(),
      spotifyId: $("#f-spid").value.trim(), spotifySecret: $("#f-spsec").value.trim(), taal: $("#f-taal").value,
    });
    // andere taal: de pagina opnieuw laden, dan staan alle vaste teksten goed
    if ((S.app.setup.taal || "auto") !== oldTaal) { location.reload(); return; }
    // net een Spotify-app ingevuld? Dan open laten, zodat je meteen kunt inloggen
    if (!hadApp && S.app.setup.spotify.app && !S.app.setup.spotify.loggedIn) {
      $("#f-spid").value = ""; $("#f-spsec").value = "";
      $("#f-spid").placeholder = $("#f-spsec").placeholder = t("Ingevuld; laat leeg om niet te veranderen");
      renderSpStatus();
      $("#sp").scrollIntoView({ block: "start" });
      return;
    }
    $("#dlg-settings").close();
    await afterSettingsSaved();
  } catch (err) {
    $("#set-err").textContent = err.message;
  } finally {
    $("#set-save").disabled = false;
  }
});

/* ---------- onboarding: eerste keer instellen, in vier stappen ---------- */

const OB_STEPS = 4;
let obStep = 1;
function openOnboarding() {
  const s = S.app.setup;
  const a = newAccount();
  // bestaand account houden; anders staat er een bedacht account klaar
  $("#o-user").value = s.user || a.user;
  $("#o-pass").value = s.user ? "" : a.pass;
  $("#o-pass").placeholder = s.hasPassword ? t("Laat leeg om niet te veranderen") : "";
  $("#o-dir").value = s.musicDir || (MAC || LINUX ? "~/Music" : "~\\Music");
  $("#o-flac").checked = s.alleenFlac;
  $("#o-tim").checked = !!s.timSelector; timSync("o");
  $("#o-names").checked = s.netteNamen;
  $("#o-pref").value = s.voorkeur || "extended, original, club";
  $("#o-src").value = "";
  document.querySelectorAll(".ob-lang [data-lang]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.lang === LANG));
  showStep(1);
  $("#dlg-onboard").showModal();
}
function nextLabel() {
  if (obStep === 1) return t("Beginnen");
  if (obStep < OB_STEPS) return t("Volgende");
  return t($("#o-src").value.trim() ? "Klaar, playlist ophalen" : "Klaar");
}
function showStep(n) {
  obStep = n;
  document.querySelectorAll("#dlg-onboard .step").forEach((el) => { el.hidden = +el.dataset.step !== n; });
  document.querySelectorAll("#dlg-onboard .steps i").forEach((el, i) => el.classList.toggle("on", i < n));
  $("#ob-count").textContent = t("Stap {n} van {total}", { n, total: OB_STEPS });
  $("#ob-back").hidden = n === 1;
  $("#ob-lang").hidden = n !== 1;
  $("#ob-next").textContent = nextLabel();
  $("#ob-err").textContent = ""; $("#ob-err").className = "dlg-err";
  const first = document.querySelector(`#dlg-onboard .step[data-step="${n}"] input`);
  if (first) first.focus(); else $("#ob-next").focus();
}
$("#o-src").addEventListener("input", () => { $("#ob-next").textContent = nextLabel(); });
$("#o-gen").onclick = () => { const a = newAccount(); $("#o-user").value = a.user; $("#o-pass").value = a.pass; };
// taal kiezen in de introductie: bewaren en de pagina in die taal opnieuw laden
document.querySelectorAll(".ob-lang [data-lang]").forEach((b) => {
  b.onclick = async () => {
    if (b.dataset.lang === LANG) return;
    try { await api("/api/settings", { taal: b.dataset.lang }); location.reload(); } catch (err) { $("#ob-err").textContent = err.message; }
  };
});

// taalkeuze met vlaggetje naast het tandwiel
function renderLangPick() {
  $("#lang-flag").className = "flag flag-" + LANG;
  document.querySelectorAll("#lang-menu [data-lang]").forEach((b) => b.setAttribute("aria-checked", b.dataset.lang === LANG));
}
function closeLangMenu(focusBtn) {
  if ($("#lang-menu").hidden) return;
  $("#lang-menu").hidden = true;
  $("#lang-btn").setAttribute("aria-expanded", "false");
  if (focusBtn) $("#lang-btn").focus();
}
$("#lang-btn").onclick = (e) => {
  e.stopPropagation();
  if (!$("#lang-menu").hidden) { closeLangMenu(); return; }
  renderLangPick();
  $("#lang-menu").hidden = false;
  $("#lang-btn").setAttribute("aria-expanded", "true");
  $(`#lang-menu [data-lang="${LANG}"]`).focus();
};
$("#lang-menu").addEventListener("keydown", (e) => {
  const items = [...document.querySelectorAll("#lang-menu [data-lang]")];
  const i = items.indexOf(document.activeElement);
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeLangMenu(true); }
  else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
  } else if (e.key === "Tab") closeLangMenu();
});
document.addEventListener("click", (e) => { if (!e.target.closest(".lang-pick")) closeLangMenu(); });
document.querySelectorAll("#lang-menu [data-lang]").forEach((b) => {
  b.onclick = async () => {
    closeLangMenu(true);
    if (b.dataset.lang === LANG) return;
    try { await api("/api/settings", { taal: b.dataset.lang }); location.reload(); }
    catch (err) { alert(err.message); }
  };
});
$("#ob-back").onclick = () => showStep(Math.max(1, obStep - 1));
// Escape sluit de onboarding alleen als er al een werkende setup is
$("#dlg-onboard").addEventListener("cancel", (e) => { if (!S.app.setup.ready) e.preventDefault(); });
$("#form-onboard").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (obStep === 2) {
    const problem = checkAccount($("#o-user").value.trim(), $("#o-pass").value.trim(), S.app.setup.hasPassword);
    if (problem) { $("#ob-err").textContent = problem; return; }
  }
  if (obStep === 3 && !$("#o-dir").value.trim()) { $("#ob-err").textContent = t("Vul een muziekmap in."); return; }
  if (obStep < OB_STEPS) { showStep(obStep + 1); return; }

  $("#ob-next").disabled = true;
  try {
    S.app = await api("/api/settings", {
      user: $("#o-user").value.trim(), pass: $("#o-pass").value.trim(), musicDir: $("#o-dir").value.trim(),
      alleenFlac: $("#o-flac").checked, timSelector: $("#o-tim").checked, netteNamen: $("#o-names").checked, voorkeur: $("#o-pref").value.trim(),
    });
    const src = $("#o-src").value.trim();
    if (src) {
      $("#ob-err").className = "dlg-err info";
      $("#ob-err").textContent = t("Playlist ophalen bij Spotify...");
      const r = await api("/api/playlists/add", { src, name: "" });
      S.app = await api("/api/state");
      $("#dlg-onboard").close();
      renderRail();
      await openPlaylist(r.index);
      poll();
    } else {
      $("#dlg-onboard").close();
      await afterSettingsSaved();
    }
  } catch (err) {
    $("#ob-err").className = "dlg-err";
    $("#ob-err").textContent = err.message;
  } finally {
    $("#ob-next").disabled = false;
  }
});

/* ---------- playlist toevoegen ---------- */

function openAdd() {
  $("#a-src").value = ""; $("#a-name").value = ""; $("#add-err").textContent = "";
  $("#dlg-add").showModal();
}
$("#add").onclick = openAdd;
$("#add-cancel").onclick = () => $("#dlg-add").close();
$("#form-add").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#add-save").disabled = true;
  $("#add-err").className = "dlg-err info";
  $("#add-err").textContent = t("Playlist ophalen bij Spotify...");
  try {
    const r = await api("/api/playlists/add", { src: $("#a-src").value.trim(), name: $("#a-name").value.trim() });
    S.app = await api("/api/state");
    $("#dlg-add").close();
    await openPlaylist(r.index);
  } catch (err) {
    $("#add-err").className = "dlg-err";
    $("#add-err").textContent = err.message;
  } finally {
    $("#add-save").disabled = false;
  }
});

/* ---------- export voor rekordbox ---------- */

// een functie: de taal is pas bekend als de server geantwoord heeft
const RB_STEPS = (name = "rekordbox.xml") => `<ol class="how-to">
  <li>${t("Open rekordbox, ga naar <b>Voorkeuren → Geavanceerd → Database</b> (Preferences → Advanced → Database).")}</li>
  <li>${t("Kies bij <b>rekordbox xml</b> het bestand <code>{file}</code> in de map van PlaylistFlac.", { file: `data${SEP}${name}` })}</li>
  <li>${t("Zet in de voorkeuren bij <b>Weergave → Lay-out</b> (View → Layout) het vinkje bij <b>rekordbox xml</b> aan. Links in de boom verschijnt dan \"rekordbox xml\".")}</li>
  <li>${t("Klik daar met rechts op een playlist of map en kies <b>Importeren</b> (Import Playlist).")}</li>
</ol>
<p class="keep">${t("Opnieuw exporteren na nieuwe analyses in Traktor mag altijd: rekordbox leest het bestand opnieuw in. Controleer bij een paar mp3's even of het grid klopt.")}</p>`;

/* ---------- Tim Selector ---------- */

// met de Tim Selector aan doet "Alleen FLAC" niet mee
function timSync(p) {
  const on = $(`#${p}-tim`).checked;
  $(`#${p}-flac`).disabled = on;
  $(`#${p}-flac`).closest("label").style.opacity = on ? 0.45 : "";
}
["f", "o"].forEach((p) => { $(`#${p}-tim`).addEventListener("change", () => timSync(p)); });

/* ---------- analyseren & exporteren ---------- */

// gekozen vinkjes en cue-opties onthouden (alleen in deze browser; mag ontbreken)
const ANA_KEYS = ["grid", "cues", "key", "keyest", "energy", "traktor", "rb", "wav"];
const CUE_KEYS = ["laad", "mixin", "breaks", "drops", "uit", "uitn"];
const CUE_DEFAULT = { laad: "begin", mixin: "0", breaks: "2", drops: "2", uit: "32-64", uitn: "2" };
function anaLoad() {
  let v = null, c = null;
  try { v = JSON.parse(localStorage.getItem("pf-analyse") || "null"); c = JSON.parse(localStorage.getItem("pf-cues") || "null"); } catch {}
  if (v) ANA_KEYS.forEach((k) => { if (k in v) $(`#ana-${k}`).checked = !!v[k]; });
  CUE_KEYS.forEach((k) => {
    const el = $(`#cue-${k}`), want = c && c[k] != null ? String(c[k]) : CUE_DEFAULT[k];
    el.value = [...el.options].some((o) => (o.value || o.text) === want) ? want : CUE_DEFAULT[k];
  });
}
function anaSave() {
  try {
    localStorage.setItem("pf-analyse", JSON.stringify(Object.fromEntries(ANA_KEYS.map((k) => [k, $(`#ana-${k}`).checked]))));
    localStorage.setItem("pf-cues", JSON.stringify(Object.fromEntries(CUE_KEYS.map((k) => [k, $(`#cue-${k}`).value]))));
  } catch {}
  renderAnaStat();
  if (S.screen === "analyse") { renderAnaRows(); renderAnaOpts(); renderRail(); }
}
// Wat de vinkjes nu vragen, zoals analyse.py het doet (cues vraagt ook om het grid).
function anaDoen() {
  const doen = [["grid", "grid"], ["cues", "cues"], ["key", "key"], ["keyest", "keyschatting"], ["energy", "energie"]].filter(([id]) => $(`#ana-${id}`).checked).map(([, v]) => v);
  if (doen.includes("cues") && !doen.includes("grid")) doen.push("grid");
  return doen;
}
function anaCues() {
  const v = (k) => $(`#cue-${k}`).value;
  return { laad: v("laad"), mixin: +v("mixin"), breaks: +v("breaks"), drops: +v("drops"), uit: v("uit"), uitn: +v("uitn") };
}
// Hoeveel tracks (stand per track van de server) de analyse met deze vinkjes nog moet doen.
function anaMissing(stand) {
  const want = anaDoen();
  if (!Array.isArray(stand) || !want.length || !(S.app.setup.analyse || {}).installed) return 0;
  return stand.filter((d) => { const have = new Set(d ? String(d).split(",") : []); return want.some((k) => !have.has(k)); }).length;
}

// Playlistscherm, bovenin: hoeveel tracks nog niet geanalyseerd zijn.
function renderAnaStat() {
  const el = $("#ana-stat"), v = S.view;
  if (!el) return;
  const n = v ? anaMissing(v.anaDoen) : 0;
  el.innerHTML = n ? `<span class="stat hot" title="${esc(t("Met de vinkjes van Analyseren & exporteren"))}"><b>${n}</b>${t("nog niet geanalyseerd")}</span>` : "";
}

/* het analysescherm: 1 playlists kiezen, 2 wat, 3 cues, 4 software */

async function openAnalyse(pre) {
  if (S.view) S.selByKey[S.view.key] = S.sel;
  S.screen = "analyse";
  S.anaPre = pre;
  S.anaSel = null;
  renderRail();
  renderAnaScreen();
  await loadAnaOverzicht();
}

async function loadAnaOverzicht() {
  try {
    S.anaOv = (await api("/api/analyse/overzicht")).playlists || [];
  } catch (err) {
    S.anaOv = S.anaOv || [];
    S.anaOvErr = err.message;
  }
  if (!S.anaSel) {
    // vanuit een playlist: die; anders alles met tracks die nog niet geanalyseerd zijn
    S.anaSel = new Set(S.anaPre || S.anaOv.filter((p) => anaMissing(p.anaDoen)).map((p) => p.index));
  }
  try { S.covOv = (await api("/api/covers/overzicht")).playlists || []; } catch { S.covOv = S.covOv || []; }
  renderRail();
  if (S.screen === "analyse") { renderAnaRows(); renderCovers(); }
}

/* coverart: tracks zonder cover in het bestand, met een voorstel om toe te voegen */

function covKey(i) { return String(i); }
function renderCovers() {
  const el = $("#cov-sec");
  if (!el) return;
  const pls = (S.covOv || []).filter((p) => p.tracks && p.tracks.length);
  const busy = (S.app.task && S.app.task.type === "covers" && S.app.task.state === "bezig") || (S.app.queue || []).some((q) => q.type === "covers");
  const allOk = (S.covOv || []).filter((p) => p.tracks && !p.tracks.length);
  if (!pls.length) {
    el.innerHTML = allOk.length && !busy ? `<p class="hint cov-ok">${t("Coverart: alle tracks in {names} hebben een cover.", { names: allOk.map((p) => esc(p.name)).join(", ") })}</p>` : "";
    return;
  }
  S.covSel = S.covSel || {};
  el.innerHTML = `<h2 class="ana-step"><span class="n">♪</span><span>${t("Coverart")}</span></h2>
    <p class="hint">${t("Deze tracks hebben geen cover in het bestand, dus Traktor en rekordbox laten er geen zien. Kijk de voorstellen na: vink uit wat niet klopt.")}</p>` +
    pls.map((p) => {
      const k = covKey(p.index);
      if (!S.covSel[k]) S.covSel[k] = new Set(p.tracks.filter((x) => x.img).map((x) => x.img));
      const sel = S.covSel[k], n = p.tracks.filter((x) => x.img && sel.has(x.img)).length;
      const cards = p.tracks.map((x) => x.img
        ? `<label class="cov-card${sel.has(x.img) ? "" : " off"}"><img src="/api/covers/img?i=${p.index}&f=${encodeURIComponent(x.img)}" alt="" loading="lazy">
            <span class="cov-txt"><input type="checkbox" data-cov="${k}" data-img="${esc(x.img)}" ${sel.has(x.img) ? "checked" : ""}><b>${esc(x.naam.replace(/\.[^.]+$/, ""))}</b>
            <small>${esc(x.bron || "")}: ${esc(x.gevonden || "")}</small></span></label>`
        : `<div class="cov-card none"><span class="ph" aria-hidden="true">?</span><span class="cov-txt"><b>${esc(x.naam.replace(/\.[^.]+$/, ""))}</b><small>${t("Niets gevonden. Zet er zelf een in, bijvoorbeeld met Mp3tag.")}</small></span></div>`).join("");
      return `<div class="cov-pl"><h3 class="sub">${esc(p.name)} <span class="opt">${t("{z} van {n} zonder cover", { z: p.tracks.length, n: p.totaal })}</span></h3>
        <div class="cov-grid">${cards}</div>
        <div class="actions"><button class="btn primary" data-act="cov-add" data-i="${p.index}" ${n && !busy ? "" : "disabled"}>${n === 1 ? t("1 cover toevoegen") : t("{n} covers toevoegen", { n })}</button></div></div>`;
    }).join("") +
    `<p class="keep">${t("Toevoegen zet de cover in het muziekbestand zelf; verder blijft alles gelijk, dat controleert hij na het schrijven. Eerst gaat een kopie van elk bestand naar <code>data{sep}cover-backup</code>. Staat de track al in Traktor, laat Traktor het bestand dan opnieuw inlezen.", { sep: SEP })}</p>`;
}
$("#main").addEventListener("change", (e) => {
  const c = e.target.closest("input[data-cov]");
  if (!c) return;
  const set = S.covSel[c.dataset.cov];
  c.checked ? set.add(c.dataset.img) : set.delete(c.dataset.img);
  renderCovers();
});

function renderAnaScreen() {
  const a = S.app.setup.analyse || {};
  $("#bar").hidden = true;
  rescueAnalyse(), $("#main").innerHTML = `<div class="stage ana-stage"><header class="ana-head">
      <h1>${t("Analyseren & exporteren")}</h1>
      <p>${t("BPM, beatgrid, cues en key per playlist, klaar voor Traktor en rekordbox. Je muziekbestanden worden alleen gelezen, nooit aangepast. Alleen covers toevoegen verandert ze, en alleen als je daar zelf op klikt.")}</p>
      <p class="keep">${t("Loop de tracks na voor je ermee draait: het beatgrid is meestal heel nauwkeurig, en de cues zijn een vertrekpunt dat je zelf bijschaaft.")}</p>
    </header></div>
    <div id="task"></div>
    ${a.installed ? `<section><h2 class="ana-step"><span class="n">1</span><span>${t("Welke playlists?")}</span></h2>
      <p class="hint">${t("Per playlist zie je hoeveel tracks nog geanalyseerd moeten worden met de keuzes hieronder. Al geanalyseerde tracks slaat hij over.")}</p>
      <div class="ana-pls" id="ana-pls"></div>
      <div class="actions" style="margin-top:12px"><button class="btn quiet" data-act="ana-all">${t("Alles met nieuwe tracks")}</button><button class="btn quiet" data-act="ana-none">${t("Niets")}</button>
        <button class="btn quiet" data-act="cov-check" id="cov-check" style="margin-left:auto" title="${esc(t("Kijkt welke tracks van de gekozen playlists geen cover in het bestand hebben en zoekt er een. Verandert nog niets."))}">${t("Check coverart")}</button></div>
    </section>
    <section id="cov-sec"></section>` : ""}
    <div id="ana-slot"></div>`;
  placeAnalyse();
  renderAnalyse();
  renderAnaRows();
  renderCovers();
  renderTask();
}

function renderAnaRows() {
  const el = $("#ana-pls");
  if (!el) return;
  if (!S.anaOv) { el.innerHTML = `<p class="hint">${EQ} ${t("Playlists ophalen...")}</p>`; updateGo(); return; }
  if (!S.anaOv.length) { el.innerHTML = `<p class="hint">${t("Nog geen playlists. Voeg er eerst een toe.")}</p>`; updateGo(); return; }
  el.innerHTML = S.anaOv.map((p) => {
    const n = (p.anaDoen || []).length, miss = anaMissing(p.anaDoen);
    const img = p.cover ? `<img src="${esc(p.cover)}" alt="">` : `<span class="ph" aria-hidden="true">${esc((p.name || "?")[0])}</span>`;
    const st = !n ? `<span class="st">${t("nog geen muziek")}</span>`
      : miss ? `<span class="st hot"><b>${miss}</b> ${t("van {n} nog te doen", { n })}</span>`
      : `<span class="st ok">${t("alle {n} geanalyseerd", { n })}</span>`;
    return `<label class="ana-pl${n ? "" : " off"}"><input type="checkbox" data-i="${p.index}" ${S.anaSel && S.anaSel.has(p.index) ? "checked" : ""} ${n ? "" : "disabled"}>
      ${img}<span class="nm">${esc(p.name || t("Laden..."))}</span>${st}</label>`;
  }).join("");
  updateGo();
}
$("#main").addEventListener("change", (e) => {
  const c = e.target.closest(".ana-pl input");
  if (!c) return;
  S.anaSel = S.anaSel || new Set();
  c.checked ? S.anaSel.add(+c.dataset.i) : S.anaSel.delete(+c.dataset.i);
  updateGo();
});

function updateGo() {
  const a = S.app.setup.analyse || {};
  if (!a.installed || S.screen !== "analyse") return;
  const n = S.anaSel ? [...S.anaSel].filter((i) => (S.anaOv || []).some((p) => p.index === i && (p.anaDoen || []).length)).length : 0;
  $("#rb-go").textContent = n === 1 ? t("1 playlist analyseren") : t("{n} playlists analyseren", { n });
  $("#rb-go").disabled = !n;
  if ($("#cov-check")) $("#cov-check").disabled = !n;
}

// Cue-opties: alleen tonen met het vinkje Cues; de waveform laat zien waar ze komen.
function renderAnaOpts() {
  const on = $("#ana-cues").checked;
  $("#ana-cue-opts").hidden = !on;
  $("#ana-step-sw").textContent = on ? "4" : "3";
  if (on) drawWave();
}

/* gesimuleerde track: 128 BPM, 768 beats (6 minuten). Zelfde regels als make_cues in analyse.py. */
const SIM = { play: 16, begin: 0, end: 768, total: 768,
  downs: [[-3, 192], [-2.6, 448], [-1.5, 352], [-1.2, 608]], ups: [[3, 256], [2.8, 512], [1.8, 128], [1.3, 400]],
  level: [[0, .16], [16, .5], [128, .78], [192, .26], [256, .95], [352, .6], [400, .9], [448, .24], [512, 1], [608, .58], [640, .7], [736, .38], [760, .14]] };
const CUE_COL = { laad: "#28e214", mixin: "#28e214", break: "#305aff", drop: "#e62828", uit: "#e0641b", fade: "#aa72ff" };

function makeCues(b, o) {
  const load = o.laad === "beat" ? b.play : b.begin;
  const first = [["laad", load]];
  const backs = o.uit.split("-").map(Number).sort((x, y) => x - y).slice(0, o.uitn);
  backs.forEach((k) => first.push([`uit-${k}`, Math.round((b.end - k) / 16) * 16]));
  if (o.mixin) first.push(["mixin", load + o.mixin]);
  const pick = (lst, k) => {
    const out = [];
    for (const [, x] of lst) {
      if (out.length === k) break;
      if (x > load && out.every((y) => Math.abs(x - y) >= 64)) out.push(x);
    }
    return out;
  };
  const br = pick(b.downs, o.breaks), dr = pick(b.ups, o.drops), rest = [];
  for (let k = 0; k < 4; k++) {
    if (br[k] !== undefined) rest.push(["break", br[k]]);
    if (dr[k] !== undefined) rest.push(["drop", dr[k]]);
  }
  const seen = [], keep = [];
  for (const c of [...first, ...rest]) {
    if (c[1] < 0 || seen.some((x) => Math.abs(c[1] - x) < 4)) continue;
    seen.push(c[1]); keep.push(c);
  }
  return { cues: keep.slice(0, 8).sort((x, y) => x[1] - y[1]), dropped: Math.max(0, keep.length - 8), fade: Math.min(...backs) };
}

function cueName(kind) {
  if (kind === "laad") return t("Laad");
  if (kind === "mixin") return "Mix-in";
  if (kind === "break") return "Break";
  if (kind === "drop") return "Drop";
  return t("Uitmix {n}", { n: "-" + kind.slice(4) });
}

function drawWave() {
  const W = 1000, H = 170, top = 46, mid = top + (H - top) / 2, amp = (H - top) / 2 - 4;
  const o = anaCues(), r = makeCues(SIM, o);
  const lvl = (b) => { let v = 0; for (const [at, l] of SIM.level) if (b >= at) v = l; return v; };
  const x = (b) => (b / SIM.total) * W;
  let bars = "";
  for (let b = 0; b < SIM.total; b += 2) {
    const n = Math.abs(Math.sin(b * 12.9898) * 43758.5453) % 1;        // vaste ruis
    const kick = b % 4 === 0 && lvl(b) > .45 ? .12 : 0;
    const h = Math.max(1.5, amp * Math.min(1, lvl(b) * (.72 + .28 * n) + kick));
    bars += `<rect x="${x(b).toFixed(1)}" y="${(mid - h).toFixed(1)}" width="2.1" height="${(2 * h).toFixed(1)}" rx="1"/>`;
  }
  // markeringen; namen die te dicht op elkaar komen op een tweede regel
  let marks = "";
  const ends = [-1, -1];             // waar het laatste label op regel 0 en 1 ophoudt
  for (const [kind, beat] of r.cues) {
    const fade = kind === `uit-${r.fade}`;
    const col = CUE_COL[kind.startsWith("uit-") ? (fade ? "fade" : "uit") : kind];
    const label = cueName(kind) + (fade ? " · fade-out" : "");
    const w = label.length * 6.6 + 14, cx = x(beat);
    const lx = Math.min(Math.max(cx - 2, 0), W - w);
    const row = lx >= ends[0] ? 0 : lx >= ends[1] ? 1 : 0;
    ends[row] = lx + w + 4;
    const ty = row ? 24 : 2;
    marks += `<line x1="${cx}" x2="${cx}" y1="${ty + 18}" y2="${H}" stroke="${col}" stroke-width="2"${fade ? ' stroke-dasharray="5 3"' : ""}/>
      <rect x="${lx}" y="${ty}" width="${w}" height="18" rx="5" fill="${col}"/>
      <text x="${lx + 7}" y="${ty + 13}" fill="#fff" font-size="11.5" font-weight="700">${esc(label)}</text>`;
  }
  // tijdas: minuten
  let axis = "";
  for (let m = 1; m < 6; m++) axis += `<text x="${x(m * 128)}" y="${H + 14}" fill="var(--muted)" font-size="10" text-anchor="middle">${m}:00</text>`;
  $("#ana-wave").innerHTML = `<svg viewBox="0 -2 ${W} ${H + 20}" role="img">
    <defs><linearGradient id="wg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--hot-2)"/><stop offset=".5" stop-color="var(--hot)"/><stop offset="1" stop-color="var(--hot-2)"/></linearGradient></defs>
    <g fill="url(#wg)" opacity=".55">${bars}</g>${marks}${axis}</svg>`;
  const n = r.cues.length;
  $("#ana-wave-note").innerHTML = t("{n} cues", { n }) + (r.dropped ? ` <span class="warn">${t("{n} vallen af: Traktor heeft 8 hot cues", { n: r.dropped })}</span>` : "");
}

// Uitleg bij energy (schaal en kleuren) en bij de kleuren van de cues.
const ENERGY_GROEPEN = [
  [1, 3, "blauw", "Rustig: warm-up, intro's, chill."],
  [4, 5, "violet", "Kabbelend: deep en groovy, de avond komt op gang."],
  [6, 7, "groen", "Lekker lopend: het hart van een set."],
  [8, 9, "oranje", "Stevig: peak time."],
  [10, 10, "rood", "Alles erop: de piek, spaarzaam inzetten."],
];
function renderAnaUitleg() {
  const kleur = (e) => ANA_KLEUR[ENERGY_GROEPEN.find(([a, b]) => e >= a && e <= b)[2]];
  const cells = Array.from({ length: 10 }, (_, k) => `<span style="background:${kleur(k + 1)}">${k + 1}</span>`).join("");
  $("#ana-energy-uitleg").innerHTML = `<details class="sp-how uitleg"><summary>${t("Wat betekenen energy en de kleuren?")}</summary>
    <p class="hint">${t("Energy is een getal van 1 tot 10 voor hoeveel een track losgaat, zoals Mixed In Key het geeft. PlaylistFlac zet het als kleur op de track, zodat je in de browser van Traktor of rekordbox in een oogopslag ziet wat rustig is en wat knalt.")}</p>
    <div class="energy-scale">${cells}</div>
    <ul class="energy-groups">${ENERGY_GROEPEN.map(([a, b, k, txt]) =>
      `<li><i style="background:${ANA_KLEUR[k]}"></i><b>${a === b ? a : `${a}-${b}`} ${t(k)}</b> ${t(txt)}</li>`).join("")}</ul>
    <h3 class="sub">${t("Hoe komt hij aan het getal?")}</h3>
    <p class="hint">${t("Staat er al een energy in de tags (van Mixed In Key), dan neemt hij die over. Anders schat hij het getal uit het luide deel van de track: hoeveel bas, hoeveel aanslagen per seconde, hoeveel percussie, het tempo en de luidheid. Gemiddeld zit de schatting ongeveer een niveau naast Mixed In Key. Dezelfde track krijgt altijd hetzelfde getal, in welke playlist hij ook staat.")}</p>
    <h3 class="sub">${t("Waar zie je het?")}</h3>
    <p class="hint">${t("In Traktor als kleur in de kolom Color, in rekordbox als kleur van de track, en hier in het rapport van de laatste analyse als bolletje met het getal. Een kleur die je zelf aan een track gaf wordt overschreven als je de .nml of de rekordbox.xml inleest.")}</p>
  </details>`;
  const cue = [["laad", "Laad en Mix-in", "erin: hier start je de track of mix je hem in."], ["break", "Break", "de bas valt weg."],
    ["drop", "Drop", "de bas komt terug."], ["uit", "Uitmix", "begin hier met uitmixen."], ["fade", "Fade-out", "het einde van de mix; Traktor stopt hier in automode."]];
  $("#ana-cue-legend").innerHTML = `<ul>${cue.map(([k, n, txt]) => `<li><i style="background:${CUE_COL[k]}"></i><b>${t(n)}</b> ${t(txt)}</li>`).join("")}</ul>
    <p>${t("Zo kleuren de hot cues in rekordbox. Traktor kleurt cues naar soort en niet naar naam: het laadpunt geel, de fade-out oranje en de rest blauw. Daar zie je aan de naam wat het is.")}</p>`;
}

function renderAnalyse() {
  const a = S.app.setup.analyse || {};
  $("#ana-setup").hidden = !!a.installed;
  $("#ana-form").hidden = !a.installed;
  $("#rb-body").innerHTML = "";
  $("#ana-err").textContent = "";
  $("#rb-traktor").hidden = !S.app.setup.traktor;
  // AIFF voor oudere CDJ's geldt ook voor Traktor-collectie -> rekordbox, dus ook zonder analyse
  if (a.installed) $("#ana-rb").closest("label").after($("#ana-wav-row"));
  else $("#rb-body").before($("#ana-wav-row"));
  if (!a.installed) {
    const installing = (S.app.task && S.app.task.type === "installeren" && S.app.task.state === "bezig") ||
                       (S.app.queue || []).some((q) => q.type === "installeren");
    $("#ana-steps").innerHTML = a.python
      ? `<li>${t("Python {v} is gevonden. Mooi.", { v: esc(a.python) })}</li>
         <li>${t("Klik <b>Analyse installeren</b>. Dat downloadt ruim 1 GB (vooral PyTorch) en duurt een paar minuten; je ziet het in \"Wat er gebeurt\".")}</li>`
      : (LINUX ? `<li>${t("Installeer Python 3 met je pakketbeheer, bijvoorbeeld <code>sudo apt install python3 python3-venv</code>.")}</li>`
              : `<li>${t("Download Python 3.13 van <b>python.org/downloads</b> en installeer het.")} ${t(MAC ? "Kies de macOS-installer." : "Vink in het eerste scherm <b>Add python.exe to PATH</b> aan.")}</li>`) + `
         <li>${t("Kom hier terug: PlaylistFlac ziet vanzelf dat Python er is.")}</li>
         <li>${t("Klik dan op <b>Analyse installeren</b>.")}</li>`;
    $("#rb-go").textContent = t(installing ? "Wordt geïnstalleerd..." : "Analyse installeren");
    $("#rb-go").disabled = !a.python || installing;
    return;
  }
  if (!$("#ana-cue-legend").innerHTML) renderAnaUitleg();
  renderAnaOpts();
  updateGo();
}

// Voor #main opnieuw gevuld wordt: het analyseblok eerst in veiligheid brengen.
function rescueAnalyse() { $("#ana-home").appendChild($("#dlg-rb")); }

// Het analyseblok is een vast stuk pagina (zodat de vinkjes blijven staan) dat in
// het analysescherm komt; daarbuiten terug naar zijn schuilplek.
function placeAnalyse() {
  const slot = $("#ana-slot");
  if (!slot) return;
  slot.replaceWith($("#dlg-rb"));
}
anaLoad();
// cues kunnen alleen met een beatgrid
$("#ana-cues").onchange = () => { if ($("#ana-cues").checked) $("#ana-grid").checked = true; anaSave(); };
$("#ana-grid").onchange = () => { if (!$("#ana-grid").checked) $("#ana-cues").checked = false; anaSave(); };
["key", "keyest", "energy", "traktor", "rb", "wav"].forEach((k) => { $(`#ana-${k}`).onchange = anaSave; });
CUE_KEYS.forEach((k) => { $(`#cue-${k}`).onchange = anaSave; });

$("#rb-go").onclick = async () => {
  const a = S.app.setup.analyse || {};
  $("#ana-err").textContent = "";
  try {
    if (!a.installed) {
      $("#rb-go").disabled = true;
      S.dismissed = null;
      await api("/api/analyse/install", {});
      S.app = await api("/api/state");
      poll();
      return;
    }
    const indexes = [...(S.anaSel || [])].filter((i) => (S.anaOv || []).some((p) => p.index === i && (p.anaDoen || []).length));
    const doen = anaDoen().filter((d) => d !== "grid" || $("#ana-grid").checked || $("#ana-cues").checked);
    const formaten = [["traktor", "traktor"], ["rb", "rekordbox"]].filter(([id]) => $(`#ana-${id}`).checked).map(([, v]) => v);
    if (!indexes.length) throw new Error(t("Kies minstens een playlist."));
    if (!doen.length) throw new Error(t("Kies wat je wilt analyseren."));
    if (!formaten.length) throw new Error(t("Kies voor welke software."));
    anaSave();
    $("#rb-go").disabled = true;
    await enqueue("/api/analyse", { indexes, doen, formaten, opnieuw: $("#ana-opnieuw").checked, hele: $("#ana-hele").checked,
      wav: $("#ana-wav").checked && formaten.includes("rekordbox"), cues: anaCues() });
    $("#ana-opnieuw").checked = false; $("#ana-hele").checked = false;   // per keer, standaard weer uit
  } catch (err) {
    $("#ana-err").textContent = err.message;
  } finally {
    updateGo();
  }
};

// zonder eigen analyse: wat Traktor al weet meenemen naar rekordbox (zoals in 1.0)
$("#rb-traktor").onclick = async () => {
  if ($("#ana-wav").checked) {
    // omzetten naar AIFF duurt minuten: via de wachtrij, voortgang bij "Wat er gebeurt"
    $("#rb-traktor").disabled = true;
    try {
      await enqueue("/api/export/rekordbox-wav", {});
      $("#rb-body").innerHTML = `<p class="hint">${t("In de wachtrij gezet. De voortgang staat bij \"Wat er gebeurt\". Het bestand wordt <code>{file}</code>.", { file: `data${SEP}rekordbox (AIFF).xml` })}</p>
        <h3 class="sub">${t("Zo haal je het binnen in rekordbox")}</h3>${RB_STEPS("rekordbox (AIFF).xml")}`;
    } catch (err) {
      $("#rb-body").innerHTML = `<p class="dlg-err">${esc(err.message)}</p>`;
    } finally {
      $("#rb-traktor").disabled = false;
    }
    return;
  }
  $("#ana-setup").hidden = true; $("#ana-form").hidden = true;
  $("#rb-traktor").disabled = true;
  $("#rb-body").innerHTML = `<div class="task live"><div class="task-top">${EQ}<h2>${t("Traktor-collectie omzetten...")}</h2></div><p class="now">${t("Duurt meestal zo'n tien seconden.")}</p></div>`;
  try {
    const r = await api("/api/export/rekordbox", {});
    if (!r.tracks) { $("#rb-body").innerHTML = `<p class="dlg-err">${t("Er is nog niets om te exporteren.")}</p>`; return; }
    const parts = [t("{n} met beatgrid", { n: r.grids }), t("{n} met key", { n: r.keys }), `${r.hotcues} hotcues`,
      r.loops ? `${r.loops} loops` : "", `${plural(r.playlists, "playlist", "playlists")}`].filter(Boolean).join(", ");
    $("#rb-body").innerHTML = `<div class="stats"><span class="stat ok"><b>${r.tracks}</b>${t("tracks uit Traktor klaar voor rekordbox")}</span></div>
      <p class="hint">${esc(parts)}. ${t("Het bestand is <code>{file}</code>.", { file: `data${SEP}rekordbox.xml` })}${r.ontbreekt ? ` <span class="warn">${t("{n} tracks uit Traktor staan niet meer op hun plek en zijn overgeslagen.", { n: r.ontbreekt })}</span>` : ""}</p>
      <h3 class="sub">${t("Zo haal je het binnen in rekordbox")}</h3>${RB_STEPS()}`;
  } catch (err) {
    $("#rb-body").innerHTML = `<p class="dlg-err">${esc(err.message)}</p>`;
  } finally {
    $("#rb-traktor").disabled = false;
  }
};
$("#rb-reveal").onclick = () => api("/api/reveal", { what: "export" }).catch(() => {});

/* ---------- afsluiten ---------- */

$("#quit").onclick = async () => {
  if (S.app && S.app.running && !confirm(t("Er loopt nog een taak. Toch afsluiten? Die wordt dan gestopt."))) return;
  try { await api("/api/quit", {}); } catch {}
  audio.pause();
  $("#bar").hidden = true;
  rescueAnalyse(), $("#main").innerHTML = `<div class="empty"><h1>${t("PlaylistFlac is gestopt")}</h1><p>${t("Je kunt dit tabblad sluiten. Opnieuw beginnen: open index.html, of de snelkoppeling op je bureaublad.")}</p></div>`;
};

// ?demo laadt eerst ui/demo.js; dat speelt de server na
if (new URLSearchParams(location.search).has("demo")) {
  const d = document.createElement("script");
  d.src = "ui/demo.js";
  d.onload = boot;
  document.body.appendChild(d);
} else if (location.protocol === "file:") launcher(); else boot();
