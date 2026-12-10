import type { Document } from "grammy/types";

// =============================================================================
// `.md` / `.txt` documents as a source.
// =============================================================================

export const ACCEPTED_EXTENSIONS = [".md", ".txt"] as const;

/**
 * Largest file worth downloading. A rich message holds at most 32 768 characters, and
 * a character is at most 4 bytes, so nothing bigger can fit — refusing on `file_size`
 * saves the download. The real limits are applied to the decoded text.
 */
export const MAX_FILE_BYTES = 131_072;

export type FileKind = "markdown" | "text";

export type FileProblem = "file_type" | "file_too_big" | "file_not_utf8" | "file_failed";

/** Which accepted kind a document is, or the reason it is not accepted. */
export function checkDocument(doc: Document): { kind: FileKind } | { problem: FileProblem } {
  const name = (doc.file_name ?? "").toLowerCase();
  const kind: FileKind | null = name.endsWith(".md") ? "markdown" : name.endsWith(".txt") ? "text" : null;

  if (!kind) return { problem: "file_type" };
  if (doc.file_size !== undefined && doc.file_size > MAX_FILE_BYTES) return { problem: "file_too_big" };
  return { kind };
}

/**
 * Bytes → text: strict UTF-8 (a binary renamed `.txt` is refused rather than sent as
 * mojibake), the byte-order mark dropped, and Windows/old-Mac line endings unified.
 */
export function decodeText(bytes: Uint8Array): { text: string } | { problem: FileProblem } {
  if (bytes.byteLength > MAX_FILE_BYTES) return { problem: "file_too_big" };

  let text: string;
  try {
    // `ignoreBOM: false` is what *strips* a leading BOM (true would keep it as U+FEFF).
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return { problem: "file_not_utf8" };
  }

  return { text: text.replace(/\r\n?/g, "\n") };
}

/** Fetches a URL's body. Swappable so `pnpm poll` can route downloads through its proxy. */
export type FetchBytes = (url: string) => Promise<Uint8Array>;

let fetchBytes: FetchBytes = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`file download failed: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

/**
 * Replaces how files are downloaded. Only `src/poll.ts` calls this: with `LOCAL_PROXY`
 * set, Bot API calls go through a SOCKS agent, and a file download has to as well.
 * The Worker never calls it and uses `fetch`.
 */
export function useFetchBytes(fn: FetchBytes): void {
  fetchBytes = fn;
}

/**
 * Downloads a document's bytes through the Bot API file endpoint.
 *
 * The URL contains the bot token, so it is never logged — errors are re-thrown
 * without it.
 */
export async function downloadFile(
  getFile: () => Promise<{ file_path?: string }>,
  token: string,
): Promise<Uint8Array> {
  const file = await getFile();
  if (!file.file_path) throw new Error("getFile returned no file_path");

  try {
    return await fetchBytes(`https://api.telegram.org/file/bot${token}/${file.file_path}`);
  } catch (err) {
    const reason = err instanceof Error ? err.message.split(token).join("<token>") : "unknown error";
    throw new Error(`file download failed: ${reason}`);
  }
}
