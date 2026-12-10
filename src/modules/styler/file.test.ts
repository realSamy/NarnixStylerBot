import { afterEach, describe, expect, it } from "vitest";
import type { Document } from "grammy/types";
import { MAX_FILE_BYTES, checkDocument, decodeText, downloadFile, useFetchBytes } from "./file";

const doc = (file_name?: string, file_size?: number): Document => ({
  file_id: "f",
  file_unique_id: "u",
  file_name,
  file_size,
});

const bytes = (text: string) => new TextEncoder().encode(text);

describe("checkDocument", () => {
  it("accepts .md as markdown and .txt as text, any case", () => {
    expect(checkDocument(doc("README.MD", 10))).toEqual({ kind: "markdown" });
    expect(checkDocument(doc("notes.txt"))).toEqual({ kind: "text" });
  });

  it("refuses other types, including no name", () => {
    expect(checkDocument(doc("a.pdf"))).toEqual({ problem: "file_type" });
    expect(checkDocument(doc("a.md.exe"))).toEqual({ problem: "file_type" });
    expect(checkDocument(doc())).toEqual({ problem: "file_type" });
  });

  it("refuses a file that cannot fit before downloading it", () => {
    expect(checkDocument(doc("a.md", MAX_FILE_BYTES + 1))).toEqual({ problem: "file_too_big" });
    expect(checkDocument(doc("a.md", MAX_FILE_BYTES))).toEqual({ kind: "markdown" });
  });
});

describe("decodeText", () => {
  it("decodes UTF-8 and unifies line endings", () => {
    expect(decodeText(bytes("سلام\r\nworld\rend\n"))).toEqual({ text: "سلام\nworld\nend\n" });
  });

  it("drops a byte-order mark", () => {
    expect(decodeText(bytes("﻿# Title"))).toEqual({ text: "# Title" });
  });

  it("refuses bytes that are not UTF-8", () => {
    expect(decodeText(new Uint8Array([0x48, 0xff, 0xfe, 0x00]))).toEqual({ problem: "file_not_utf8" });
  });

  it("refuses more bytes than any rich message can hold", () => {
    expect(decodeText(new Uint8Array(MAX_FILE_BYTES + 1))).toEqual({ problem: "file_too_big" });
  });
});

describe("downloadFile", () => {
  const TOKEN = "123:SECRET";

  afterEach(() => {
    useFetchBytes(async () => new Uint8Array());
  });

  it("fetches the file endpoint for the returned path", async () => {
    let requested = "";
    useFetchBytes(async (url) => {
      requested = url;
      return bytes("ok");
    });

    const result = await downloadFile(async () => ({ file_path: "documents/a.md" }), TOKEN);

    expect(new TextDecoder().decode(result)).toBe("ok");
    expect(requested).toBe(`https://api.telegram.org/file/bot${TOKEN}/documents/a.md`);
  });

  it("never lets the token into an error", async () => {
    useFetchBytes(async (url) => {
      throw new Error(`connect failed for ${url}`);
    });

    const error = await downloadFile(async () => ({ file_path: "a.md" }), TOKEN).catch((e) => e);

    expect(error).toBeInstanceOf(Error);
    expect(String(error.message)).not.toContain("SECRET");
    expect(String(error.message)).toContain("<token>");
  });

  it("fails when Telegram returns no path", async () => {
    await expect(downloadFile(async () => ({}), TOKEN)).rejects.toThrow(/no file_path/);
  });
});
