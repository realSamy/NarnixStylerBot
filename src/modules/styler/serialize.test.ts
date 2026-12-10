import { describe, expect, it } from "vitest";
import type { MessageEntity } from "grammy/types";

import { hardenLineBreaks, toSource } from "./serialize";

/** Entity over the first occurrence of `part` in `text`. */
function on(text: string, part: string, type: string, extra: object = {}): MessageEntity {
  const offset = text.indexOf(part);
  if (offset < 0) throw new Error(`"${part}" not in "${text}"`);
  return { type, offset, length: part.length, ...extra } as MessageEntity;
}

describe("toSource — passthrough", () => {
  it("leaves text without entities exactly as typed, markup included", () => {
    const text = "# Title\n\n- one\n- ==two==\n\n<u>raw html</u> and **literal**";
    expect(toSource(text, undefined, "markdown")).toBe(text);
    expect(toSource(text, [], "html")).toBe(text);
  });

  it("leaves auto-detected entities to Telegram", () => {
    const text = "see https://t.me and @durov #tag";
    const entities = [on(text, "https://t.me", "url"), on(text, "@durov", "mention"), on(text, "#tag", "hashtag")];
    expect(toSource(text, entities, "markdown")).toBe(text);
  });
});

describe("toSource — inline styles", () => {
  it("re-injects client formatting as inline tags", () => {
    const text = "bold italic under strike secret";
    const entities = [
      on(text, "bold", "bold"),
      on(text, "italic", "italic"),
      on(text, "under", "underline"),
      on(text, "strike", "strikethrough"),
      on(text, "secret", "spoiler"),
    ];
    expect(toSource(text, entities, "markdown")).toBe(
      "<b>bold</b> <i>italic</i> <u>under</u> <s>strike</s> <tg-spoiler>secret</tg-spoiler>",
    );
  });

  it("nests properly", () => {
    const text = "outer inner outer";
    const entities = [on(text, "outer inner outer", "bold"), on(text, "inner", "italic")];
    expect(toSource(text, entities, "markdown")).toBe("<b>outer <i>inner</i> outer</b>");
  });

  it("counts offsets in UTF-16 units, so emoji before an entity do not shift it", () => {
    const text = "😀👍 bold";
    // "😀👍 " is 5 UTF-16 units.
    const entities = [{ type: "bold", offset: 5, length: 4 } as MessageEntity];
    expect(toSource(text, entities, "markdown")).toBe("😀👍 <b>bold</b>");
  });

  it("keeps a heading marker outside the tag", () => {
    const text = "# Title\nbody";
    expect(toSource(text, [on(text, "# Title", "bold")], "markdown")).toBe("# <b>Title</b>\nbody");
  });

  it("keeps list and quote markers outside, line by line", () => {
    const text = "- one\n- two";
    expect(toSource(text, [on(text, text, "bold")], "markdown")).toBe("- <b>one</b>\n- <b>two</b>");

    const quote = "> - nested";
    expect(toSource(quote, [on(quote, quote, "italic")], "markdown")).toBe("> - <i>nested</i>");
  });

  it("only treats markers as block markers at the start of a line", () => {
    const text = "x # not a heading";
    expect(toSource(text, [on(text, "# not a heading", "bold")], "markdown")).toBe(
      "x <b># not a heading</b>",
    );
  });

  it("splits a style across a blank line so it survives into every paragraph", () => {
    const text = "p1\n\np2";
    expect(toSource(text, [on(text, text, "bold")], "markdown")).toBe("<b>p1</b>\n\n<b>p2</b>");
  });

  it("keeps surrounding whitespace outside the tag", () => {
    const text = "a  spaced  b";
    expect(toSource(text, [on(text, "  spaced  ", "bold")], "markdown")).toBe("a  <b>spaced</b>  b");
  });

  it("does not use block markers in html sources", () => {
    const text = "# Title";
    expect(toSource(text, [on(text, text, "bold")], "html")).toBe("<b># Title</b>");
  });
});

describe("toSource — links, mentions, emoji, time", () => {
  it("escapes link URLs as attributes", () => {
    const text = "link";
    const entities = [on(text, "link", "text_link", { url: 'https://t.me/a_b?x=1&y="2"' })];
    expect(toSource(text, entities, "markdown")).toBe(
      '<a href="https://t.me/a_b?x=1&amp;y=&quot;2&quot;">link</a>',
    );
  });

  it("turns a text mention into a tg://user link", () => {
    const text = "Pavel";
    const entities = [on(text, "Pavel", "text_mention", { user: { id: 1, is_bot: false, first_name: "P" } })];
    expect(toSource(text, entities, "markdown")).toBe('<a href="tg://user?id=1">Pavel</a>');
  });

  it("keeps custom emoji and date-time entities", () => {
    const text = "👍 at noon";
    const entities = [
      on(text, "👍", "custom_emoji", { custom_emoji_id: "5368324170671202286" }),
      on(text, "noon", "date_time", { unix_time: 1647531900, date_time_format: "wDT" }),
    ];
    expect(toSource(text, entities, "markdown")).toBe(
      '<tg-emoji emoji-id="5368324170671202286">👍</tg-emoji> at <tg-time unix="1647531900" format="wDT">noon</tg-time>',
    );
  });
});

