import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import {
  detectFigures, matchCaptionToRegions, mergeFigureRects, normalizePdfRect, parseCaptionRef, renderFigureCrop, renderFigurePNG, sdtRegions, selectedFigure,
} from "../../src/zotero/t3-figures.ts";
import { exportFigure } from "../../src/zotero/figure-export.ts";
import { captionMenu } from "../../src/zotero/t3-host.ts";

const origin = { key: "1:PAPER123" as const, title: "Paper", attachmentKey: "ATTACH12" };
test("caption references canonicalize panels, tables and supplements without matching prose", () => {
  for (const [input, expected] of [
    ["Figure 2", "Figure 2"], ["Fig. 3B: panels", "Figure 3B"], ["Table 1. Data", "Table 1"],
    ["Extended Data Fig. 1", "Extended Data Figure 1"], ["Supplementary Fig. 2A", "Supplementary Figure 2A"],
    ["FIG. S2c | Map", "Figure S2C"],
  ] as const) assert.equal(parseCaptionRef(input)?.label, expected);
  for (const other of ["We refer to Fig. 2", "Figure 2 shows an example.", "A table", "Figurative", "figure out a solution", "Figure 3dmodel"])
    assert.equal(parseCaptionRef(other), null);
  for (const verb of ["shows", "illustrates", "depicts", "demonstrates", "summarizes", "presents", "indicates", "suggests",
    "compares", "reports", "lists", "gives", "is", "was", "are", "were", "can"])
    assert.equal(parseCaptionRef("Table S2 " + verb + " a result"), null, verb);
  assert.equal(parseCaptionRef("Fig. 3. Comparison of models")?.label, "Figure 3");
});
test("adjacent panels share a figure, separate captions and distant regions stay separate", () => {
  const a = [0.1, 0.1, 0.3, 0.2] as const, b = [0.43, 0.1, 0.3, 0.2] as const;
  const c = [0.2, 0.6, 0.5, 0.25] as const;
  const one = [0.1, 0.31, 0.6, 0.05] as const;
  const two = [[0.1, 0.31, 0.3, 0.05], [0.43, 0.31, 0.3, 0.05]] as const;
  const merged = mergeFigureRects([c, a, b], [one]);
  assert.equal(merged.length, 2);
  assert(Math.abs(merged[0]![2] - 0.63) < 1e-6);
  assert.equal(mergeFigureRects([a, b], two).length, 2);
  assert.equal(matchCaptionToRegions(one, [c, a]), 1);
  assert.equal(matchCaptionToRegions(one, []), -1);
});

test("normalization respects crop offsets and rotation and discards invalid or fully clipped rectangles", () => {
  const rotated = {
    width: 400, height: 200,
    convertToViewportRectangle: ([x, y, u, v]: readonly number[]) => [y! - 30, x! - 10, v! - 30, u! - 10],
  };
  assert.deepEqual(normalizePdfRect([60, 130, 160, 330], rotated), [0.25, 0.25, 0.5, 0.5]);
  assert.deepEqual(normalizePdfRect([160, 330, -20, 30], rotated), [0, 0, 0.75, 0.75]);
  for (const r of [[0, 0], [NaN, 0, 1, 2], [0, 0, 5, 5], [50, 50, 50, 80]]) assert.equal(normalizePdfRect(r, rotated), null);
});

const viewport = {
  width: 400, height: 200,
  transform: [1, 0, 0, -1, -10, 220],
  convertToViewportRectangle(): never { throw Error("Permission denied to access chrome array"); },
};
test("viewport matrices handle crops, flips, rotation and clipping without passing arrays into PDF.js", () => {
  assert.deepEqual(normalizePdfRect([110, 120, 310, 170], viewport), [0.25, 0.25, 0.5, 0.25]);
  const rotated = { ...viewport, transform: [0, 2, 2, 0, -60, -20] };
  assert.deepEqual(normalizePdfRect([35, 80, 85, 180], rotated), [0.25, 0.25, 0.5, 0.5]);
  assert.deepEqual(normalizePdfRect([85, 180, -5, 30], rotated), [0, 0, 0.75, 0.75]);
  for (const transform of [[], [1, 0, 0, 1, NaN, 0], [1, 0, 0, 1, 0, 0, 1]]) {
    assert.equal(normalizePdfRect([1, 1, 2, 2], { ...viewport, transform }), null);
  }
});

