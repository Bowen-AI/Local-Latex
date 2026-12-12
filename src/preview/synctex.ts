import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import * as zlib from 'zlib';

// TeX has 72.27 points per inch. PDF.js uses 72 PDF points per inch.
const SP_PER_PDF_POINT = (65536 * 72.27) / 72;
const gunzip = promisify(zlib.gunzip);

/** Coordinates in unscaled PDF points, measured from the top left of a page. */
export interface SyncTexRecord {
  page: number;
  inputId: number;
  file: string;
  line: number;
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
  text: boolean;
}

export interface SyncTexDocument {
  inputs: Map<number, string>;
  records: SyncTexRecord[];
}

export interface PdfClick {
  page: number;
  pdfX: number;
  pdfY: number;
  pageHeight: number;
}

export interface SyncTexTarget {
  file: string;
  line: number;
}

export interface PdfTarget {
  page: number;
  x: number;
  y: number;
}

const INPUT_REGEX = /^Input:(\d+):(.*)$/;
const PAGE_START_REGEX = /^\{(\d+)$/;
const RECORD_REGEX = /^([[(gkrvx])(-?\d+),(-?\d+)(?:,-?\d+)?:(-?\d+),(-?\d+|=)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?/;

export function getSyncTexPath(pdfPath: string): string {
  return pdfPath.replace(/\.pdf$/i, '.synctex.gz');
}

export async function readSyncTexDocument(pdfPath: string): Promise<SyncTexDocument | undefined> {
  const syncTexPath = getSyncTexPath(pdfPath);
  const compressed = fs.existsSync(syncTexPath);
  const file = compressed ? syncTexPath : syncTexPath.slice(0, -3);
  if (!fs.existsSync(file)) return undefined;

  const raw = await fs.promises.readFile(file);
  const bytes = compressed ? await gunzip(raw) : raw;
  return parseSyncTex(bytes.toString('utf-8'));
}

export function parseSyncTex(text: string): SyncTexDocument {
  const inputs = new Map<number, string>();
  const records: SyncTexRecord[] = [];
  let currentPage = 0;
  let unit = 1;
  let magnification = 1000;
  let xOffset = 0;
  let yOffset = 0;
  let lastX = 0;
  let lastY = 0;

  for (const line of text.split(/\r?\n/)) {
    const inputMatch = INPUT_REGEX.exec(line);
    if (inputMatch) {
      const file = inputMatch[2].trim();
      if (file) inputs.set(Number(inputMatch[1]), file);
      continue;
    }

    const pageStart = PAGE_START_REGEX.exec(line);
    if (pageStart) {
      currentPage = Number(pageStart[1]);
      lastX = lastY = 0;
      continue;
    }

    if (line.startsWith('}')) currentPage = 0;
    if (!currentPage) {
      if (line.startsWith('Unit:')) unit = Number(line.slice(5)) || 1;
      if (line.startsWith('Magnification:')) magnification = Number(line.slice(14)) || 1000;
      if (line.startsWith('X Offset:')) xOffset = Number(line.slice(9)) || 0;
      if (line.startsWith('Y Offset:')) yOffset = Number(line.slice(9)) || 0;
      continue;
    }

    const match = RECORD_REGEX.exec(line);
    if (!match) continue;
    const [, kind, id, row, rawX, rawY, w, h, d] = match;
    const inputId = Number(id);
    const sourceLine = Number(row);
    const sourceFile = inputs.get(inputId);
    if (sourceLine < 1 || !sourceFile) continue;

    const scale = (unit * magnification) / (1000 * SP_PER_PDF_POINT);
    const x = (Number(rawX) + xOffset) * scale;
    const y = rawY === '=' ? lastY : (Number(rawY) + yOffset) * scale;
    // A horizontal box often points at the blank line after a whole paragraph.
    // pdfTeX's x records and XeTeX/Tectonic's kern/glue records end individual
    // words, so use their spans when present, even within a single text line.
    const word = kind === 'x' || kind === 'k' || kind === 'g';
    const span = word && y === lastY && x > lastX && x - lastX < 100 ? x - lastX : 0;
    lastX = x;
    lastY = y;
    if (word && !span && kind !== 'x') continue;

    records.push({
      page: currentPage,
      inputId,
      file: sourceFile,
      line: sourceLine,
      x: x - span,
      y,
      width: word ? span : Number(w ?? 0) * scale,
      height: word ? 7 : Number(h ?? 0) * scale,
      depth: word ? 2 : Number(d ?? 0) * scale,
      text: word,
    });
  }

  return { inputs, records };
}

export function findPdfTarget(
  document: SyncTexDocument,
  sourceFile: string,
  line: number,
  sourceDirectory: string,
  sourceText?: string
): PdfTarget | undefined {
  // A root file may consist entirely of includes with no PDF coordinates
  // of their own. Follow a literal include to its first typeset line.
  const include = sourceText?.match(/^\s*\\(?:input|include)\s*\{([^{}\\]+)\}/)?.[1].trim();
  if (include) {
    const file = /\.tex$/i.test(include) ? include : include + '.tex';
    return findPdfTarget(document, path.resolve(sourceDirectory, file), 1, sourceDirectory);
  }
  const inputIds = new Set<number>();
  const target = path.resolve(sourceFile);
  for (const [id, file] of document.inputs) {
    if (!path.relative(target, path.resolve(sourceDirectory, file))) inputIds.add(id);
  }
  if (!inputIds.size) return undefined;

  let best: SyncTexRecord | undefined;
  let bestScore = Infinity;
  for (const record of document.records) {
    if (!inputIds.has(record.inputId) || !isVisible(record)) continue;
    const score = Math.abs(record.line - line) + (record.text ? 0 : 0.5);
    if (score < bestScore) {
      best = record;
      bestScore = score;
      if (!score) break;
    }
  }
  if (!best) return undefined;
  return {
    page: best.page,
    x: best.x + best.width / 2,
    y: best.y + (best.depth - best.height) / 2,
  };
}

export function findSyncTexTarget(
  document: SyncTexDocument,
  click: PdfClick,
  sourceDirectory: string
): SyncTexTarget | undefined {
  const clickY = click.pageHeight - click.pdfY;
  let best: SyncTexRecord | undefined;
  let bestScore = Infinity;
  for (const record of document.records) {
    if (record.page !== click.page || !isVisible(record)) continue;

    const dx = Math.max(record.x - click.pdfX, click.pdfX - record.x - record.width, 0);
    const dy = Math.max(record.y - record.height - clickY, clickY - record.y - record.depth, 0);
    if (dy > 72) continue;
    const score = dy * 4 + dx + (record.text ? 0 : 4);
    if (score < bestScore) {
      best = record;
      bestScore = score;
      if (!score) break;
    }
  }

  return best && { file: path.resolve(sourceDirectory, best.file), line: best.line };
}

function isVisible(record: SyncTexRecord): boolean {
  return record.text || (record.width > 0 && record.height > 0 && record.height <= 36);
}
