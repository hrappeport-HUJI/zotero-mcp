import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { openTarget, parseZoteroURI, uriFor } from "../../src/zotero/open.ts";

test("a page citation navigates with pageNumber, supported by both PDF and Reading Mode views", async () => {
  let opened: { itemID: number; location: unknown } | null = null;
  (globalThis as Record<string, unknown>).Zotero = {
    Libraries: { userLibraryID: 1 },
    Items: { getByLibraryAndKey: () => ({ id: 42 }) },
    Reader: { open: async (itemID: number, location: unknown) => { opened = { itemID, location }; } },
  };

  await openTarget({}, "zotero://open-pdf/library/items/ABCDEFGH?page=3");

  assert.deepEqual(opened, { itemID: 42, location: { pageNumber: "3" } });
});

const ref = { libraryID: 1, attachmentKey: "ABCDEFGH", pageIndex: 1, pageLabel: "i" };
function pdf(t: TestContext, texts: string[] = ["ResNet", "Inception layer", "A sufficiently long quote"]) {
  const opened: unknown[] = [], navigated: unknown[] = [], scanned: number[] = [], pages: number[] = [];
  class FrameObject {}
  const viewport: any = { width: 400, height: 200, transform: [0, 2, 2, 0, -60, -20], convertToPdfPoint: assert.fail };
  const page = {
    view: [10, 30, 110, 230],
    getViewport(opts: any) {
      assert(opts instanceof FrameObject);
      assert.equal((opts as any).scale, 1);
      return { wrappedJSObject: viewport };
    },
  };
  const doc = {
    numPages: texts.length,
    async getPage(n: number) { pages.push(n); return { wrappedJSObject: page }; },
  };
  const frame = { Object: FrameObject, PDFViewerApplication: { pdfDocument: { wrappedJSObject: doc } } };
  const view = {
    _iframeWindow: { wrappedJSObject: frame },
    _pageLabels: ["i", "ii", "1"],
    _pdfPages: texts.map((s) => ({ chars: [...s].map((c, x) => ({ c, rect: [x, 10, x + 1, 20] })) })),
    _ensureBasicPageData: (i: number) => scanned.push(i),
  };
  const reader = {
    itemID: 42, _iframeWindow: {}, _internalReader: { _lastView: view },
    async navigate(pos: any) { assert(pos.cloned); navigated.push(pos.value); },
  };
  const readers = [reader];
  const before = (globalThis as any).Zotero;
  Object.assign(globalThis, {
    Zotero: {
      Libraries: { userLibraryID: 1 }, Items: { getByLibraryAndKey: () => ({ id: 42 }) },
      Reader: { _readers: readers, open: async (_id: number, loc: unknown) => { opened.push(loc); return reader; } },
      logError: assert.fail,
    },
    Components: { utils: { cloneInto(value: unknown, to: unknown) {
      assert.equal(to, reader._iframeWindow);
      return { cloned: true, value };
    } } },
  });
  t.after(() => {
    (globalThis as any).Zotero = before;
    Reflect.deleteProperty(globalThis, "Components");
  });
  return { opened, navigated, scanned, pages, viewport, readers };
}

test("a chip focuses its exact page before label lookup and flashes a short selection in the reader frame", async (t) => {
  const f = pdf(t);
  await openTarget({}, { ...ref, quote: "Inception layer", rect: [0, 0, 1, 1] });
  assert.deepEqual(f.opened, [undefined]);
  assert.deepEqual(f.scanned, [1]);
  assert.deepEqual(f.navigated, [{ position: { pageIndex: 1, rects: [[0, 10, 15, 20]] } }]);
});

test("short selections never match neighboring pages, but longer citations still can", async (t) => {
  const f = pdf(t);
  await openTarget({}, "zotero://open-pdf/library/items/ABCDEFGH?quote=ResNet");
  assert.deepEqual(f.navigated, []);
  await openTarget({}, { ...ref, quote: "ResNet" });
  assert.deepEqual(f.navigated, [{ pageNumber: "i" }]);
  await openTarget({}, { ...ref, quote: "A sufficiently long quote" });
  assert.deepEqual(f.navigated.at(-1), { position: { pageIndex: 2, rects: [[0, 10, 25, 20]] } });
  await openTarget({}, { ...ref, pageIndex: 3, quote: "ResNet" });
  assert.deepEqual(f.navigated.at(-1), { position: { pageIndex: 0, rects: [[0, 10, 6, 20]] } });
});

test("URIs trim and cap quotes, chips keep full text, and saved annotation IDs take precedence", async (t) => {
  const quote = "x".repeat(520);
  const f = pdf(t, ["", quote]);
  assert.equal(parseZoteroURI(uriFor({ ...ref, quote: "  " + quote }))?.quote, quote.slice(0, 500));
  await openTarget({}, { ...ref, quote });
  assert.deepEqual(f.navigated, [{ position: { pageIndex: 1, rects: [[0, 10, 520, 20]] } }]);
  const saved = { ...ref, quote, annotationKey: "MARK0001", rect: [0, 0, 1, 1] as const };
  assert(!uriFor(saved).includes("quote"));
  await openTarget({}, saved);
  assert.deepEqual(f.opened.at(-1), { annotationID: "MARK0001" });
  assert.equal(f.navigated.length, 1);
});

test("crop navigation inverts a rotated viewport, clamps rounding errors and falls back to PDF.js points", async (t) => {
  const f = pdf(t);
  f.readers.length = 0;
  await openTarget({}, { ...ref, rect: [0.25, 0.25, 0.75005, 0.5] });
  assert.deepEqual(f.opened, [{ pageNumber: "i" }]);
  assert.deepEqual(f.pages, [2]);
  assert.deepEqual(f.navigated, [{ position: { pageIndex: 1, rects: [[35, 80, 85, 230]] } }]);
  delete f.viewport.transform;
  f.viewport.convertToPdfPoint = (x: number, y: number) => [x / 4 + 10, 230 - y];
  await openTarget({}, { ...ref, pageIndex: undefined, rect: [0, 0.25, 0.5, 0.5] });
  assert.deepEqual(f.navigated.at(-1), { position: { pageIndex: 0, rects: [[10, 80, 60, 180]] } });
});

test("invalid crops use ordinary page navigation", async (t) => {
  const f = pdf(t);
  for (const rect of [[0, 0, 0, 1], [0, 0, 1, NaN], [-0.1, 0, 1, 1], [0, 0.1, 1, 1]] as const)
    await openTarget({}, { ...ref, rect });
  assert.deepEqual(f.opened, Array(4).fill({ pageNumber: "i" }));
  assert.deepEqual(f.pages, []);
  assert.deepEqual(f.navigated, []);
});