function block(type: string, page: number, coords: number[], text = "") {
  return { type, text, anchor: { pageRects: [[page, ...coords]] } };
}

test("SDT rejects title blocks, tiny diagram labels, icons and tables without a nearby Table caption on this page", () => {
  const blocks = [
    block("table", 0, [50, 165, 370, 200], "Authors and affiliations"),
    block("caption", 1, [50, 151, 370, 160], "Table 1. A different page"),
    block("caption", 0, [50, 151, 370, 160], "Figure 1. Model"),
    block("image", 0, [100, 150, 103, 153]),
    block("graphic", 0, [100, 150, 100.1, 200]),
    block("table", 0, [50, 48, 65, 53], "image"),
    block("table", 0, [52, 54, 85, 58], "34-layer residual"),
    block("caption", 0, [50, 60, 370, 70], "Table 2. Error rates"),
    block("caption", 0, [50, 120, 370, 140], "Table 3 shows a result"),
  ];
  const unmatched = sdtRegions(blocks, 0, viewport);
  assert.deepEqual(unmatched.rects, []);
  assert.deepEqual(unmatched.captions.map((c) => c.text), ["Figure 1. Model", "Table 2. Error rates"]);
  blocks.push(block("table", 0, [110, 20, 310, 55]));
  assert.deepEqual(sdtRegions(blocks, 0, viewport).rects, [[0.25, 0.825, 0.5, 1 - 0.825]]);
});

function fixture(t: { after(fn: () => void): void }) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "Zotero");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "Zotero", previous);
    else delete (globalThis as any).Zotero;
  });
  const pages: number[] = [], crops: any[] = [], sizes: number[][] = [], renders: any[] = [];
  const page: any = {
    imageCoordinates: [],
    getViewport: (opts: any) => ({
      width: 400, height: 200, ...opts,
      convertToViewportRectangle: ([x, y, u, v]: number[]) => [x! - 10, 220 - y!, u! - 10, 220 - v!],
      convertToPdfPoint: (x: number, y: number) => [x + 10, 220 - y],
    }),
    async getTextContent() { return { items: [] }; },
    render(args: any) {
      renders.push(args);
      return { promise: Promise.resolve() };
    },
  };
  const doc = { numPages: 2, getPage: async (_page: number) => page };
  const frame = {
    PDFViewerApplication: { pdfDocument: doc, pdfViewer: { currentPageNumber: 2 } },
    document: {
      createElement() {
        return {
          width: 0, height: 0,
          getContext() { return { fillRect() {}, drawImage() {} }; },
          toBlob(cb: (blob: Blob | null) => void, type: string) {
            assert.equal(type, "image/png");
            sizes.push([this.width, this.height]);
            cb(new Blob(["png"], { type }));
          },
          toDataURL() { sizes.push([this.width, this.height]); return "data:image/png;base64,cG5n"; },
        };
      },
    },
    Image: class {
      naturalWidth = 2048;
      naturalHeight = 1024;
      async decode() {}
    },
  };
  const view = {
    _iframeWindow: { wrappedJSObject: frame }, _pageLabels: ["i", "4"],
    _pdfRenderer: { async renderRegionCrops(index: number, rects: unknown) {
      crops.push({ index, rects });
      return ["data:image/png;base64,cG5n"];
    } },
  };
  const att = { id: 44, libraryID: 1, key: origin.attachmentKey, parentItem: { key: "PAPER123" }, isPDFAttachment: () => true };
  const reader = { _item: att, itemID: att.id, _internalReader: { _lastView: view } };
  const zotero = {
    Reader: { _readers: [reader] },
    SDT: { async getReader(id: number) {
      assert.equal(id, att.id);
      return { async getPageBlocks(index: number) {
        pages.push(index);
        return [
          { type: "image", anchor: { pageRects: [[1, 110, 120, 190, 170], [2, 0, 0, 999, 999]] } },
          { type: "graphic", anchor: { pageRects: [[1, 200, 120, 310, 170]] } },
          { type: "caption", anchor: { pageRects: [[1, 110, 100, 310, 115]] }, content: [{ text: "Fig. " }, { text: "2. Map" }] },
        ];
      } };
    } },
  };
  Object.defineProperty(globalThis, "Zotero", { value: zotero, configurable: true });
  return { zotero, pages, crops, sizes, renders, page, view, reader, doc, frame, att };
}
const selected = { libraryID: 1, itemKey: "PAPER123", attachmentKey: "ATTACH12", pageIndex: 1,
  rect: [0.25, 0.25, 0.5, 0.5] as const };