describe("toSource — code", () => {
  it("makes inline code a backtick span in markdown", () => {
    const text = "run npm i now";
    expect(toSource(text, [on(text, "npm i", "code")], "markdown")).toBe("run `npm i` now");
  });

  it("uses a longer fence when the code contains backticks", () => {
    const text = "a`b";
    expect(toSource(text, [on(text, text, "code")], "markdown")).toBe("``a`b``");
  });

  it("pads a code span that starts with a backtick", () => {
    const text = "`x";
    expect(toSource(text, [on(text, text, "code")], "markdown")).toBe("`` `x ``");
  });

  it("does not interpret markup inside code", () => {
    const text = "**not bold** <b>";
    expect(toSource(text, [on(text, text, "code")], "html")).toBe("<code>**not bold** &lt;b&gt;</code>");
  });

  it("fences a pre block on its own lines, with its language", () => {
    const text = "before\nconst a = 1;\nafter";
    const entities = [on(text, "const a = 1;", "pre", { language: "js" })];
    expect(toSource(text, entities, "markdown")).toBe("before\n```js\nconst a = 1;\n```\nafter");
  });

  it("adds the line breaks a pre block needs when it is mid-line", () => {
    const text = "see code here";
    expect(toSource(text, [on(text, "code", "pre")], "markdown")).toBe("see \n```\ncode\n```\n here");
  });

  it("switches to a tilde fence when the code contains a backtick fence", () => {
    const text = "x = '```'";
    expect(toSource(text, [on(text, text, "pre")], "markdown")).toBe("~~~\nx = '```'\n~~~");
  });

  it("sanitises the language and escapes html pre content", () => {
    const text = "<tag>";
    const entities = [on(text, text, "pre", { language: 'js"><script' })];
    expect(toSource(text, entities, "html")).toBe('<pre><code class="language-jsscript">&lt;tag&gt;</code></pre>');
  });
});

describe("toSource — quotes", () => {
  it("prefixes every line of a markdown blockquote", () => {
    const text = "intro\nline one\nline two";
    const entities = [on(text, "line one\nline two", "blockquote")];
    expect(toSource(text, entities, "markdown")).toBe("intro\n> line one\n> line two");
  });

  it("keeps formatting inside a quote", () => {
    const text = "quoted bold";
    const entities = [on(text, text, "blockquote"), on(text, "bold", "bold")];
    expect(toSource(text, entities, "markdown")).toBe("> quoted <b>bold</b>");
  });

  it("renders an expandable quote as one block tag line with <br>, then a blank line", () => {
    // Markdown reads an HTML block until a blank line, so without one "after" would
    // be swallowed into the quote as raw HTML.
    const text = "one\ntwo\nafter";
    const entities = [on(text, "one\ntwo", "expandable_blockquote")];
    expect(toSource(text, entities, "markdown")).toBe(
      "<blockquote expandable>one<br>two</blockquote>\n\nafter",
    );
  });

  it("uses plain tags for quotes in html", () => {
    const text = "q";
    expect(toSource(text, [on(text, "q", "blockquote")], "html")).toBe("<blockquote>q</blockquote>");
  });
});

describe("hardenLineBreaks", () => {
  it("turns every typed line break into a hard break", () => {
    expect(hardenLineBreaks("Hello\nHow are you?\nBye")).toBe("Hello  \nHow are you?  \nBye");
  });

  it("leaves paragraph breaks and the last line alone", () => {
    expect(hardenLineBreaks("a\n\nb\n")).toBe("a\n\nb\n");
  });

  it("does not touch fenced code", () => {
    const md = "intro\n```js\nconst a = 1;\nconst b = 2;\n```\nafter\nend";
    expect(hardenLineBreaks(md)).toBe("intro  \n```js\nconst a = 1;\nconst b = 2;\n```\nafter  \nend");
  });

  it("knows a longer fence is not closed by a shorter one", () => {
    const md = "````\n```\nstill code\n````\nx\ny";
    expect(hardenLineBreaks(md)).toBe("````\n```\nstill code\n````\nx  \ny");
  });

  it("does not touch $$ math blocks", () => {
    const md = "$$\na = b\nc = d\n$$\nx\ny";
    expect(hardenLineBreaks(md)).toBe("$$\na = b\nc = d\n$$\nx  \ny");
  });

  it("leaves lines that already end in a hard break", () => {
    expect(hardenLineBreaks("a  \nb\\\nc")).toBe("a  \nb\\\nc");
  });
});
