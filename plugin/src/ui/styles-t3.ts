// Quiet Reading Margin T3 styles (0.18.0.8) — full light, dark, and glass theme parity.
// Gecko 140 performance rule: NEVER apply backdrop-filter to scrolling feed items (.ask, .perm,
// .handoff-div, .day-div, .imarks, .uquote, etc.); only floating popovers/modals (.mdd--t3,
// .composer::before use backdrop-filter. Animations strictly use opacity / transform.
// Floating popovers/modals: .mdd--t3, .hd__menu, .bg-rail__menu, .amarks-pop, .fig-pop, .handoff-pop, .t3-lb, .ro-modal
export const T3_STYLES = `
.zmc .t3visual { display: block; color: var(--ink-muted); font-size: var(--fs-1); overflow-wrap: anywhere; }
.zmc .t3visual iframe { display: block; width: 100%; border: 0; border-radius: var(--r1); }
.zmc .t3visual__caption { display: flex; align-items: center; justify-content: space-between; gap: var(--s2); }
.zmc .t3visual__zoom { display: block; cursor: zoom-in; max-width: 100%; border: 0; padding: 0; background: transparent; }
.zmc .t3visual__zoom img { display: block; max-width: 100%; height: auto; border-radius: var(--r1); }

/* ---------- T3 design tokens ---------- */
.zmc {
  --t3-sync: var(--ok);
  --t3-working: var(--info);
  --t3-offline: var(--danger);
  --prov-codex: #0f766e;
  --prov-claude: #c2571a;
  --prov-antigravity: #4f46e5;
  --prov-unknown: var(--ink-faint);
  --handoff-line: var(--rule);
  --handoff-bg: var(--paper-sunk);
  --lens: #0a736c;
  --lens-bg: color-mix(in srgb, var(--lens) 7%, var(--paper-raised));
  --lens-border: color-mix(in srgb, var(--lens) 28%, var(--rule));
  --orphan-bg: color-mix(in srgb, var(--warn) 7%, var(--paper-raised));
  --orphan-ink: #8a4700;
  --amark-bg: color-mix(in srgb, var(--info) 6%, var(--paper-raised));
  --amark-border: color-mix(in srgb, var(--info) 24%, var(--rule));
  --amark-ink: #2b44b0;
  --scrim: rgb(15 17 22 / 0.56);
}
.zmc[data-theme="dark"] {
  --prov-codex: #2dd4bf;
  --prov-claude: #fb923c;
  --prov-antigravity: #818cf8;
  --handoff-bg: var(--paper-raised);
  --lens: #4fd1c5;
  --lens-bg: color-mix(in srgb, var(--lens) 10%, var(--paper-raised));
  --lens-border: color-mix(in srgb, var(--lens) 34%, var(--rule));
  --orphan-bg: color-mix(in srgb, var(--warn) 10%, var(--paper-raised));
  --orphan-ink: #ffc078;
  --amark-bg: color-mix(in srgb, var(--info) 10%, var(--paper-raised));
  --amark-border: color-mix(in srgb, var(--info) 32%, var(--rule));
  --amark-ink: #91a7ff;
  --scrim: rgb(0 0 0 / 0.68);
}

/* ---------- shared small icon sizes ---------- */
.zmc .hd.hd--t3 .iconbtn svg,
.zmc .hd.hd--t3 .hd__t3 svg {
  width: 15px; height: 15px; stroke-width: 1.5;
}
.zmc :is(.bg-rail svg, .conn-banner svg, .ask__head svg, .perm__dw svg, .mdd__handoff-hint svg, .fig-btn svg, .t3-lb__foot svg, .ro-modal__foot svg) {
  width: 14px; height: 14px;
}
.zmc :is(.bg-rail__dismiss svg, .handoff-div__pill svg, .origin-ic svg, .filter-bar__clear svg, .uquote__acts svg) {
  width: 12px; height: 12px;
}

/* ---------- slim 36px header chrome ---------- */
.zmc .hd--t3 {
  position: relative; overflow: visible; z-index: 25;
  height: 36px; min-height: 36px; padding: 0 var(--s2); gap: 4px;
  border-bottom: 1px solid var(--rule);
}
.zmc .hd__paper {
  flex: 1; min-width: 60px; padding: 0 var(--s1);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: var(--fs-2); font-weight: 500; color: var(--ink);
}
.zmc .t3stat {
  flex: none; display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  border: 0; border-radius: var(--pill);
  background: transparent; color: var(--ink-muted);
  font-size: var(--fs-1); font-weight: 500; white-space: nowrap;
  transition: background var(--ease), border-color var(--ease), color var(--ease);
}
.zmc .t3stat--dot {
  width: 24px; height: 24px; padding: 0;
}
.zmc .t3stat--dot:hover { background: var(--tint-hover); }
.zmc .t3stat--pill {
  height: 22px; padding: 0 var(--s2);
  border: 1px solid var(--rule); background: var(--paper-raised);
}
.zmc .t3stat__dot {
  flex: none; width: 8px; height: 8px; border-radius: 50%;
  background: var(--ink-faint); box-sizing: border-box;
}
.zmc .t3stat[data-t3="idle"] .t3stat__dot { background: transparent; border: 1.5px solid var(--ink-faint); }
.zmc .t3stat[data-t3="synced"] .t3stat__dot { background: var(--t3-sync); }
.zmc .t3stat[data-t3="working"] .t3stat__dot { background: var(--t3-working); animation: zmc-pulse 1100ms ease-in-out infinite; }
.zmc .t3stat[data-t3="approval"] { border-color: color-mix(in srgb, var(--warn) 48%, var(--rule)); color: var(--warn); }
.zmc .t3stat[data-t3="approval"] .t3stat__dot { background: var(--warn); animation: zmc-pulse 900ms ease-in-out infinite; }
.zmc .t3stat[data-t3="offline"] { border-color: color-mix(in srgb, var(--t3-offline) 48%, var(--rule)); color: var(--t3-offline); }
.zmc .t3stat[data-t3="offline"] .t3stat__dot { background: var(--t3-offline); }
.zmc .hd__t3 { flex: none; }
.zmc .hd__t3:disabled { opacity: 0.4; }
.zmc .hd__more { display: inline-flex; flex: none; }
.zmc .hd__menu {
  position: absolute; top: calc(100% + 4px); right: var(--s2); z-index: 40;
  width: min(244px, calc(100% - 16px)); padding: var(--s1);
  border: 1px solid var(--rule); border-radius: var(--r2);
  background: var(--paper-raised); box-shadow: var(--shadow);
  animation: zmc-fade 120ms ease;
}
.zmc .menu__note--warn { color: var(--warn); }

/* ---------- background activity rail (28px) ---------- */
.zmc .bg-rail {
  position: relative; flex: none; display: flex; align-items: center; gap: var(--s2);
  min-height: 28px; padding: 0 var(--s2) 0 var(--s3);
  border-bottom: 1px solid var(--rule);
  background: color-mix(in srgb, var(--t3-working) 6%, var(--paper-raised));
  color: var(--ink); font-size: var(--fs-2);
}
.zmc .bg-rail[data-state="approval"] {
  background: color-mix(in srgb, var(--warn) 10%, var(--paper-raised));
  box-shadow: inset 2px 0 0 var(--warn);
}
.zmc .bg-rail[data-state="ready"] {
  background: color-mix(in srgb, var(--ok) 8%, var(--paper-raised));
  box-shadow: inset 2px 0 0 var(--ok);
}
.zmc .bg-rail[data-state="failed"] {
  background: color-mix(in srgb, var(--danger) 8%, var(--paper-raised));
  box-shadow: inset 2px 0 0 var(--danger);
}
.zmc .bg-rail__ic { flex: none; display: grid; color: var(--t3-working); }
.zmc .bg-rail[data-state="approval"] .bg-rail__ic { color: var(--warn); }
.zmc .bg-rail[data-state="ready"] .bg-rail__ic { color: var(--ok); }
.zmc .bg-rail[data-state="failed"] .bg-rail__ic { color: var(--danger); }
.zmc .bg-rail__dm { display: grid; grid-template-columns: repeat(2, 3px); gap: 2px; }
.zmc .bg-rail__dm i { width: 3px; height: 3px; border-radius: 50%; background: currentColor; animation: zmc-pulse 1.1s ease-in-out infinite; }
.zmc .bg-rail__dm i:nth-child(2) { animation-delay: 180ms; }
.zmc .bg-rail__dm i:nth-child(3) { animation-delay: 360ms; }
.zmc .bg-rail__dm i:nth-child(4) { animation-delay: 540ms; }
.zmc .bg-rail__t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zmc .bg-rail__act {
  flex: none; height: 22px; padding: 0 var(--s2);
  border: 0; border-radius: var(--pill); background: transparent;
  color: var(--link); font-size: var(--fs-1); font-weight: 600; white-space: nowrap;
}
.zmc .bg-rail__act:hover { background: var(--tint-hover); }
.zmc .bg-rail__dismiss {
  flex: none; width: 20px; height: 20px; display: grid; place-items: center; padding: 0;
  border: 0; border-radius: var(--r0); background: none; color: var(--ink-faint);
}
.zmc .bg-rail__dismiss:hover { color: var(--ink); background: var(--tint-hover); }
.zmc .bg-rail__menu {
  position: absolute; top: calc(100% + 2px); left: var(--s2); right: var(--s2); z-index: 35;
  padding: var(--s1); border: 1px solid var(--rule); border-radius: var(--r2);
  background: var(--paper-raised); box-shadow: var(--shadow);
  animation: zmc-fade 120ms ease;
}
.zmc .bg-rail__dot { flex: none; width: 7px; height: 7px; border-radius: 50%; margin-top: 5px; background: var(--t3-working); }
.zmc .bg-rail__dot--approval { background: var(--warn); }
.zmc .bg-rail__dot--ready { background: var(--ok); }
.zmc .bg-rail__dot--failed { background: var(--danger); }

/* ---------- disconnect banner ---------- */
.zmc .conn-banner {
  flex: none; display: flex; flex-direction: column; gap: 4px;
  padding: var(--s2) var(--s3);
  border-bottom: 1px solid var(--rule);
  background: color-mix(in srgb, var(--warn) 8%, var(--paper-raised));
  box-shadow: inset 2px 0 0 var(--warn);
  font-size: var(--fs-2);
}
.zmc .conn-banner__row { display: flex; align-items: flex-start; gap: var(--s2); min-width: 0; }
.zmc .conn-banner__i { flex: none; color: var(--warn); margin-top: 1px; }
.zmc .conn-banner__tx { flex: 1; min-width: 0; line-height: 1.4; }
.zmc .conn-banner__t { font-weight: 500; color: var(--ink); }
.zmc .conn-banner__sub { color: var(--ink-muted); font-size: var(--fs-1); }
.zmc .conn-banner__acts { display: flex; flex-wrap: wrap; gap: var(--s1); margin-left: 22px; }

/* ---------- slim highlight discussion filter bar ---------- */
.zmc .filter-bar {
  flex: none; display: flex; align-items: center; justify-content: space-between; gap: var(--s2);
  min-height: 32px; padding: 4px var(--s2) 4px var(--s3);
  border-bottom: 1px solid var(--lens-border);
  background: var(--lens-bg);
  box-shadow: inset 2px 0 0 var(--lens);
  font-size: var(--fs-1);
}
.zmc .filter-bar:focus-visible { outline: 2px solid var(--lens); outline-offset: -2px; }
.zmc .filter-bar__main {
  display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; flex-wrap: wrap;
}
.zmc .filter-bar__swatch {
  flex: none; width: 7px; height: 7px; border-radius: 2px;
  background: var(--lens); border: 1px solid rgb(0 0 0 / 0.14);
}
.zmc .filter-bar__t {
  min-width: 0; font-weight: 500; color: var(--ink);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.zmc .filter-bar__cnt { color: var(--ink-muted); font-weight: 400; font-variant-numeric: tabular-nums; }
.zmc .filter-bar__orphan { color: var(--orphan-ink); white-space: nowrap; }
.zmc .filter-bar__relink { color: var(--orphan-ink); font-weight: 600; font-size: var(--fs-1); padding: 0 2px; height: auto; }
.zmc .filter-bar__relink:disabled { opacity: 0.5; }
.zmc .filter-bar__acts { flex: none; display: inline-flex; align-items: center; gap: 2px; }
.zmc .filter-bar__jump, .zmc .filter-bar__clear { height: 22px; padding: 0 6px; font-size: var(--fs-1); gap: 3px; }
.zmc .mark-lens-foot { display: flex; justify-content: center; padding-top: var(--s2); border-top: 1px dashed var(--rule); }
.zmc .mark-lens-foot__btn { color: var(--lens); }

/* ---------- reading-only empty state ---------- */
.zmc .empty--reading { display: flex; flex-direction: column; align-items: center; gap: var(--s2); max-width: 22rem; margin: 0 auto; padding: var(--s4) var(--s3); }
.zmc .empty--reading .mark { width: 32px; height: 32px; margin-bottom: var(--s2); }
.zmc .empty--reading h2 { font-size: var(--fs-5); font-weight: 600; margin-bottom: var(--s1); }
.zmc .empty__quiet { margin: 0 auto var(--s2); font-size: var(--fs-2); font-weight: 500; color: var(--ink); }
.zmc .empty__hint { margin: 0 auto; font-size: var(--fs-2); line-height: 1.5; color: var(--ink-muted); }

/* ---------- load earlier & dock stability ---------- */
.zmc .earlier-bar { display: flex; justify-content: center; padding: 0 0 var(--s2); }
.zmc .dock { flex: none; }

/* ---------- clean composer strip (active attachments only) ---------- */
.zmc .cstrip { display: flex; flex-direction: column; gap: 6px; padding-right: var(--s1); }
.zmc .cstrip__now { display: flex; flex-wrap: wrap; gap: var(--s1); }
.zmc .chip--now { border-color: var(--rule-strong); color: var(--ink); background: var(--paper-raised); }
.zmc .chip--sel { background: color-mix(in srgb, var(--link) 6%, var(--paper-raised)); border-color: color-mix(in srgb, var(--link) 25%, var(--rule)); }
.zmc .chip--foreign { border-style: dashed; border-color: color-mix(in srgb, var(--lens) 50%, var(--rule-strong)); background: color-mix(in srgb, var(--lens) 6%, var(--paper-raised)); color: var(--ink); }
.zmc .chip__pg { font-size: 10px; color: var(--ink-faint); font-variant-numeric: tabular-nums; margin-left: 3px; }
.zmc .chip__agent { margin-right: 2px; flex: none; }
.zmc .thumb--mini { width: 72px; height: 54px; }
.zmc .thumb--mini .thumb__img { object-fit: contain; background: var(--paper-sunk); }
.zmc .thumb__agent { position: absolute; right: 3px; top: 3px; pointer-events: none; }
.zmc .thumb__pg {
  position: absolute; left: 3px; bottom: 3px; padding: 1px 4px;
  border-radius: var(--r0); background: rgb(0 0 0 / 0.65); color: #fff;
  font-size: 9px; line-height: 1.25; font-variant-numeric: tabular-nums; pointer-events: none;
}
.zmc .chip__preview {
  width: 100%; padding: var(--s2) var(--s3); border: 1px solid var(--rule); border-radius: var(--r1);
  background: var(--paper-sunk); font-size: var(--fs-2); line-height: 1.45; color: var(--ink);
  display: grid; gap: 4px;
}
.zmc .chip__preview-lbl { font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--ink-faint); }
.zmc .chip__preview-txt { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }

/* ---------- unified T3 provider/model/effort picker ---------- */
.zmc .prov-dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--prov-unknown); }
.zmc .prov-dot--codex { background: var(--prov-codex); }
.zmc .prov-dot--claude { background: var(--prov-claude); }
.zmc .prov-dot--antigravity { background: var(--prov-antigravity); }
.zmc .prov-dot--off { background: var(--danger); opacity: 0.7; }
.zmc .mdd--t3 { width: min(312px, 100%); }
.zmc .mdd__ptabs {
  flex: none; display: flex; gap: 2px; padding: var(--s1);
  border-bottom: 1px solid var(--rule); overflow-x: auto; scrollbar-width: none;
}
.zmc .mdd__ptab {
  flex: 1 0 auto; display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  height: var(--h-sm); padding: 0 var(--s2); border: 0; border-radius: var(--r1);
  background: transparent; color: var(--ink-muted); font-size: var(--fs-2); font-weight: 500; white-space: nowrap;
  transition: background var(--ease), color var(--ease);
}
.zmc .mdd__ptab:hover { background: var(--tint-hover); color: var(--ink); }
.zmc .mdd__ptab[aria-selected="true"] { background: var(--tint-on); color: var(--ink); }
.zmc .mdd__ptab--off { opacity: 0.65; }
.zmc .mdd__handoff-hint {
  flex: none; display: flex; align-items: center; gap: 6px;
  padding: 6px var(--s3); border-top: 1px solid var(--rule);
  background: color-mix(in srgb, var(--info) 6%, transparent);
  color: var(--ink-muted); font-size: var(--fs-1); line-height: 1.35;
}
.zmc .mdd__handoff-hint svg { color: var(--info); }

/* ---------- inline dividers & handoff popover ---------- */
.zmc .day-div {
  display: flex; align-items: center; gap: var(--s2); margin: var(--s1) 0;
  color: var(--ink-faint); font-size: 10px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase;
}
.zmc .day-div::before, .zmc .day-div::after { content: ""; flex: 1; height: 1px; background: var(--rule); }
.zmc .handoff-div { position: relative; display: flex; flex-direction: column; align-items: center; margin: var(--s1) 0; }
.zmc .handoff-div__line { display: flex; align-items: center; gap: var(--s2); width: 100%; }
.zmc .handoff-div__line::before, .zmc .handoff-div__line::after { content: ""; flex: 1; height: 1px; background: var(--handoff-line); }
.zmc .handoff-div__pill {
  display: inline-flex; align-items: center; gap: 5px; max-width: 96%;
  padding: 2px var(--s2); border: 1px solid var(--handoff-line); border-radius: var(--pill);
  background: var(--handoff-bg); color: var(--ink-muted); font-size: var(--fs-1);
  overflow: hidden; white-space: nowrap;
}
.zmc .handoff-div__t { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zmc .handoff-div__sep { color: var(--ink-faint); }
.zmc .handoff-div__omit {
  flex: none; padding: 0 2px; border: 0; border-radius: var(--r0); background: none;
  color: var(--link); font-size: var(--fs-1); font-weight: 500;
  text-decoration: underline; text-underline-offset: 2px;
}
.zmc .handoff-div__omit:hover { color: var(--ink); }
.zmc .handoff-pop {
  position: absolute; top: calc(100% + 4px); left: 50%; transform: translateX(-50%); z-index: 30;
  width: min(296px, calc(100% - 8px)); padding: var(--s2);
  border: 1px solid var(--rule-strong); border-radius: var(--r2);
  background: var(--paper-raised); box-shadow: var(--shadow);
  display: flex; flex-direction: column; gap: 6px;
  animation: zmc-fade 120ms ease;
}
.zmc .handoff-pop__head { font-size: var(--fs-1); color: var(--ink-muted); font-weight: 500; }
.zmc .handoff-pop__list { display: flex; flex-direction: column; gap: 3px; max-height: 160px; overflow-y: auto; }
.zmc .handoff-pop__item {
  display: flex; align-items: center; gap: 6px; width: 100%; padding: 5px var(--s2);
  border: 1px solid var(--rule); border-radius: var(--r1);
  background: var(--paper); color: var(--ink); font-size: var(--fs-1); text-align: left;
}
.zmc .handoff-pop__item:hover:not(:disabled) { border-color: var(--rule-strong); background: var(--tint-hover); }
.zmc .handoff-pop__item:disabled { opacity: 0.6; }
.zmc .handoff-pop__item svg { width: 13px; height: 13px; flex: none; color: var(--ink-muted); }
.zmc .handoff-pop__lbl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zmc .handoff-pop__st { flex: none; font-size: 10px; color: var(--ink-muted); }
.zmc .handoff-pop__item--queued .handoff-pop__st { color: var(--ok); }
.zmc .handoff-pop__acts { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--s1); padding-top: 2px; }

/* ---------- quiet per-message attribution, origin icon, hover time & stopped note ---------- */
.zmc .msg__meta {
  display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px;
  min-height: 18px; margin-bottom: 3px; font-size: var(--fs-1); color: var(--ink-muted);
}
.zmc .attr-pill {
  display: inline-flex; align-items: center; gap: 5px; height: 18px; padding: 0;
  border: 0; background: transparent;
  color: var(--ink-muted); font-size: var(--fs-1); font-weight: 500; white-space: nowrap;
}
.zmc .attr-pill__t { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zmc .origin-ic {
  display: inline-flex; align-items: center; justify-content: center;
  width: 14px; height: 14px; color: var(--ink-faint); opacity: 0.72;
}
.zmc .msg__time {
  margin-left: auto; color: var(--ink-faint); font-variant-numeric: tabular-nums; white-space: nowrap;
  opacity: 0; transition: opacity var(--ease);
}
.zmc :is(.msg:hover, .msg:focus-within) .msg__time { opacity: 1; }
@media (hover: none) { .zmc .msg__time { opacity: 0.7; } }

.zmc .stopnote--quiet {
  display: block; padding: 0; margin: 2px 0 0;
  border: 0; background: transparent;
  color: var(--ink-faint); font-size: var(--fs-1); font-style: italic;
}

/* ---------- user message wrappers, thumbnails, 2-line quote cards & sent context ---------- */
.zmc .msg--user-wrap { display: flex; flex-direction: column; align-items: flex-end; gap: 3px; }
.zmc .ubub__meta {
  display: flex; align-items: center; gap: 4px; padding-right: 2px; min-height: 16px;
}
.zmc .ubub__ctx-btn, .zmc .ubub__act-btn {
  width: 20px; height: 20px; color: var(--ink-faint);
  opacity: 0; transition: opacity var(--ease), color var(--ease);
}
.zmc :is(.msg--user-wrap:hover, .msg--user-wrap:focus-within) :is(.ubub__ctx-btn, .ubub__act-btn),
.zmc .msg--confirming .ubub__act-btn { opacity: 1; }
.zmc .ubub__del-btn:hover { color: var(--danger); }
@media (hover: none) { .zmc :is(.ubub__ctx-btn, .ubub__act-btn) { opacity: 0.8; } }
.zmc .ubub__confirm {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px var(--s2);
  max-width: min(92%, 34rem); padding: 6px var(--s2);
  border: 1px solid var(--rule-strong); border-radius: var(--r1);
  background: var(--paper-raised); color: var(--ink-muted); font-size: var(--fs-1); line-height: 1.35;
}
.zmc .ubub__confirm-tx { flex: 1 1 160px; text-align: right; }
.zmc .ubub__confirm-acts { display: flex; flex: none; align-items: center; gap: var(--s1); }
.zmc .ubub__confirm-del {
  background: var(--danger); border-color: var(--danger); color: #fff;
}
.zmc .ubub__confirm-del:hover:not(:disabled) { filter: brightness(0.92); }
.zmc .msg--pending .ubub { opacity: 0.72; border-style: dashed; }
.zmc .pending-bar {
  display: flex; flex-wrap: wrap; align-items: center; gap: var(--s1) var(--s2);
  max-width: min(88%, 34rem); font-size: var(--fs-1); color: var(--ink-muted);
}
.zmc .pending-bar--uncertain { color: var(--orphan-ink); }

.zmc .ubub__thumbs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: var(--s2); }
.zmc .uthumb {
  display: inline-flex; flex-direction: column; align-items: flex-start; gap: 2px;
  padding: 0; border: 0; background: transparent; color: var(--ink-muted);
  text-align: left; max-width: 82px;
}
.zmc .uthumb__frame {
  position: relative; width: 72px; height: 54px; overflow: hidden;
  border: 1px solid var(--rule-strong); border-radius: var(--r1);
  background: var(--paper-sunk); display: grid; place-items: center;
  transition: border-color var(--ease);
}
.zmc .uthumb:hover:not(.uthumb--missing) .uthumb__frame { border-color: var(--ink-muted); }
.zmc .uthumb__img { width: 100%; height: 100%; object-fit: contain; display: block; }
.zmc .uthumb__shimmer {
  position: absolute; inset: 0; background: color-mix(in srgb, var(--ink) 8%, var(--paper-sunk));
  animation: zmc-pulse 1100ms ease-in-out infinite;
}
.zmc .uthumb__unavail {
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px;
  color: var(--ink-faint); font-size: 9px;
}
.zmc .uthumb__unavail svg { width: 14px; height: 14px; }
.zmc .uthumb__lbl {
  width: 72px; font-size: 10px; color: var(--ink-muted);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

.zmc .ubub__quotes { display: flex; flex-direction: column; gap: 6px; margin-bottom: var(--s2); }
.zmc .uquote {
  border-left: 2px solid var(--lens);
  padding: 2px 0 2px 8px;
  border-radius: 0 var(--r0) var(--r0) 0;
  background: color-mix(in srgb, var(--ink) 3%, transparent);
}
.zmc .uquote__toggle {
  display: flex; align-items: flex-start; gap: 6px; width: 100%;
  padding: 2px 4px 2px 0; border: 0; background: transparent;
  color: var(--ink); text-align: left; font-size: var(--fs-2); line-height: 1.4;
}
.zmc .uquote__toggle:hover .uquote__text { color: var(--ink); }
.zmc .uquote__body { flex: 1; min-width: 0; }
.zmc .uquote__text {
  font-style: italic; color: var(--ink-muted);
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  overflow-wrap: anywhere;
}
.zmc .uquote--open .uquote__text {
  display: block; -webkit-line-clamp: unset; color: var(--ink); white-space: pre-wrap;
}
.zmc .uquote__pg {
  flex: none; padding: 0 4px; border-radius: var(--r0);
  background: color-mix(in srgb, var(--ink) 6%, transparent);
  color: var(--ink-faint); font-size: 10px; font-variant-numeric: tabular-nums;
}
.zmc .uquote__extra {
  display: flex; flex-direction: column; gap: 4px; padding: 4px 4px 4px 0;
  font-size: var(--fs-1);
}
.zmc .uquote__note { color: var(--ink-muted); line-height: 1.4; overflow-wrap: anywhere; }
.zmc .uquote__note-lbl { font-weight: 600; color: var(--ink); }
.zmc .uquote__acts { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s2); }
.zmc .uquote__go, .zmc .uquote__filter {
  display: inline-flex; align-items: center; gap: 3px; height: 20px; padding: 0 4px;
  font-size: var(--fs-1); color: var(--link);
}

/* ---------- shared anchor pill & orphan cite ---------- */
.zmc .anchor-pill {
  display: inline-flex; align-items: center; max-width: 100%; height: 18px;
  border: 1px solid var(--lens-border); border-radius: var(--pill);
  background: var(--lens-bg); overflow: hidden;
}
.zmc .anchor-pill--orphan { border-color: color-mix(in srgb, var(--warn) 45%, var(--rule)); background: var(--orphan-bg); }
.zmc .anchor-pill__jump {
  display: inline-flex; align-items: center; gap: 4px; height: 100%; padding: 0 6px;
  border: 0; background: none; color: var(--ink); font-size: 10px; font-weight: 500;
  min-width: 0; max-width: 18ch;
}
.zmc .anchor-pill__jump:hover { background: var(--tint-hover); }
.zmc .anchor-pill__swatch { flex: none; width: 6px; height: 6px; border-radius: 2px; background: var(--lens); }
.zmc .anchor-pill__lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zmc .anchor-pill__unlink { width: 11px; height: 11px; color: var(--orphan-ink); flex: none; }
.zmc .anchor-pill__filter {
  display: inline-grid; place-items: center; width: 18px; height: 100%; padding: 0;
  border: 0; border-left: 1px solid var(--lens-border); background: none; color: var(--lens);
}
.zmc .anchor-pill__filter:hover { background: var(--tint-hover); }
.zmc .anchor-pill__filter svg { width: 10px; height: 10px; }
.zmc .cite--orphan .cite__t { border: 1px solid color-mix(in srgb, var(--warn) 45%, var(--rule)); background: var(--orphan-bg); color: var(--orphan-ink); }
.zmc .cite--orphan .cite__t > svg:not(.cite__unlink) { display: none; }
.zmc .cite__unlink { width: 11px; height: 11px; color: var(--orphan-ink); flex: none; margin-right: 2px; }

/* ---------- T3 approval card ---------- */
.zmc .perm--t3 .perm__head { display: flex; align-items: center; gap: var(--s2); flex-wrap: wrap; margin-bottom: 4px; }
.zmc .perm--t3 .perm__origin { margin-left: auto; }
.zmc .perm__dw {
  display: flex; align-items: center; gap: 6px; margin: var(--s2) 0; padding: 6px var(--s2);
  border: 1px solid color-mix(in srgb, var(--danger) 45%, var(--rule)); border-radius: var(--r1);
  background: color-mix(in srgb, var(--danger) 10%, var(--paper-raised));
  color: var(--danger); font-size: var(--fs-2); font-weight: 600;
}
.zmc .perm__preview {
  margin: var(--s2) 0 0; padding: var(--s2) var(--s3); border-radius: var(--r1);
  background: var(--paper-sunk); font: var(--fs-1)/1.5 var(--mono);
  white-space: pre-wrap; overflow-wrap: anywhere; max-height: 180px; overflow-y: auto;
  color: var(--ink-muted);
}
.zmc .perm__warn { margin-top: 4px; font-size: var(--fs-1); color: var(--warn); }
.zmc .perm__feedback { margin-top: var(--s2); }
.zmc .perm__feedback .input { width: 100%; }
.zmc .perm__always { font-size: var(--fs-1); color: var(--ink-muted); }
.zmc .perm__na { margin-top: var(--s2); font-size: var(--fs-1); color: var(--ink-muted); font-style: italic; }

/* ---------- inline user-question (.ask) card ---------- */
.zmc .ask {
  padding: var(--s3) var(--s4); border: 1px solid var(--rule-strong); border-radius: var(--r2);
  background: var(--paper-raised); box-shadow: inset 2px 0 0 var(--info);
  animation: zmc-rise 120ms ease;
}
.zmc .ask__head { display: flex; align-items: center; gap: var(--s2); font-size: var(--fs-2); color: var(--ink-muted); margin-bottom: var(--s1); }
.zmc .ask__head svg { color: var(--info); }
.zmc .ask__step { margin-left: auto; font-size: var(--fs-1); font-variant-numeric: tabular-nums; color: var(--ink-faint); }
.zmc .ask__q { font-size: var(--fs-3); font-weight: 500; line-height: 1.45; margin-bottom: var(--s2); color: var(--ink); }
.zmc .ask__opts { display: grid; gap: 4px; }
.zmc .ask__opt {
  display: flex; align-items: flex-start; gap: var(--s2); width: 100%;
  padding: 6px var(--s2); border: 1px solid transparent; border-radius: var(--r1);
  background: transparent; text-align: left; color: var(--ink); cursor: pointer;
  transition: background var(--ease), border-color var(--ease);
}
.zmc .ask__opt:hover { background: var(--tint-hover); }
.zmc .ask__opt--on { background: color-mix(in srgb, var(--info) 8%, transparent); border-color: color-mix(in srgb, var(--info) 32%, var(--rule)); }
.zmc .ask__mark {
  flex: none; width: 15px; height: 15px; margin-top: 2px;
  border: 1.5px solid var(--rule-strong); border-radius: 50%; display: grid; place-items: center;
}
.zmc .ask__chk { border-radius: var(--r0); }
.zmc .ask__opt--on .ask__mark { border-color: var(--info); background: var(--info); color: var(--paper-raised); }
.zmc .ask__opt--on .ask__mark svg { width: 11px; height: 11px; stroke-width: 2.2; }
.zmc .ask__opt--on .ask__mark:not(.ask__chk) { box-shadow: inset 0 0 0 3px var(--paper-raised); }
.zmc .ask__otx { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.zmc .ask__ol { font-size: var(--fs-2); font-weight: 500; line-height: 1.35; }
.zmc .ask__od { font-size: var(--fs-1); color: var(--ink-muted); line-height: 1.35; }
.zmc .ask__custom { display: flex; align-items: center; gap: var(--s2); padding: 4px var(--s2); }
.zmc .ask__custom .input { flex: 1; min-width: 0; }
.zmc .ask__foot { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s2); margin-top: var(--s3); }
.zmc .ask__spacer { flex: 1; }
.zmc .ask--done {
  display: flex; flex-wrap: wrap; align-items: flex-start; gap: var(--s2); padding: var(--s2) var(--s3);
  border-color: var(--rule); background: transparent; box-shadow: none; color: var(--ink-muted);
  font-size: var(--fs-2);
}
.zmc .ask--done svg { width: 14px; height: 14px; color: var(--ok); flex: none; margin-top: 2px; }
.zmc .ask--done__list { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
.zmc .ask--done__row { display: flex; align-items: baseline; gap: var(--s2); min-width: 0; }
.zmc .ask--done .ask__sum { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zmc .ask--done .ask__res { flex: none; color: var(--ink); font-weight: 500; }

/* ---------- inline agent marks card (.imarks) & header popover (.amarks-pop) ---------- */
.zmc .imarks {
  margin-top: var(--s2); border-radius: var(--r2); font-size: var(--fs-1);
}
.zmc .imarks--preparing, .zmc .imarks--resolved {
  background: transparent; border: 0;
}
.zmc .imarks__quiet {
  display: inline-flex; align-items: center; gap: 5px;
  color: var(--amark-ink); font-size: var(--fs-1); opacity: 0.85;
}
.zmc .imarks__quiet svg { width: 12px; height: 12px; }
.zmc .imarks--pending {
  border: 1px solid var(--amark-border); background: var(--amark-bg); overflow: hidden;
}
.zmc .imarks__head {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s1);
  padding: 5px var(--s2); border-bottom: 1px solid var(--amark-border);
}
.zmc .imarks__title {
  display: inline-flex; align-items: center; gap: 5px;
  color: var(--amark-ink); font-weight: 600; font-size: var(--fs-1);
}
.zmc .imarks__title svg { width: 12px; height: 12px; }
.zmc .imarks__head-acts { display: inline-flex; align-items: center; gap: 4px; }
.zmc .imarks__collapsed {
  display: flex; align-items: center; gap: 6px;
}
.zmc .imarks__summary {
  display: inline-flex; align-items: center; gap: 5px; padding: 2px 6px 2px 0;
  border: 0; background: transparent; color: var(--ink-muted); font-size: var(--fs-1);
}
.zmc .imarks__summary:hover { color: var(--ink); }
.zmc .imarks__summary svg { width: 12px; height: 12px; }
.zmc .imarks__chev { transition: transform var(--ease); }
.zmc .imarks--open .imarks__chev { transform: rotate(180deg); }
.zmc .imarks__undo { font-size: var(--fs-1); color: var(--link); height: 20px; padding: 0 4px; }
.zmc .imarks__list { display: flex; flex-direction: column; background: var(--paper-raised); }
.zmc .imarks--resolved.imarks--open .imarks__list {
  margin-top: 4px; border: 1px solid var(--rule); border-radius: var(--r1); overflow: hidden;
}
.zmc .imarks__foot {
  display: flex; justify-content: flex-end; padding: 4px var(--s2);
  border-top: 1px solid var(--rule); background: var(--paper-sunk);
}
.zmc .imarks__result {
  padding: 4px var(--s2); border-bottom: 1px solid var(--rule);
  background: color-mix(in srgb, var(--ok) 10%, var(--paper-raised));
  color: var(--ink); font-size: var(--fs-1); font-weight: 500;
}

/* ---------- notebook echo bar (.nb-echo) & inline vault-note card (.inote) ---------- */
.zmc .nb-echo { flex: none; border-bottom: 1px solid var(--rule); background: var(--paper-sunk); font-size: var(--fs-1); }
.zmc .nb-echo__toggle { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 28px; padding: 3px var(--s2) 3px var(--s3); border: 0; background: none; color: var(--ink-muted); font-size: inherit; text-align: left; }
.zmc .nb-echo__toggle:hover { color: var(--ink); }
.zmc :is(.nb-echo, .inote) svg { flex: none; width: 12px; height: 12px; }
.zmc .nb-echo__sum { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink-faint); }
.zmc .nb-echo--open .nb-echo__chev { transform: rotate(180deg); }
.zmc .nb-echo__list { max-height: 40vh; overflow: auto; padding: 0 var(--s2) var(--s2) var(--s3); }
.zmc :is(.nb-echo__item, .inote--pending) { display: flex; flex-direction: column; gap: 3px; min-width: 0; max-width: 100%; }
.zmc .nb-echo__item { padding-top: var(--s2); margin-top: var(--s2); border-top: 1px solid var(--rule); }
.zmc :is(.nb-echo__head, .inote__head, .nb-echo__links, .inote__meta, .inote__links, .nb-echo__acts, .inote__foot, .inote--sent) { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 6px; min-width: 0; max-width: 100%; }
.zmc :is(.nb-echo__badge, .inote__badge) { padding: 0 5px; border: 1px solid var(--rule-strong); border-radius: var(--r1); color: var(--ink-muted); font-size: 10.5px; }
.zmc :is(.nb-echo__title, .inote__title) { flex: 1 1 140px; min-width: 0; max-width: 100%; color: var(--ink); font-weight: 500; overflow-wrap: anywhere; }
.zmc :is(.nb-echo__excerpt, .inote__body) { color: var(--ink-muted); overflow: hidden; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.zmc .inote__body--open { display: block; white-space: pre-wrap; max-height: 40vh; overflow: auto; }
.zmc :is(.nb-echo__link, .inote__link, .inote__expand) { padding: 0; border: 0; background: none; height: auto; min-width: 0; max-width: 100%; overflow-wrap: anywhere; text-align: left; color: var(--link); font-size: inherit; }
.zmc .inote { margin-top: var(--s2); font-size: var(--fs-1); color: var(--ink-muted); }
.zmc .inote--pending { padding: 6px var(--s2); border: 1px solid var(--rule-strong); border-radius: var(--r2); background: var(--paper-raised); }
.zmc :is(.inote__hint, .inote__tags) { color: var(--ink-faint); }
.zmc .inote__why { font-style: italic; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zmc .inote__expand { align-self: flex-start; }
.zmc .inote__err { color: var(--danger); }
.zmc .inote__ok { color: var(--ok); }

.zmc .amarks-pop {
  position: absolute; top: 40px; right: var(--s2); bottom: auto; left: auto; z-index: 42;
  width: min(328px, calc(100% - 16px)); max-height: min(72vh, 460px); padding: 0;
  display: flex; flex-direction: column;
  border: 1px solid var(--rule-strong); border-radius: var(--r2);
  background: var(--paper-raised); box-shadow: var(--shadow); overflow: hidden;
  animation: zmc-fade 120ms ease;
}
.zmc .amarks-pop__head {
  flex: none; display: flex; align-items: center; justify-content: space-between;
  padding: 6px var(--s2) 6px var(--s3); border-bottom: 1px solid var(--rule);
}
.zmc .amarks-pop__title {
  display: inline-flex; align-items: center; gap: 6px;
  font-size: var(--fs-2); font-weight: 600; color: var(--ink);
}
.zmc .amarks-pop__title svg { width: 13px; height: 13px; color: var(--amark-ink); }
.zmc .amarks-pop__filter-row {
  flex: none; padding: 6px var(--s3); border-bottom: 1px solid var(--rule);
  display: flex; align-items: center; gap: var(--s2);
}
.zmc .amarks-pop__empty { padding: var(--s4) var(--s3); font-size: var(--fs-2); color: var(--ink-muted); text-align: center; }
.zmc .amarks__filter {
  flex: none; display: inline-flex; align-items: center; gap: 4px;
  height: 24px; padding: 0 8px; border: 1px solid var(--amark-border);
  border-radius: var(--pill); background: var(--paper-raised); color: var(--ink-muted);
  font-size: var(--fs-1); font-weight: 500; white-space: nowrap;
}
.zmc .amarks__filter:hover { color: var(--ink); border-color: var(--info); }
.zmc .amarks__filter[aria-pressed="true"] {
  background: var(--info); border-color: var(--info); color: var(--paper-raised);
}
.zmc .amarks__filter svg { width: 12px; height: 12px; }
.zmc .amarks__note {
  flex: none; padding: 6px var(--s3); border-bottom: 1px solid var(--rule);
  font-size: var(--fs-1); color: var(--ink-muted); line-height: 1.4;
}
.zmc .amarks__list { display: flex; flex-direction: column; overflow-y: auto; flex: 1 1 auto; }
.zmc .amarks__row {
  display: flex; flex-direction: column; gap: 4px;
  padding: var(--s2) var(--s3); border-bottom: 1px solid var(--rule);
}
.zmc .amarks__row--compact { padding: 6px var(--s2); }
.zmc .amarks__row:last-child { border-bottom: 0; }
.zmc .amarks__row-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: var(--fs-1); }
.zmc .amarks__kind { display: inline-grid; color: var(--ink-muted); }
.zmc .amarks__kind svg { width: 12px; height: 12px; }
.zmc .amarks__pg { font-weight: 600; color: var(--ink); font-variant-numeric: tabular-nums; }
.zmc .badge--agent {
  display: inline-flex; align-items: center; gap: 3px; height: 17px; padding: 0 5px;
  border-radius: var(--pill); background: var(--amark-bg); color: var(--amark-ink);
  font-size: 10px; font-weight: 600;
}
.zmc .badge--agent svg { width: 10px; height: 10px; }
.zmc .amarks__status { margin-left: auto; color: var(--ink-muted); font-size: 10px; font-weight: 500; }
.zmc .amarks__row--conflict .amarks__status { color: var(--danger); }
.zmc .amarks__excerpt { font-size: var(--fs-1); line-height: 1.4; color: var(--ink); overflow-wrap: anywhere; }
.zmc .amarks__quote { font-style: italic; color: var(--ink); }
.zmc .amarks__comment { color: var(--ink-muted); }
.zmc .amarks__reason { color: var(--danger); font-weight: 500; margin-top: 2px; }
.zmc .amarks__acts { display: flex; flex-wrap: wrap; gap: var(--s1); }
.zmc .amarks__foot {
  flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: var(--s2);
  padding: 6px var(--s3); border-top: 1px solid var(--rule); background: var(--paper-sunk);
}
.zmc .amarks__spacer { flex: 1; }
.zmc .amarks__result {
  flex: none; padding: 5px var(--s3); border-bottom: 1px solid var(--rule);
  background: color-mix(in srgb, var(--ok) 10%, var(--paper-raised));
  color: var(--ink); font-size: var(--fs-1); font-weight: 500;
}

/* ---------- figures gallery popover ---------- */
.zmc .ctools { flex-wrap: wrap; gap: 4px; }
.zmc .ctools .pick--model { flex: 0 1 auto; min-width: 90px; }
.zmc .ctools .stat__t { order: 10; flex-basis: 100%; white-space: normal; line-height: 1.3; }
.zmc .ctools .stat__t:empty { display: none; }
.zmc .chat-mode { position: relative; flex: none; font-size: var(--fs-1); gap: 4px; border-color: var(--rule); }
.zmc .chat-mode svg { width: 12px; height: 12px; }
.zmc .chat-mode__value { color: var(--ink); font-weight: 500; }
.zmc .chat-mode select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.zmc .chat-mode:focus-within { outline: 2px solid var(--focus); }
.zmc .chat-mode:has(select:disabled) { opacity: .65; }
.zmc .chat-mode select:disabled { cursor: default; }
@container zmc (max-width: 570px) { .zmc .chat-mode__title { display: none; } }
@container zmc (max-width: 490px) { .zmc .ctools:has(.chat-mode) .cauto__t { display: none; } }
.zmc .fig-btn { flex: none; color: var(--ink-muted); }
.zmc .fig-btn:hover { color: var(--ink); }
.zmc .cauto {
  flex: none; display: inline-flex; align-items: center; gap: 4px;
  height: var(--h-sm); padding: 0 7px;
  border: 1px solid var(--rule); border-radius: var(--pill);
  background: transparent; color: var(--ink-muted);
  font-size: var(--fs-1); font-weight: 500; white-space: nowrap;
  transition: background var(--ease), border-color var(--ease), color var(--ease);
}
.zmc .cauto svg { width: 12px; height: 12px; flex: none; }
.zmc .cauto:hover { background: var(--tint-hover); color: var(--ink); border-color: var(--rule-strong); }
.zmc .cauto[aria-pressed="true"] {
  background: color-mix(in srgb, var(--link) 11%, var(--paper-raised));
  border-color: color-mix(in srgb, var(--link) 36%, var(--rule));
  color: var(--link);
}
.zmc .cauto[aria-pressed="true"]:hover {
  background: color-mix(in srgb, var(--link) 16%, var(--paper-raised));
}
.zmc .fig-pop {
  position: absolute; bottom: calc(100% + 6px); left: 0; right: 0; width: auto; z-index: 38;
  max-height: min(65vh, 420px); padding: 0; display: flex; flex-direction: column;
  border: 1px solid var(--rule-strong); border-radius: var(--r2);
  background: var(--paper-raised); box-shadow: var(--shadow); overflow: hidden;
  animation: zmc-fade 120ms ease;
}
.zmc .fig-pop__head {
  flex: none; display: flex; align-items: center; justify-content: space-between;
  padding: 6px var(--s2) 6px var(--s3); border-bottom: 1px solid var(--rule);
}
.zmc .fig-pop__title { font-size: var(--fs-2); font-weight: 600; color: var(--ink); }
.zmc .fig-pop__err { padding: 6px var(--s3); font-size: var(--fs-1); color: var(--danger); border-bottom: 1px solid var(--rule); }
.zmc .fig-pop__empty { padding: var(--s4) var(--s3); font-size: var(--fs-2); color: var(--ink-muted); text-align: center; }
.zmc .fig-pop__body { overflow-y: auto; padding: var(--s2) var(--s3) var(--s3); display: flex; flex-direction: column; gap: var(--s3); }
.zmc .fig-pop__sec { display: flex; flex-direction: column; gap: 6px; }
.zmc .fig-pop__sec-lbl { font-size: 10px; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; color: var(--ink-faint); }
.zmc .fig-pop__grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(92px, 1fr)); gap: var(--s2); }
.zmc .fig-card {
  position: relative; border: 1px solid var(--rule); border-radius: var(--r1);
  background: var(--paper); overflow: hidden; transition: border-color var(--ease);
}
.zmc .fig-card[draggable="true"] { cursor: grab; }
.zmc .fig-card[draggable="true"]:active { cursor: grabbing; }
.zmc .fig-card:hover { border-color: var(--rule-strong); }
.zmc .fig-card--page { border-style: dashed; }
.zmc .fig-card__main {
  display: flex; flex-direction: column; width: 100%; padding: 0; border: 0; background: transparent;
  color: var(--ink); text-align: left;
}
.zmc .fig-card__frame {
  position: relative; width: 100%; height: 64px; background: var(--paper-sunk);
  display: grid; place-items: center; overflow: hidden;
}
.zmc .fig-card__img { width: 100%; height: 100%; object-fit: contain; display: block; }
.zmc .fig-card__ph { color: var(--ink-faint); display: grid; place-items: center; }
.zmc .fig-card__ph svg { width: 18px; height: 18px; }
.zmc .fig-card__pg {
  position: absolute; left: 3px; bottom: 3px; padding: 1px 4px;
  border-radius: var(--r0); background: rgb(0 0 0 / 0.65); color: #fff;
  font-size: 9px; line-height: 1.2; font-variant-numeric: tabular-nums;
}
.zmc .fig-card__lbl {
  padding: 4px 6px; font-size: var(--fs-1); color: var(--ink);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.zmc .fig-card__crop {
  position: absolute; top: 3px; right: 3px; width: 22px; height: 22px;
  display: grid; place-items: center; padding: 0;
  border: 1px solid rgb(255 255 255 / 0.25); border-radius: var(--r0);
  background: rgb(0 0 0 / 0.58); color: #fff;
}
.zmc .fig-card__crop:hover { background: rgb(0 0 0 / 0.78); }
.zmc .fig-card__crop svg { width: 12px; height: 12px; }

/* ---------- shared Lightbox & read-only inspection modals ---------- */
.zmc .t3-lb, .zmc .ro-modal {
  position: absolute; inset: 0; z-index: 80;
  display: grid; place-items: center; padding: var(--s3);
  background: var(--scrim); animation: zmc-fade 120ms ease;
}
.zmc .t3-lb__dialog {
  width: 100%; max-width: 100%; max-height: 100%;
  display: flex; flex-direction: column; overflow: hidden;
  border: 1px solid var(--rule-strong); border-radius: var(--r2);
  background: var(--paper-raised); box-shadow: var(--shadow);
}
.zmc .t3-lb__head {
  flex: none; display: flex; align-items: center; justify-content: space-between; gap: var(--s2);
  padding: 6px var(--s2) 6px var(--s3); border-bottom: 1px solid var(--rule);
}
.zmc .t3-lb__title { display: inline-flex; align-items: center; gap: 6px; min-width: 0; font-size: var(--fs-2); font-weight: 600; color: var(--ink); }
.zmc .t3-lb__lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.zmc .t3-lb__pg {
  flex: none; padding: 1px 5px; border-radius: var(--r0);
  background: var(--paper-sunk); color: var(--ink-muted); font-size: 10px; font-variant-numeric: tabular-nums;
}
.zmc .t3-lb__head-acts { flex: none; display: inline-flex; align-items: center; gap: 2px; }
.zmc .t3-lb__stage {
  flex: 1 1 auto; min-height: 120px; overflow: auto;
  display: grid; place-items: center; padding: var(--s2); background: var(--paper-sunk);
}
.zmc .t3-lb__stage--full { place-items: start; }
.zmc .t3-lb__pic { position: relative; display: inline-block; line-height: 0; }
.zmc .t3-lb__img {
  display: block; max-width: 100%; max-height: 70vh; width: auto; height: auto;
  object-fit: contain; border-radius: var(--r0); user-select: none;
}
.zmc .t3-lb__stage--full .t3-lb__img { max-width: none; max-height: none; }
.zmc .t3-lb__crop-layer {
  position: absolute; inset: 0; cursor: crosshair; touch-action: none;
  background: rgb(0 0 0 / 0.16);
}
.zmc .t3-lb__crop-box {
  position: absolute; border: 2px solid #fff;
  box-shadow: 0 0 0 1px rgb(0 0 0 / 0.6), inset 0 0 0 1px rgb(0 0 0 / 0.4);
  background: rgb(255 255 255 / 0.12); pointer-events: none;
}
.zmc .t3-lb__caption {
  flex: none; padding: 6px var(--s3); border-top: 1px solid var(--rule);
  font-size: var(--fs-1); color: var(--ink-muted); line-height: 1.4; max-height: 72px; overflow-y: auto;
}
.zmc .t3-lb__foot {
  flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: var(--s1);
  padding: 6px var(--s2); border-top: 1px solid var(--rule); background: var(--paper-raised);
}
.zmc .t3-lb__spacer { flex: 1; }
.zmc .t3-lb__crop-actions { display: flex; gap: var(--s1); margin-inline-start: auto; }
.zmc .t3-lb__crop-hint { font-size: var(--fs-1); color: var(--ink-muted); }
.zmc .t3-lb__result:not(:empty) { padding: 5px var(--s2); font-size: var(--fs-1); color: var(--ink); overflow-wrap: anywhere; }

.zmc .ro-modal__card {
  width: 100%; max-width: 100%; max-height: 92%;
  display: flex; flex-direction: column; overflow: hidden;
  border: 1px solid var(--rule-strong); border-radius: var(--r2);
  background: var(--paper-raised); box-shadow: var(--shadow);
}
.zmc .ro-modal__head {
  flex: none; display: flex; align-items: flex-start; justify-content: space-between; gap: var(--s2);
  padding: var(--s2) var(--s2) var(--s2) var(--s3); border-bottom: 1px solid var(--rule);
}
.zmc .ro-modal__titles { min-width: 0; }
.zmc .ro-modal__t { margin: 0; font-size: var(--fs-3); font-weight: 600; color: var(--ink); }
.zmc .ro-modal__sub { font-size: var(--fs-1); color: var(--ink-muted); margin-top: 2px; }
.zmc .ro-modal__pre {
  flex: 1 1 auto; margin: 0; padding: var(--s3); overflow: auto;
  background: var(--paper-sunk); color: var(--ink);
  font: var(--fs-1)/1.5 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere;
}
.zmc .ro-modal__foot {
  flex: none; display: flex; align-items: center; gap: var(--s2);
  padding: 6px var(--s2); border-top: 1px solid var(--rule); background: var(--paper-raised);
}

/* ---------- glass mode (NO backdrop-filter on scrolling feed cards!) ---------- */
.zmc[data-glass="on"] :is(.bg-rail, .conn-banner, .filter-bar, .imarks--pending, .ask, .perm--t3:not(.perm--done), .ubub__confirm, .nb-echo, .inote--pending) {
  background: var(--glass); border-color: var(--glass-line);
}
.zmc[data-glass="on"] .imarks--pending .imarks__list,
.zmc[data-glass="on"] .imarks__foot {
  background: transparent;
}
.zmc[data-glass="on"] .imarks--resolved.imarks--open .imarks__list {
  background: var(--glass); border-color: var(--glass-line);
}
.zmc[data-glass="on"] :is(.hd__menu, .bg-rail__menu, .amarks-pop, .fig-pop, .handoff-pop, .t3-lb__dialog, .ro-modal__card) {
  background: var(--glass-strong); border-color: var(--glass-edge);
  box-shadow: var(--glass-sheen), var(--glass-shadow);
  backdrop-filter: blur(27px) saturate(180%);
}
@supports not (backdrop-filter: blur(1px)) {
  .zmc[data-glass="on"] :is(.hd__menu, .bg-rail__menu, .amarks-pop, .fig-pop, .handoff-pop, .t3-lb__dialog, .ro-modal__card) {
    background: var(--paper-raised);
  }
}
.zmc[data-glass="on"] .handoff-div__pill { background: var(--glass); border-color: var(--glass-line); }
.zmc[data-glass="on"] .t3stat--pill:not([data-t3="approval"]):not([data-t3="offline"]) {
  background: var(--glass); border-color: var(--glass-line);
}
.zmc[data-glass="on"] .cauto:not([aria-pressed="true"]) {
  background: transparent; border-color: var(--glass-line);
}
.zmc[data-glass="on"] .cauto[aria-pressed="true"] {
  background: color-mix(in srgb, var(--link) 16%, var(--glass));
  border-color: color-mix(in srgb, var(--link) 42%, var(--glass-line));
}

/* ---------- container-query narrow breakpoints ---------- */
@container zmc (max-width: 380px) {
  .zmc .ctools:has(.chat-mode) .pick--model { flex: 1 1 90px; }
  .zmc .fig-pop__grid { grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); }
}
@container zmc (max-width: 360px) {
  .zmc .thumb--mini { width: 64px; height: 48px; }
  .zmc .uthumb__frame { width: 64px; height: 48px; }
  .zmc .uthumb__lbl { width: 64px; }
  .zmc .chip__t { max-width: 136px; }
  .zmc .anchor-pill__jump { max-width: 12ch; }
  .zmc .nb-echo__list { padding-left: var(--s2); }
}
`;
