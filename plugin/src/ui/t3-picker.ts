// Unified T3 provider/model/effort picker (.mdd--t3).
// Reconciled with DECISIONS.md §D5.2: switching providers calls handle.select(target) on the SAME thread,
// NEVER prompts "Start a new chat?". `driver` is kept as an open string (never narrowed to an enum).
import type { ProviderChoice, Target } from "../t3/contracts.ts";
import { env, h, icon, setKids } from "./dom.ts";
import { SHORT } from "./model-list.ts";

export function driverDotClass(driver: string | null | undefined): string {
  const d = (driver ?? "").toLowerCase();
  if (d.includes("codex") || d.includes("openai")) return "prov-dot--codex";
  if (d.includes("claude") || d.includes("anthropic")) return "prov-dot--claude";
  if (d.includes("antigravity") || d.includes("gemini")) return "prov-dot--antigravity";
  return "";
}

export function driverShortLabel(driver: string | null | undefined): string {
  const d = (driver ?? "").toLowerCase();
  if (d.includes("codex")) return "Codex";
  if (d.includes("claude")) return "Claude";
  if (d.includes("antigravity")) return "Antigravity";
  return driver || "Agent";
}

export function shortEffort(label: string | undefined): string {
  if (!label) return "";
  const trimmed = label.trim();
  const l = trimmed.toLowerCase();
  if (l === "medium" || l === "med") return "Med";
  if (l === "extra high" || l === "xhigh") return "XHigh";
  if (l === "low") return "Low";
  if (l === "high") return "High";
  if (l === "max") return "Max";
  return trimmed.length > 6 ? trimmed.slice(0, 4) : trimmed;
}

export interface T3PickerCallbacks {
  onSelect(target: Target): void;
}

export class T3Picker {
  readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private providers: readonly ProviderChoice[] = [];
  private selected: Target | null = null;
  private lastTurnInstanceId: string | null = null;
  private activeInstanceId: string | null = null;
  private open = false;
  private filter = "";
  private cb: T3PickerCallbacks;
  private host: HTMLElement;
  private outside: (e: Event) => void;

  constructor(host: HTMLElement, cb: T3PickerCallbacks) {
    this.host = host;
    this.cb = cb;
    this.button = h("button.pick.pick--model", {
      type: "button",
      "aria-haspopup": "dialog",
      "aria-expanded": "false",
      title: "Select provider, model, and reasoning effort",
      onclick: () => this.toggle(),
    }) as HTMLButtonElement;
    this.el = h("div.menu.mdd.mdd--t3", { role: "dialog", "aria-label": "Provider, model, and effort", hidden: true });
    this.el.addEventListener("keydown", (e) => this.onKey(e));
    this.outside = (e: Event) => {
      if (!this.open) return;
      const path = e.composedPath();
      if (!path.includes(this.el) && !path.includes(this.button)) this.close(false);
    };
    env.doc.addEventListener("pointerdown", this.outside, true);
    this.paintButton();
  }

  get isOpen(): boolean {
    return this.open;
  }

  update(providers: readonly ProviderChoice[], selected: Target | null, lastTurnInstanceId?: string | null): void {
    this.providers = providers;
    this.selected = selected;
    this.lastTurnInstanceId = lastTurnInstanceId ?? null;
    if (!this.activeInstanceId || !providers.some((p) => p.instanceId === this.activeInstanceId)) {
      this.activeInstanceId = selected?.instanceId ?? providers.find((p) => p.available)?.instanceId ?? providers[0]?.instanceId ?? null;
    }
    this.paintButton();
    if (this.open) this.paintMenu();
  }

  close(restoreFocus = false): void {
    if (!this.open) return;
    this.open = false;
    this.el.hidden = true;
    this.button.setAttribute("aria-expanded", "false");
    this.filter = "";
    if (restoreFocus) this.button.focus();
  }

  private toggle(): void {
    if (this.open) {
      this.close(true);
      return;
    }
    this.open = true;
    this.activeInstanceId = this.selected?.instanceId ?? this.providers.find((p) => p.available)?.instanceId ?? this.providers[0]?.instanceId ?? null;
    this.button.setAttribute("aria-expanded", "true");
    this.el.hidden = false;
    if (!this.el.parentNode) this.host.appendChild(this.el);
    this.paintMenu();
    (this.el.querySelector('[aria-checked="true"], [aria-selected="true"]') as HTMLElement | null)?.focus();
  }

