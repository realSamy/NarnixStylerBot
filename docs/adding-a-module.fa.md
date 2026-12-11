# افزودن ماژول

🌐 [English](adding-a-module.md) · **فارسی** · [صفحهٔ اصلی](../README.fa.md)

یک قابلیت کامل، از ابتدا تا انتها: ماژول «یادداشت‌ها» با یک دکمه در منو، یک صفحهٔ
فهرست و یک ویزارد که یک ردیف ثبت می‌کند. هر مرحلهٔ زیر چیزی است که کامپایلر یا یکی
از بررسی‌ها (gates) از شما خواهد خواست، تقریباً به همین ترتیب.

## <a id="contents"></a>فهرست مطالب

1. [مایگریشن](#1-migration)
2. [نوع ردیف و مدل](#2-the-row-type-and-the-model)
3. [توابع دادهٔ ماژول](#3-the-modules-data-handlers)
4. [ماژول](#4-the-module)
5. [ثبت ماژول](#5-register-it)
6. [افزودن متن‌های رابط کاربری](#6-add-the-copy)
7. [افزودن نقطهٔ ورود](#7-add-the-entry-point)
8. [افزایش ‎`CONVERSATION_DATA_VERSION`‎](#8-bump-conversation_data_version)
9. [اجرای بررسی‌ها](#9-run-the-gates)

## <a id="1-migration"></a>۱. مایگریشن

یک فایل شماره‌دار جدید بسازید؛ هرگز فایلی را که قبلاً اعمال شده ویرایش نکنید. (شمارهٔ
آزاد بعدی در اینجا ‎`0007`‎ است — ‎`0006`‎ جدول ‎`styles`‎ ماژول Styler است.)

```sql
-- migrations/0007_notes.sql
CREATE TABLE IF NOT EXISTS notes
(
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER  NOT NULL,
    body       TEXT     NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);
```

## <a id="2-the-row-type-and-the-model"></a>۲. نوع ردیف و مدل

نوع ‎`Note`‎ را در ‎`src/types/database.d.ts`‎ تعریف کنید، سپس مدل را در
`src/core/db/models.ts`‎ — رکورد ‎`columns`‎ باید همهٔ ستون‌ها را فهرست کند، بنابراین
این دو نمی‌توانند با هم ناهماهنگ شوند:

```ts
// types/database.d.ts
export interface Note {
  id: number;
  user_id: number;
  body: string;
  created_at: string;
}

// core/db/models.ts
export const Notes = defineModel<Note>({
  table: "notes",
  key: "id",
  columns: { id: 1, user_id: 1, body: 1, created_at: 1 },
});
```

## <a id="3-the-modules-data-handlers"></a>۳. توابع دادهٔ ماژول

این توابع در ‎`src/modules/notes/repo.ts`‎ قرار می‌گیرند. جدول فقط به همین ماژول تعلق
دارد، پس کوئری‌هایش همین‌جا هستند و هیچ جای دیگری نیستند — اگر SQL در ‎`index.ts`‎
پیدا شود، ‎`pnpm check:layer`‎ باعث شکست build می‌شود:

```ts
// modules/notes/repo.ts
import { D1Database } from "@cloudflare/workers-types";
import { repo } from "../../core/db/model";
import { Notes } from "../../core/db/models";
import { Note } from "../../types/database";

/** Persists one note. Returns whether the row landed. */
export async function createNote(
  db: D1Database,
  userId: number,
  body: string,
): Promise<boolean> {
  return (await repo(db, Notes).insert({ user_id: userId, body })).meta.changes > 0;
}

/** The user's ten newest notes, newest first. */
export function recentNotes(db: D1Database, userId: number): Promise<Note[]> {
  return repo(db, Notes).all({ user_id: userId }, { orderBy: ["id"], orderDir: "desc", limit: 10 });
}
```

## <a id="4-the-module"></a>۴. ماژول

در ‎`src/modules/notes/index.ts`‎: هندلرها، بدون SQL.

```ts
import { Composer, InlineKeyboard } from "grammy";
import { BotModule, ConversationSpec } from "../../core/module";
import { MyContext, MyConversation, MyConversationContext } from "../../types/context";
import { askText, esc } from "../../core/wizard";
import { createNote, recentNotes } from "./repo";

// A constant, not the function name: bundlers rename functions, and an id that
// changes under minification strands every in-flight conversation.
export const NOTE_ADD_CONVERSATION = "note_add";

async function noteAddWizard(
  conversation: MyConversation,
  ctx: MyConversationContext,
): Promise<void> {
  const body = await askText(conversation, ctx, ctx._("notes.ask_body"), { maxLength: 500 });

  // One `external` for the whole side effect. It receives the *outer* context — the
  // one carrying `env` and `from` — and runs exactly once no matter how many times
  // the conversation replays.
  const saved = await conversation.external(async (outer) => {
    const userId = outer.from?.id;
    return userId ? createNote(outer.env.DB, userId, body) : false;
  });

  await ctx.reply(ctx._(saved ? "notes.saved" : "notes.save_failed"));
}

const composer = new Composer<MyContext>();

composer.callbackQuery("notes_open", async (ctx) => {
  await ctx.answerCallbackQuery();

  const userId = ctx.from?.id;
  if (!userId) return;

  const rows = await recentNotes(ctx.env.DB, userId);

  // `esc` before interpolating user text into an HTML message. A single `<` in a
  // note otherwise turns this screen into a permanent 400.
  const list = rows.map((row) => "• " + esc(row.body)).join("\n");

  await ctx.editMessageText(rows.length ? list : ctx._("notes.empty"), {
    parse_mode: "HTML",
    reply_markup: new InlineKeyboard()
      .text(ctx._("notes.add"), "notes_add").row()
      .text(ctx._("common.back_to_main"), "action_cancel"),
  });
});

composer.callbackQuery("notes_add", async (ctx) => {
  await ctx.answerCallbackQuery();
  await ctx.conversation.enter(NOTE_ADD_CONVERSATION);
});

const noteAddConversation: ConversationSpec = {
  id: NOTE_ADD_CONVERSATION,
  builder: noteAddWizard,
};

export const NotesModule: BotModule = {
  id: "notes",
  name: "Personal Notes",
  composer,
  conversations: [noteAddConversation],
};
```

## <a id="5-register-it"></a>۵. ثبت ماژول

در ‎`src/core/registry.ts`‎، بین ‎`StartModule`‎ و ‎`AdminModule`‎:

```ts
import { NotesModule } from "../modules/notes";
// ...
this.register(StartModule);
this.register(LanguageModule);
this.register(NotesModule);   // <-- here
this.register(AdminModule);
```

## <a id="6-add-the-copy"></a>۶. افزودن متن‌های رابط کاربری

این متن‌ها را به هر دو فایل ‎`src/locales/fa.json`‎ و ‎`src/locales/en.json`‎ اضافه کنید:

```json
"notes": {
  "add": "New note",
  "ask_body": "Send the text of your note.",
  "button": "My notes",
  "empty": "You have no notes yet.",
  "save_failed": "The note could not be saved. Try again.",
  "saved": "Saved."
}
```

## <a id="7-add-the-entry-point"></a>۷. افزودن نقطهٔ ورود

نقطهٔ ورود را به منوی اصلی در ‎`src/modules/start/utils.ts`‎ اضافه کنید: یک
`.text(ctx._("notes.button"), "notes_open")`‎ بالای ردیف زبان. ردیف زبان همیشه آخر
می‌ماند: کاربران جای دکمه‌های منو را به خاطر می‌سپارند، و ردیف تنظیماتی که بین
نسخه‌ها جابه‌جا شود بدتر از ردیفی است که کمی دور از دسترس باشد.

## <a id="8-bump-conversation_data_version"></a>۸. افزایش `CONVERSATION_DATA_VERSION`‎

اگر یک ویزارد *موجود* را ویرایش کرده‌اید، این کار را در
`src/core/conversationStorage.ts`‎ انجام دهید. پلاگین با هر به‌روزرسانی، تابع سازندهٔ
(builder) ویزارد را از ابتدا بازپخش می‌کند؛ اگر کد در حالی تغییر کند که کسی در میانهٔ
ویزارد است، آنچه ضبط شده با کد نمی‌خواند و بازپخش از هماهنگی خارج می‌شود. افزایش
نسخه باعث می‌شود پلاگین به‌جای آن، وضعیت‌های نیمه‌کاره را دور بریزد؛ یعنی «چند کاربر
یک فرم را از نو شروع می‌کنند» را با «هیچ کاربری به بازپخش خراب برنمی‌خورد» معاوضه
می‌کند. ویزاردی که کاملاً تازه است نیازی به افزایش نسخه ندارد.

## <a id="9-run-the-gates"></a>۹. اجرای بررسی‌ها

دستور ‎`pnpm db:migrate`‎ و سپس
`pnpm typecheck && pnpm check:i18n && pnpm smoke:wizards`‎ را اجرا کنید.

سپس برای ویزارد جدید بخشی به ‎`scripts/smoke.wizards.ts`‎ اضافه کنید. توضیحات ابتدای
آن فایل پنج بررسی را فهرست می‌کند که ارزش دارد برای هر ویزاردی تکرار شوند — هر کدام
باگی است که واقعاً در یک ربات مبتنی بر conversations منتشر شده است.