test("exports draw the selected PDF region directly, independent of preview caps, zoom and reader theme", async t => {
  const f = fixture(t);
  const out = await renderFigurePNG(selected);
  assert.deepEqual([out.width, out.height], [8192, 4096]);
  assert.deepEqual([...out.bytes], [112, 110, 103]);
  const draw = f.renders[0];
  assert.equal(draw.canvasContext.skipBlender, true);
  assert.equal(draw.recordImages, false);
  assert.deepEqual([draw.viewport.offsetX, draw.viewport.offsetY], [-4096, -2048]);
  assert.equal(draw.canvas.width, 0);
  assert.equal(f.crops.length, 0, "never resize cached preview pixels");
  const thin = await renderFigurePNG({ ...selected, rect: [0, 0, 0.8, 0.02] });
  assert.equal(thin.width, 16384);
  assert.ok(thin.width * thin.height <= 32 * 1024 * 1024);
  for (const bad of [{ pageIndex: 2 }, { attachmentKey: "OTHERPDF" }, { itemKey: "OTHERKEY" },
    { rect: undefined }, { rect: [0.5, 0, 0.6, 1] as const }])
    await assert.rejects(renderFigurePNG({ ...selected, ...bad }));
  assert.equal(f.renders.length, 2);
  assert.equal(f.frame.PDFViewerApplication.pdfViewer.currentPageNumber, 2);
});

test("Save and native image Copy use the same pixels, skip cancellation and release the lock after failure", async t => {
  const f = fixture(t);
  const picker = { init() {}, appendFilter() {}, defaultString: "", file: { path: "/chosen/figure" },
    result: 1, open(cb: (code: number) => void) { cb(this.result); } };
  const writes: unknown[][] = [], copies: unknown[][] = [];
  const transfer = { init() {}, addDataFlavor() {}, setTransferData(flavor: string, image: unknown) {
    assert.equal(flavor, "application/x-moz-nativeimage");
    assert.deepEqual(image, [112, 110, 103]);
  } };
  const services = {
    Ci: { nsIFilePicker: { returnOK: 0, returnReplace: 2 }, nsIClipboard: { kGlobalClipboard: 1 } },
    Cc: {
      "@mozilla.org/filepicker;1": { createInstance: () => picker },
      "@mozilla.org/image/tools;1": { getService: () => ({ decodeImageFromArrayBuffer: (buf: ArrayBuffer, mime: string) => {
        assert.equal(mime, "image/png");
        return [...new Uint8Array(buf)];
      } }) },
      "@mozilla.org/widget/transferable;1": { createInstance: () => transfer },
      "@mozilla.org/widget/clipboard;1": { getService: () => ({ setData: (...args: unknown[]) => copies.push(args) }) },
    },
    IOUtils: { write: async (...args: unknown[]) => { writes.push(args); } },
  };
  Object.assign(globalThis, services);
  t.after(() => { for (const k of Object.keys(services)) Reflect.deleteProperty(globalThis, k); });
  assert.equal(await exportFigure({}, selected, "Figure/1", "save"), null);
  assert.equal(f.renders.length, 0);
  assert.equal(picker.defaultString, "Figure 1.png");
  picker.result = 0;
  const saving = exportFigure({}, selected, "Fig", "save");
  await assert.rejects(exportFigure({}, selected, "Fig", "copy"), /Another figure/);
  assert.equal(await saving, "Saved 8192 × 4096 px");
  assert.deepEqual(writes, [["/chosen/figure.png", new Uint8Array([112, 110, 103]), { noOverwrite: true }]]);
  assert.equal(copies.length, 0);
  await assert.rejects(exportFigure({}, { ...selected, pageIndex: -1 }, "Fig", "copy"));
  assert.equal(await exportFigure({}, selected, "Fig", "copy"), "Copied 8192 × 4096 px");
  assert.deepEqual(copies, [[transfer, null, 1]]);
});

