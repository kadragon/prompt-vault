// Runtime PDF generation + download. This module is the DOM/browser-facing half of
// the PDF exporter: it pulls in pdfmake (heavy) and is reached ONLY through a dynamic
// `import()` from src/content/index.ts on the PDF button action, so @crxjs code-splits
// pdfmake into a separate chunk that never loads on an ordinary page visit. The font
// faces are no longer part of that chunk — they are read from the extension package on
// first export (see ../export/fonts/jetendard).
//
// No network primitive here (Golden Principle #1): the font bytes are read out of the
// extension package by ../export/fonts/jetendard (a `chrome-extension://` URL, never a
// remote origin) and pdfmake's `.download()` builds the file locally via a blob URL
// internally.

import pdfMake from 'pdfmake/build/pdfmake';
import {
  CJK_BOLD_VFS_KEY,
  CJK_VFS_KEY,
  JETENDARD_BOLD_VFS_KEY,
  JETENDARD_VFS_KEY,
  loadCjkVfs,
  loadJetendardVfs,
} from '../export/fonts/jetendard';
import { PDF_CJK_FONT, PDF_FONT, pdfFilename, preparePdf } from '../export/pdf';
import type { Conversation } from '../core/conversation';

/**
 * A font family that registers with pdfmake on first use, once per page. pdfmake
 * accumulates vfs/font entries globally, so guard against re-registering on repeated PDF
 * exports. The guard is the in-flight promise, not a boolean: reading the faces is
 * asynchronous, so two exports started back to back would otherwise both fetch. A failed
 * load is not cached — clearing the slot lets the next export retry rather than repeating
 * the first failure forever.
 *
 * pdfmake requires all four style slots. Each family ships two weights: the bold slots
 * carry the real Bold face (a `**strong**` run has to LOOK bold, and pdfmake does no
 * synthetic bolding), while the italic slots fall back to their same-weight upright face —
 * the serializer's `*em*` runs then read as unemphasized rather than as a missing-font
 * failure.
 */
function fontFamily(
  name: string,
  load: () => Promise<Record<string, string>>,
  regular: string,
  bold: string,
): () => Promise<void> {
  let registration: Promise<void> | null = null;
  const register = async (): Promise<void> => {
    pdfMake.addVirtualFileSystem(await load());
    pdfMake.addFonts({ [name]: { normal: regular, bold, italics: regular, bolditalics: bold } });
  };
  return () =>
    (registration ??= register().catch((error: unknown) => {
      registration = null;
      throw error;
    }));
}

const ensureJetendard = fontFamily(PDF_FONT, loadJetendardVfs, JETENDARD_VFS_KEY, JETENDARD_BOLD_VFS_KEY);
// Awaited only by a document that routes a character to these faces: a Korean or English
// export never reads their ~7.8 MB.
const ensureCjk = fontFamily(PDF_CJK_FONT, loadCjkVfs, CJK_VFS_KEY, CJK_BOLD_VFS_KEY);

/**
 * Build a PDF from the conversation and download it directly — no print dialog
 * (design decision: bulk export must save unattended). `now` is passed in so the
 * filename is caller-controlled and testable.
 *
 * Returns the characters the document contains that no embedded face can draw — they
 * export as tofu boxes, so the caller warns about them (AGENTS.md #4). Empty is the
 * ordinary case. The download itself still succeeds: a partly-boxed PDF is worth more
 * than no PDF, as long as the user is told.
 */
export async function downloadPdf(conversation: Conversation, now: Date): Promise<string[]> {
  await ensureJetendard();
  const { definition, needsCjk, unsupported } = preparePdf(conversation);
  if (needsCjk) await ensureCjk();
  await pdfMake.createPdf(definition).download(pdfFilename(conversation, now));
  return unsupported;
}
