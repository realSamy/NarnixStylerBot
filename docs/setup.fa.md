# راه‌اندازی

🌐 [English](setup.md) · **فارسی** · [صفحهٔ اصلی](../README.fa.md)

از صفر تا یک ربات در حال اجرا. حدوداً ۲۰ دقیقه طول می‌کشد که بیشترش صرف انتظار برای
Cloudflare و @BotFather می‌شود.

دو مرحله در این راهنما به‌راحتی از قلم می‌افتند و هر دو بی‌صدا شکست می‌خورند، نه با خطای
آشکار: فعال‌کردن حالت اینلاین (inline mode) برای ربات ([مرحلهٔ ۲](#2-create-the-bot-in-botfather))،
و عوض‌کردن شناسه‌های منابع در ‎`wrangler.jsonc`‎ که فعلاً مقدار جایگزین (placeholder) دارند
([مرحلهٔ ۳](#3-create-the-d1-database-and-kv-namespace)).

## <a id="contents"></a>فهرست مطالب

1. [پیش‌نیازها](#1-prerequisites)
2. [ساخت ربات در @BotFather](#2-create-the-bot-in-botfather)
   - [حالت اینلاین](#inline-mode)
3. [ساخت پایگاه دادهٔ D1 و namespace در KV](#3-create-the-d1-database-and-kv-namespace)
4. [مقادیر secret](#4-secrets)
   - [در محیط محلی](#locally)
   - [در محیط عملیاتی](#in-production)
5. [اعمال مایگریشن‌ها](#5-apply-migrations)
   - [اطمینان از اعمال‌شدن مایگریشن‌ها](#verifying-that-migrations-landed)
6. [اجرای ربات](#6-run-it)
   - [اجرای محلی با long polling](#locally-long-polling)
   - [استقرار](#deploying)
7. [بررسی‌ها](#7-the-gates)
   - [خارج از بررسی‌ها: probe پیام غنی](#not-a-gate-the-rich-message-probe)

## <a id="1-prerequisites"></a>۱. پیش‌نیازها

- **نسخهٔ Node.js 22 یا جدیدتر.** Wrangler 4 فیلد ‎`engines: { node: ">=22.0.0" }`‎ را اعلام
  می‌کند. در ‎`package.json`‎ این مخزن فیلد ‎`engines`‎ی برای قفل‌کردن نسخه وجود ندارد، پس روی
  نسخه‌های قدیمی‌تر Node چیزی جلویتان را نمی‌گیرد؛ فقط جایی شکست می‌خورد که علتش کمتر
  آشکار است.
- **مدیر بستهٔ pnpm.** این پروژه فقط با pnpm کار می‌کند: ‎`pnpm-lock.yaml`‎ (قالب lockfile
  نسخهٔ 9.0) و ‎`pnpm-workspace.yaml`‎ که فهرست مجاز build برای ‎`esbuild`‎/‎`workerd`‎ در آن
  قرار دارد. فایل ‎`package-lock.json`‎ عمداً در gitignore است، چون lockfile دوم درخت وابستگی
  متفاوتی نصب می‌کند. با ‎`npm i -g pnpm`‎ یا ‎`corepack enable pnpm`‎ نصبش کنید.
- **یک حساب Cloudflare.** پلن رایگان کافی است: Workers، D1، KV و ۵ Cron Trigger همگی در آن
  گنجانده شده‌اند.
- **یک حساب تلگرام**، برای @BotFather و برای اینکه مالک ربات باشید.

```bash
pnpm install
npx wrangler login
```

دستور ‎`wrangler login`‎ مرورگر را باز می‌کند و یک توکن OAuth برای دستگاه شما ذخیره می‌کند.
فقط برای مراحل ‎`--remote`‎ و ‎`deploy`‎ به آن نیاز دارید؛ همهٔ کارهای محلی بدون آن انجام
می‌شوند.

## <a id="2-create-the-bot-in-botfather"></a>۲. ساخت ربات در @BotFather

در [@BotFather](https://t.me/BotFather) این کارها را انجام دهید:

1. دستور ‎`/newbot`‎ را بفرستید و مراحل را برای نام نمایشی و نام کاربری دنبال کنید. در پاسخ،
   توکنی شبیه ‎`123456789:AAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`‎ می‌فرستد. این همان
   `BOT_TOKEN`‎ شماست. مثل رمز عبور با آن رفتار کنید؛ هر کسی که آن را داشته باشد کنترل
   کامل ربات را در دست دارد.
2. **حالت اینلاین را فعال کنید.** دکمهٔ «📤 اشتراک‌گذاری» ماژول Styler بدون آن کار نمی‌کند؛
   بخش [حالت اینلاین](#inline-mode) را در ادامه ببینید.
3. **فهرست دستورها را تنظیم کنید** (اختیاری است، ولی اعضای گروه از همین راه با ‎`/rich`‎ آشنا
   می‌شوند). دستور ‎`/setcommands`‎ را بفرستید، ربات را انتخاب کنید و این متن را بفرستید:

   ```text
   rich - Turn Markdown or HTML into a rich message
   language - Change language
   start - Main menu
   ```

   حالت حریم خصوصی گروه (privacy mode) می‌تواند **روشن** بماند: ربات در گروه‌ها فقط به
   دستورها نیاز دارد و تلگرام آن‌ها را، از جمله پیامی که ‎`/rich`‎ روی آن ریپلای شده، با وجود
   فعال‌بودن privacy mode تحویل می‌دهد.

### <a id="inline-mode"></a>حالت اینلاین

اشتراک‌گذاری پیام استایل‌شده از طریق حالت اینلاین انجام می‌شود: دکمهٔ «📤 اشتراک‌گذاری»
گفتگویی را باز می‌کند که عبارت ‎`@yourbot <id>`‎ از قبل در آن تایپ شده است، و ربات به این
درخواست اینلاین با پیام غنی پاسخ می‌دهد. اگر حالت اینلاین خاموش باشد، تلگرام هرگز این
درخواست را نمی‌فرستد: گفتگو باز می‌شود، متن تایپ می‌شود و هیچ چیزی بالای کادر ورودی ظاهر
نمی‌شود. هیچ‌جا هم خطایی دیده نمی‌شود.

آن را با دستور ‎`/setinline`‎ در [@BotFather](https://t.me/BotFather) فعال کنید: ربات را
انتخاب کنید، سپس متن جایگزینی (placeholder) را بفرستید که بعد از نام ربات در کادر ورودی
نمایش داده می‌شود (برای نمونه ‎`Search your styled messages…`‎). از Bot API 10.5 به بعد، خود
ربات هم می‌تواند این کار را با ‎`setMySettings`‎ و پارامترهای ‎`supports_inline_queries`‎ و
`inline_query_placeholder`‎ انجام دهد.

با ‎`getMe`‎ بررسی کنید:

```bash
curl -s "https://api.telegram.org/bot<YOUR_TOKEN>/getMe"
```

دنبال ‎`"supports_inline_queries": true`‎ بگردید.

*بازخورد* اینلاین (‎`/setinlinefeedback`‎، یا ‎`setMySettings`‎ با
`inline_feedback_share_denominator`‎) تنظیمی جداگانه و اختیاری است. فقط زمانی اهمیت دارد
که به‌روزرسانی‌های ‎`chosen_inline_result`‎ را بخواهید، مثلاً برای شمارش دفعات اشتراک‌گذاری.

## <a id="3-create-the-d1-database-and-kv-namespace"></a>۳. ساخت پایگاه دادهٔ D1 و namespace در KV

```bash
npx wrangler d1 create my-styler-db --binding DB
npx wrangler kv namespace create SESSION_KV --binding SESSION_KV
```

نام پایگاه داده (‎`my-styler-db`‎) را خودتان انتخاب می‌کنید، اما نام bindingها این‌طور نیست:
کد از طریق ‎`src/types/index.d.ts`‎ به ‎`DB`‎ و ‎`SESSION_KV`‎ ارجاع می‌دهد و ‎`wrangler.jsonc`‎
از قبل برای هر کدام یک ورودی دارد که شناسهٔ آن مقدار جایگزین است.

با ‎`--binding`‎، wrangler نتیجه را بدون پرسیدن مستقیماً در خود فایل پیکربندی می‌نویسد.
دنبال ورودی‌ای می‌گردد که ‎`binding`‎ یکسانی داشته باشد:

- **پیدا شود:** مقادیر جدید ‎`database_name`‎ / ‎`database_id`‎ (یا ‎`id`‎) در همان ورودی نوشته
  می‌شود. بقیهٔ فیلدهای آن، مانند ‎`migrations_dir`‎، حفظ می‌شوند.
- **پیدا نشود:** یک ورودی *جدید* اضافه می‌شود و ورودی جایگزین همان‌طور که بود باقی می‌ماند.
  ربات همچنان مقدار جایگزین را می‌خواند و ‎`wrangler deploy`‎ روی آن شکست می‌خورد.

بدون این فلگ، wrangler همین را به‌صورت تعاملی می‌پرسد:

| پرسش | پاسخ |
| --- | --- |
| Would you like Wrangler to add it on your behalf? | بله (Yes) |
| What binding name would you like to use? | برای پایگاه داده، ‎`DB`‎. مقدار پیش‌فرض، نام پایگاه داده است که به شناسه تبدیل شده (‎`my_styler_db`‎) و باعث می‌شود ورودی دومی اضافه شود. برای KV مقدار پیش‌فرض نام namespace است، پس ‎`SESSION_KV`‎ از قبل درست است. |
| For local dev, do you want to connect to the remote resource instead of a local resource? | خیر (No). ‎`pnpm poll`‎ و تست smoke در پایگاه داده می‌نویسند. |

اگر به پرسش اول پاسخ «خیر» بدهید، wrangler به‌جای آن قطعه‌کد پیکربندی را چاپ می‌کند. شناسه را
دستی در ورودی متناظر کپی کنید:

| فیلد در ‎`wrangler.jsonc`‎ | مقدار جایگزینی که باید عوض شود | منبع مقدار |
| --- | --- | --- |
| `d1_databases[0].database_id`‎ | `REPLACE_WITH_YOUR_D1_DATABASE_ID`‎ | دستور ‎`wrangler d1 create`‎ |
| `kv_namespaces[0].id`‎ | `REPLACE_WITH_YOUR_KV_NAMESPACE_ID`‎ | دستور ‎`wrangler kv namespace create`‎ |

پس از این کار، ‎`wrangler.jsonc`‎ باید دقیقاً یک ورودی ‎`d1_databases`‎ (‎`DB`‎) و یک ورودی
`kv_namespaces`‎ (‎`SESSION_KV`‎) داشته باشد، هر دو با شناسه‌های واقعی. نوشتن در فایل، تورفتگی
آن را هم دوباره مرتب می‌کند که صرفاً ظاهری است.

اسکریپت‌های ‎`db:*`‎ در ‎`package.json`‎ نام binding (‎`DB`‎) را به wrangler می‌دهند، نه نام
پایگاه داده را؛ پس هر نامی برای پایگاه داده انتخاب کنید، این اسکریپت‌ها همچنان کار می‌کنند.

همچنین مقدار ‎`name`‎ را در ابتدای ‎`wrangler.jsonc`‎ تنظیم کنید: این نام Worker است و بخشی از
نام میزبان ‎`*.workers.dev`‎ آن می‌شود.

عمداً **بلوک ‎`vars`‎** در ‎`wrangler.jsonc`‎ وجود ندارد. شناسهٔ مالک و قفل کانال پیکربندی‌هایی
مختص یک اپراتور هستند، و ‎`vars`‎ متن ساده‌ای است در فایلی که جایش در کنترل نسخه است؛ توضیح
داخل خود فایل را ببینید.

## <a id="4-secrets"></a>۴. مقادیر secret

نام‌ها در ‎`.dev.vars.example`‎ مستند شده‌اند. موارد الزامی:

| نام | توضیح |
| --- | --- |
| `BOT_TOKEN`‎ | توکنی که @BotFather به شما داده است. |
| `OWNER`‎ | شناسهٔ عددی کاربری شما در تلگرام، به‌صورت رشته. ادمین ارشد (همیشه ادمین است، فارغ از جدول ‎`admins`‎). |

موارد اختیاری؛ نبودِ هر کدام فقط یک قابلیت را غیرفعال می‌کند و ربات را از کار نمی‌اندازد:

| نام | توضیح |
| --- | --- |
| `CHANNEL_LOCK`‎ | کانالی که کاربران باید پیش از پاسخ‌گرفتن از ربات در آن عضو شوند. یک ‎`@username`‎ یا شناسهٔ عددی. برای غیرفعال‌کردن کامل این محدودیت، خالی بگذارید. |
| `CHANNEL_LOCK_LINK`‎ | لینک دعوتی که در صفحهٔ «اول عضو شوید» نمایش داده می‌شود. |
| `WEBHOOK_SECRET`‎ | مقدار secret مشترک برای وب‌هوک: به‌روزرسانی‌هایی که هدر ‎`X-Telegram-Bot-Api-Secret-Token`‎ آن‌ها مطابقت نداشته باشد، پیش از اجرای هر handler رد می‌شوند. [مرحلهٔ ۶](#6-run-it) را ببینید. |
| `LOCAL_PROXY`‎ | پراکسی SOCKS برای دسترسی به تلگرام از شبکه‌ای که آن را مسدود می‌کند. فقط ‎`src/poll.ts`‎ آن را می‌خواند؛ هرگز آن را در محیط عملیاتی تنظیم نکنید. |

اگر شناسهٔ کاربری خودتان را نمی‌دانید، به [@userinfobot](https://t.me/userinfobot) پیام
بدهید، یا ربات خودتان را start کنید و شناسه را از خروجی ‎`wrangler tail`‎ بخوانید.

### <a id="locally"></a>در محیط محلی

```bash
cp .dev.vars.example .dev.vars
```

سپس مقادیر واقعی را وارد کنید. **فایل ‎`.dev.vars`‎ در gitignore است و هرگز نباید commit
شود، چون یک توکن فعال ربات در آن است.** فایل ‎`.gitignore`‎ هم ‎`.dev.vars`‎ و هم ‎`.dev.vars.*`‎
را پوشش می‌دهد و در عین حال ‎`.dev.vars.example`‎ را در مخزن نگه می‌دارد؛ به این ترتیب قالب در
مخزن می‌ماند و secretهای شما نه. اگر روزی توکنی را commit کردید، فوراً با ‎`/token`‎ در
@BotFather آن را عوض کنید؛ توکنی که در تاریخچهٔ git باشد، حتی پس از حذف فایل هم لورفته
محسوب می‌شود.

هر دوی ‎`wrangler dev`‎ و ‎`getPlatformProxy()`‎ (که ‎`src/poll.ts`‎ و
`scripts/smoke.wizards.ts`‎ از آن استفاده می‌کنند) فایل ‎`.dev.vars`‎ را خودکار می‌خوانند.

### <a id="in-production"></a>در محیط عملیاتی

مقادیر را یکی‌یکی به‌صورت secretهای Worker ثبت کنید:

```bash
npx wrangler secret put BOT_TOKEN
npx wrangler secret put OWNER
npx wrangler secret put CHANNEL_LOCK        # only if you want the gate
npx wrangler secret put CHANNEL_LOCK_LINK
```

هر کدام مقدار را می‌پرسد و آن را روی صفحه نشان نمی‌دهد.

فراموش‌کردن یک secret باعث خطا نمی‌شود. تابع ‎`assertEnv`‎ در ‎`src/core/env.ts`‎ در ابتدای هر
فراخوانی، نام دقیق موارد گم‌شده را لاگ می‌کند (‎`console.error`‎ برای موارد الزامی و
`console.warn`‎ برای موارد اختیاری) و اجازه می‌دهد ربات به کارش ادامه دهد. این رفتار عمدی است:
رباتی که قفل کانالش خراب است، بهتر از رباتی است که برای هر به‌روزرسانی خطای ۵۰۰ برگرداند.
نتیجه‌اش این است که باید خودتان بررسی کنید. پس از نخستین استقرار، ‎`npx wrangler tail`‎ را
اجرا کنید و چند خط اول را بخوانید.

وجود bindingها (‎`DB`‎، ‎`SESSION_KV`‎) آنجا بررسی نمی‌شود، چون نبودِ یک binding خطایی در
پیکربندی خود Cloudflare است و در اولین استفاده با خطای آشکار شکست می‌خورد.

## <a id="5-apply-migrations"></a>۵. اعمال مایگریشن‌ها

```bash
pnpm db:migrate          # local (.wrangler/state — no Cloudflare credentials needed)
pnpm db:migrate:remote   # the real D1
```

پوشهٔ ‎`migrations/`‎ در حال حاضر شش فایل دارد:

- فایل ‎`0001_baseline.sql`‎: جدول‌های users، admins، conversations و broadcasts، به‌علاوهٔ دو
  جدول تیکت پشتیبانی که از قالب اولیه به ارث رسیده‌اند، همراه با ایندکس‌هایشان.
- فایل‌های ‎`0002_ticket_message_backlog.sql`‎ و ‎`0003_user_message_style.sql`‎: تاریخچهٔ
  قالب؛ ستون‌هایی برای جدول‌های تیکت و یک ترجیح غنی/ساده برای هر کاربر.
- فایل ‎`0004_broadcast_lease.sql`‎: ستون ‎`lease_until`‎ را به ‎`broadcasts`‎ اضافه می‌کند تا دو
  فراخوانی هم‌پوشان cron نتوانند یک دسته را دو بار تحویل دهند. تصاحب دسته با یک UPDATE شرطی
  انجام می‌شود؛ ‎`claimBatch`‎ را در ‎`src/core/db/repositories/broadcasts.ts`‎ ببینید.
- فایل ‎`0005_remove_tickets.sql`‎: هر چیزی را که ‎`0001`‎ تا ‎`0003`‎ برای تیکت‌ها ساخته بودند
  حذف می‌کند، چون این ربات ماژول تیکت ندارد. طبق قراردادی که در ادامه آمده، فایل‌های قبلی
  ویرایش نمی‌شوند و همان‌طور که بودند می‌مانند، تا پایگاه دادهٔ تازه و پایگاه دادهٔ قدیمی در
  نهایت یکسان شوند.
- فایل ‎`0006_styles.sql`‎: جدول ‎`styles`‎ ماژول Styler؛ برای هر پیام تبدیل‌شده‌ای که دکمهٔ
  «📤 اشتراک‌گذاری» دارد یک ردیف، با کلیدی برابر شناسه‌ای که دکمه با خود دارد. کلید خارجی به
  `users`‎ ندارد: عضوی از گروه که از ‎`/rich`‎ استفاده کرده ممکن است هرگز ربات را start نکرده
  باشد، و یک ردیف در ‎`users`‎ او را جزو مخاطبان ارسال همگانی می‌کند.

قراردادها، که در ابتدای ‎`0001`‎ توضیح داده شده‌اند: هرگز مایگریشنی را که اعمال شده ویرایش
نکنید؛ به‌جای آن یک فایل شماره‌دار جدید اضافه کنید. دستور ‎`wrangler d1 migrations apply`‎
ثبت می‌کند کدام فایل‌ها را اجرا کرده است، پس تغییر یک فایل ثبت‌شده باعث می‌شود اسکیمای
محلی و راه دور شما بی‌صدا از هم فاصله بگیرند.

### <a id="verifying-that-migrations-landed"></a>اطمینان از اعمال‌شدن مایگریشن‌ها

دستور ‎`wrangler d1 migrations list`‎ برای بررسی وضعیت **قابل اتکا نیست**. هم وقتی همه‌چیز
واقعاً اعمال شده و *هم* وقتی جدول ثبت مایگریشن‌ها خراب است، ‎`No migrations to apply!`‎ را
چاپ می‌کند؛ یعنی همان دو وضعیتی که بیش از همه باید از هم تشخیصشان دهید، یکسان به نظر
می‌رسند.

به‌جای آن، از خود اسکیما کوئری بگیرید. جدول‌ها:

```bash
npx wrangler d1 execute DB --local \
  --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
```

باید ‎`admins`‎، ‎`broadcasts`‎، ‎`conversations`‎، ‎`styles`‎ و ‎`users`‎ را ببینید (به‌علاوهٔ
`d1_migrations`‎ خود wrangler و جدول‌های داخلی ‎`_cf_*`‎). وجود ردیف ‎`tickets`‎ یا
`ticket_messages`‎ یعنی ‎`0005`‎ اجرا نشده است؛ نبودن ردیف ‎`styles`‎ یعنی ‎`0006`‎ اجرا نشده است.

مایگریشن‌های ‎`0004`‎ و ‎`0005`‎ ستون‌ها را تغییر می‌دهند که کوئری بالا آن‌ها را نمی‌بیند. آن‌ها
را با نام بپرسید:

```bash
npx wrangler d1 execute DB --local \
  --command "SELECT 'broadcasts' AS tbl, name FROM pragma_table_info('broadcasts') WHERE name = 'lease_until' UNION ALL SELECT 'users', name FROM pragma_table_info('users') WHERE name IN ('simple_messages_at','style_hint_at')"
```

اگر دقیقاً یک ردیف برگردد (‎`broadcasts | lease_until`‎)، یعنی همه اعمال شده‌اند. وجود هر
ردیفی از ‎`users`‎ یعنی ‎`0005`‎ هنوز اعمال نشده است. برای بررسی محیط عملیاتی، ‎`--local`‎ را با
`--remote`‎ عوض کنید.

## <a id="6-run-it"></a>۶. اجرای ربات

### <a id="locally-long-polling"></a>اجرای محلی با long polling

```bash
pnpm poll        # or pnpm poll:watch to restart on changes under src/
```

این چرخهٔ معمول توسعه است. ‎`src/poll.ts`‎ bindingهای محلی D1 و KV شما را از طریق
`getPlatformProxy()`‎ می‌گیرد و ربات واقعی را (با همان middleware و همان ماژول‌ها) در حالت
long polling اجرا می‌کند. نه URL عمومی لازم است، نه تونل، نه وب‌هوک. این اسکریپت با
`drop_pending_updates: true`‎ شروع می‌شود، پس پیام‌هایی که در زمان خاموش‌بودنش ارسال شده‌اند،
به‌جای اینکه دوباره برایتان پخش شوند، دور ریخته می‌شوند.

هرگز ‎`pnpm poll`‎ و یک وب‌هوک مستقرشده را هم‌زمان روی یک توکن ربات اجرا نکنید. تلگرام هر
به‌روزرسانی را فقط به یکی از آن‌ها تحویل می‌دهد، پس نیمی از پیام‌هایتان در دیگری گم می‌شوند.

دستور ‎`pnpm dev`‎ به‌جای آن ‎`wrangler dev`‎ را اجرا می‌کند که خود Worker واقعی را سرو می‌کند.
برای آزمودن خود محیط اجرای Worker مفید است، اما تلگرام به ‎`localhost`‎ دسترسی ندارد؛ برای
اینکه چیزی دریافت کند، به یک URL عمومی و یک وب‌هوک نیاز دارید.

### <a id="deploying"></a>استقرار

```bash
pnpm deploy
```

پس از استقرار، Wrangler آدرس آن (‎`https://<name>.<subdomain>.workers.dev`‎) را چاپ می‌کند.
آن را در مرورگر باز کنید: یک درخواست ‎`GET`‎ متن ‎`Narnix Bot Worker Online`‎ را برمی‌گرداند،
که راهی سریع برای اطمینان از بالا بودن Worker پیش از معرفی آن به تلگرام است.

سپس وب‌هوک را ثبت کنید:

```bash
curl -s "https://api.telegram.org/bot<YOUR_TOKEN>/setWebhook?url=https://<name>.<subdomain>.workers.dev"
```

بررسی کنید که ثبت شده باشد:

```bash
curl -s "https://api.telegram.org/bot<YOUR_TOKEN>/getWebhookInfo"
```

اگر ‎`pending_update_count`‎ همراه با یک ‎`last_error_message`‎ مدام بالا برود، یعنی تلگرام به
Worker می‌رسد اما Worker شکست می‌خورد؛ ‎`npx wrangler tail`‎ دلیلش را نشان می‌دهد.

نقطهٔ پایانی (endpoint) در وضعیت پیش‌فرض هم به‌جای از کار افتادن، با امنیت کمتر به کارش
ادامه می‌دهد: اگر ‎`WEBHOOK_SECRET`‎ تنظیم نشده باشد، هر POST را می‌پذیرد، و URL (که محرمانه
نیست؛ همان نام میزبان ‎`workers.dev`‎ شماست) تنها چیزی است که جلوی تزریق به‌روزرسانی توسط
غریبه‌ها را می‌گیرد. یک ‎`secret_token`‎ روی ‎`setWebhook`‎ و همان مقدار را به‌عنوان secret
`WEBHOOK_SECRET`‎ تنظیم کنید (‎`wrangler secret put WEBHOOK_SECRET`‎)، تا grammY هر چیز دیگری
را پیش از اجرای هر handler با خطای ۴۰۱ رد کند:

```bash
curl -s "https://api.telegram.org/bot<YOUR_TOKEN>/setWebhook?url=https://<name>.<subdomain>.workers.dev&secret_token=<YOUR_SECRET>"
```

دستور ‎`wrangler deploy`‎ Cron Triggerها را از آرایهٔ ‎`triggers.crons`‎ ثبت می‌کند. یک عبارت
همراه پروژه ارائه می‌شود: ‎`* * * * *`‎، که صف ارسال همگانی را خالی می‌کند و وقتی چیزی در صف
نباشد کاری انجام نمی‌دهد. برای آزمودن آن در محیط محلی، ‎`wrangler dev --test-scheduled`‎ را
اجرا کنید و به ‎`/__scheduled`‎ درخواست بفرستید.

## <a id="7-the-gates"></a>۷. بررسی‌ها (gates)

```bash
pnpm typecheck       # tsc --noEmit
pnpm check:i18n      # locale audit
pnpm check:layer     # data-layer audit
pnpm test            # vitest unit tests
pnpm smoke:wizards   # drives every wizard against local D1
```

این پنج مورد همان چیزی است که CI اجرا می‌کند (‎`.github/workflows/ci.yml`‎). پیش از push
آن‌ها را اجرا کنید.

- دستور **‎`pnpm typecheck`‎** فقط ‎`src/**`‎ را پوشش می‌دهد. توجه کنید که کلیدهای ترجمه تایپ
  دارند، پس کلید اشتباه در ‎`ctx._("...")`‎ اینجا خطای کامپایل می‌دهد، نه اینکه کلید خام در
  گفتگوی کسی نمایش داده شود.
- دستور **‎`pnpm check:i18n`‎** وقتی شکست می‌خورد که کلیدی در کد استفاده شده ولی در ‎`fa.json`‎
  نباشد، یا کلیدی در ‎`en.json`‎ باشد که معادلی در ‎`fa.json`‎ ندارد. همچنین کلیدهای غایب در
  `en.json`‎، کلیدهای استفاده‌نشده و رشته‌های فارسی‌ای را که هنوز مستقیماً در ‎`src/`‎ نوشته
  شده‌اند، بدون شکست *گزارش* می‌کند. این سه مورد گزارش بدهی فنی‌اند، نه عامل شکست build.
- دستور **‎`pnpm check:layer`‎** اگر SQL در جایی بیرون از لایهٔ داده prepare شود شکست
  می‌خورد؛ لایهٔ داده یعنی ‎`src/core/db/`‎ برای جدول‌های مشترک و ‎`repo.ts`‎ خود هر ماژول برای
  جدول‌هایی که مالکشان است. اگر روی handler جدید شما شکست خورد، آن کوئری جایش در یک تابع
  repository است؛ [گام ۳ راهنمای افزودن ماژول](adding-a-module.fa.md#3-the-modules-data-handlers) را ببینید.
- دستور **‎`pnpm test`‎** مجموعهٔ تست vitest را اجرا می‌کند: ساخت کوئری‌ها در برابر یک stub
  ضبط‌کنندهٔ D1، به‌علاوهٔ helperهای ویزارد/i18n. نه به اطلاعات ورود نیاز دارد، نه مایگریشن،
  نه شبکه.
- دستور **‎`pnpm smoke:wizards`‎** نیاز دارد ابتدا پایگاه دادهٔ محلی مایگریت شده باشد
  (‎`pnpm db:migrate`‎)، چون جدول‌های واقعی را در ‎`.wrangler/state`‎ می‌خواند و می‌نویسد. به
  `.dev.vars`‎، اطلاعات ورود واقعی یا دسترسی شبکه نیازی ندارد: هر فراخوانی Bot API را یک stub
  پاسخ می‌دهد و ‎`OWNER`‎ را با شناسهٔ ساختگی خودش جایگزین می‌کند. ردیف‌هایی را که می‌سازد،
  پاک می‌کند.

اگر ‎`smoke:wizards`‎ با خطایی دربارهٔ جدول گم‌شده شکست خورد، یعنی مرحلهٔ مایگریشن را جا
انداخته‌اید.

### <a id="not-a-gate-the-rich-message-probe"></a>خارج از بررسی‌ها: probe پیام غنی

```bash
pnpm probe:rich              # or --only=<id fragment>, --clean, --delay=<ms>
```

اسکریپت ‎`scripts/probe.rich.ts`‎ مجموعه‌ای از پیام‌های غنی معتبر، خراب و فراتر از محدودیت را
با ‎`BOT_TOKEN`‎ واقعی شما به گفتگوی ‎`OWNER`‎ می‌فرستد و چاپ می‌کند که تلگرام کدام‌ها را رد کرده
(همراه با توضیح خطا) یا آنچه را پذیرفته چگونه parse کرده است. وجودش به این دلیل است که
مستندات مرجع، نحو و محدودیت‌های پیام غنی را شرح می‌دهد اما نمی‌گوید ردشدن چه شکلی دارد. به
`.dev.vars`‎ نیاز دارد، با Bot API واقعی ارتباط می‌گیرد و حدود ۴۵ پیام بی‌صدا در گفتگوی شما
باقی می‌گذارد مگر اینکه ‎`--clean`‎ را بدهید؛ به همین دلیل در CI نیست. نتایج در
`.wrangler/probe-rich.json`‎ هم ذخیره می‌شوند.