test("a long document scans at most 24 pages, nearest first, and only offers the current whole page", async (t) => {
  const f = fixture(t);
  f.doc.numPages = 300;
  f.frame.PDFViewerApplication.pdfViewer.currentPageNumber = 151;
  const figures = await detectFigures(origin);
  assert.equal(f.pages.length, 24);
  assert.deepEqual(f.pages.slice(0, 7), [150, 149, 151, 148, 152, 147, 153]);
  assert(f.pages.every((p) => Math.abs(p - 150) <= 12));
  assert.deepEqual(figures.map((c) => c.label), ["Whole page (p.151)"]);
  f.pages.length = 0;
  await detectFigures(origin, { pageIndex: 299 });
  assert.deepEqual(f.pages, Array.from({ length: 24 }, (_, i) => 299 - i));
});

test("one scan deadline cancels stalled PDF.js renders and preserves figures without thumbnails", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const f = fixture(t);
  f.doc.numPages = 300;
  f.view._pdfRenderer.renderRegionCrops = () => new Promise<never>(() => {});
  let cancelled = 0;
  f.page.render = () => ({ promise: new Promise(() => {}), cancel() { cancelled++; } });
  const result = detectFigures(origin);
  await tick();
  t.mock.timers.tick(3000);
  await tick();
  t.mock.timers.tick(1500);
  const figures = await result;
  assert.equal(cancelled, 1);
  assert.deepEqual(f.pages, [1]);
  assert.deepEqual(figures.map((c) => c.label), ["Figure 2", "Whole page (p.4)"]);
  assert(figures.every((c) => !c.thumbnail));
});

test("a stalled current page still returns a whole-page choice within the overall budget", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const f = fixture(t);
  const requests: number[] = [];
  f.doc.numPages = 300;
  f.doc.getPage = (n) => {
    requests.push(n);
    return new Promise<never>(() => {});
  };
  const result = detectFigures(origin);
  await tick();
  t.mock.timers.tick(2500);
  await tick();
  t.mock.timers.tick(2000);
  assert.deepEqual((await result).map((c) => c.label), ["Whole page (p.4)"]);
  assert.deepEqual(requests, [2, 1]);
});

test("a stalled neighbor leaves the current page's figures and thumbnails available", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const f = fixture(t);
  f.doc.numPages = 300;
  f.doc.getPage = (n) => n === 2 ? Promise.resolve(f.page) : new Promise<never>(() => {});
  const result = detectFigures(origin);
  await tick();
  t.mock.timers.tick(2500);
  await tick();
  t.mock.timers.tick(2000);
  const figures = await result;
  assert.deepEqual(figures.map((c) => c.label), ["Figure 2", "Whole page (p.4)"]);
  assert(figures.every((c) => c.thumbnail?.data === "cG5n"));
});

test("a hash timeout reuses pages by attachment ID and modification date until either changes", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const f = fixture(t);
  const att = Object.assign(f.att, {
    dateModified: "2026-12-20 09:00:00",
    getFilePathAsync: () => new Promise<never>(() => {}),
  });
  Object.assign(att.parentItem, { libraryID: 1 });
  Object.assign(f.zotero, { Items: { getByLibraryAndKey: () => att } });
  const scan = async () => {
    const result = detectFigures(origin);
    t.mock.timers.tick(2000);
    return result;
  };
  const first = await scan();
  assert.deepEqual(await scan(), first);
  assert.deepEqual(f.pages, [1, 0]);
  att.dateModified = "2026-12-20 10:00:00";
  await scan();
  att.id++;
  await scan();
  assert.deepEqual(f.pages, [1, 0, 1, 0, 1, 0]);
});

test("the thumbnail cache evicts by total bytes and refreshes recency on a hit", async (t) => {
  const f = fixture(t);
  f.doc.numPages = 1;
  const att = Object.assign(f.att, { dateModified: "cache-test" });
  const create = f.frame.document.createElement;
  const data = "data:image/png;base64," + "A".repeat(3 * 1024 * 1024);
  f.frame.document.createElement = () => ({ ...create(), toDataURL: () => data });
  const scan = async (id: number) => {
    att.id = id;
    await detectFigures(origin, { pageIndex: 0 });
  };
  await scan(1);
  await scan(2);
  await scan(1);
  assert.equal(f.pages.length, 2);
  await scan(3);
  await scan(1);
  assert.equal(f.pages.length, 3);
  await scan(2);
  assert.equal(f.pages.length, 4);
});