  private currentProvider(): ProviderChoice | undefined {
    return this.providers.find((p) => p.instanceId === (this.selected?.instanceId ?? this.activeInstanceId));
  }

  private tabProvider(): ProviderChoice | undefined {
    return this.providers.find((p) => p.instanceId === this.activeInstanceId) ?? this.providers[0];
  }

  private paintButton(): void {
    const prov = this.currentProvider();
    const model = prov?.models.find((m) => m.slug === this.selected?.model);
    const modelName = model?.name ?? this.selected?.model ?? "Select model";
    const effId = model?.effort
      ? (this.selected?.options?.find((o) => o.id === model.effort?.id)?.value as string | undefined) ?? model.effort.default
      : undefined;
    const effChoice = model?.effort?.choices.find((c) => c.id === effId);
    const effText = shortEffort(effChoice?.label);
    const dotCls = prov && !prov.available ? "prov-dot--off" : driverDotClass(prov?.driver);
    this.button.disabled = this.providers.length === 0;
    this.button.title = [prov?.label, model?.name ?? this.selected?.model, effChoice?.label].filter(Boolean).join(" · ") || "No providers available";
    setKids(
      this.button,
      h(`span.prov-dot${dotCls ? `.${dotCls}` : ""}`, { "aria-hidden": "true" }),
      h("span.pick__t", null, modelName),
      effText ? h("span.pick__e", null, effText) : null,
      icon("chevDown", "pick__chev"),
    );
  }

  private paintMenu(focusTab = false): void {
    const prov = this.tabProvider();
    const tabBtns: HTMLButtonElement[] = [];
    const tabs = h(
      "div.mdd__ptabs",
      { role: "tablist", "aria-label": "Providers" },
      this.providers.map((p, idx) => {
        const active = p.instanceId === prov?.instanceId;
        const dotCls = !p.available ? "prov-dot--off" : driverDotClass(p.driver);
        const btn = h(
          `button.mdd__ptab${!p.available ? ".mdd__ptab--off" : ""}`,
          {
            type: "button",
            role: "tab",
            tabindex: active ? "0" : "-1",
            "aria-selected": String(active),
            title: p.available ? p.label : `${p.label} — ${p.unavailableReason || "Unavailable"}`,
            onclick: () => {
              this.activeInstanceId = p.instanceId;
              this.filter = "";
              this.paintMenu(true);
            },
            onkeydown: (e: KeyboardEvent) => {
              if (e.isComposing || e.keyCode === 229) return;
              if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                if (!this.providers.length) return;
                e.preventDefault();
                e.stopPropagation();
                const delta = e.key === "ArrowRight" ? 1 : -1;
                const nextIdx = (idx + delta + this.providers.length) % this.providers.length;
                const nextProv = this.providers[nextIdx];
                if (!nextProv) return;
                this.activeInstanceId = nextProv.instanceId;
                this.filter = "";
                this.paintMenu(true);
              }
            },
          },
          h(`span.prov-dot${dotCls ? `.${dotCls}` : ""}`, { "aria-hidden": "true" }),
          p.label,
        ) as HTMLButtonElement;
        tabBtns.push(btn);
        return btn;
      }),
    );

    const body = h("div.mdd__body");
    if (!prov) {
      setKids(body, h("div.menu__note", null, "No T3 providers configured."));
    } else if (!prov.available) {
      setKids(
        body,
        h(
          "div.menu__note.menu__note--bad",
          null,
          `${prov.label} is unavailable${prov.unavailableReason ? `: ${prov.unavailableReason}` : "."}`,
        ),
      );
    } else {
      const long = prov.models.length > SHORT;
      const listEl = h("div.mdd__models", { role: "menu", "aria-label": `${prov.label} models` });
      const drawModels = () => {
        const q = this.filter.trim().toLowerCase();
        const filtered = q
          ? prov.models.filter((m) => `${m.name} ${m.slug}`.toLowerCase().includes(q))
          : prov.models;
        setKids(
          listEl,
          filtered.length
            ? filtered.map((m) => {
                const isSel = this.selected?.instanceId === prov.instanceId && this.selected.model === m.slug;
                return h(
                  "button.menu__item",
                  {
                    type: "button",
                    role: "menuitemradio",
                    "aria-checked": String(isSel),
                    onclick: () => {
                      const opts = m.effort?.default
                        ? [{ id: m.effort.id, value: m.effort.default }]
                        : undefined;
                      const target: Target = opts
                        ? { instanceId: prov.instanceId, model: m.slug, options: opts }
                        : { instanceId: prov.instanceId, model: m.slug };
                      this.cb.onSelect(target);
                      this.close(true);
                    },
                  },
                  h("span.menu__check", null, isSel ? icon("check") : null),
                  h("span.menu__tx", null, h("span.menu__t", null, m.name)),
                  m.isDefault ? h("span.mdd__tag", null, "Default") : null,
                );
              })
            : h("div.menu__note", null, "No matching models."),
        );
      };
      drawModels();

      const searchEl = long
        ? h(
            "label.mdd__search",
            null,
            icon("search"),
            h("input.mdd__qi", {
              type: "text",
              value: this.filter,
              placeholder: "Filter models…",
              "aria-label": "Filter models",
              autocomplete: "off",
              spellcheck: "false",
              oninput: (e: Event) => {
                this.filter = (e.target as HTMLInputElement).value;
                drawModels();
              },
            }),
          )
        : null;

      const selectedModel =
        (this.selected?.instanceId === prov.instanceId
          ? prov.models.find((m) => m.slug === this.selected?.model)
          : undefined) ??
        prov.models.find((m) => m.isDefault) ??
        prov.models[0];
      const effortEl = selectedModel?.effort ? this.effortSlider(prov, selectedModel.slug, selectedModel.effort) : null;

      setKids(body, searchEl, listEl, effortEl);
    }

