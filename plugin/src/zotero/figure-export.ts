import type { ZoteroRef } from "../types.ts";
import { pickSaveFile } from "./image.ts";
import { renderFigurePNG } from "./t3-figures.ts";

// Same native image flavor as Zotero's reader. The system clipboard can expose
// the pixels as PNG or TIFF depending on the application that pastes them.
export function imageTransfer(buffer: ArrayBuffer) {
  const image = Cc["@mozilla.org/image/tools;1"].getService(Ci.imgITools).decodeImageFromArrayBuffer(buffer, "image/png");
  const transfer = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  transfer.init(null);
  const flavor = "application/x-moz-nativeimage";
  transfer.addDataFlavor(flavor);
  transfer.setTransferData(flavor, image);
  return transfer;
}

// A full-size render can occupy several hundred MiB during encoding. Share this
// guard across the reader, the composer and past messages in all open windows.
let exporting = false;
export async function exportFigure(win: any, ref: ZoteroRef, label: string, action: "save" | "copy") {
  if (exporting) throw new Error("Another figure is being exported");
  exporting = true;
  try {
    const name = label.replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ").trim().slice(0, 80) || "Figure";
    const target = action === "save" ? await pickSaveFile(win, name + ".png", "image/png") : null;
    if (action === "save" && !target) return null;
    const { bytes, width, height } = await renderFigurePNG(ref);
    if (target) {
      await IOUtils.write(target.path, bytes, { noOverwrite: !target.replace });
    } else {
      const clipboard = Cc["@mozilla.org/widget/clipboard;1"].getService(Ci.nsIClipboard);
      clipboard.setData(imageTransfer(bytes.buffer), null, Ci.nsIClipboard.kGlobalClipboard);
    }
    return `${target ? "Saved" : "Copied"} ${width} × ${height} px`;
  } finally {
    exporting = false;
  }
}