test("SDT visits current page first, merges page-specific panels, renders thumbnails and attaches without annotation", async (t) => {
  const f = fixture(t);
  const figures = await detectFigures(origin);
  assert.deepEqual(f.pages, [1, 0]);
  assert.deepEqual(figures.map((c) => c.label), ["Figure 2", "Whole page (p.4)"]);
  assert.equal(figures[0]!.source, "sdt");
  assert.equal(figures[0]!.caption, "Fig. 2. Map");
  assert.deepEqual(figures[0]!.rect, [0.25, 0.25, 0.5, 0.25]);
  assert.equal(figures[0]!.thumbnail?.data, "cG5n");
  assert.deepEqual(f.crops[0], { index: 1, rects: [[110, 120, 310, 170]] });
  assert.deepEqual(f.sizes[0], [240, 120]);
  const chip = await selectedFigure(origin, "Figure 2", 1);
  assert.equal(chip.kind, "area");
  assert.deepEqual(chip.ref, {
    libraryID: 1, itemKey: "PAPER123", attachmentKey: origin.attachmentKey, pageIndex: 1, pageLabel: "4",
    rect: [0.25, 0.25, 0.5, 0.25],
  });
  assert.equal(chip.label, "Figure 2 · p.4");
  assert.equal(chip.image?.data, "cG5n");
  assert.deepEqual(f.sizes.at(-1), [1568, 784]);
  const adjusted = await renderFigureCrop(origin, { ...figures[0]!, label: chip.label, rect: [0.5, 0.5, 0.5, 0.5] });
  assert.equal(adjusted.label, chip.label);
  assert.deepEqual(adjusted.ref.rect, [0.5, 0.5, 0.5, 0.5]);
  assert.deepEqual(f.crops.at(-1).rects, [[210, 20, 410, 120]]);
  await assert.rejects(renderFigureCrop(origin, { ...figures[0]!, rect: [0.6, 0, 0.6, 1] }), { code: "invalid" });
});

test("Attention layout groups two separated PDF.js bitmaps under the spanning SDT Figure 2 caption", async (t) => {
  const f = fixture(t);
  f.doc.numPages = 5;
  f.page.getViewport = () => viewport;
  f.page.imageCoordinates = Float32Array.of(
    0.125, 0.25, 0.125, 0.5, 0.375, 0.25,
    0.625, 0.125, 0.625, 0.5, 0.875, 0.125,
  );
  Object.assign(f.zotero.SDT, { getReader: async () => ({
    getPageBlocks: async () => [block("caption", 4, [50, 100, 370, 115], "Figure 2: (left) Scaled Dot-Product Attention. (right) Multi-Head Attention.")],
  }) });
  const figures = await detectFigures(origin, { pageIndex: 4, pageOnly: true });
  assert.deepEqual(figures.map((c) => c.label), ["Figure 2", "Whole page (p.5)"]);
  assert.deepEqual(figures[0]!.rect, [0.125, 0.125, 0.75, 0.375]);
  assert.equal(figures[0]!.source, "pdfjs");
});

test("ResNet layout keeps SDT figure and table labels distinct across pages and columns", async (t) => {
  const f = fixture(t);
  f.doc.numPages = 11;
  f.page.getViewport = () => viewport;
  const blocks = [1, 2, 4, 5].flatMap((page, i) => [
    block("image", page, [30, 90, 190, 200]),
    block("caption", page, [30, 75, 190, 85], "Figure " + (i + 1) + ". Results"),
  ]);
  blocks.push(block("table", 4, [60, 95, 120, 100], "34-layer residual"));
  for (let i = 1; i <= 6; i++) blocks.push(
    block("caption", i + 4, [230, 190, 390, 200], "Table " + i + ". Top-1 error"),
    block("table", i + 4, [230, 80, 390, 185]),
  );
  Object.assign(f.zotero.SDT, { getReader: async () => ({ getPageBlocks: async () => blocks }) });
  const found = (await detectFigures(origin, { pageIndex: 1 })).filter((c) => c.source !== "page");
  assert(found.every((c) => c.source === "sdt"));
  assert.deepEqual(found.map((c) => [c.pageIndex, c.label]), [
    [1, "Figure 1"], [2, "Figure 2"], [4, "Figure 3"], [5, "Figure 4"],
    [5, "Table 1"], [6, "Table 2"], [7, "Table 3"], [8, "Table 4"], [9, "Table 5"], [10, "Table 6"],
  ]);
});

