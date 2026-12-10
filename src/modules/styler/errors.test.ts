import { describe, expect, it } from "vitest";
import { GrammyError, HttpError } from "grammy";
import { classifySendError } from "./errors";
import { MAX_CODE_POINTS } from "./detect";

function telegramError(error_code: number, description: string, retry_after?: number): GrammyError {
  return new GrammyError(
    `Call to 'sendRichMessage' failed! (${error_code}: ${description})`,
    { ok: false, error_code, description, parameters: retry_after ? { retry_after } : {} },
    "sendRichMessage",
    {},
  );
}

describe("classifySendError", () => {
  it.each([
    ["RICH_MESSAGE_BLOCKS_TOO_MANY", "styler.too_many_blocks"],
    ["RICH_MESSAGE_DEPTH_INVALID", "styler.too_deep"],
    ["RICH_MESSAGE_TABLE_COLS_TOO_MANY", "styler.too_many_columns"],
    ["RICH_MESSAGE_PHOTO_NO_MEDIA_FOUND", "styler.media_failed"],
    ["RICH_MESSAGE_VIDEO_NO_MEDIA_FOUND", "styler.media_failed"],
    ["BUTTON_DATA_INVALID", "styler.button_invalid"],
    ["BUTTON_URL_INVALID", "styler.button_invalid"],
  ])("maps %s to %s", (code, key) => {
    expect(classifySendError(telegramError(400, `Bad Request: ${code}`), 1)).toEqual({ key });
  });

  it("reports the source's own length when Telegram says it is too long", () => {
    expect(classifySendError(telegramError(400, "Bad Request: RICH_MESSAGE_TEXT_TOO_LONG"), 40000)).toEqual({
      key: "styler.too_long_chars",
      args: { count: 40000, max: MAX_CODE_POINTS },
    });
  });

  it("asks to wait on flood control", () => {
    expect(classifySendError(telegramError(429, "Too Many Requests: retry after 17", 17), 1)).toEqual({
      key: "styler.flood",
      args: { seconds: 17 },
    });
  });

  it("stays silent when the bot was blocked or removed", () => {
    expect(classifySendError(telegramError(403, "Forbidden: bot was blocked by the user"), 1)).toBeNull();
  });

  it("quotes anything else, without the Bad Request prefix", () => {
    expect(classifySendError(telegramError(400, "Bad Request: SOMETHING_NEW"), 1)).toEqual({
      key: "styler.send_failed",
      args: { error: "SOMETHING_NEW" },
    });
  });

  it("rethrows errors that are not Telegram's", () => {
    const network = new HttpError("Network request failed", new Error("ECONNRESET"));
    expect(() => classifySendError(network, 1)).toThrow(network);
  });
});
