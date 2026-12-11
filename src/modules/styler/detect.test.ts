import { describe, expect, it } from "vitest";
import {
  FALLBACK_TITLE,
  MAX_CODE_POINTS,
  MAX_UTF8_BYTES,
  hasCallbackButton,
  hasExternalMedia,
  isRtl,
  measure,
  sizeProblem,
  titleOf,
} from "./detect";

describe("measure / sizeProblem", () => {
  it("counts code points, not UTF-16 units", () => {
    expect(measure("😀😀")).toEqual({ codePoints: 2, bytes: 8 });
    expect(measure("سلام")).toEqual({ codePoints: 4, bytes: 8 });
  });

  it("accepts a source at the character limit", () => {
    expect(sizeProblem("a".repeat(MAX_CODE_POINTS))).toBeNull();
  });

  it("refuses over the character limit first", () => {
    expect(sizeProblem("a".repeat(MAX_CODE_POINTS + 1))).toEqual({
      kind: "chars",
      count: MAX_CODE_POINTS + 1,
      max: MAX_CODE_POINTS,
    });
  });

  it("refuses Persian that fits in characters but not in bytes", () => {
    const persian = "س".repeat(MAX_UTF8_BYTES / 2 + 1);
    expect(sizeProblem(persian)).toMatchObject({ kind: "bytes", max: MAX_UTF8_BYTES });
  });

  it("counts emoji as one character each", () => {
    // 16 385 emoji were accepted by Telegram: 32 770 UTF-16 units, 16 385 code points.
    expect(sizeProblem("😀".repeat(8000))).toBeNull();
  });
});

describe("hasCallbackButton", () => {
  it("finds callback_data buttons, quoted or not, any case", () => {
    expect(hasCallbackButton('<tg-button type="callback_data" data="x">Go</tg-button>')).toBe(true);
    expect(hasCallbackButton("<TG-BUTTON text='a' type=callback_data data=x>")).toBe(true);
    expect(hasCallbackButton('<tg-button type = " callback_data">')).toBe(true);
  });

  it("allows the button types that never call the bot", () => {
    expect(hasCallbackButton('<tg-button type="url" url="https://x.y">Go</tg-button>')).toBe(false);
    expect(hasCallbackButton('<tg-button type="copy_text" text="x">Copy</tg-button>')).toBe(false);
    expect(hasCallbackButton("type=callback_data outside a tag")).toBe(false);
  });
});

describe("hasExternalMedia", () => {
  it("finds Markdown images and HTML media by URL", () => {
    expect(hasExternalMedia("![cat](https://x.y/cat.jpg)")).toBe(true);
    expect(hasExternalMedia("![cat]( <http://x.y/cat.jpg> )")).toBe(true);
    expect(hasExternalMedia('<img src="https://x.y/a.png">')).toBe(true);
    expect(hasExternalMedia("<video src=https://x.y/a.mp4>")).toBe(true);
  });

  it("ignores links, custom emoji, and plain URLs", () => {
    expect(hasExternalMedia("[site](https://x.y)")).toBe(false);
    expect(hasExternalMedia("![👍](tg://emoji?id=5368324170671202286)")).toBe(false);
    expect(hasExternalMedia("see https://x.y/cat.jpg")).toBe(false);
  });
});

describe("isRtl", () => {
  it("follows the first strong letter", () => {
    expect(isRtl("# سلام دنیا")).toBe(true);
    expect(isRtl("Hello سلام")).toBe(false);
    expect(isRtl("123 — سلام")).toBe(true);
  });

  it("ignores markup and URLs", () => {
    expect(isRtl("<b>سلام</b>")).toBe(true);
    expect(isRtl("[سلام](https://example.com)")).toBe(true);
    expect(isRtl("https://example.com سلام")).toBe(true);
    expect(isRtl("&nbsp;سلام")).toBe(true);
  });

  it("is left-to-right with no letters at all", () => {
    expect(isRtl("123 !!!")).toBe(false);
  });
});

describe("titleOf", () => {
  it("strips heading markers and inline markup", () => {
    expect(titleOf("# **Hello** <i>world</i>\n\nbody")).toBe("Hello world");
  });

  it("keeps link text and drops images", () => {
    expect(titleOf("![x](https://a/b.png) [Docs](https://a) here")).toBe("Docs here");
  });

  it("skips fences, blank lines, and table separators", () => {
    expect(titleOf("```js\n\n|---|---|\nconst a = 1;")).toBe("const a = 1;");
    expect(titleOf("\n\n|---|:--:|\n| a | b |")).toBe("a b");
  });

  it("strips paired markers but keeps a lone = or ~", () => {
    expect(titleOf("==Big== ||news||: ~~old~~ x = ~1")).toBe("Big news: old x = ~1");
  });

  it("strips list and quote prefixes and decodes entities", () => {
    expect(titleOf("> - [x] Done &amp; dusted")).toBe("Done & dusted");
  });

  it("clips to the limit with an ellipsis", () => {
    const title = titleOf("a".repeat(100), 10);
    expect([...title]).toHaveLength(10);
    expect(title.endsWith("…")).toBe(true);
  });

  it("falls back when nothing is visible", () => {
    expect(titleOf("<br>\n\n---")).toBe(FALLBACK_TITLE);
  });
});