test("a PDF-only cache retries SDT when available and after an SDT error, logging both discovery failures", async (t) => {
  const f = fixture(t);
  Object.assign(f.att, { dateModified: "retry-sdt" });
  const logs: string[] = [];
  Object.assign(f.zotero, { debug: (s: string) => logs.push(s) });
  const getReader = f.zotero.SDT.getReader;
  f.zotero.SDT.getReader = async () => { throw Error("unavailable"); };
  assert.deepEqual((await detectFigures(origin)).map((c) => c.source), ["page"]);

  Object.assign(f.zotero.SDT, { getReader: async () => ({
    getPageBlocks: async (index: number) => index === 1 ? [{ get type() { throw Error("bad block"); } }] : [],
  }) });
  f.page.getTextContent = async () => { throw Error("bad text"); };
  assert.deepEqual((await detectFigures(origin)).map((c) => c.source), ["page"]);
  assert(logs.some((line) => /sdtRegions page 1.*bad block/.test(line)));
  assert(logs.some((line) => /pdfLines page 1.*bad text/.test(line)));

  f.zotero.SDT.getReader = getReader;
  f.page.getTextContent = async () => ({ items: [] });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual((await detectFigures(origin)).map((c) => c.label), ["Figure 2", "Whole page (p.4)"]);
  }
  assert.deepEqual(f.pages, [1], "only the failed page was retried, then cached successfully");
});

test("PDF.js fallback joins split caption glyphs, uses image coordinates, and offsets the offscreen crop on white", async (t) => {
  const f = fixture(t);
  f.zotero.SDT.getReader = async () => { throw Error("SDT unavailable"); };
  const getViewport = f.page.getViewport;
  f.page.getViewport = (opts: any) => ({ ...getViewport(opts), ...viewport });
  f.view._pdfRenderer.renderRegionCrops = async () => { throw Error("no native renderer"); };
  f.page.imageCoordinates = Float32Array.of(0.25, 0.25, 0.25, 0.5, 0.75, 0.25);
  f.page.getTextContent = async () => ({ items: [
    { str: "Fig.", transform: [10, 0, 0, 10, 110, 100], width: 20 },
    { str: "3B. Results", transform: [10, 0, 0, 10, 132, 100], width: 100 },
  ] });
  const figures = await detectFigures(origin);
  assert.equal(figures[0]!.source, "pdfjs");
  assert.equal(figures[0]!.label, "Figure 3B");
  assert.deepEqual(figures[0]!.rect, [0.25, 0.25, 0.5, 0.25]);
  assert.deepEqual(f.sizes[0], [240, 60]);
  const result = await renderFigureCrop(origin, figures[0]!);
  assert.equal(result.image?.mime, "image/png");
  assert.deepEqual(f.sizes.at(-1), [1568, 392]);
  const args = f.renders.at(-1);
  assert.equal(args.background, "#ffffff");
  assert.equal(args.viewport.offsetX, -784);
  assert.equal(args.viewport.offsetY, -392);
});

test("blocked SDT cannot suppress the whole page or delay every page", async (t) => {
  const f = fixture(t);
  let calls = 0;
  f.zotero.SDT.getReader = async () => ({ getPageBlocks: () => {
    calls++;
    return new Promise<never>(() => {});
  } });
  const figures = await detectFigures(origin);
  assert.equal(calls, 1);
  assert.equal(figures.length, 1);
  assert.deepEqual(figures[0]!.rect, [0, 0, 1, 1]);
  assert.equal(figures[0]!.source, "page");
  assert.equal((await renderFigureCrop(origin, figures[0]!)).label, "Whole page · p.4");
});

test("caption popup synchronously offers a quote for non-empty selections and a separate figure action for captions", (t) => {
  const { reader } = fixture(t);
  let allowed = false, clicked: (() => void) | undefined;
  const buttons: any[] = [];
  const handler = captionMenu(assert.fail, () => allowed);
  const show = (text: string) => handler({
    reader, params: { annotation: { text, position: { pageIndex: 1 } } },
    doc: { createElement: () => ({ setAttribute() {}, addEventListener(_: string, fn: () => void) { clicked = fn; } }) },
    append: (button: any) => buttons.push(button),
  });
  show("Figure 2");
  allowed = true;
  show("  ");
  show("Read the introduction");
  show("Figure 2");
  assert.deepEqual(buttons.map((b) => b.textContent), ["Add to chat", "Ask about Fig 2", "Add to chat"]);
  allowed = false;
  clicked!();
});
