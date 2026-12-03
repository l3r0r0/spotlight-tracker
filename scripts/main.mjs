// Spotlight Tracker: GM-only idle timers per player. ponytail: state lives in one world setting;
// auto-reaction = any roll / token move / combat turn fully resets the timer (no weighting).
const MOD = "spotlight-tracker";
const { ApplicationV2 } = foundry.applications.api;
const S = { last: {}, away: {}, pausedAt: null }; // last = ms timestamp of last spotlight per user id
const notified = new Set();
let panel = null;

const gmSelf = () => game.user.isGM && (game.users.activeGM?.isSelf ?? true);
const cfg = (k) => game.settings.get(MOD, k);
const now = () => S.pausedAt ?? Date.now(); // frozen clock while paused
const save = foundry.utils.debounce(() => game.settings.set(MOD, "state", structuredClone(S)), 3000);
const players = () => game.users.filter((u) => !u.isGM);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const idleMin = (uid) => Math.max(0, now() - (S.last[uid] ?? now())) / 60000;
const redraw = foundry.utils.debounce(() => panel?.rendered && panel.render(), 500);

function touch(uid) {
  S.last[uid] = now();
  notified.delete(uid);
  save();
  redraw();
}
const auto = (uid) => { if (gmSelf() && cfg("auto") && game.users.get(uid)?.isGM === false) touch(uid); };

class SpotlightPanel extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: MOD, classes: [MOD], window: { title: "Спотлайт", minimizable: true },
    position: { width: 300, height: "auto", top: 90, left: 120 },
    actions: {
      spot: (e, t) => touch(t.dataset.uid),
      away: (e, t) => { const u = t.dataset.uid; S.away[u] = !S.away[u]; save(); redraw(); },
      pause: () => {
        if (S.pausedAt) { const d = Date.now() - S.pausedAt; for (const k in S.last) S.last[k] += d; S.pausedAt = null; }
        else S.pausedAt = Date.now();
        save(); redraw();
      },
      reset: () => players().forEach((u) => touch(u.id)),
    },
  };

  async _renderHTML() {
    const warn = cfg("warn"), alert = cfg("alert");
    const rows = players().map((u) => ({ u, m: idleMin(u.id), away: S.away[u.id] || !u.active }))
      .sort((a, b) => a.away - b.away || b.m - a.m)
      .map(({ u, m, away }) => {
        const cls = away ? "away" : m >= alert ? "alert" : m >= warn ? "warn" : "";
        const t = m < 1 ? "< 1 мин" : `${Math.floor(m)} мин`;
        return `<div class="st-row ${cls}"><div class="st-name">${esc(u.character?.name ?? u.name)}<small>${esc(u.name)}${u.active ? "" : " (offline)"}</small></div>
          <div class="st-time">${away ? "—" : t}</div>
          <button type="button" data-action="spot" data-uid="${u.id}" data-tooltip="Дал спотлайт"><i class="fa-solid fa-star"></i></button>
          <button type="button" class="${S.away[u.id] ? "on" : ""}" data-action="away" data-uid="${u.id}" data-tooltip="Не играет / вернулся"><i class="fa-solid fa-moon"></i></button></div>`;
      }).join("");
    return `<div class="st-bar">
      <button type="button" data-action="pause"><i class="fa-solid fa-${S.pausedAt ? "play" : "pause"}"></i> ${S.pausedAt ? "Продолжить" : "Перерыв"}</button>
      <button type="button" data-action="reset" data-tooltip="Обнулить всех"><i class="fa-solid fa-rotate-left"></i> Все</button></div>
      ${S.pausedAt ? '<div class="st-paused">⏸ Перерыв: таймеры стоят</div>' : ""}${rows}`;
  }
  _replaceHTML(html, content) { content.innerHTML = html; }
}

// Closed -> open; open -> minimize; minimized -> restore.
const toggle = () => {
  panel ??= new SpotlightPanel();
  if (!panel.rendered) return panel.render(true);
  return panel.minimized ? panel.maximize() : panel.minimize();
};

Hooks.once("init", () => {
  const reg = (k, d) => game.settings.register(MOD, k, { scope: "world", config: true, ...d });
  game.settings.register(MOD, "state", { scope: "world", config: false, type: Object, default: {} });
  reg("warn", { name: "Жёлтый после (мин)", type: Number, default: 10 });
  reg("alert", { name: "Красный и уведомление после (мин)", type: Number, default: 20 });
  reg("auto", { name: "Бросок, движение токена и ход в бою сбрасывают таймер", type: Boolean, default: false });
  game.keybindings.register(MOD, "toggle", {
    name: "Панель спотлайта", editable: [{ key: "KeyS", modifiers: ["Alt"] }], onDown: () => { if (game.user.isGM) toggle(); return true; },
  });
});

Hooks.on("getSceneControlButtons", (controls) => {
  const tools = controls.tokens?.tools;
  if (tools && game.user.isGM) tools.spotlight = { name: "spotlight", title: "Спотлайт", icon: "fa-solid fa-star", order: 99, button: true, visible: true, onChange: toggle };
});

Hooks.once("ready", () => {
  if (!game.user.isGM) return;
  Object.assign(S, structuredClone(game.settings.get(MOD, "state")));
  for (const u of players()) S.last[u.id] ??= now();
  setInterval(() => {
    if (!gmSelf() || S.pausedAt) return;
    for (const u of players()) {
      if (!u.active || S.away[u.id] || notified.has(u.id) || idleMin(u.id) < cfg("alert")) continue;
      notified.add(u.id);
      ui.notifications.warn(`${u.character?.name ?? u.name} без спотлайта уже ${Math.floor(idleMin(u.id))} мин`, { permanent: true }); // stays until dismissed
    }
    redraw();
  }, 15000);
  toggle();
});

// ponytail: reconnect restarts the timer too (a short drop-out forgives the idle time).
Hooks.on("userConnected", (u, on) => { if (on && gmSelf() && !u.isGM) touch(u.id); });
Hooks.on("createChatMessage", (m) => { if (m.rolls?.length) auto(m.author?.id); });
Hooks.on("updateToken", (t, ch, o, uid) => { if ("x" in ch || "y" in ch) auto(uid); });
Hooks.on("updateCombat", (c, ch) => { if ("turn" in ch || "round" in ch) c.combatant?.players?.forEach((u) => auto(u.id)); });
