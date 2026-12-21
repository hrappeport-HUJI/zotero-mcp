// Notebook Margin UI: NotebookEchoBar (quiet bar under the header listing notebook notes that
// already discuss this paper) and InlineNoteCard (a vault-note proposal under an assistant reply).
// Every note-derived string (titles, excerpts, links, tags, why, body) is rendered as a text node.
import type { NotebookMatch, NotebookNoteProposal, NotebookSendResult } from "../t3/contracts.ts";
import { errMessage, flashCheck, h, icon, setKids } from "./dom.ts";

/** literature → Literature, idea_v1 → Idea, literature_note_v1 → Literature. */
const badge = (schema: string, cls: string) => {
  const s = schema.split("_")[0] || "note";
  return h(`span.${cls}`, null, s[0]!.toUpperCase() + s.slice(1));
};

// ───────────────────────────── NotebookEchoBar ─────────────────────────────

export interface NotebookEchoCallbacks {
  onDiscuss(match: NotebookMatch): void;
}

export class NotebookEchoBar {
  readonly el: HTMLElement;
  private matches: readonly NotebookMatch[] = [];
  private expanded = false;
  private sig = "";
  private cb: NotebookEchoCallbacks;

  constructor(cb: NotebookEchoCallbacks) {
    this.cb = cb;
    this.el = h("div.nb-echo", { role: "region", "aria-label": "In your notebook", hidden: true });
  }

  update(matches: readonly NotebookMatch[]): void {
    const sig = matches.map((m) => m.relativePath).join("\n");
    if (sig !== this.sig) this.expanded = false;
    this.sig = sig;
    this.matches = matches;
    this.paint();
  }

  private paint(): void {
    const ms = this.matches;
    if (!ms.length) {
      this.el.hidden = true;
      setKids(this.el);
      return;
    }
    this.el.hidden = false;
    this.el.classList.toggle("nb-echo--open", this.expanded);
    const toggle = h(
      "button.nb-echo__toggle",
      {
        type: "button",
        "aria-expanded": String(this.expanded),
        onclick: () => {
          this.expanded = !this.expanded;
          this.paint();
          (this.el.querySelector(".nb-echo__toggle") as HTMLElement | null)?.focus?.();
        },
      },
      icon("note"),
      h("span.nb-echo__t", null, "In your notebook"),
      h("span.nb-echo__sum", null, ms.length === 1 ? ms[0]!.title : `${ms.length} notes`),
      icon("chevDown", "nb-echo__chev"),
    );
    const list = this.expanded
      ? h("div.nb-echo__list", null, ms.map((m) => this.row(m)))
      : null;
    setKids(this.el, toggle, list);
  }

  private row(m: NotebookMatch): HTMLElement {
    const links = m.links.slice(0, 4);
    return h(
      "div.nb-echo__item",
      null,
      h("div.nb-echo__head", null, badge(m.schema, "nb-echo__badge"), h("span.nb-echo__title", null, m.title)),
      m.excerpt ? h("div.nb-echo__excerpt", null, m.excerpt) : null,
      links.length
        ? h(
            "div.nb-echo__links",
            null,
            links.map((l) =>
              h("button.nb-echo__link", { type: "button", title: `Open ${l}`, onclick: () => m.openLink(l) }, `[[${l}]]`),
            ),
          )
        : null,
      h(
        "div.nb-echo__acts",
        null,
        h("button.btn.btn--sm.btn--quiet.nb-echo__open", { type: "button", onclick: () => m.open() }, "Open ↗"),
        h("button.btn.btn--sm.btn--quiet.nb-echo__discuss", { type: "button", onclick: () => this.cb.onDiscuss(m) }, "Discuss with note"),
      ),
    );
  }
}

// ───────────────────────────── InlineNoteCard ─────────────────────────────

export interface InlineNoteCardCallbacks {
  onSendToReview?(proposal: NotebookNoteProposal): Promise<NotebookSendResult>;
  onCopyMarkdown(proposal: NotebookNoteProposal): Promise<void>;
}

export function proposalSig(p: NotebookNoteProposal): string {
  return JSON.stringify([p.schema, p.title, p.epistemicStatus, p.targetDir, p.why ?? "", p.tags, p.links, p.body]);
}

export interface InlineNoteState {
  proposal?: NotebookNoteProposal | undefined;
  pendingStream?: boolean;
  sentResult?: NotebookSendResult | undefined;
  sending?: boolean;
  openReviewCount?: number;
  /** false hides Send to Review (vault not configured); Copy Markdown stays. */
  canSend?: boolean;
}