    const switching =
      !!prov &&
      prov.available &&
      !!this.lastTurnInstanceId &&
      prov.instanceId !== this.lastTurnInstanceId;
    const hint = switching
      ? h(
          "div.mdd__handoff-hint",
          { role: "status" },
          icon("swap"),
          `Next turn switches to ${prov.label} in this same thread.`,
        )
      : null;

    setKids(this.el, tabs, body, hint);
    if (focusTab && prov) {
      const idx = this.providers.findIndex((p) => p.instanceId === prov.instanceId);
      tabBtns[idx]?.focus?.();
    }
  }

  private effortSlider(
    prov: ProviderChoice,
    modelSlug: string,
    effort: NonNullable<ProviderChoice["models"][number]["effort"]>,
  ): HTMLElement {
    const choices = effort.choices;
    const n = choices.length;
    const currentId =
      this.selected?.instanceId === prov.instanceId && this.selected.model === modelSlug
        ? (this.selected.options?.find((o) => o.id === effort.id)?.value as string | undefined) ?? effort.default
        : effort.default;
    let at = Math.max(0, choices.findIndex((c) => c.id === currentId));
    const curLabel = h("span.eff__cur", null, choices[at]?.label ?? "");
    const fill = h("span.eff__fill");
    const stops = choices.map((c, i) =>
      h(`span.eff__stop${i === at ? ".eff__stop--on" : ""}${c.id === effort.default ? ".eff__stop--rec" : ""}`, {
        title: c.label,
        onclick: () => apply(i),
      }),
    );
    const track = h(
      "div.eff__track",
      {
        role: "slider",
        tabindex: "0",
        "aria-label": "Reasoning effort",
        "aria-valuemin": "0",
        "aria-valuemax": String(Math.max(0, n - 1)),
        "aria-valuenow": String(at),
        "aria-valuetext": choices[at]?.label ?? "",
        style: `--n:${Math.max(2, n)}`,
      },
      h("span.eff__line"),
      fill,
      ...stops,
    );
    fill.style.setProperty("--at", String(at));

    const apply = (idx: number) => {
      const clamped = Math.max(0, Math.min(n - 1, idx));
      const choice = choices[clamped];
      if (!choice) return;
      at = clamped;
      curLabel.textContent = choice.label;
      track.setAttribute("aria-valuenow", String(at));
      track.setAttribute("aria-valuetext", choice.label);
      fill.style.setProperty("--at", String(at));
      stops.forEach((s, i) => s.classList.toggle("eff__stop--on", i === at));
      this.cb.onSelect({
        instanceId: prov.instanceId,
        model: modelSlug,
        options: [{ id: effort.id, value: choice.id }],
      });
    };

    track.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        apply(at + 1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        apply(at - 1);
      }
    });

    return h(
      "div.mdd__eff",
      { role: "group", "aria-label": "Reasoning effort" },
      h("span.mdd__el", null, "Effort"),
      track,
      curLabel,
    );
  }

  private onKey(e: KeyboardEvent): void {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      this.close(true);
    }
  }

  dispose(): void {
    env.doc.removeEventListener("pointerdown", this.outside, true);
  }
}