export class InlineNoteCard {
  readonly el: HTMLElement;
  private st: InlineNoteState = {};
  private expanded = false;
  private busy = false;
  private err = "";
  private epoch = 0;
  private lastKey = "";
  private cb: InlineNoteCardCallbacks;

  constructor(cb: InlineNoteCardCallbacks) {
    this.cb = cb;
    this.el = h("div.inote", { role: "region", "aria-label": "Proposed vault note", hidden: true });
  }

  update(st: InlineNoteState): void {
    const p = st.proposal;
    const key = p ? proposalSig(p) : "";
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.expanded = false;
      this.busy = false;
      this.err = "";
      this.epoch++;
    }
    this.st = st;
    this.paint();
  }

  dispose(): void {
    this.epoch++;
  }

  private copyBtn(p: NotebookNoteProposal): HTMLElement {
    const ic = h("span.inote__copy-ic", null, icon("copy"));
    return h(
      "button.btn.btn--sm.btn--quiet.inote__copy",
      {
        type: "button",
        title: "Copy Markdown",
        onclick: () => {
          const ep = this.epoch;
          void this.cb.onCopyMarkdown(p).then(
            () => { if (ep === this.epoch) flashCheck(ic); },
            (e) => {
              if (ep !== this.epoch) return;
              this.err = `Copy failed: ${errMessage(e)}`;
              this.paint();
            },
          );
        },
      },
      ic,
      "Copy Markdown",
    );
  }

  private send(p: NotebookNoteProposal): void {
    const send = this.cb.onSendToReview;
    if (!send || this.busy || this.st.sending) return;
    this.busy = true;
    this.err = "";
    this.paint();
    const ep = this.epoch;
    const done = (msg: string) => {
      if (ep !== this.epoch) return;
      this.busy = false;
      this.err = msg;
      this.paint();
    };
    void send(p).then(() => done(""), (e) => done(`Could not send: ${errMessage(e)}`));
  }

  private paint(): void {
    const { proposal: p, pendingStream, sentResult: sent } = this.st;
    if (!p && !pendingStream && !sent) {
      this.el.hidden = true;
      this.el.className = "inote";
      setKids(this.el);
      return;
    }
    this.el.hidden = false;
    const err = h("div.inote__err", { role: "alert", hidden: !this.err || undefined }, this.err);
    if (sent) {
      this.el.className = "inote inote--sent";
      setKids(
        this.el,
        h("span.inote__ok", null, icon("check")),
        h("span.inote__sent-t", null, `Sent to Review (${sent.id})`),
        h("button.btn.btn--sm.btn--quiet.inote__open", { type: "button", onclick: () => sent.open() }, "Open in Obsidian ↗"),
        p ? this.copyBtn(p) : null,
        err,
      );
      return;
    }
    if (!p) {
      this.el.className = "inote inote--stream";
      setKids(this.el, h("div.inote__quiet", null, icon("note"), h("span", null, "Drafting vault note…")));
      return;
    }
    this.el.className = "inote inote--pending";
    const open = this.st.openReviewCount ?? 0;
    const isBusy = this.busy || !!this.st.sending;
    const sendBtn = this.cb.onSendToReview && this.st.canSend !== false
      ? h(
          "button.btn.btn--sm.inote__send",
          { type: "button", disabled: isBusy || undefined, onclick: () => this.send(p) },
          isBusy ? "Sending…" : "Send to Review",
        )
      : null;
    setKids(
      this.el,
      h(
        "div.inote__head",
        null,
        badge(p.schema, "inote__badge"),
        h("span.inote__title", null, p.title),
        open >= 5 ? h("span.inote__hint", null, `Review has ${open} open`) : null,
      ),
      p.why ? h("div.inote__why", null, p.why) : null,
      h(`div.inote__body${this.expanded ? ".inote__body--open" : ""}`, null, p.body),
      h(
        "button.lnk.inote__expand",
        {
          type: "button",
          "aria-expanded": String(this.expanded),
          onclick: () => {
            this.expanded = !this.expanded;
            this.paint();
            (this.el.querySelector(".inote__expand") as HTMLElement | null)?.focus?.();
          },
        },
        this.expanded ? "Hide" : "Show full draft",
      ),
      p.links.length || p.tags.length
        ? h(
            "div.inote__meta",
            null,
            p.links.length ? h("div.inote__links", null, p.links.map((l) => h("span.inote__link", null, `[[${l}]]`))) : null,
            p.tags.length ? h("div.inote__tags", null, p.tags.map((t) => `#${t.replace(/^#/, "")}`).join(" ")) : null,
          )
        : null,
      err,
      h("div.inote__foot", null, sendBtn, this.copyBtn(p)),
    );
  }
}
