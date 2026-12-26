# CMS Core — головний план проекту

Верхньорівневий план `nuxt-cms-core`: від нього пишуться детальні плани епіків.
Тут немає файлів, кроків реалізації і схем таблиць — це рівень плану епіку.

- Архітектурна дока (почищена копія): [`docs/source/architecture.md`](./source/architecture.md).
  Оригінал — [Google Doc](https://docs.google.com/document/d/1iL23fjzqbNOZZedsEpg-Qgf7vGQROQdYSCVScSt9q3o/edit).
- Журнал епіків і записи реалізації: [`docs/implementation/README.md`](./implementation/README.md),
  `docs/implementation/00N-*.md`.
- Правила коду: [`.cursor/rules/project.mdc`](../.cursor/rules/project.mdc).

Дата аудиту доки й складання плану: 2026-11-14.

---

## 1. Як користуватися

### Ієрархія джерел правди

1. **Цей файл** — канонічні рішення (§2) і реєстр відкритих рішень (§6).
2. Architecture Summary у `docs/source/architecture.md`.
3. Найновіша версія відповідного блоку доки.
4. Найпростіше рішення, яке відповідає принципам.

Запис реалізованого епіку (`00N-*.md`) описує, що **зроблено**. Якщо він розходиться
з цим файлом, це drift: його фіксують у §3 і виправляють або код, або план.

### Цикл роботи над епіком

1. Беремо наступний епік зі статусом `todo` (§4), не перестрибуючи через залежності.
2. Перечитуємо його розділ тут, канонічні рішення (§2) і наскрізні обмеження (§5).
3. **Закриваємо блокуючі відкриті рішення** епіку з реєстру (§6) — питаємо автора,
   не вигадуємо схему чи API. Рішення переноситься в §2 як канонічне.
4. Пишемо план епіку (формат як 002: чому цей блок, anti-scope, файли, перевірка,
   що свідомо не робимо). Для нового розділу адмінки **спершу користувацькі сценарії й UX** (C-132, §5),
   потім технічна реалізація.
5. Реалізація → запис `docs/implementation/00N-*.md` → `/epic-review <id>` (див. CLAUDE.md; UX — частина рев'ю).
6. Оновлюємо статус епіку тут і в README; нові знахідки — у §3 / §6 / §7.

Головний принцип розробки: маленькі завершені зрізи, рішення — лише коли вони реально
потрібні. Не проєктуємо Draft, Media, Lock і Edit Mode одночасно.

---

## 2. Канонічні рішення

Ці правила важливіші за будь-які формулювання доки. Посилання `§N` — розділ
Architecture Summary, `Б N` — блок доки.

### Межі системи

- **C-01. CMS — content editor, не page builder.** Структура сторінок живе у Vue/Nuxt
  Client Project. CMS не зберігає `sections[]` / component tree / layout. Page — routable
  content entity (§6, Б12). Дизайн-ТЗ адмінки — макет, не набір обмежень Core: Home/About,
  5 форм, Products — приклади UI.
- **C-02. Core vs Client.** Core repositories: Pages, Media, Forms, Languages, Settings,
  Activity, Revisions, Users. Client: Products, Doctors та будь-яка бізнес-сутність сайту.
  Client Project може містити wiring (repositories, registrations, `cms.config.ts`,
  бізнес-інтеграції), але не дублює універсальну CMS-логіку (§5, §16).
- **C-03. Business Collection ≠ local repeatable.** Product/Doctor/Blog — окремі сутності
  (у Client Project). `Hero.benefits[]`, FAQ — масив у контенті сторінки через
  `CmsCollection`, без окремої таблиці й розділу Admin (§13–14).

  *Доповнено в 014 (C-99):* третя категорія — самостійні редакційні записи (блог, вакансії) у сховищі Core.
### Дані

- **C-04. Repository має лише методи своєї сутності.** Без універсального CRUD/Publish.
  `BaseRepository` / factory — лише коли дві реальні сутності почнуть дублювати код (§15, 002).
- **C-05. Supabase-клієнти.** Anon-клієнт для public read — singleton. Клієнт із сесією
  на сервері — тільки на request event, ніколи в module scope (інакше сесія одного
  користувача потрапить у запит іншого). Реалізовано в `app/data/supabase.ts`,
  `app/data/supabase-auth.ts`. SSR-читання — тільки через `useAsyncData` (інакше подвійний
  запит сервер + клієнт).
- **C-06. RLS — рядкова, не колонкова.** Усе, що anon-ключ може прочитати в рядку, він
  прочитає. Тому Draft не може лежати в одному рядку з Published під anon `select`, а
  непублічні налаштування не живуть у `cms_site_settings`.
- **C-07. Атомарні операції — Postgres-функції (RPC).** Publish, Restore, acquire/heartbeat/
  release lock виконуються однією функцією в транзакції. Side effects (cache revalidation,
  нотифікації) — після commit, best-effort.
- **C-08. Mutations через RLS.** Кожна mutation має RLS policy або йде лише через security definer
  RPC, яка перевіряє `cms_can()` (Draft / Publish / Lock, 007); UI `can()` — не захист.
  Update/delete, відфільтровані RLS, повертають 0 рядків, а не помилку — repository мапить
  це на `permission_denied` / `not_found`.
- **C-09. Схема бізнес-зрозуміла.** Окремі таблиці на сутність, без EAV/`entities`.
  JSON — лише для immutable snapshot або справді неструктурованих даних (§12). Навігація,
  мови, інтеграції — окремі таблиці, не колонки `cms_site_settings` (002). *Змінено в C-97:* таблиці
  інтеграцій у V1 немає.
  *Уточнено в 014 (C-99):* редакційний документ, структуру якого задає Vue, зберігається документом (C-41);
  бізнес-дані з FK, обчисленнями чи транзакціями — таблиці Client.
- **C-10. Generated Supabase types** — з 005. Smoke-тест міграцій — з 005.

### Контент

- **C-11. Draft / Published / Revision розділені.** Public ніколи не читає Draft. Один
  спільний Draft на сутність. Revision immutable, мінімально — на Publish. Restore створює
  Draft, не переписує Published. Cache invalidation після Publish — разом із першим публічним кешем
  (ISR / SWR, 016): у 007 кешу немає, кожен SSR-запит читає БД (§18–19).
- **C-12. History ≠ Undo.** Undo/Redo — локальна editor-session. Revisions — server-side.
  `editor.historyLimit` у config — розмір Undo stack (§19). *Факт 008:* ключ є в `cms.config.ts` (1–500,
  дефолт 100); вкладені групи конфігу зливаються ключ за ключем.
- **C-13. Concurrency = Content Lock.** Одна entity → один active editor, heartbeat,
  expiration, force unlock за правом, read-only для інших. Version checking — лише
  страховка (§20, Б8 Content Lock).
- **C-14. Media metadata.** Media entity має default alt/focal point; конкретне використання
  `CmsImage` — override (і по мовах). Контент зберігає `mediaId`, не URL (§22).
- **C-15. Localization = v2 + Summary §21.** Перекладаються бізнес-дані, не структура.
  Патерн `entity` + `entity_translations`; slug — у перекладі; мови — у БД, нова мова без
  migration/deploy; мову можна сховати з сайту або видалити разом із перекладами (C-83, рішення автора
  2026-11-18). Правила з ранньої v1 —
  у Б9 §22 «Доповнення». Порядок: тільки епік 010.

### Auth і безпека

- **C-16. Ролі V1 — owner / admin / editor.** Статична матриця `can()` (TS) і `cms_can()`
  (SQL) мають бути ідентичні. Роль читається з `cms_users`, не з JWT claims і не з
  `user_metadata` (зміна ролі діє одразу). Права іменуються `<entity>.<action>`
  (`pages.edit`, `pages.publish`, `settings.update`, `users.manage`).
- **C-17. Secrets двох типів.** Bootstrap (`SUPABASE_URL`, publishable key, `SUPABASE_SECRET`)
  — лише `.env` / hosting. Owner-managed (Telegram, SMTP, Stripe) — окремий secure layer,
  не runtime settings і не env через UI. Підключення самого Supabase не може бути сторінкою
  всередині CMS (§28).
  *Змінено в C-97:* owner-managed секретів у V1 немає. Credentials сторонніх сервісів (сповіщення, CRM,
  аналітика) налаштовує розробник у server-only env Client Project. Secure layer (Vault + UI) — коли
  власник мусить керувати ключами сам.
- **C-18. Setup Wizard — поза V1.** Перший Owner у хмарі — ручний SQL (задокументований),
  потім CLI (016).
- **C-19. Settings → Users — 015:** `SUPABASE_SECRET`, server-only клієнт, Nuxt server
  routes для invite / role / deactivate, захист останнього Owner у БД + тест.
  `profiles` (ім'я, аватар) — разом із ним; до того Activity показує email.
  *Змінено в 011:* `SUPABASE_SECRET` і server-only клієнт (`server/cms/supabase.ts`) з'явились у формах
  (C-91); 015 бере їх готовими.
  *Змінено в 015 (C-133):* Users — `/admin/users`, запрошення посиланням без SMTP, ім'я — `cms_users.display_name`
  (окремої `profiles` немає); аватар — не у V1. Керування (запросити, роль, призупинити, прибрати) — RPC під
  сесією owner-а; server routes із secret key — лише прийняття запрошення (C-20, виняток 015).
- **C-20. Server routes із secret key** спершу верифікують користувача (`getUser()` /
  `getClaims()`, не `getSession()` з cookie) і перевіряють `cms_can()`.
  *Виняток 011:* публічний маршрут форм (C-91) — користувача там немає. Ключ у ньому викликає лише
  `cms_form_submit`, а сама функція обмежує, що можна записати.
  *Виняток 015:* маршрути прийняття запрошення (`/api/cms/invitations/inspect`, `accept`) — людина ще не має
  прав CMS, вирішує одноразовий токен. Ключ викликає лише `cms_invitation_inspect` / `_finalize` /
  `cms_member_status` і Auth admin API для створення акаунта (C-133, C-134).

### Runtime і UI

- **C-21. Три runtime-зони.** Public не завантажує Editor/Admin/Tiptap/admin CSS. Перевірка
  бандла — частина Definition of Done; ручна з 004a, з 006 — `npm run check:bundle` (§9, §33).
  *Доповнено в 014:* форма записів Content (C-103) і її залежності (`@vuepic/vue-datepicker` 14.0.0, `date-fns` ^4.4.0
  — локалі календаря, задекларовано явно для строгого pnpm) — лише в чанках адмінки; `check:bundle` перевіряє маркери
  форми й календаря. Стилі сторонніх бібліотек адмінки Core імпортує з `?cms-admin`: модуль загортає їх у
  `@scope (.cms-admin)` (`:root` → корінь адмінки, `@keyframes` лишаються глобальними), тож вони не впливають на
  сторінки Client і на його власний імпорт тієї ж бібліотеки (`src/admin-css.ts`). Editor-коду для Client немає (вхід
  `nuxt-cms-core/editor` прибрано разом з `editor`).
- **C-22. Edit Mode — `/admin/edit/...`**, рендерить **ту саму** клієнтську сторінку.
  Немає `EditableAboutPage.vue`. Editor Runtime — dynamic import після входу в Edit Mode (§10).
- **C-23. Стилі Core — нативний CSS.** CSS-змінні (токени UI kit) + scoped CSS. Без Tailwind
  і SCSS у Core; Client може використовувати Tailwind для свого сайту. Токени адмінки — під
  `.cms-admin`; `runtime.css` — з першим технічним стилем public primitives (у 006 не знадобився), `editor.css` — з 008. Ізоляція — через компонент-обгортку,
  не через layout.
- **C-24. UI primitives адмінки — `Admin*`** (`AdminButton`, `AdminInput`, `AdminAlert`…),
  не `Base*`. Public `Cms*` primitives не будуються на admin-компонентах.
- **C-25. Переклади адмінки ≠ переклади сайту.** Admin i18n — частина Core в усіх проектах,
  з префіксом ключів `cms.*`, вантажиться лише в Admin/Editor Runtime, не зливається з locales
  Client Project і не потрапляє в public bundle. Механізм — C-36.
- **C-26. Залежності.** VueUse — дозволена залежність Core (tree-shaken імпорти). Утиліти, які
  VueUse вже має (debounce, clipboard, event listeners, storage, media queries тощо), беремо з
  нього, а не пишемо вручну. Зараз його в `dependencies` немає: доданий у 004b `@vueuse/core` ніде
  не імпортувався і після ревʼю 001–004c його прибрали. Перший епік, якому знадобиться утиліта,
  встановлює `@vueuse/core` і використовує його. Pinia —
  лише разом з Editor Engine (008). `vee-validate` — тільки для адмінки, не потрапляє в public
  bundle і не нав'язується Client Project.
  *Факт 008:* `@vueuse/core` встановлено (події, rAF, інтервал heartbeat, click outside). Pinia не
  знадобилась: Engine — reactive store через provide / inject. Додано `@tiptap/vue-3`,
  `@tiptap/starter-kit`, `@tiptap/pm`, `@floating-ui/dom` — лише в Editor Runtime.
- **C-27. `cms.config.ts` — лише серіалізовані значення** (modules, feature flags, ліміти).
  Він вбудовується в `#cms/config` і потрапляє в client bundle. Реєстрації з функціями чи
  repositories (колекції, форми, інтеграції) — runtime-код Client Project. *Змінено в C-97:* реєстру
  інтеграцій немає; сторонні сервіси — код Client Project.
- **C-28. Конфігурація — п'ять рівнів:** Core defaults / `cms.config.ts` / DB Runtime Settings /
  env (через runtimeConfig; різні env на одному build — `NUXT_*` override) / Project Manifest.
  `app.config` для site settings не використовується.

### Дистрибуція і релізи

- **C-29. Назви:** пакет `nuxt-cms-core`, CLI `nuxt-cms`. Ігнорувати `igor-cms`, `@igor/cms-core`.
- **C-30. Публічний npm** без scope (приватні пакети на npmjs платні; GitHub Packages вимагає
  scope і токен на кожен install). Перед першим publish: назва вільна, без `"private": true`,
  поле `bin` для CLI.
- **C-31. SemVer:** patch — fixes; minor — features і **additive** міграції; major — breaking
  changes / breaking міграції + migration guide.
- **C-32. Деплоїться Client Project, не Core.** Кожен клієнт — власні Nuxt deployment, Supabase,
  Storage, secrets, domain. Немає центрального CMS-сервера (§35).
- **C-33. Testing:** Vitest + Nuxt Test Utils. E2E за замовчуванням немає. Тести — permissions,
  Publish, Lock, критичні repository workflows, міграції; не UI snapshots (§34).

### Розкладка по епіках (із «Зафіксовано після 004a»)

- **C-34.** Soft delete / Trash — по сутностях: Pages у 015 (*змінено перед 015, C-131: для Pages не у V1*) (разом зі списком Pages; перенесено з
  007 — для code-defined сторінки видалення має сенс лише для рядка-сироти, видимого в списку), Media
  у 009, Collections у 014.
- **C-35.** Maintenance mode і robots/indexing на публічному сайті (поле вже в `cms_site_settings`).
  *Змінено перед 015 (C-130, C-136):* maintenance — 025, robots / indexing — 021.

### Закрито в 004c

- **C-36. Admin i18n — власний `useAdminI18n()`, не `@nuxtjs/i18n` (було D-01).** Модуль у layer
  реєструє глобальний плагін в app entry. Через це vue-i18n потрапляв на публічний сайт, а locales
  і strategy Core зливалися з i18n Client Project. Тепер: словники `app/admin/locales/*.json` (не в кореневій
  `i18n/` — це дефолтна папка `@nuxtjs/i18n`), ключі `cms.*`.
  Composable дає dotted lookup, `{param}`-інтерполяцію і fallback на `en`. Locale береться з cookie
  `cms_locale`, потім з `Accept-Language`, і передається в SSR payload через `useState`.
  Composable викликають лише admin-компоненти, тож словники лежать в admin-чанках. Linked messages,
  pluralization і lazy per-locale — лише коли знадобляться.
- **C-37. Docker — для локального Supabase, не для деплою (було D-54).** Локальний стек
  (`supabase start`) — дефолт для розробки Core і обов'язковий для integration-тестів (з 007).
  Без Docker — окремий хмарний dev-проєкт через `supabase link`. Деплой Client Project Docker не
  потребує. Обидва шляхи — у README.

### Зафіксовано після ревʼю 001–004c

- **C-38. Префікс `cms_` для всіх Core-таблиць.** Core-таблиці лежать у `public` поруч із
  таблицями Client Project, тому мають префікс `cms_` (`cms_users`, `cms_site_settings`). Те саме для
  назв policies і constraints. До першого publish міграції 002–004b переписано на місці з
  префіксом, тож перейменування в історії міграцій немає. Модель міграцій (D-50) лишається
  відкритою.
- **C-39. Вихід з адмінки — лише поточна сесія.** `signOut({ scope: 'local' })`: одна Auth-система
  з майбутнім `/account`, тому вихід із CMS не закриває сесії на інших пристроях.
- **C-40. Композабли адмінки — не глобальні auto-imports.** `useAdminI18n`, `useAdminSettings`,
  `useAdminValidation` і майбутні `useAdmin*` лежать в `app/admin/`, а admin-компоненти імпортують
  їх явно. У layer композабл Client Project з тим самим ім'ям мовчки перекриває композабл Core, тож
  кожне глобальне admin-ім'я — шанс зламати адмінку. Крім того, після першого publish прибрати
  auto-import означало б major-версію (C-31). Глобальними лишається публічне API: `useCms`,
  `useCmsAuth`, `usePermissions`, `useSiteSettings`, `useCmsPage` (005).

### Закрито перед 005

- **C-41. Сторінка — identity + документ на (page, locale) (було D-02).** `cms_pages` — лише
  identity (`id`, `key`), `cms_page_published` — один JSONB-документ на `(page_id, locale)`. Draft
  у 007 — окрема таблиця такої самої форми (C-06). Locale входить у ключ із самого початку, тож 010
  додає таблицю мов без переписування рядків. Форма документа всередині — вкладена (C-48).
  *Доповнено в 014 (C-100):* спільна identity — `cms_documents`; `cms_pages` і `cms_entries` — її підтипи,
  draft / published / revisions / locks посилаються на документ.
  *Змінено в 020 (C-126):* зберігання лишається `(документ, мова)`, але життєвий цикл — айтема: Publish,
  Discard, Restore і повернення на сайт діють на всі мови разом.
- **C-42. Рядок сторінки створюється lazy (було D-03).** Немає рядка або published-документа →
  публічне читання повертає `null`, шаблон рендерить дефолти з коду. Рядок створює RPC під сесією
  редактора на першому вході в Edit Mode (008). Core-міграції сторінок не вставляють. У playground
  вони беруться з `supabase/seed.sql`.
- **C-43. `cms_pages` — лише статичні code-defined сторінки, за `key` без slug (було D-04, D-05).**
  Route живе в коді Client Project, `key` — ідентифікатор у коді (`home`, kebab-case), не URL. Template
  pages (Products, Blog) — записи колекцій (014), slug у їхніх перекладах (C-15). «Create page» у
  дизайн-ТЗ означає створення запису template-типу колекції, а не рядка `cms_pages`.
  *Доповнено в 014 (C-100, C-104):* template pages — записи типу з route у `cms_entries`, не рядки `cms_pages`.
- **C-44. До 010 locale контенту — `defaultLocale` у `cms.config.ts`** (дефолт `'en'`). У 010 джерелом
  стане таблиця мов; коди в уже записаних рядках лишаються валідними. Формат — канонічний BCP 47
  (`uk`, `en-GB`, `zh-Hant`, `es-419`), однаковий у SQL-домені `cms_locale` і `CMS_LOCALE_PATTERN`; невалідний
  `defaultLocale` відкидається на build з попередженням. Мовонезалежні поля і fallback на default
  locale — D-60 (010).
  *Факт 010:* мови — у `cms_languages` (C-83); `defaultLocale` лишився bootstrap-мовою, поки таблиця
  порожня. Мовонезалежні поля і fallback — C-78.
- **C-46. Publish — на entity × locale (було D-26).** Кожна мова публікується окремо: нову мову
  додають і наповнюють поступово по всьому Client Project, не чіпаючи опубліковані мови. Модель
  C-41 це вже підтримує (`published_at` на `(page_id, locale)`). Draft і ревізії в 007 будуються
  так само per-locale.
- **C-45. Generated types і smoke-тест міграцій.** Типи — `npm run gen:types` (локальна схема →
  `app/data/database.types.ts`, комітиться), обидва Supabase-клієнти типізовані `Database`.
  Smoke-тест — pgTAP у `supabase/tests/database/`, `npm run test:db` (`supabase test db`, потрібен
  Docker). У `npm test` не входить. Тест перевіряє, що кожна таблиця `cms_*` має RLS.

### Закрито перед 006

- **C-47. Primitive отримує значення через prop `value` + `fieldKey`, без `v-model` (було D-06).**
  Дані йдуть в один бік: сторінка передає `:value="hero.title"` і `field-key="hero.title"`, primitive
  нічого не емітить. Змінює значення лише Editor Engine (008): primitive викликає
  `editor.updateField(fieldKey, value)`, а `useCmsPage` в Edit Mode віддає Draft з Engine, тож новий
  `value` приходить сам. Так значення живе в одному місці, і Undo / Reset / Publish працюють з одним
  документом. `v-model` писав би в стан сторінки (`useAsyncData`), форми якого Engine не знає.
  Варіант «primitive читає з контексту за `fieldKey`» втрачає типізацію полів сторінки. Ціна — адреса
  пишеться двічі; у 008 Edit Mode у dev попереджає, якщо `value` не збігається зі значенням за
  `fieldKey` в Engine. Дефолт із коду (C-42) — вміст slot, а не `value ?? '…'`: Engine має відрізняти
  значення з БД від дефолту (Reset, placeholder). `v-model` / `modelValue` у прикладах доки читати
  так само (§10).
  *Факт 008:* Engine пише через `engine.set(key, value)` з editable-гілки. Dev-попередження «`value`
  не збігається з `fieldKey`» не зроблено — перенесено в 008b (див. залишок 008b у §4).
  *Доповнено в 014 (C-107):* третій шар із 008b зроблено: editable-гілка порівнює `:value` з документом за
  адресою; інше значення — поле read-only, Engine відмовляє в записі.
- **C-48. Документ контенту — вкладений, адреса поля — dotted path (було D-08).** `{ hero: { title } }`,
  адреса `hero.title`. Сегменти — `[a-zA-Z0-9_-]`, без крапок, тож розбір однозначний. Локальні
  колекції (C-03) — масиви елементів з полем `id`; сегмент після масиву — `id` елемента, не індекс
  (`services.items.<id>.title`), порядок задає масив. `id` генерує клієнт (`crypto.randomUUID()`,
  Engine на «Add item»): без запиту на сервер і з локальним Undo. Адреса відносна до сутності: для
  сторінки — шлях у документі, для запису колекції (014) — поле, яке мапить її repository. Адреса не
  містить locale і значення не розгалужується за мовою, тож D-60 лишається відкритим: спільний
  документ і документ мови зливаються в одне дерево з тими самими адресами. Умова на 010 — `id`
  елементів однакові в усіх мовах (нова мова копіює документ разом з `id`).
  *Факт 010:* документ не копіюється. Переклад зберігає листи за тими самими адресами, тож `id`
  спільні за побудовою (C-78).
  *Факт 008:* `id` нового елемента — 6 символів base36, унікальні в межах колекції (адреси коротші за
  UUID). Дефолтні елементи з коду мають `id` `default-N`. *Змінено в 010d (C-88):* власний `id` елемента
  в `defaults`; `default-N` — лише fallback, коли id є не в усіх. Формат значення `CmsCollectionValue` — C-67.
- **C-49. Rich text — ProseMirror/Tiptap JSON + власний renderer (було D-07).** Схема — дефолтні назви
  Tiptap StarterKit, обмежений набір (Б3 §14): `doc`, `paragraph`, `text`, `hardBreak`; marks `bold`,
  `italic`, `link`. Тому Tiptap у 008 пише той самий JSON без конвертації (*факт 008:* перед записом
  `normalizeRichText` лише прибирає атрибути Tiptap — `rel`, `class`, `target: null` — і невідомі
  вузли). Renderer рендерить лише
  відомі вузли й marks через `h()`, без `v-html`; невідомі ігнорує; `href` — лише `http(s)`, `mailto`,
  `tel`, `//host`, шляхи сайту `/…` і якорі `#…` (`toSafeHref()`, той самий allow-list у `CmsLink` /
  `CmsButton`). Запис іде з браузера через RLS, тож безпеку дає renderer, а не довіра до вмісту.
  Sanitized HTML відкинуто: санітизація на кожному рендері (DOMPurify + DOM-шім на SSR) у public
  bundle або неможлива санітизація в Postgres. `CmsRichText`-renderer входить у 006: формат значень —
  стабільний контракт (Б3 §31), і він має бути зафіксований до Draft (007). Нові вузли/marks — лише
  адитивно.
  *Доповнено (адитивно):* mark кольору тексту `{ "type": "textStyle", "attrs": { "color": "#RRGGBB" } }` — лише
  один колір, довільний CSS заборонено (renderer, `normalizeRichText`, `cms_rich_text_valid`, порівняння
  `cms_rich_text_canonical`: регістр цифр не є зміною). Назва — Tiptap, під майбутній Text Color Picker. Renderer
  ставить колір усередину посилання. *Доповнено в 018:* колір вибирають кнопкою в тулбарі rich text
  (`RichTextColor`, picker vanilla-colorful) — у «Текстах», Edit Mode і формах записів.

### Закрито перед 007

- **C-50. Draft — окрема таблиця `cms_page_draft` тієї самої форми, що й published (було D-09).**
  Anon до неї доступу не має, читає лише `pages.edit`, пише лише RPC. Рядок lazy: з'являється на першому
  Save Draft. Формат locale — спільний домен `cms_locale` (міграція pages) для всіх таблиць, що його
  зберігають.
- **C-51. Ревізія — знімок нової опублікованої версії (було D-10).** Перша публікація теж створює
  ревізію, тож остання ревізія дорівнює Published. `cms_page_published` лишається самодостатнім (без
  join на ревізію), дублювання свідоме. Кількість ревізій у V1 не обмежена; retention — коли обсяг
  стане проблемою.
- **C-52. Правила полів живуть на primitives, сервер перевіряє лише інваріанти (було D-11).**
  `required`, `maxLength` тощо задає компонент, перевіряє Validation Engine в Edit Mode (008). RPC
  перевіряють право, lock, «content — object» і жорсткий ліміт розміру (512 KB). Декларативної схеми
  полів немає: поле довелося б описувати двічі, а Postgres не виконає JS-схему. Схему можна додати
  адитивно, коли з'явиться правило, яке справді мусить тримати сервер. **Відхід від рекомендації аудиту.**
  R-03 — прийнятий ризик: обійти UI може лише довірена роль `pages.publish`, а рендер безпечний за
  будь-якого вмісту (C-49, allow-list `href`, дефолт зі slot).
- **C-53. Статус сторінки derived, без колонки (було D-12).** Рядок Draft існує лише тоді, коли є
  неопубліковані зміни: Publish його видаляє, Save Draft з контентом, що дорівнює Published, — теж.
  Статуси: Draft (лише draft) / Published / Published зі змінами / немає контенту (дефолти коду).
  Hidden і Unpublish для статичних сторінок немає: маршрут живе в коді Client, CMS його не прибирає.
  Hide — для записів колекцій (C-104: Archive).
  *Доповнено в 014 (C-104):* запис має той самий derived-статус плюс Archive / Unarchive (`archived_at`).
- **C-54. Дані Content Lock і перевірка токена — у 007, UI — у 008 (було D-13).** Один lock на
  сторінку, спільний для мов. Токен — випадковий на editor-сесію, тому таблиця lock клієнтам не читається
  (C-06). Lock без heartbeat 2 хв може забрати інший користувач; той самий користувач (друга вкладка)
  забирає свій lock одразу. Save Draft / Publish / Restore без валідного токена відхиляються.
- **C-55. Force unlock — окреме право `pages.unlock`, owner і admin (було D-57).**
- **C-56. Activity на Publish — у 012 (було D-14).** Хто і коли опублікував, зберігає ревізія. 012
  додає запис Activity в ту саму транзакцію RPC.
- **C-57. Restore вимагає lock і явного `replace_draft` (було D-56).** Якщо Draft уже є, без
  підтвердження Restore повертає `conflict`. Резервної копії старого Draft немає. Restore останньої
  ревізії при наявному Draft скидає сторінку до Published.
- **C-58. Save Draft і Publish мають однакові серверні перевірки (було D-59).** Різниця — на клієнті:
  Save Draft не блокується `required`, Publish блокується будь-якою blocking error. Жорсткі ліміти
  Edit Mode не дає перевищити вже під час введення.
- **Publish лише зі збереженого Draft (частина D-20).** RPC `publish` не приймає контент, а просуває
  збережений Draft. Для 008 у D-20 лишається лише Undo після Publish.

### Закрито перед 008

Закрито в плануванні 008 (grilling з автором). Обсяг 008 розширено: rich text, колекції, optional,
Undo / Redo і Reset з 008b увійшли в першу версію UI. Деталі — [запис 008](./implementation/008-edit-mode.md).

- **C-59. Рендер сторінки Client під `/admin/edit/[...path]` (було D-15).**
  - Core-сторінка резолвить шлях через `router.resolve` + `loadRouteLocation` і рендерить його через
    `RouterView :route` зі скинутим `viewDepthKey`.
  - Layout — `<NuxtLayout :name="meta.layout">`.
  - `useRoute()` у сторінці Client бачить її маршрут: ми провайдимо `PageRouteSymbol`, внутрішній API
    Nuxt, і це ризик оновлень.
  - Edit Mode рендериться лише в браузері (`ssr: false`, `no-store`).
  - Route middleware сторінки Client не виконується.
  - Admin-сторінки Core мають `layout: false`.
- **C-60. Editor binding — через `useCmsPage` (було D-16).**
  - В Edit Mode `useCmsPage(key)` прив'язує Engine до сутності й повертає документ Engine. Код
    сторінки той самий.
  - Мінімальний Draftable-контракт — `EditorRepository` (`app/editor/engine.ts`).
    *Змінено в 012:* контракт розширено обов'язковим `getRevision(id, key, locale)` — одна ревізія цієї
    сутності й мови або null (перехід з Activity у History, C-96). Сутності з Draft у 014 (колекції)
    реалізують його так само: належність перевіряє сам запит. *Змінено в 020-7:* History і deep link — версії айтема
    (`cms_item_versions` / `cms_item_version_of`); per-locale `getRevision` / `listRevisions` видалено в 020-8.
  - Одна сутність на сторінку Edit Mode.
  *Доповнено в 014 (C-103):* `useCmsEntry` в Edit Mode прив'язує запис (`bindEntry`); хост і фасад репозиторію
  спільні для Edit Mode і діалогу Content.
- **C-61. Явний Save draft, без автозбереження (було D-17).** Publish з незбереженими змінами спершу
  зберігає (C-55 у силі). Cmd+S. Editor без `pages.publish` бачить лише Save draft.
- **C-62. Save Draft не пише Activity (було D-18).** Publish / Restore лишають ревізію; Activity — 012
  (C-56).
- **C-63. Глобальний контент у першій версії не редагується (було D-19).** Header і footer — звичайний
  код Client; їхні лінки навігують в Edit Mode. Editor-контекст отримує лише сторінка (EditedRoute),
  тож primitives у layout рендеряться публічно; другий `useCmsPage` з іншим ключем — read-only. Сутність із власним Draft / lock — пізніше. Логотип —
  Settings → Brand.
- **C-64. Undo — сесійний стек знімків документа (було D-20).** Одна сесія друку в полі — один крок.
  Publish очищує стек. Delete елемента колекції виконується одразу, з toast «Undo», без модалки. History
  у тулбарі — ревізії з Restore, розведено з Undo (C-12).
- **C-65. Overlay Layer.** Контури, chip типу, затемнення (SVG-маска), контроли й панелі малюються в
  одному fixed-шарі поверх сторінки за `getBoundingClientRect`, а не стилями на елементах Client.
  - Поле, яке перекриває вміст сайту, ховається або обрізається.
  - Виняток — текст: `contenteditable` / Tiptap на справжньому елементі.
  - Затемнення вмикається при вході, toggle — у тулбарі, Alt — тимчасово.
- **C-66. Модель взаємодії і навігація.**
  - Клік по тексту — одразу редагування.
  - Клік по Cms-лінку / кнопці / зображенню / фону / optional — вибір і popover біля поля (не бічна
    панель).
  - Cmd / Ctrl + клік або «Відкрити ↗» — перехід.
  - Звичайні лінки сайту навігують у межах Edit Mode (`/about` → `/admin/edit/about`) з guard
    незбережених змін.
  - Hover не обов'язковий: усе доступне tap і клавіатурою. Desktop-first, планшет підтримується.
  - Preview: поля не редагуються, лінки лишаються в Edit Mode (на публічній сторінці немає Draft).
- **C-67. Нові primitives і формати (адитивно до C-47…C-49).**
  - `CmsCollection` — значення `[{ id, ... }]`. У slot — відносні `field-key` (scope
    `<collection>.<id>`). Дефолти з коду з id `default-N` (*змінено в 010d, C-88:* з власним `id`, `default-N`
    — fallback) копіюються при першій зміні. Обгортки
    `itemTag` / `itemClass`, `min` / `max`, `template`.
  - `CmsOptional` — значення `{ hidden?: boolean }`.
  - `CmsBackground` — `<img object-fit: cover>` позаду slot.
  - `CmsImage` — prop `decorative`.
  - Усі primitives — prop `fieldLabel`; `CmsText` / `CmsRichText` — `required`, `maxLength`.
- **C-68. Зображення в 008 — лише в сесії.** Заміна, alt, decorative, focal не зберігаються до формату
  `CmsImageValue` (D-24, 009). Медіатека-заглушка — зображення сторінки + файли з пристрою.
  *Замінено в 009:* C-74, зображення зберігаються в документі.
- **C-69. Lock UI.**
  - Нова RPC `cms_page_lock_status` — без токена (C-54).
  - Read-only банер; «Забрати редагування» для `pages.unlock` або протермінованої сесії.
  - Банер «сесія неактивна» з «Забрати назад» — зміни лишаються.
  - Heartbeat 30 с. Release при закритті вкладки — `fetch keepalive` з кешованим токеном (R-18).
- **C-70. Рамка Edit Mode.** Сторінка скролиться всередині рамки з `transform`: `fixed` і `sticky`
  елементи сайту лишаються під тулбаром. Ціна — `window.scrollY` в Edit Mode дорівнює 0.

### Закрито перед 009

Деталі — [запис 009](./implementation/009-media.md).

- **C-71. Upload — напряму в Storage + RPC (було D-21).**
  - Браузер вантажить файл у public-бакет `cms-media`. RLS на `storage.objects` перевіряє `cms_can`.
  - Бакет обмежує тип і розмір.
  - `cms_media_create` бере mime і size з метаданих об'єкта: size — фактичний, mime — `Content-Type`,
    який заявив клієнт і пропустив бакет (вміст файла не перевіряється, magic bytes — TODO). Функція
    звіряє розширення шляху з типом і реєструє лише файл, завантажений тим самим користувачем.
  - Insert-policy бакета приймає лише імена формату `<uuid>.<jpg|png|webp|svg>`.
  - Розміри читає браузер.
  - Server route і `SUPABASE_SECRET` не потрібні; ліміт тіла serverless не діє.
  - Перевірка magic bytes — TODO (§3).
- **C-72. Usage — запит по контенту, без registry (було D-22).** `cms_media_usage` шукає `mediaId` у
  published і draft документів (сторінки й записи 014, архівні теж) та в Brand. Revisions не
  враховуються: Restore старої версії з уже видаленим файлом показує зображення з коду (обмеження V1).
  Записи 014 — з 2c (`cms_media_references`).
- **C-73. Оригінали + `width` / `height`, без pipeline (було D-23).** `@nuxt/image` з провайдером
  хостингу — TODO 016 (R-09).
- **C-74. `CmsImageValue = { mediaId, alt?, decorative?, focal? }`, без caption (було D-24).**
  - Alt — перший непорожній з: override у значенні → default alt медіа → prop `alt` з коду.
  - Decorative (prop або значення) дає порожній alt.
  - Focal: значення → default медіа → `position` з коду.
  - Без значення або з видаленим / невідомим медіа рендериться `src` / `alt` з коду.
  - Формат — стабільний контракт, змінювати адитивно.
- **C-75. Типи — JPG / PNG / WebP / SVG, до 5 МБ (було D-25).** SVG рендериться лише через `<img>`.
  Документи й відео — TODO.
  - SVG — документ: якщо відкрити його напряму за URL Storage, скрипти виконуються (перевірено:
    Storage віддає `image/svg+xml` без CSP).
  - Тому адмінка перед upload перебудовує кожен SVG за allow-list (`app/admin/media/svg.ts`): прибирає
    script, `on*`, `foreignObject`, `animate` / `set`, зовнішні й `javascript:` / `data:` посилання,
    небезпечний CSS. Файл, який не розбирається як SVG, відхиляється.
  - *Залишковий ризик:* це не межа безпеки. CMS-користувач, який вантажить напряму через API, очистку
    обходить (C-71). Серверна перевірка — TODO.
  - *Перевірено (аудит 006–012):* локальний `storage-api v1.69.0` віддає SVG inline без CSP, `nosniff`
    і `Content-Disposition`. Скрипт виконується на origin Storage, не сайту. Hosted — TODO 016.
- **C-76. `mediaId` → URL резолвить репозиторій (було D-61, нове).**
  - Читання сторінки (published і draft) одним RPC повертає документ і media, на які він посилається.
  - `useCmsPage` провайдить мапу primitives.
  - SSR без запиту на кожне зображення.
  - Brand-медіа приходять із `useSiteSettings()`.
- **C-77. Права на медіа.** `media.upload` і `media.edit` (метадані, Replace) — owner / admin / editor;
  `media.delete` — owner / admin. Soft delete: RLS ховає рядок від усіх клієнтів, файл лишається.
  - **Використаний файл не видаляється** (рішення автора, 014 / 2c): сервер відмовляє (`CMSMU` →
    `media_in_use`), доки файл є в чернетці чи публікації будь-якого документа або в Brand. Видалення й
    збереження чернетки з посиланням на файл не розминаються (`FOR UPDATE` / `FOR KEY SHARE`). UI медіатеки
    під це правило — етап 5 014.
  Storage-policy не дає видалити файл, на який посилається будь-який рядок `cms_media`, живий чи
  видалений; прибирання — TODO (§3 «Відкладено»).

### Закрито перед 010

Деталі — [запис 010](./implementation/010-localization.md).

- **C-78. Сторінка мовою — база + переклад (було D-27, D-60).**
  - Документ мови за замовчуванням — повне дерево, як і раніше. Це база: структура (колекції, їхні
    `id` і порядок), `mediaId`, focal, decorative, `href`, `newTab`, `hidden` і тексти цієї мови.
  - Документ іншої мови — переклад: плаский об'єкт перекладених листів за адресою (C-48).
    Листи — текст, rich text, `label` лінка / кнопки (`<key>.label`) і alt (`<key>.alt`).
  - Мова читається як база з накладеним перекладом (`applyTranslation`). Чого немає в перекладі,
    показується мовою за замовчуванням — це і є fallback на рівні поля.
  - Структуру й мовонезалежні поля редагують лише мовою за замовчуванням. У мові перекладу ці
    контроли read-only.
  - *Інваріант, закріплений після аудиту 006–012:* переклад змінює лише тексти. Лист перекладу
    замінює рядок рядком, rich text документ документом, або те, чого база ще не зберігає (значення
    з коду). Він ніколи не замінює:
    - властивість примітива (`id`, `href`, `newTab`, `mediaId`, `focal`, `decorative`, `hidden`);
    - об'єкт, список чи перемикач;
    - щось під збереженим скаляром або rich text документом.

    Правило одне в SQL і TS: `cms_page_text_fits` = `translationFits`, спільна фікстура
    `tests/fixtures/translation-fits.json`.
    - `cms_page_save_draft` відхиляє нові й змінені листи, що його порушують (`22023`).
    - «Тексти» перевіряють той самий рядковий випадок (`cms_page_text_target`).
    - Читання (`applyTranslation`) і Edit Mode (`pruneTranslation`) пропускають старі листи, які
      перестали пасувати після зміни бази.
    - Межа: адреса, якої база не зберігає, приймається за іменем. Без схеми сторінки Core не знає її
      типу, тож рядок там, де код чекає об'єкт, примітив ігнорує й показує дефолт. Так само `CmsText`
      показує лише рядок (`''` теж), а документ чи об'єкт на текстовій адресі — як дефолт.
  - *Доповнено в 010b:* елемент колекції, що досі є дефолтом із коду, теж перекладається.
    - Переклад зберігається за його id `default-N`.
    - У документі мови це об'єкт `{ 'default-0': { title } }` замість масиву; `CmsCollection` кладе
      його поверх дефолтів (`withOverrides`).
    - Коли основна мова збереже колекцію, id лишаються ті самі, і переклад не губиться.
    - Не перекладається лише елемент, видалений основною мовою.
    - *Змінено в 010d:* id елемента з коду — його власний `id` у `defaults` (C-88); `default-N` — лише
      fallback.
  - Таблиці, Draft / Publish / Revisions і їхні RPC не змінились: переклад — такий самий об'єкт на
    `(page, locale)`. Ревізія пам'ятає роль (`base`) — *legacy після 010d (C-87):* нові ревізії однієї
    ролі, колонку прибрати в 012.
  - Запис листа в SQL (`cms_content_set`, ним «Тексти» пишуть оригінал) має ті самі правила, що
    `setAt` / `applyTranslation`. Паритет перевіряє спільна фікстура `tests/fixtures/translation.json`
    у vitest і pgTAP.
  - ~~Зміна мови за замовчуванням конвертує контент усіх сторінок однією RPC.~~ *Прибрано в 010d:* мова
    оригіналу незмінна (C-87), конвертації й R-20 немає.
- **C-79. Внутрішній href — без мови, URL робить Client (D-60, хвіст).**
  - Контент зберігає `/about`.
  - Client реєструє `provideCmsLinkResolver((href, locale) => …)` у плагіні. `CmsLink`, `CmsButton` і
    лінки rich text проганяють через нього шляхи `/…` і перевіряють результат allow-list'ом ще раз.
  - Без резолвера все як раніше.
  - Мову сторінки Client ставить у `useCmsLocale()` зі свого роутингу. В Edit Mode її ставить
    редактор (`?locale=`).
- **C-80. Alt по мовах (було D-28).**
  - `default_alt` медіа один, мовою за замовчуванням.
  - Порядок: override у перекладі → override у базі → default медіа → prop з коду. Окремої логіки
    немає: це наслідок C-78 і C-74.
- **C-81. Мультимовність — «активних мов більше однієї» (було D-29).** Прапорця в config і перемикача
  немає. `useCmsLanguages().multilingual`.
- **C-82. Локалізовані settings — у 010 (було D-30).**
  - `cms_site_settings_translations` на мову, поки що лише `site_name`. Значення мови за
    замовчуванням лишається в `cms_site_settings`. Контакти спільні.
  - Поля по мовах у Settings → Загальні — лише на мультимовному сайті.
- **C-83. Мови — `cms_languages`, право `languages.manage` (owner).**
  - Рівно одна default, завжди активна. *Змінено в 010d:* default — мова оригіналу, вона не змінюється
    (C-87).
  - *Змінено автором 2026-11-18:* мову можна видалити (owner, з попередженням). Разом із нею
    видаляється все, що нею написано: чернетки, опубліковані переклади, ревізії, назва сайту.
    - Основну мову видалити не можна.
    - Поки сторінка відкрита в Edit Mode, видалення повертає `conflict`.
    - Щоб лише прибрати мову з сайту, її ховають (switch «На сайті»).
  - Запис — лише RPC. Перша мова додається як default: це мова наявного контенту.
  - Поки таблиця порожня, сайт має одну мову — `defaultLocale` з `cms.config.ts`. Відтепер це
    лише bootstrap-значення (C-44).
  - Вимкнена мова не віддається публічно й не потрапляє в `locales` для hreflang. «Публічно» — це й
    залогінений користувач сайту без CMS-доступу: усі мови бачить лише `cms_can('pages.edit')`
    (*виправлено після аудиту 006–012*, раніше `authenticated` бачив усе).
  - Fallback-політика — не config, а дані: `CmsPage.translated` і `CmsPage.locales`. Що робити з
    неперекладеною сторінкою (показати, 404, noindex), вирішує Client.
  - *Доповнено після перевірки автором (2026-11-18):*
    - неактивна мова — це мова «в роботі»: нова мова додається прихованою, owner показує її на
      сайті, коли переклад готовий;
    - приховані мови бачать і перекладають усі з `pages.edit` (RLS, перемикач Edit Mode);
    - Edit Mode підсвічує неперекладені поля й має фільтр «Лише неперекладені».

### Закрито перед 010b

Деталі — [запис 010b](./implementation/010b-texts.md). Рішення автора 2026-11-18.

- **C-84. Реєстр полів сторінки.** Edit Mode основною мовою записує перекладні поля відкритої
  сторінки (`cms_page_fields`): адресу, kind, назву і показаний текст — збережений або дефолт із
  коду. Контент і Draft не змінюються, дефолти лишаються в коді (C-42, C-47).
  - Поле, якого вже немає, прибирається при наступному відкритті; поля під прихованим
    `CmsOptional` лишаються.
  - Реєстр замість копіювання дефолтів у контент: інакше правка розробника в коді «замерзла» б.
  - *Змінено в 010c (C-122, C-123):* реєстр — лише метадані (назви, порядок, текст із коду); які тексти має документ,
    визначає сервер. Пишуть Edit Mode і сканування (C-123); не більше 5000 полів на сторінку / тип.
  *Доповнено в 014:* для записів реєстр полів не пишеться (їхній вміст завжди збережений); записи в «Текстах» — 010c.
- **C-85. «Тексти сайту».** Тексти, яких немає на сторінках CMS (меню, футер, тости, форми, 404,
  `<title>`).
  - Client оголошує їх у `cms.texts.ts` (`defineCmsTexts`): ключ, текст основною мовою,
    контекст. Файл серіалізований, як `cms.config.ts` (C-27); модуль віддає його як
    `#cms/texts`.
  - У коді — `useCmsText().t('nav.about')`. Пошук: мова → основна мова → код.
  - Значення по мовах — `cms_site_texts`. Зберігається одразу, без чернетки; змінюють owner / admin
    (`pages.publish`).
    *Змінено в 010c (C-120):* документи `texts` з Draft / Publish; чернетки — `pages.edit`, Publish —
    `pages.publish`; таблицю `cms_site_texts` прибрано.
  - Навігація: підписи — тексти сайту; структура меню лишається кодом до сутності «Навігація» (015).
- **C-86. Екран «Тексти»** (`/admin/texts`): усі тексти сайту в одному місці. *Змінено в 010d (C-89):*
  основною мовою тексти сторінок теж редагуються тут; запис — `cms_texts_set` (010c-1, C-119; `cms_page_set_texts`
  видалено), публікація — вибраних документів (`cms_texts_publish`). *З 020-1 / 020-8:* публікація й Discard — `cms_item_*`
  (айтем цілком), `cms_texts_publish` видалено.
  *Уточнено в 010c-3:* лічильники — мемо `cms_texts_counts` (лише реальні мови); колекція рахується слайсами по 300 записів
  (`cms_texts_progress_entries`), бо холодний підрахунок тисяч записів одним запитом не вкладається в 8 с.
  - Групи: кожна зареєстрована сторінка + групи текстів сайту (перший сегмент ключа).
  - Основна мова: тексти сайту й тексти сторінок редагуються (*змінено в 010d*; у 010b тексти
    сторінок — лише ↗ у редактор).
  - Інша мова: «оригінал | переклад», фільтр неперекладених.
  - Текст, підпис і alt сторінки пишуться в чернетку мови (`cms_texts_set`, `pages.edit`; у 010b —
    `cms_page_translate`, лише переклад); поки сторінка відкрита в Edit Mode — `locked`.
  - Rich text — лише ↗.
  - «Опублікувати зміни / переклад» публікує вибрані в діалозі сторінки з перевіркою версії чернетки;
    відкриті в редакторі й змінені після відкриття діалогу пропускає (`cms_language_publish(page_locale,
    pages)`, `pages.publish`; у 010b — усі сторінки мови).
  - ↗ відкриває Edit Mode потрібною мовою на полі (`?field=`).
  - Рядки йдуть у порядку сторінки, під назвами її блоків. Назва блоку — `data-cms-section`,
    `aria-label` або перший заголовок секції. Назва рядка — `fieldLabel`, інакше тип («Заголовок»,
    «Кнопка», «Опис зображення», «… · елемент N»). Адреси й ключі — лише в підказці.

### Закрито перед 010d

Деталі — [запис 010d](./implementation/010d-simplify.md). Рішення автора 2026-11-18 після обговорення
спрощення.

- **C-87. Мова оригіналу незмінна.**
  - Перша мова сайту — мова оригіналу (база, C-78): нею написані тексти в коді й документ бази.
  - Змінити її не можна: RPC зміни немає, а тригери `cms_languages` не дають змінити `is_default` чи
    видалити основну мову, поки є інші.
  - Мова без префікса в URL — теж вона. Маршрутизація — Client (C-79). Окремої «мови URL» немає (TODO).
  - Конвертації контенту немає, R-20 закрито. `cms_page_revisions.base` лишається legacy до 012.
  - Справжня зміна мови оригіналу — окрема міграція даних (експорт / імпорт), не кнопка в адмінці.
- **C-88. Стабільні id елементів колекцій із коду.**
  - Елемент `defaults` у `CmsCollection` має власний `id` (сегмент адреси, унікальний). Адреса
    (`services.items.design.title`) не залежить від порядку в коді.
  - Без id на кожному елементі — позиційні `default-N`, як раніше, і dev-попередження.
  - Колекція, що вже має переклади чи override за `default-N`, закріплює їх явно в поточному порядку:
    `{ id: 'default-0', … }`. Дані не переписуються. Це замінило `legacyId`: той ламався після
    матеріалізації, бо переклади інших мов лишались за старою адресою.
- **C-89. «Тексти» — другий інтерфейс до тих самих чернеток.**
  - Edit Mode і «Тексти» пишуть у ту саму чернетку `(page, locale)` і публікують тим самим
    `cms_page_promote_draft`. Власного життєвого циклу «Тексти» не мають. *Змінено в 020-1 / 020-8:* обидва публікують
    `cms_item_publish` (айтем цілком); `cms_page_promote_draft` і `cms_texts_publish` видалено.
  - Запис — `cms_texts_set` (010c-1; раніше `cms_page_set_texts`, видалено: запис без `expected` не лишається), обидві мови:
    - лише текстові листи зареєстрованих полів (text, `label`, `alt`), рядок ≤ 2000; href, медіа,
      структура й rich text так не змінюються;
    - реєстр пише клієнт, тож лист ще перевіряє збережений оригінал (`cms_page_text_target`, рев'ю
      010d): не нетекстова властивість примітива (`id`, `href`, `newTab`, `mediaId`, `focal`,
      `decorative`, `hidden`), рядок або нічого за адресою, без предка-скаляра чи rich text;
    - оригінал — у дерево, `null` — назад до тексту з коду (лише поза збереженим списком);
    - переклад — плаский об'єкт.
  - Публікація — `cms_texts_publish(locale, items, schema_hash)` (раніше `cms_language_publish`): лише вибрані
    документи, кожен з **обов'язковим** маркером версії чернетки (`updated_at` рядком з API; без нього — помилка).
    - Змінену чи відкриту в редакторі сторінку пропускає.
    - Діалог спершу чекає всі записи і не позначає сторінки, де в чернетці є зміни з редактора.
  - Page-mutex: `set_texts`, publish мови й `lock_acquire` беруть рядок `cms_pages` `FOR NO KEY UPDATE`.
    - Не `FOR UPDATE`: FK-вставки (чернетка, ревізія, published) беруть `FOR KEY SHARE`, і Edit Mode з
      lock-рядком отримав би deadlock.
    - Порядок блокувань (*уточнено в 010c*): схема → мови → документ → lock → чернетка. Видалення мови бере рядок мови
      першим (`FOR UPDATE`), тож чекає записи, що її тримають, і після нього не лишається чернеток мови.
  - Тексти сайту — одразу (C-85 без змін); UI підписує «Збережено в чернетці» / «Збережено на сайті».

  *Доповнено в 014:* записи в «Текстах» не показуються до 010c; перекладаються в Edit Mode / діалозі.
  *Змінено в 010c (C-119):* Publish і Discard з «Текстів» — лише чернетки, де змінено тільки тексти (перевіряє сервер;
  раніше сторінку з іншими змінами можна було позначити вручну); `cms_language_publish` замінено `cms_texts_publish`.
### Закрито перед 011

Деталі — [запис 011](./implementation/011-forms.md). Рішення автора 2026-11-19 (було D-31…D-36), план
двічі пройшов зовнішнє рев'ю.

- **C-90. Форми з коду, заявки в БД, без синхронізації** (було D-33, D-36).
  - Форми оголошує Client у `cms.forms.ts` → `#cms/forms` (серіалізовано, як `cms.texts.ts`). Це
    джерело правди про існування форми й її поля. Конструктора форм немає (C-01).
  - `cms_forms` — лише перевизначення власника (`enabled`). Немає рядка — форма ввімкнена. Синхронізації
    реєстру з БД немає.
  - `cms_form_submissions.form_key` без FK: форма, прибрана з коду, перестає приймати заявки, а її
    заявки лишаються й показуються за ключем.
  - Вкладень немає. «Де використовується» не декларується: адмінка показує сторінки, з яких реально
    надходили заявки.
- **C-91. Відправка — лише server route Core з secret-ключем** (було D-31, D-32).
  - `POST /api/cms/forms/[key]` (каталог `server/` layer) → тіло потоком ≤ 64 KB → honeypot → валідація →
    хук `cms:forms:validate` → RPC `cms_form_submit` (execute лише `service_role`).
  - Server-only клієнт — `server/cms/supabase.ts`, ізольований від сесії відвідувача. Секрет —
    `NUXT_CMS_SUPABASE_SECRET` (або `SUPABASE_SECRET`) лише під час виконання.
  - `cms_form_submit` в одній транзакції: advisory lock на `(form_key, client_token)` → повтор із тим самим
    token і тими самими значеннями (fingerprint `sha256(payload::text)` у SQL) повертає ту саму заявку без
    ліміту, з іншими — `token_reused` → лічильники вікна (форма + відвідувач 5, відвідувач на всі форми 10)
    → загальна стеля форми для всіх відвідувачів (50; рахується лише для спроб, які пропустив ліміт
    відвідувача; відмова — статус `form_limited`, для клієнта це `rate_limited`, сервер логує першу за
    вікно) → `enabled` → insert. Статуси повертаються, а не кидаються: заблоковані спроби теж рахуються.
    Ліміти `null` відхиляються. Стелю можна вичерпати навмисно (у режимі `none` — один відправник);
    ризик описано в README, ліміти в цій версії фіксовані.
  - Відвідувач у лімітах — HMAC адреси з секретом; IP у заявці не зберігається. IPv6 рахується за мережею
    /64. Жодному заголовку за замовчуванням не довіряємо: джерело адреси — runtime-опція
    `NUXT_CMS_CLIENT_ADDRESS` (`auto` → `vercel` на Vercel, `socket` у dev, інакше `none`; також `socket`,
    `cloudflare`, `proxy[:N]` — N-й запис `X-Forwarded-For` справа, лише коли TCP-peer приватний або
    loopback). Без достовірної адреси відвідувацьких бакетів немає (не спільний `unknown`) — діє лише стеля
    форми (`server/cms/client-address.ts`, R-10).
  - Виклик RPC і розбір його статусів — server-only адаптер `server/cms/form-store.ts`; маршрут не знає
    Supabase. Виняток у хуку сайту → лог без значень і відповідь `unavailable`.
  - Мова заявки зберігається, лише якщо вона активна на сайті (перевірка в RPC).
- **C-92. Поля — декларативно, спільний мінівалідатор** (було D-34, D-35).
  - Поле: `key`, `type` (text / email / tel / textarea / select / checkbox), `required`, `maxLength`,
    `options`, `role` (name / email / phone / message). Порядок — порядок у масиві.
  - `validateCmsForm` (`app/primitives/form-validation.ts`) працює однаково в браузері й на сервері,
    повертає стабільні коди помилок. Бізнес-правила сайту — Nitro-хук `cms:forms:validate` у
    `server/plugins/*` Client. Valibot / Zod не потрібні.
  - Тексти форми — тексти сайту (C-85): `forms.<form>.<field>.label`,
    `forms.<form>.<field>.options.<value>`, `forms.<form>.errors.<code>` / `forms.errors.<code>`,
    `forms.<form>.name` (назва в адмінці; запасний ключ — `forms.<form>.title`). Значення select у заявці
    стабільні.
  - Хук `cms:forms:validate` працює до лімітів: відмови хука не рахуються, тож хук має бути дешевим і не
    перевіряти секрети, які можна перебрати (коди, інвайти).
  - `search_text` будує сервер із полів із роллю; інші поля в пошук не потрапляють.
- **C-93. Заявки бачать лише Owner і Admin.**
  - Права `forms.view` / `forms.manage` у `can()` і `cms_can()`. Editor не бачить ні меню, ні даних.
  - Заявка змінюється лише в двох колонках — `location` (inbox / archived / spam) і `read_at`: SQL-гранти
    на колонки, не лише RLS. Insert з адмінки неможливий. `cms_forms`: insert `(key, enabled)`, update
    `(enabled)`, `updated_by` ставить тригер.
  - Стану «опрацьовано» немає (не CRM): архів означає «прибрано з вхідних».
- **C-94. Адмінка «Заявки» — один інбокс.**
  - `/admin/submissions`: усі форми разом, newest first. Для однієї форми — простий список без фільтра
    форм. Вхідні / Архів / Спам, пошук, «лише непрочитані», режим вибору з масовими діями, undo в тості,
    пагінація на сервері, CSV.
  - `/admin/submissions/[id]`: контакти з діями (mailto / tel / WhatsApp / Viber — посилання з
    перевірених значень і фіксованих схем), повідомлення, решта відповідей, поля, яких уже немає у формі.
  - `/admin/submissions/forms` («Керування формами»): лише ввімкнути / призупинити прийом. Поля форми не
    показуються.
  - Остаточне видалення заявки — свідома функція V1 для Owner / Admin (`forms.manage`): окрема від
    архівування дія з підтвердженням, без undo (персональні дані). Автоматичного строку зберігання немає —
    політику retention визначає сайт (README).
  - CSV: UTF-8 з BOM, кожна клітинка в лапках, формули (`= + - @` і їхні повноширинні форми, tab, CR, LF) нейтралізовано апострофом.
  - Сторінки називаються людською мовою (без мовного префікса, `/` — «Головна сторінка»); шлях — у
    підказці.
- **C-95. Мобільна адмінка.** На ширині < 768 px сайдбар `AdminShell` — висувне меню з мовою адмінки й
  виходом. Стосується всіх екранів адмінки. Закрите меню — `inert` (без фокусу й поза деревом
  доступності); відкрите — модальне: решта сторінки `inert`, фокус переходить у меню, Escape / кнопка
  закриття / тло закривають його й повертають фокус на кнопку меню.
  - Вихід з адмінки — повне перезавантаження (`location.replace`), не клієнтська навігація: SSR-payload і
    кеші вкладки з персональними даними заявок не переживають сесію. Інші вкладки адмінки з `AdminShell`
    роблять те саме за подією `SIGNED_OUT` (supabase-js передає її між вкладками;
    `app/admin/useAdminSessionEnd.ts`).

### Закрито перед 012

Деталі — [запис 012](./implementation/012-activity.md). Рішення автора 2026-11-19…21 (було D-37), план
спрощено після зовнішнього аналізу.

- **C-96. Activity — захищений список важливих дій, без diff і власного Restore** (було D-37).
  - *Доповнено в 010c:* публікація й Restore групи текстів сайту (`entity_type = 'texts'`) показуються в Activity
    («Опубліковано тексти сайту «Nav» · uk», категорія «Контент»); збереження на blur подій не пише.
  - Одна таблиця `cms_activity` (11 полів, знімки email і назви). Пише лише БД у транзакції дії: insert у
    security definer RPC і тригери на прямих записах через RLS. Клієнтські ролі мають лише `select` за
    `activity.view` (owner, admin); logger не викликає жодна клієнтська роль.
  - Події V1:
    - сторінки — publish, restore, force unlock;
    - медіа — upload, replace, delete;
    - мови — add, delete, show / hide;
    - форми — enable / disable;
    - налаштування — одна подія на змінений рядок, лише назви полів, «було → стало» тільки для
      `maintenance_mode`;
    - заявки — archive / spam / inbox / delete однією подією на SQL-запит, лише фактичні зміни.
  - Не логуються: Save draft, тексти сайту, lock, прочитання заявок, нові заявки з сайту.
  - Diff немає. Подія publish / restore веде в History (`?history=`), Restore — наявний (C-57).
  - Строку зберігання журналу немає. Групування масових операцій немає.

  *Доповнено в 014:* події `entry` — create, publish, restore, archive, unarchive, delete (остаточне видалення, C-108),
  force unlock, reorder (одна на збереження порядку); мітка — знімок назви, `details.type`; категорія Activity «Контент».
### Закрито перед 013

Рішення автора 2026-11-21 (було D-38, D-39, D-40). Аналіз показав, що універсальний модуль змішував
незалежні речі: сповіщення форм (бізнес-логіка сайту), аналітику (окрема функція продукту) і
сторонні сервіси (код Client Project). Сайти налаштовує розробник, тож owner-managed конфігурації
інтеграцій не потрібні.

- **C-97. Універсального модуля Integrations у V1 немає; Analytics — окремий епік 013.**
  - **Немає:**
    - реєстру провайдерів і `registerIntegration`;
    - контрактів `NotificationProvider` / `EmailProvider` / `AnalyticsProvider`;
    - таблиці конфігурацій інтеграцій, UI інтеграцій, UI owner-managed секретів;
    - сповіщень у Core, маршрутизації, черги, retry, історії доставки.
  - **Telegram / Email / CRM / WhatsApp / Maps / Calendly / платежі** — код Client Project. Credentials —
    його server-only env, налаштовує розробник (C-17).
  - **Точка розширення Forms** — Nitro-хук `cms:forms:submitted` (`CmsFormSubmittedContext`: `form`,
    `submissionId`, `values`, `locale`, `pagePath`):
    - лише для нової заявки — не для повтору, honeypot, лімітів, вимкненої форми чи відхилених значень;
    - відповідь чекає обробників не довше 3 с і завжди `ok`;
    - помилка обробника ізольована й логується без значень;
    - at most once, без повтору, джерело правди — інбокс.

    `waitUntil` не використовується: preset Vercel (Node) у nitropack 2.13 його не передає платформі.
    Запис — [011, доповнення](./implementation/011-forms.md).
  - **Analytics — самостійна функція продукту, не частина Integrations:** епік 013, D-62 (джерело даних),
    D-63 (tracking і consent).
  - **Сайдбар V1:** без Integrations і System → Secrets. Analytics лишається («Скоро» до 013).
  - **Історія рішень:**
    - D-38 → credentials — server-only env, налаштовує розробник; owner-managed секретів немає;
    - D-39 → таблиці налаштувань інтеграцій немає, конфігурація — код / env Client Project;
    - D-40 → отримувачі й канали сповіщень — бізнес-логіка Client Project, не Core.

### Зафіксовано після аудиту 001–005

Рішення автора 2026-11-22. Незалежний аудит фундаменту підтвердив, що в Nuxt layer сторінка Client
Project з тим самим шляхом мовчки перекриває сторінку Core, а middleware проєкту з тим самим іменем —
middleware layer.

- **C-98. Namespace `/admin/*` належить лише Core.**
  - Client Project не має маршрутів під `/admin/*`: ні файлів у `pages/admin`, ні `definePageMeta`
    `path` / `alias`, ні `/:locale?/admin/...`. Регістр не рятує: vue-router порівнює без нього.
  - Кожна сторінка Core під `/admin`, крім `/admin/login` і `/admin/invite` (015: доступ за токеном
    запрошення), оголошує `middleware: ['cms-auth']` (сама або через батьківський маршрут).
  - Named middleware `cms-auth` не перекривається проєктом.
  - Перевіряє модуль на build (`pages:resolved`, `app:resolve`). `nuxi build` / `generate` падає з
    переліком порушень, а dev-сервер лише показує ту саму помилку на кожному rebuild. Причина:
    `throw` з хука під час HMR лишає dev-сервер без відповіді до перезапуску. У Public Runtime нічого
    не потрапляє.
  - **Не покрито** (свідомо, малоймовірно): маршрути з власного `app/router.options.ts` (`routes()`),
    `addRouteMiddleware()` під час виконання, а також `path` / `alias` / `middleware` у
    `definePageMeta`, які Nuxt не може розібрати статично.
  - Захист даних, як і раніше, дають RLS і `cms_can()`. C-98 стосується інтерфейсу адмінки, а не
    авторизації.
  - Розширення адмінки — лише через епік 017 (Custom Admin Extensions): маршрути розширень монтує
    Core, Client їх не оголошує файлами в `pages/admin`.


### Закрито в 014

Рішення автора 2026-11-23…24 (були D-41…D-44 і питання плану епіку). Деталі й обмеження V1 —
[014](./implementation/014-content.md).

- **C-99. Три категорії контенту.** Локальний повторюваний контент сторінки — `CmsCollection` (C-03);
  самостійні редакційні записи (блог, вакансії, відгуки) — сховище Core; бізнес-сутності з власною логікою
  (товари, лікарі, замовлення) — таблиці Client (C-02, C-09). Між першими двома обирає розробник — за тим, як
  контентом керують, а не за кількістю сторінок.
- **C-100. Документи (V3).** `cms_documents (id, kind)` — спільна identity; `cms_pages` (статичні сторінки за `key`)
  і `cms_entries` (`type`, `sort_order`, `archived_at`, `first_published_at`) — підтипи. Draft, published,
  revisions, locks, fields посилаються на документ; lifecycle-функції працюють за id і спільні. Документ
  створюють і видаляють тригери підтипу; один UUID — рівно один підтип; тип запису незмінний. Таблиці й
  колонку `page_id` не перейменовано (TODO §3).
- **C-101. Реєстрація типів — `cms.content.ts` Client Project** (було D-41). `defineCmsContent({ pages, types })`:
  - тип — `label`; розділ Pages — `route` (`/…/[slug]`, Edit Mode); розділ Content — `fields` (схема форми,
    яку будує Core, C-103; власних компонентів форми Client немає); `order` (`newest` / `manual` / `title`; дефолт `sort` у `useCmsEntries`,
    коли сайт його не задав, і порядок адмін-списку; `manual` — лише для типів Content, бо в Pages немає
    ручного сортування), необов'язкове `text`
    (`newButton`, `newTitle`, `editTitle` з `{title}`) — тексти, що називають тип, цілими рядками Client;
  - `pages` — оголошені статичні сторінки (`label`, `path`) для розділу Pages;
  - модуль генерує `#cms/content` (серіалізовано), `#cms/content-order` (лише порядок, для сайту),
    union ключів і `CmsEntryContent` (TS-тип вмісту з `fields`), для `useCmsEntry` / `useCmsEntries`; будь-яка некоректна декларація валить build.
  - Невідомий ключ (файлу, типу, сторінки) — теж помилка build (одруківка не губиться мовчки).
  - Реєстру типів у БД немає: `require_slug` передає клієнт (обмеження V1). Видалений тип — записи лишаються в
    БД і зникають з адмінки й з читань сайту через composables; прямий REST / RPC за ключем типу їх ще віддає
    (опубліковане свідомо). Щоб прибрати вміст — Archive записів перед видаленням типу.
- **C-102. Права записів — `pages.*`** (було D-42). create / save — `pages.edit`; publish / archive /
  reorder — `pages.publish`; force unlock — `pages.unlock`. Нових прав немає, `can()` ↔ `cms_can()` без змін.
  Адміністративні RPC — security definer, лише `authenticated`, перевіряють пару `(type, id)`; публічні
  читання — invoker для anon і authenticated з явним фільтром (опубліковано, не архів, активна мова). Права на
  рівні типу — разом із DB-реєстром (TODO).
- **C-103. Редагування записів** (було D-43).
  - Тип із route — Edit Mode на сторінці Client: `/admin/edit/<route зі slug>?entry=<id>`. Ідентичність —
    UUID; маршрут резолвиться за записом маршруту типу; застарілий slug → канонічний `replace`; без `?entry`
    — пошук лише серед опублікованих адрес. Сторінка ключується за id: зміна адреси не перестворює Engine.
  - Тип Content — діалог Core на тому самому хості й Engine (Draft / Publish, Undo, validation, переклад,
    History, lock). *Змінено автором 2026-11-25 (було: форма — компонент Client, потім `fields` або `editor`):
    форма — лише зі схеми, `editor` прибрано.* Client описує поля в
    `cms.content.ts`, Core будує форму на Admin-киті; власних компонентів форми Client немає (точка розширення
    «власне поле» — TODO §3).
    - **Типи полів:** `text`, `textarea`, `email`, `url`, `phone`, `number` (stepper), `select`, `radio`,
      `multiselect` (`max`), `boolean` (`appearance: 'switch' | 'checkbox'`), `date`, `datetime`, `dateRange`,
      `richText`, `image` (вибір / завантаження; alt — у медіатеці), `link`.
    - **Властивості:** `label` / `hint` (рядок або `{ en, uk }`), `required` (не для `boolean`), `maxLength`, `rows`,
      `min` / `max` (число; кількість для `multiselect`; межі `date` / `dateRange` — `yyyy-mm-dd`, `datetime` —
      UTC ISO), `options` (`{ value, label }`),
      `placeholder`, `width` (`full` / `half` / `quarter`; < 1024 px quarter → half, < 768 px — усе full),
      `default`. Порядок полів — порядок ключів; ключ — адреса в документі. `title` (`text`) обов'язковий.
    - **Формати значень:** `date` — `yyyy-mm-dd`; `datetime` — UTC ISO (`…Z`), форма показує час зони браузера
      з UTC offset; неіснуючий місцевий час (перехід на літній) — помилка; повторюваний (перехід на зимовий) —
      явний вибір із двох моментів з offset, без мовчазного вибору; `dateRange` — `{ start, end }`;
      `multiselect` — масив `value`; `boolean` — `true` / `false`. Порожнє значення не зберігається.
    - **`default`** перевіряється на build і застосовується лише до нового запису (перший draft); наявні
      документи не змінюються. Поля, яких немає в старому записі, показуються порожніми; у `CmsEntryContent`
      усі поля, крім `title`, необов'язкові.
    - **Validation** (Engine, хук `validate` поля): `false` і `0` — значення; `multiselect` — кількість і кожне
      значення; значення, якого більше немає в `options`, блокує Publish, показується «(більше не пропонується)»
      і не очищується автоматично. Помилки видно після виходу з поля або спроби Publish.
    - **Переклад за C-78:** мовою — `text`, `textarea`, `richText`, текст посилання; решта — структура (read-only
      у перекладі). Без Overlay. Схема — лише форма адмінки, не структура сайту (C-01). Сервер схеми не знає.
  - Фіксовані адреси документа запису: `title` (обов'язковий), `slug` для типів із route.
- **C-104. Статус і навігація записів** (було D-44). Draft / Publish як у сторінок + Archive / Unarchive (запис
  лишається з усім вмістом, адресами й History; не публічний; не архівується й не повертається Unarchive, поки
  відкритий у редакторі — живий lock, `CMSLK`).
  *Уточнено в 014 (рішення автора, 2026-11-27):* знятий із сайту запис — це «Чернетка» в UI; є остаточне видалення
  (див. C-108). Сайдбар: Pages (оголошені сторінки + типи з route), Content (типи без route, коли
  є). Створення: Pages — діалог «назва + адреса», запис одразу (без lock); Content — лише на першому Save /
  Publish, атомарно з lock; id обирає клієнт — повтор ідемпотентний.
- **C-105. Адреси записів.** UUID — ідентичність, slug — публічна адреса. Ефективний slug мови — власний або
  оригіналу; унікальність фактичного URL на `(type, locale)` (усі мови, приховані теж; архівні тримають адреси),
  перевірка в спільному Publish під advisory lock на тип (`CMSSL`). Формат `^[a-z0-9]+(-[a-z0-9]+)*$`, ≤ 80.
  Історії slug і redirects немає: стара адреса — 404.
- **C-106. Ручний порядок діє одразу.** `sort_order` — метадані identity, не вміст: без Publish, право
  `pages.publish`. Збереження — повний список живих id із версією (`md5` упорядкованих id): інший склад або
  версія → `conflict`, клієнт перечитує список. Одна подія Activity `reorder`. Типи `manual` — без пагінації
  (до 500). *Уточнено в 014 (UX):* прибраний із сайту запис лишається на своєму місці в списку (змінюється лише
  статус); reorder ставить живі записи в місця, які займали живі, і перенумеровує весь список; Unarchive не
  піднімає запис нагору.
- **C-108. Остаточне видалення запису.** Лише для запису, якого немає на сайті (чернетка або знятий): опублікований
  спершу знімають. Лише з вікна редагування (модалка Content, тулбар Edit Mode), кнопки в списку немає; з окремим
  підтвердженням («Це не можна скасувати»). Право — `pages.publish`, нових прав немає. `cms_entry_delete(type, id,
  lock_token)` вимагає lock сесії; чернетки, публікації, ревізії, адреси й lock зникають каскадом (документ), медіа,
  яким користувався запис, знову можна видаляти; подія `delete` в Activity зі знімком назви. Кошика й відновлення немає.
  «Не на сайті» — як перевіряє сервер (`CMSEL`): знятий або оригінал не опубліковано; у перекладі редактор знає це з
  `base_published` (`cms_entry_get_editable`) і не пропонує видалення живого. Delete і take-off спершу блокують рядок
  запису (порядок блокувань «запис → lock»), Unarchive під чужим lock відмовляє — повернути на сайт запис, який зараз
  видаляють, не можна.
  Статичні сторінки видалити не можна (оголошені в коді). Масове видалення — не в V1.
  *Змінено в 020 (C-126):* запис на сайті — за опублікованим оригіналом (`cms_entry_public`); опублікований
  переклад без оригіналу запис не показує (і не читається з `cms_page_published`). Адреси статичних сторінок поруч
  із маршрутом типу (`reserved`) з 020 перевіряє й сервер під час публікації (`spec.types.<type>.reserved`).
- **C-107. Вибірка записів на сторінці й ізоляція.** Секція зберігає в документі сторінки лише вибір:
  `{ mode: 'automatic', limit }` або `{ mode: 'manual', ids }` (`CmsEntrySelectionValue`); дані читає сторінка
  (`useCmsEntries(type, cmsEntrySelection(value, { limit }))`, після `await` сторінки — для SSR). `<CmsEntries>`
  з `field-key` в Edit Mode — поле з панеллю: режим, ліміт, picker з пошуком, порядок, пояснення недоступних
  (архів, не опубліковано, без перекладу). Вибір — структура: у перекладі read-only. Вибір за id — до 100
  записів (перевіряє сервер). Поля записів у слоті
  `<CmsEntries>` read-only (`CMS_EDITOR = null`); поза слотом — строгий Edit Mode (C-47). Зміна запису не
  змінює Draft сторінки.
- **C-109. Статуси запису: знятий із сайту — це чернетка** (рішення автора, 2026-11-27). У списках і редакторі три
  статуси: «Чернетка», «Опубліковано», «Є зміни». Запис, знятий із сайту (`archived_at`), показується як «Чернетка»,
  фільтр «Чернетка» включає й їх, окремого «Прибрано з сайту» і «Повернути» немає. Усередині лишається прапорець архіву:
  адреса, остання публікація й місце в порядку збережені. «Прибрати з сайту» оборотне (тост «Скасувати», без
  підтвердження). «Опублікувати» публікує чернетку й у тій самій транзакції повертає запис на сайт (для оригіналу;
  публікація лише перекладу запис не повертає); без чернетки повертає версію, з якою запис зняли. У вікні редагування,
  коли запис на сайті й нічого публікувати, замість «Опублікувати» — «Прибрати з сайту» (`cms_entry_take_off` під lock
  сесії: звичайний archive відмовляє, поки запис відкритий). `cms_entry_get_editable` повертає `off_site`, Engine
  (`offSite`) показує такий запис як чернетку. Заміняє «Put back / Unarchive» у UI; SQL archive / unarchive лишаються.
  *Змінено в 020 (C-126):* Unpublish = Archive (одна дія). «Опублікувати» знятого запису з будь-якої мови
  публікує айтем і повертає його на сайт; гейт — 100 % (C-127). Unarchive (`cms_item_unarchive`) повертає
  опубліковане як є, лише якщо воно повне в активних мовах; чернетки не публікує. Маркер обов'язковий: Archive
  повертає маркер стану після зняття, Undo підтверджує ним (змінив хтось інший — `changed`).
- **C-110. Публікація: питання, публікація зі списку.** «Опублікувати» питає щоразу (`session.publish()`: тулбар
  Edit Mode й модалка мають те саме вікно, фокус на «Скасувати»), після перевірки полів; «Більше не питати» й
  Налаштування → Редагування прибрано в 020 (див. нижче).
  «Опублікувати» зі списку не обходить перевірок: Content відкриває запис і пробує публікацію (модалка не показується,
  поки не потрібна людина: питання, помилка поля, чужий lock, або довше 2,5 с), Pages — Edit Mode з проханням
  опублікувати в history state переходу (не в адресі: чуже посилання не публікує одразу; питання
  ставиться завжди; перезавантаження не питає вдруге).
  Чернетка з неправильним значенням (ліміт, формат, діапазон, не з options) не зберігається; порожнє обов'язкове поле
  чернетці не заважає. Модалка Content закривається після «Зберегти чернетку» і «Опублікувати» (Cmd/Ctrl+S ні).
  *Змінено в 020 (C-126):* «Більше не питати» прибрано разом із Налаштування → Редагування (`useConfirmPublish`):
  публікація айтема йде в усіх мовах, з чернетками інших людей, тож кожна публікація підтверджується; збережене
  раніше значення в `localStorage` більше ніде не читається.
  *Змінено в 020 (C-126):* «Опублікувати зміни» в «Текстах» — та сама item-публікація (`source = 'texts'`, маркери з
  preview айтема); документ з нетекстовими змінами в будь-якій мові чи з новими пропусками — у «Через редактор».
  *Змінено в 020-3, 020-9:* у «Текстах» одна точка входу — «Зберегти зміни на сайті (N)» з вибором документів;
  документ, який не може піти, — у «Недоступні для збереження» з причиною й дією («Відкрити редактор», «Перекласти»).
- **C-111. Переклади під час публікації й у модалці.** Публікація не блокується неперекладом, але не мовчить:
  у вікні публікації жовте попередження («Не перекладено: Українська (3 поля)»; до трьох мов — по імені, більше —
  «Повністю перекладено N з M мов» + згорнутий список, основна мова рахується), з вимкненим питанням — те саме в тості
  після публікації. Рахунок — за полями на екрані (`engine.translationGaps`: тексти, підписи лінків, alt) для активних
  мов. Модалка: перемикач мов є й у нового запису (перше перемикання створює чернетку), мова міняється без запитання про
  збереження (набране тихо зберігається в чернетку; при помилці поля — фокус і тост). Жорсткого блокування публікації
  за неперекладене немає (можливе налаштуванням сайту пізніше).
  *Змінено в 020 (C-127):* публікація, що додає нові неперекладені тексти в активній мові, і перша публікація запису
  без повного перекладу відхиляються сервером; попередження лишається для пропусків, які вже є на сайті. Рахунок —
  відповідь сервера (preview), `engine.translationGaps` прибрано; тосту замість питання немає — питання щоразу (C-126).
- **C-112. Списки записів (Pages і Content).** Один список усіх записів: пошук і множинний фільтр статусу (`?status=`),
  сортування в UI немає (порядок — з `order` типу). Запис відкривається кліком по всьому рядку (крім кнопок, посилань і
  керування порядком), стрілка біля назви — лише підказка. Одна кнопка дії в колонці: «Опублікувати» (синя) для
  чернетки, «Прибрати з сайту» (спокійна, червона при наведенні) для опублікованого. Ручний порядок: тягнеться лише
  за ручку; запис, знятий із сайту, лишається на своєму місці (оновлює C-106: раніше — в кінець, а Unarchive — нагору):
  `cms_entry_reorder` ставить живих у слоти живих і перенумеровує все, контракт і версія порядку живих без змін.
  Лічильник типу на оглядах — усі записи, довжина списку. Видалення — лише у вікні редагування (C-108).

### Закрито в 013

Рішення автора 2026-11-28 (були D-62, D-63) після spike власної аналітики на Supabase
([звіт](./research/013-analytics-spike/013-analytics-spike-report.md)) і рев'ю інтеграції
([рев'ю](./research/013-analytics-ga4-review.md)). Деталі — [013](./implementation/013-analytics.md).

- **C-113. Джерело даних — GA4 Standard + Data API** (було D-62). Єдиний провайдер V1, лише безкоштовні можливості.
  Власного збору подій у Supabase немає (spike: ризик квоти 500 MB, у 2× більше роботи). OAuth / Connect / Integrations
  немає (C-97). Вузька межа провайдера — модуль `server/cms/analytics/ga4.ts` з нейтральним контрактом
  `CmsAnalyticsOverview`; реєстру провайдерів немає.
- **C-114. Credentials — server-only env, налаштовує розробник.** `NUXT_CMS_ANALYTICS_PROPERTY_ID`,
  `NUXT_CMS_ANALYTICS_CREDENTIALS` (JSON ключа service account, сирий або base64); REST через `google-auth-library`,
  без `@google-analytics/data`. Звіти — маршрут `GET /api/cms/analytics/overview?period=7|30|90` або `?from=&to=` (свій період — див. C-118; `getUser()` +
  `cms_can('analytics.view')`, `Cache-Control: private, no-store`), кеш у пам'яті інстансу на 15 хв (за датами звіту,
  in-flight, останній успішний звіт як `stale` з його датами, спільний cooldown провайдера). Метрики: Visitors = `activeUsers`,
  Visits = `sessions`, Page views = `screenPageViews`; Form submissions — з `cms_form_submissions` (inbox + archived) у
  `analytics.timeZone`, незалежно від GA. Діапазон дат один і абсолютний (GA `endDate` включний, межа заявок —
  виключна), batch і countries падають незалежно, неповний звіт не витісняє останній повний з fallback.
- **C-115. Tracking на публічному сайті** (було D-63). Тег вантажиться лише з `NUXT_PUBLIC_CMS_ANALYTICS_MEASUREMENT_ID`
  (задається тільки для production) і не в dev. Ручний `page_view` на кожну навігацію (`send_page_view: false`; history
  page views Enhanced Measurement вимикає розробник), адреса без query / hash крім `utm_source/medium/campaign`,
  referrer — зовнішній на першому перегляді, далі попередня публічна сторінка. Не трекаються `/admin/**`, браузери
  співробітників (`localStorage['cms:staff']`, ставить `cms-auth` після допуску активного CMS-користувача, також у Edit Mode), шляхи `analytics.exclude` (`cms.config.ts`, цілі
  сегменти, з мовним сегментом попереду). Одна перевірка `canTrack` для всіх входів; Google signals і рекламні сигнали
  вимкнені. Поле «GA ID» у Settings → SEO не робимо в 013: джерело правди — env (див. 021, C-115).
- **C-116. Consent — мінімальний API.** `useCmsAnalytics().setConsent('granted' | 'denied')`; `analytics.consent:
  'required'` (дефолт, Basic Consent Mode: до згоди нічого не вантажиться) або `'not-required'`. Явне `denied` зупиняє в
  обох режимах: `ga-disable-<id>`, consent `denied`, видалення `_ga*`; повна зупинка автоматичних подій — після
  reload. CMP — окрема тема (§3).
- **C-117. Вимкнення власником.** `cms_site_settings.analytics_enabled` (публічне), змінює лише owner
  (`analytics.manage`; тригер відхиляє зміну без права, бо RLS рядкова, C-06), подія в Activity. Діє з наступного
  завантаження сторінок; відкриті вкладки — до reload. Звіти лишаються доступними.
- **C-118. Права й екран.** `analytics.view` — owner, admin; `analytics.manage` — owner; editor доступу не має.
  `/admin/analytics`: 7 / 30 / 90 днів (30 за замовчуванням) або свій період (*доповнено 2026-11-28*: 1–365 днів, не раніше
  2 років тому, до вчора, за `analytics.timeZone`; попередній — така сама кількість днів перед ним; `?from=&to=`, запит
  лише після «Застосувати»; кеш за датами `from|to` — до 20 діапазонів, LRU, спільний для пресету й тих самих дат, stale
  для custom лише за точний діапазон, для пресету — ще й його останній звіт; спільний cooldown провайдера), 4 KPI з порівнянням
  (відсоток і значення попереднього періоду), графік Chart.js (без vue-chartjs, лише в чанку адмінки) з перемиканням
  Visitors / Visits / Page views без нового запиту, Top pages (назва з `cms.content.ts` за точним шляхом), джерела,
  пристрої, країни (`countryId` → `Intl.DisplayNames`) з абсолютними числами (візити) поруч із «% візитів» серед показаних
  категорій; null — «—», ніколи 0. *Доповнено 2026-11-29:* деталізація всередині груп — лише «Соцмережі», «Реклама в
  соцмережах», «Інші сайти» (за джерелом) і пристрої (за операційною системою), країни без міст; донат лише для
  пристроїв, решта списків — смужки. Контракт `CmsAnalyticsOverview` змінено адитивно (`period: 'custom'`,
  `CmsAnalyticsShare.value` / `children`). Структура компонентів і розкладка — у [записі 013](./implementation/013-analytics.md).

### Закрито перед 010c

Рішення автора 2026-11-30…12-01 після розвідки (три раунди уточнень). Деталі й хід етапів —
[010c](./implementation/010c-texts.md).

- **C-119. «Тексти» — центр текстів сайту, другий вхід у ті самі чернетки.**
  - Сторінки, тексти сайту й записи редагуються в «Текстах» і в Edit Mode / редакторі запису, у ті самі чернетки
    `(документ, мова)`. Власного життєвого циклу «Тексти» не мають. Розширює C-86, C-89.
  - Publish і Discard з «Текстів» — лише для чернеток, у яких змінено тільки тексти. Сервер перевіряє це під м'ютексом
    документа (`cms_texts_other_changes`). Документ з іншими змінами (зображення, slug, структура) публікують і
    скасовують у редакторі.
  - Записи:
    - тексти редагуються в будь-якому стані;
    - публікуються лише записи, що на сайті, зокрема **перша публікація перекладу**;
    - перша публікація запису й повернення на сайт — лише в редакторі (C-108, C-109 без змін);
    - Discard оригіналу запису — лише коли є опублікована версія й запис на сайті.
  - Права без нових назв: чернетки й переклад — `pages.edit`, Publish — `pages.publish`.
  *Змінено в 020 (C-126):* власної публікації «Тексти» не мають. Publish / Discard / Restore з «Текстів» — той
  самий item-шлях (`source = 'texts'`): айтем цілком, усі мови; відмова, якщо будь-яка мова має нетекстові
  зміни (`other_changes`) або запис не на сайті. Discard — лише owner / admin.
- **C-120. Тексти сайту — документи `texts`.** Замінює «одразу на сайт» із C-85.
  - Група = перший сегмент ключа (`nav`, `footer`, `forms`). Документ `cms_documents(kind='texts')` + підтип
    `cms_text_groups(key)`.
  - Документ створює schema sync (C-121) без чернетки, ревізії й Activity.
  - Вміст — **плаский** `{ "nav.contact": "…" }` для всіх мов, бо ключі `a.b` і `a.b.c` обидва дозволені. Лише
    override: defaults лишаються в `cms.texts.ts`.
  - Робочий стан — чернетка **цілого** документа, якщо вона є, інакше published. Reset видаляє ключ і з робочого стану,
    до Publish.
  - Fallback: мова → основна мова → код.
  - `useCmsText()` без змін API:
    - публічний сайт — published (anon);
    - Edit Mode — робочий стан через джерело, яке надає редактор (`CMS_SITE_TEXTS_SOURCE`, `pages.edit`). Edit Mode
      рендериться лише в браузері (`ssr: false`), тож чернетки не потрапляють у SSR-payload.
    - Редагування текстів сайту в Edit Mode немає.
    - Межа: джерело надає `EditorRoot`, тож його бачать layout і сторінка; `useCmsText` у `app.vue` Client (вище
      редактора) читає published.
  - Publish / Restore — подія Activity (одна на публікацію, C-96 доповнено).
- **C-121. Реєстр схем `cms_schema`.**
  - Перекладні поля типів записів (`cms.content.ts`) і ключі текстів сайту (`cms.texts.ts`) сервер синхронізує в БД:
    `POST /api/cms/schema/sync`, тіло порожнє, `getUser` + `pages.edit`, запис лише `service_role`.
  - Монотонність за кортежем `(built_at, build_id)`. Прийнятий sync завжди оновлює маркер build; spec переписується
    лише при іншому hash. Старший build отримує `stale_build`.
    - Межа: одна БД — одна лінія deployment.
    - Rollback deployment не перезаписує новішу схему: потрібен новий build.
  - Мутації текстів, Publish і Discard передають `schema_hash` і тримають `for share` стан схеми. Розбіжність →
    `schema_changed`.
  - Без secret-ключа sync недоступний: записи текстів записів і текстів сайту — fail closed. *Уточнено автором
    2026-12-02:* якщо схема цієї збірки вже синхронізована, усе працює й без ключа; інакше групи й колекції в «Текстах»
    недоступні з поясненням (перегляду без актуальної схеми немає: відхилення від «лише для перегляду»), Export із
    ними відхиляється; сторінки працюють як звичайно.
  - Тип або ключ, що зник зі схеми, не видаляє вміст.
  - *Уточнено в 020-8:* схему цієї збірки забезпечує не лише «Тексти», а й Edit Mode / діалог запису перед preview
    **запису** (той самий `ensureCmsSchema`: sync лише за розбіжності, відповідь — на вкладку); збій sync — помилка
    `schema_sync`. Сторінкам схема не потрібна. Без ключа — як вище.
- **C-122. Серверна валідація записів текстів.**
  - **Структурне правило листа** (SQL `cms_text_leaf_allowed` = TS `translationFits`): текст не може лежати під
    значенням примітива з нетекстовими властивостями.
    - Лінк і кнопка — лише `label`. Зображення — лише `alt`. Вибірка записів (`mode`) — нічого. Rich text — нічого
      всередині.
  - Rich text — `cms_rich_text_valid`: вузли й marks C-49; `href` — через `cms_safe_href` = `toSafeHref` (спільна
    фікстура); `target` лише `_blank`.
  - Записи типу з `fields` — whitelist і правила схеми (`maxLength`, `required` оригіналу, `title`). *Уточнено в 010c-1:*
    тип із маршрутом за C-101 `fields` не має (його тексти рендерять primitives сторінки Client), тож для нього текст —
    те, що збережений оригінал запису тримає як рядок або rich text під структурним правилом; ніколи `slug`; нового
    листа, якого оригінал не зберігає, з «Текстів» не записати. Мітки полів таких записів для UI — 010c-2 / 010c-3.
  - Тексти сайту — ключ зі схеми.
  - Сторінки — реєстр (його пише клієнт) ∩ структурне правило. Межа довіри: підроблений реєстр відкриває лише текст,
    якого Core не знає з коду (C-52).
  - *Лімітам:* переклад сторінки чи запису тримає до 1000 текстів (форма чернетки); імпорт перевіряє це на Review
    (`too_many`) і не записує документ, що її перейшов.
  - *Доповнено в 010c-3:* набір текстів документа для «Текстів», пошуку, лічильників і CSV визначає одна SQL-функція
    `cms_texts_units`: кандидати кожного виду документа, які приймає правило запису `cms_texts_leaf` і які можна
    записати. Екран показує відповідь сервера; метадані лише називають і впорядковують тексти. Недоступне поле — не
    рядок, не результат пошуку й не враховується в лічильниках.
- **C-123. Виявлення полів** (етап 010c-2).
  - Прихований iframe адмінки рендерить сторінку кодом Edit Mode без Content Lock
    (`/admin/edit/<path>?discover=<scan>&scan=<token>`). Читає робочий стан (Draft ?? Published); право на чернетки
    перевіряє RLS, а не параметр адреси. Не створює вмісту, чернеток, ревізій, Activity чи lock: пише лише реєстр
    і стан сканування.
  - Оренда сканування з токеном (60 с), ревізія реєстру, підтвердження збереження сервером. Edit Mode, що записав
    реєстр після початку сканування, має пріоритет (`superseded`).
  - Злиття реєстру без видалення: поле, яке не відрендерилось, не вважається видаленим. Підтвердженість — за останнім
    записом реєстру (скан або Edit Mode). Непідтверджені поля прибирає лише явна дія, і лише рядки реєстру.
  - Типи з маршрутом: реєстр шаблонів адрес на рівні типу (`sections.*.title`, `*` — з item scopes Engine).
    Пишуть Edit Mode запису й скан одного запису типу. Це лише метадані UI з коду (kind, `field-label`, tag, порядок),
    без тексту з коду й назви блоку, бо це може бути вміст сканованого запису. Whitelist текстів записів (C-122) від
    реєстру не залежить. *Уточнено автором 2026-12-02:*
    - поля конкретного запису — те, що сервер дозволяє записати (`title` і збережені тексти під структурним правилом),
      з мітками шаблонів;
    - поле, якого оригінал запису не зберігає, — не рядок «Текстів», CSV чи лічильників: його додають у редакторі;
    - спільні тексти шаблону запису (`useCmsText`, статичний текст) — не поля запису.
  - Доступне поле для «Текстів», пошуку, лічильників і CSV визначає сервер (`cms_texts_leaf`); TS-дзеркала мають
    паритет із ним.
  - Запис метаданих зі старшого deployment, ніж синхронізована схема (порядок C-121), нічого не пише (`stale_build`).
  *Доповнено в 020 (C-127):* гейт повноти сторінки рахує поля з цього реєстру. Межа довіри: умовне поле, якого
  ще не бачили, не рахується; підроблений чи прибраний реєстр може як заблокувати, так і занизити вимогу.
  Для записів і текстів сайту набір визначає збережений вміст / схема — гарантія повна.
- **C-124. Формат файлу перекладу** (етап 010c-4).
  - `id,context,original,<locale>`, де id — `page:<key>:<лист>` / `text:<ключ>` / `entry:<type>:<uuid>:<адреса>`.
  - Rich text — підмножина HTML (`p`, `br`, `strong`/`b`, `em`/`i`, `a[href, target]`,
    `span[style="color: #RRGGBB"]` — інші стилі й атрибути відхиляються), без мовчазної втрати.
  - Захист від CSV injection — префікс `'` (також для повноширинних `＝ ＋ － ＠`).
  - Papa Parse (читання), htmlparser2 (суворий розбір), лише в чанку адмінки.
  - *Уточнено в 010c-4:* перевірка оригіналу точна (лише CRLF = LF), rich text — структурно; ліміти: 10 МБ,
    50 000 рядків, пачка Apply ≤ 200 документів / 2000 рядків / 2 МБ (стартові), запит Review ≤ 1000 рядків / 3 МБ
    (сервер: 2000 / 4 МБ); текст ≤ 2000 символів як `char_length` (code points); Export не обрізається мовчки.
  - *Уточнено після фінального аудиту:* колонки знаходяться за назвами без регістру (`id`, `context`, `original`, одна
    мова сайту, код — як у сайту: `en-GB`); зайві колонки ігноруються з попередженням; дубль обов'язкової, відсутня
    колонка чи дві мови — файл відхилено. Помилки файлу, HTML і правил — коди, слова — у словниках адмінки; сирих
    SQL-повідомлень користувач не бачить (звіт: код правила або SQLSTATE).
  - *Export:* без актуальної схеми групи / колекції відхиляються (`schema_changed`), а не пропускаються. Перед ним
    discovery: `busy` — очікування до оренди (60 с + запас, 65 с) і повторна перевірка; `changed` / `superseded` — повторна перевірка
    й за потреби повторний скан (не більше двох кіл); `stale_build` — оновити вкладку; що не актуально — у списку для
    свідомого вибору.
  - *Уточнено в 010c-4 (рев'ю):* **тип значення визначає поле, а не клітинка.** Сервер каже, `text` це чи `rich`
    (`cms_texts_import_kinds`, пачками); `text` завжди рядок (HTML-подібні символи лишаються як є), `rich` читається як
    HTML-підмножина. Поле іншого типу, ніж коли робили файл, — `kind_changed`, без перетворення. Формат `id,context,
    original,<locale>` без змін.
- **C-125. Імпорт перекладу** (етап 010c-4).
  - Upload → Review → Complete. Запис лише в чернетки, у транзакціях пачками документів.
  - Порядок блокувань: стан схеми → мови → м'ютекс документа → lock-рядок → чернетка.
  - Під м'ютексом заново перевіряються оригінал, попередній переклад, схема, права й стан. Відкритий у редакторі
    документ пропускається.
  - Повтор ідемпотентний (`already_applied`). Глобального lock немає.
  - *Уточнено в 010c-4:* один RPC на пачку й одна транзакція; документ — у підтранзакції (його очікувана помилка
    відкочує лише його); запис — через `cms_texts_set`, **частинами по 500 текстів у межах тієї ж підтранзакції**
    (пізніша частина, що впала чи дала конфлікт `expected`, відкочує й попередні частини документа); Overwrite не скасовує перевірки попереднього перекладу; звіт
    лише в UI й CSV, без таблиць імпорту.
  - *Уточнено в 010c-4 (рев'ю):* під час Import вікно не закривається, сторінку не залишити, повтор безпечний; пачка
    без відповіді — «без підтвердження» (не успіх і не невдача), решта — «не надіслано».

### Закрито в 020 (020-1, 020-2)

Рішення автора 2026-12-06 (план v2 з уточненнями v3, v4). Деталі — [запис 020](./implementation/020-item-publication.md).

- **C-126. Публікація на рівні айтема.** Айтем — сторінка, запис або група текстів сайту. Publish, Discard, Restore,
  Archive / Unarchive діють на айтем цілком, у всіх мовах; чернетки, published і ревізії лишаються `(документ, мова)`.
  - Один серверний шлях: `cms_item_preview`, `cms_item_publish` (пачка ≤ 20, кожен айтем у підтранзакції),
    `cms_item_discard`, `cms_item_restore`, `cms_item_unarchive`. Старі per-locale RPC (`cms_page_publish`,
    `cms_entry_publish`, `*_restore`, `cms_texts_publish` / `_discard`, `cms_text_group_restore`,
    `cms_entry_unarchive`) закриті для клієнтів; видаляються в 020-8.
    *Змінено в 020-8:* видалено разом із `cms_texts_drafts` і помічниками (`cms_document_restore`,
    `cms_page_promote_draft`, `cms_texts_items`, `cms_texts_refusal`); історичні дані й legacy-ревізії лишаються.
  - Маркер айтема (`cms_item_marker`): чернетки (час і вміст) і published усіх мов, прапорець архіву, відбиток мов.
    Клієнт бере його з preview; сервер перераховує під блокуваннями й відмовляє (`changed`) за будь-якої різниці.
  - Порядок блокувань: схема → `cms_languages` (SHARE для publish / discard / restore / unarchive; SHARE ROW
    EXCLUSIVE першим кроком для кожної зміни мов) → адреси типів записів (advisory, publish і unarchive) →
    документ (`FOR NO KEY UPDATE`) → версія (advisory) → Content Lock → чернетки. Edit Mode доводить
    сесію токеном, інші шляхи відмовляють, поки айтем відкритий у редакторі.
  - Autosave — лише в чернетку, без версій і Activity. Статичні сторінки й тексти сайту без Unpublish.
- **C-127. Гейт повноти перекладу.** `missing(L)` — адреси, де оригінал має текст (збережений або з коду), а активна
  мова L — ні. Живий айтем публікується, якщо зміни не додають адрес до `missing(L)` жодної активної мови
  (`working \ published = ∅`, набори, не кількості). Перша публікація запису, публікація / повернення знятого запису
  й активація мови — `missing = ∅`. Приховані мови не блокують. Базиси `working` / `published` — у
  `cms_texts_values`; мемо `cms_texts_counts` з `basis` у ключі.
- **C-128. Версія — повний знімок.** Кожна публікація пише ревізію кожної мови, що після неї на сайті, під одним
  `version_id` (+ `version_marker`); одна подія Activity `publish` (мови, `versionId`, `source`). Той самий
  `version_id` з тим самим маркером — `already_published`, з іншим — `version_conflict`, іншого документа —
  `invalid_version`. Restore версії — лише в чернетки всіх її мов; мови, додані пізніше, без змін; ревізії до 020
  відновлюють лише свою мову. Ретеншну немає (R-22).
- **C-129. Права й мови.** Publish, Discard, Restore, Archive / Unarchive — `pages.publish`; чернетки — `pages.edit`
  (editor редагує все, не публікує); мови — `languages.manage`, лише owner (C-83, з 010; 020 це не змінює). Нова мова — лише прихована (крім першої);
  `cms_language_set_active(…, true)` перевіряє повноту опублікованого (з текстами з коду) і не публікує чернеток.

### Зафіксовано перед 015 (2026-12-11, рішення автора)

- **C-130. Структура адмінки.** Сайдбар: Огляд · Редагувати сайт · **Контент** — Сторінки, Контент, Медіа, Тексти
  та переклади · **Сайт** — Заявки, Аналітика, SEO (після 021) · **Система** — Мови, Користувачі, Активність,
  Налаштування · футер — «Мій акаунт» (023). Мови — глобальне керування мовами сайту, переклади — робота з
  контентом; з «Текстів» — видимий перехід до «Мов» за правами. Майбутні функції не показуються пунктами-заглушками.
  «Налаштування» — одна сторінка без вкладок: загальна інформація, контакти (email, телефон, одна глобальна адреса),
  соцмережі (фіксований перелік, показуються лише додані), бренд (лого, favicon), аналітика. Режим обслуговування —
  025. Реорганізація — епік 024.
  **Не у V1:** редактор навігації (пункти меню — структура в коді, C-43; підписи — «Тексти»); основний колір бренду
  (закриває D-48); custom code у `<head>` / `<body>` (закриває D-47: stored-XSS, GTM і подібне підключає розробник);
  розділ Integrations (C-97); Secrets / env через UI. SEO-налаштування, індексація, redirects — епік 021.
  *Змінено 2026-12-12:* «Мови» й «Активність» — у «Системі», не в «Контенті» / «Сайті».
  *Факт 024 (C-139):* бренд — лише логотип; редагування favicon в адмінці відкладено (favicon — код Client). «Мови» —
  `/admin/languages`: owner керує, admin бачить, editor не бачить. «Вийти» — іконка в рядку акаунта. «Переглянути
  сайт» і мова адмінки — у верхній панелі на desktop і внизу drawer на мобільному, не у футері сайдбара (погоджено
  автором 2026-12-19).
- **C-131. Статичні сторінки: адреса й ключ.** Контент сторінки прив'язаний до ключа з `cms.content.ts` (`cms_pages.key`,
  далі — `id`), не до URL. Змінити адресу (`path`) або назву (`label`) — правка коду, контент лишається; redirect зі
  старої адреси — 021. Змінити **ключ** (перенести контент на новий) — команда CLI розробника в 016, не адмінка.
  Soft delete сторінок-сиріт (C-34) — не у V1: список Pages лишає позначку «Не оголошена в cms.content.ts».

### Зафіксовано перед реалізацією 015 (2026-12-12, рішення автора)

- **C-132. Client-first.** Адмінку створюємо для клієнта — власника бізнесу, менеджера, редактора без технічного
  досвіду, — а не для розробника. Інтерфейс зрозумілий із першого використання; технічна коректність, архітектура й
  зелені тести не компенсують незручний UX. Не додаємо функції лише заради паритету з іншими CMS. Правила — §5
  «UX (Client-first)»; перевірка — частина `/epic-review` (review-spec, розділ UX).
- **C-133. Users & Access (015).** Керує лише owner (`users.manage`). Ролі — owner / admin / editor (C-16).
  Запрошення — **одноразове посилання без SMTP**: окрема таблиця `cms_invitations` (хеш токена, строк 7 днів), токен
  лише у fragment URL (`/admin/invite#…`), посилання копіює owner і передає сам. Supabase Auth — єдина система
  автентифікації; власні токени — лише для запрошень у CMS. Членство `cms_users.status`: `pending → active ⇄ disabled`;
  привілеї має лише `active`. Прийняття запрошення дає `pending`; доступ відкриває owner, вводячи **шестизначний
  код** з екрана очікування людини (код — прив'язка «ця людина ↔ це членство», не доказ володіння поштою).
  Видалення членства не видаляє Auth-акаунт; Auth ban не використовується. Свій рядок змінювати не можна; ≥ 1
  активний owner — інваріант БД. Події Activity про користувачів бачить лише owner. Лічильник запитів, що очікують,
  — на пункті «Користувачі»; окремих сповіщень немає. Деталі — `docs/implementation/015-users.md`.
- **C-134. Спільний Supabase Auth.** CMS не обходить політику підтвердження email Client Project, не входить у чужі
  акаунти й не змінює паролі існуючих користувачів. Існуючий Auth-акаунт приймає запрошення лише входом **власним**
  паролем. Новий акаунт створюється при прийнятті (`auth.admin.createUser`) лише в режимі за замовчуванням, коли Auth
  проєкту обслуговує тільки CMS (`cms.config.ts` `auth.siteAccounts: false`): email позначається підтвердженим
  запрошенням власника (`app_metadata.cms_invited`). Якщо сайт має власні акаунти відвідувачів
  (`auth.siteAccounts: true`), CMS не створює акаунтів: людина спершу реєструється на сайті за його правилами,
  потім приймає запрошення існуючим акаунтом. Deployment contract — guide і 016 `doctor`.
- **C-135. Права на налаштування (закриває D-46, D-58).** Користувачі — лише owner. Налаштування сайту — owner і
  admin (`settings.update`); editor пункту «Налаштування» не бачить (публічне читання settings сайтом не змінюється).
  Мови — керує owner (`languages.manage`, C-129). Налаштування без ревізій: значущі зміни пишуться в Activity.
- **C-136. Декомпозиція старого 015 (2026-12-12).** 015 — Users & Access Management; 023 — Account & Authentication
  UX; 024 — Admin Navigation & Site Settings; 025 — Maintenance & Site Availability; SEO — 021; Dashboard — 022;
  System і перейменування ключа сторінки — 016. Порядок: 015 → 023 → 024 → 025 → 021 → 022 → 017 → 016.
  Recovery пароля (023): A — стандартний recovery Supabase лише коли email налаштовано; C — runbook розробника для
  останнього owner. Скидання пароля іншому користувачу власником — не реалізується.

### Зафіксовано перед реалізацією 023 (2026-12-18, рішення автора)

- **C-137. Account & Auth UX (023).** Ім'я користувача живе лише в `cms_users.display_name` і змінюється RPC
  `cms_my_name_set` тільки для **активного** членства (виняток із C-133 «свій рядок змінювати не можна»: роль і
  статус — як раніше, ім'я — можна). Activity імені не пише (історія тримає `actor_id` + знімок email). Пароль
  змінюється власною сесією: поточний пароль перевіряє окремий тимчасовий клієнт без збереження сесії, потім
  `updateUser` з нативним `current_password`; service role для власного пароля не використовується. Новий пароль
  скрізь, де він задається (акаунт, invite, recovery), вводиться двічі; мінімум 8 символів лише для нових паролів.
  Акаунт — елемент у футері сайдбара, сторінка `/admin/account`. Завершення сесії вирішує один координатор
  (`useAdminSessionEnd`) за ідентичністю `user.id`, а не за типом події SDK; хости редактора (Edit Mode,
  `EntryDialog`) з незбереженою роботою ставлять рушій на паузу й показують повторний вхід на місці. Акаунт вкладки
  координатор запам'ятовує при монтуванні, а не читає з живого знімка сесії: збій або гонка оновлення не робить
  його «іншим акаунтом»; продовження — лише після свіжого читання сесії й членства. Поки вкладка адмінки відкрита,
  клієнт сесії CMS не відправляє запит до PostgREST / Storage / зміни пароля з токеном іншого акаунта чи recovery-сесії
  (fetch-guard `session-guard.ts`; діє лише коли браузерний клієнт створила CMS — guide, `siteAccounts`). Ім'я без
  bidi-керування й невидимих імен — тригер `cms_users_display_name_guard` і те саме правило на сторінці. Відмова
  JWT — окремий код `auth_rejected` (не `permission_denied`). Деталі — `docs/implementation/023-account.md`.
- **C-138. Recovery пароля (закриває Q-1 з 015).** A + C. A — стандартний recovery Supabase Auth через Custom SMTP
  проєкту, без коду провайдера пошти в Core; вмикається явним runtime-прапорцем `NUXT_PUBLIC_CMS_PASSWORD_RECOVERY`
  (за замовчуванням вимкнено, без фіктивного «лист надіслано»). Стандартний PKCE з автообміном коду SDK; Auth-опції
  браузерного клієнта (flow, `detectSessionInUrl`, автооновлення) — стандартні, CMS задає лише `cookieOptions.secure`
  і обгортку `fetch` (fetch-guard, C-137). Форма нового пароля — лише для сесії, створеної листом (AMR `recovery`);
  після успіху — вихід і вхід з новим паролем. Recovery-сесія не має прав CMS: `cms_can()` для неї `false` (усі RLS,
  Storage, RPC через неї), `cms_my_*` відмовляють; сервер Nuxt і адмінка не вважають її входом (R-28). Обмеження
  стосується лише AMR `recovery`, інших способів входу сайту не зачіпає. Відкрита форма тримає Web Lock (без нього —
  мітку в localStorage з `session_id` і часом), щоб вхід у сусідній вкладці не обірвав її; це координація екранів, не
  межа безпеки. C — runbook розробника для останнього owner (`docs/guides/users-and-access.md`).
  Deployment contract Auth (require current password, secure password change, мінімальна довжина, SMTP, Redirect
  URL, сумісність із сайтом при `siteAccounts: true`) — у тому ж guide.
- **C-139. Сторінка «Налаштування» й навігація (024).** Макет рядковий: назва розділу ліворуч, поля праворуч,
  роздільники, без карток; на телефоні одна колонка. «Вийти» — іконка в рядку акаунта; з незбереженими змінами —
  питання, зміни відкидаються лише після успішного виходу. Соцмережі — Instagram, Facebook, YouTube, TikTok, Telegram;
  одна адреса на мережу; лише `https` на домені мережі (CHECK у БД, той самий шаблон у формі); без перекладу й
  порядку. Адреса — одне багаторядкове поле, перекладається як назва сайту. «Мови» — owner керує, admin бачить,
  editor не бачить (так само посилання з «Текстів»). Збереження — одна RPC `cms_site_settings_save` у транзакції
  над `revision` форми: будь-яка зміна полів форми (і їхніх перекладів) після відкриття блокує запис застарілого стану
  («Завантажити актуальні» з підтвердженням); аналітика й maintenance (025) — окремі прямі колонки, revision не
  змінюють. Прямий запис полів форми закрито. Favicon в адмінці не редагується (відкладено); поле `favicon` у
  `useSiteSettings()` лишається. Заявки називають сторінку `label` з `cms.content.ts`, fallback — назва з адреси.
  Аналітика без Measurement ID — розділ прихований. Деталі — `docs/implementation/024-navigation-settings.md`.

### Зафіксовано перед реалізацією 025 (2026-12-22, рішення автора)

- **C-140. Maintenance & Site Availability (025).**
  - **Хто бачить сайт.** `cms_site_settings.maintenance_mode` закриває сайт для всіх, крім активних членів CMS.
    Pending, disabled, recovery-сесія й акаунти сайту без членства — відвідувачі.
  - **Хто керує.** Owner і admin через наявне `settings.update`; нових permissions і таблиць немає. Дія миттєва,
    поза формою Налаштувань, з підтвердженням і закриття, і відкриття.
  - **UI.** Останній розділ «Доступ для відвідувачів» (*Visitor access*). Перегляд «Що побачать відвідувачі» —
    маршрут для активного члена, збережені settings, 200, `private, no-store`, noindex. Постійна смуга в
    `AdminShell` (кнопка відкриття для owner / admin) і позначка «Сайт закрито» в тулбарі Edit Mode. На публічному
    сайті Core HTML не вставляє.
  - **Gate.** Nitro middleware Core пропускає `/admin/**`, `/api/**`, assets за маніфестом збірки (`/_nuxt/`, точні
    файли `public/`), `robots.txt`, `/.well-known/**`. Решті — 503 + `Retry-After: 3600` + `no-store`, без noindex.
    Сторінку сайту renderer рендерить лише активному члену; відсутній `robots.txt` / файл `/.well-known/…` — простий
    404 (`text/plain`, без HTML сайту); під `/admin` відповідають лише маршрути Core (*доповнено після рев'ю 025*).
    Префікси порівнюються з адресою як надісланою, без декодування. Винятки Client (webhooks і callbacks поза `/api`)
    — через hook `cms:maintenance:request`.
  - **Сторінка.** Самодостатній HTML без JS: логотип, завжди видима назва, заголовок, телефон, email, соцмережі,
    вхід для команди; без адреси й аналітики.
  - **Мова й тексти.** Мова: hook Client → префікс активної мови → дефолтна мова сайту. Тексти: `maintenance.texts`
    у `cms.config.ts` (server-only шаблон) → словник Core (uk, en) → тексти дефолтної мови → `en` + warning.
  - **Прапорець.** Кеш процесу 10 с; потім актуальне читання з очікуванням і single-flight (`inflight` очищається
    після будь-якого результату), таймаут ~1,5 с. При збої діє останнє успішне значення до 60 с, без нього — fail-open;
    наступне читання після збою — через 10 с.
  - **Членство.** Стандартний `getAuthUser` + `cms_my_access`, без кешу між запитами. Помилка перевірки при
    увімкненому режимі → 503.
  - **Кеш відповідей.** HTML, payload і `Set-Cookie` члена під maintenance не потрапляють у спільний кеш.
  - **Форми.** CMS Forms закриті для всіх: перевірка в `cms_form_submit` після ідемпотентності й до лімітів, статус
    `maintenance`. Повтор збереженої заявки — `ok`. Операції, розпочаті до закриття, можуть завершитися.
  - **Відкриті вкладки.** Стан передається `event.context` → `useState` запиту. Член команди (стан від сервера):
    зміна path — повне завантаження (`navigateTo(…, { external: true })`); зміна лише query чи hash лишається в SPA
    (пошук, пагінація, фільтри сайту), членство до наступної зміни path повторно не перевіряється. Вкладка
    відвідувача: зміна path або query — anon-перевірка прапорця не частіше ніж раз на 15 с, закрито → повне
    завантаження. На `swr` / `cache`-сторінках стану члена немає (спільний кеш) — там вкладка члена поводиться як
    вкладка відвідувача. На гідратації, під `/admin` і при зміні лише hash нічого не відбувається; polling немає.
    *Змінено після аудиту 025:* раніше член перезавантажував сторінку й на зміну query.
  - **Обмеження.** Публічні RPC / Storage лишаються доступними. ISR, prerender і CDN-кеш HTML — обмеження guide.
  - Деталі — `docs/implementation/025-maintenance.md`.

---

## 3. Стан проекту

### Зроблено

| Епік | Що є | Запис |
| --- | --- | --- |
| 001 | Nuxt Layer + внутрішній Module, `cms.config.ts`, `#cms/config`, `useCms()`, playground | [001](./implementation/001-foundation.md) |
| 002 | `SettingsRepository.get()`, `useSiteSettings()`, `cms_site_settings`, RLS select, `CmsDataError`, lazy anon-клієнт | [002](./implementation/002-data-layer-site-settings.md) |
| 003 | `auth.users` → `cms_users`, login, сесія в cookie, статична `can()` + `cms_can()`, middleware на `/admin` і `/admin/edit` | [003](./implementation/003-auth.md) |
| 004a | Токени й `Admin*` компоненти під `.cms-admin`, login | [004a](./implementation/004a-admin-ui-foundation.md) |
| 004b | Admin shell із сайдбаром, Settings → General пише через `SettingsRepository.update()` + RLS `cms_can('settings.update')` | [004b](./implementation/004b-admin-shell-settings.md) |
| 004c | Admin i18n без `@nuxtjs/i18n` (C-36), public bundle без vue-i18n / vee-validate / admin CSS, `typecheck` / `lint` / `@nuxt/test-utils`, тест синхронності прав TS ↔ SQL, `package.json` під публічний npm | [004c](./implementation/004c-alignment.md) |
| 005 | `cms_pages` + `cms_page_published` (документ на page × locale, select-only RLS), `PagesRepository.getByKey()`, `useCmsPage()`, `defaultLocale` у config, generated types, pgTAP smoke-тест | [005](./implementation/005-pages.md) |
| 006 | `CmsText`, `CmsRichText` (renderer без Tiptap / `v-html`), `CmsLink`, `CmsButton`, `CmsImage` (src до 009); allow-list `href`; типи `nuxt-cms-core/types`; `npm run check:bundle` | [006](./implementation/006-primitives.md) |
| 007 | `cms_page_draft`, `cms_page_revisions`, `cms_page_locks`, домен `cms_locale`; RPC save draft / publish / restore / lock; право `pages.unlock`; методи `PagesRepository`; pgTAP на атомарність і lock | [007](./implementation/007-draft-publish.md) |
| 008 | Edit Mode `/admin/edit/[...path]` на сторінці Client з layout; Editor Engine (Draft, dirty, Undo, validation, Lock); Overlay Layer; editable-гілки primitives + `CmsCollection`, `CmsOptional`, `CmsBackground`; rich text на Tiptap; Save / Publish / History / Lock UI; лендинг «Luminary» у playground | [008](./implementation/008-edit-mode.md) |
| 009 | `cms_media` + бакет `cms-media`, Storage Adapter, `MediaRepository`; `CmsImage` / `CmsBackground` на `CmsImageValue`; читання сторінки з media одним RPC; `/admin/media`, Media Picker, Settings → Бренд; права `media.*` | [009](./implementation/009-media.md) |
| 010b | Реєстр полів сторінки; «Тексти сайту» (`cms.texts.ts`, `useCmsText`, `cms_site_texts`); екран «Тексти» з перекладом у чернетку, «Опублікувати переклад» і ↗ на поле | [010b](./implementation/010b-texts.md) |
| 010 | `cms_languages` + Settings → Мови; переклад сторінки як мапа листів над базою (C-78) і читання з fallback одним RPC; перемикач мов і режим перекладу в Edit Mode; link-резолвер Client; `useCmsLocale` / `useCmsLanguages`; hreflang-дані; `site_name` по мовах; право `languages.manage` (зміну мови за замовчуванням прибрано в 010d) | [010](./implementation/010-localization.md) |
| 010d | Мова оригіналу незмінна (тригери, без конвертації); стабільні id колекцій із коду; «Тексти» пишуть оригінал і переклади в ті самі чернетки одним RPC, публікують вибрані сторінки з перевіркою версії; page-mutex `FOR NO KEY UPDATE`; конкурентні pgTAP через dblink | [010d](./implementation/010d-simplify.md) |
| 011 | Форми з `cms.forms.ts`, `useCmsForm`, перший server route Core (`/api/cms/forms/[key]`) із secret-ключем; `cms_form_submit` з ідемпотентністю й лімітами; права `forms.*`; адмінка «Заявки» (інбокс, деталі, керування формами, CSV); мобільна адмінка; *доповнення C-97:* хук `cms:forms:submitted` | [011](./implementation/011-forms.md) |
| 012 | `cms_activity` + запис у RPC і тригерах, право `activity.view`; екран `/admin/activity` (категорії, дні, keyset, SSR без hydration mismatch); перехід у History з підсвіченою або підвантаженою версією; прибрано `revisions.base` | [012](./implementation/012-activity.md) |
| 013 | GA4 + Data API: `/api/cms/analytics/overview` (service account у server env, кеш 15 хв, stale), `/admin/analytics` (KPI, графік Chart.js, Top pages, джерела, пристрої, країни), заявки з Core; public tracking `cms-analytics.client.ts` (одна перевірка `canTrack`, ручні `page_view`, `/admin` / staff / `exclude`), `useCmsAnalytics().setConsent`; `analytics_enabled` (лише owner), права `analytics.view` / `analytics.manage` | [013](./implementation/013-analytics.md) |
| 014 | `cms_documents` як спільна identity, `cms_entries` + адреси й RPC; типи записів у `cms.content.ts`; розділи Pages і Content; Edit Mode записів і діалог Content з формою зі схеми; `useCmsEntry` / `useCmsEntries`, `<CmsEntries>` (Automatic / Manual); Archive, ручний порядок; Media usage і Activity записів | [014](./implementation/014-content.md) |

### Drift код ↔ план

Відкритого drift немає: усе, що було тут, закрито в 004c.

### Відкладено (TODO)

Що свідомо пропущено в закритих епіках. Тут — єдиний список, щоб нічого не загубилось: записи
епіків посилаються сюди. Пункт закривається, коли його беруть у план епіку з колонки «Куди».

| Що | Звідки | Чому відкладено | Куди |
| --- | --- | --- | --- |
| Правки UI Edit Mode за відгуком автора | 008 | Перша версія UI, автор тестує наживо | 008b |
| Жорсткий `maxLength` (зараз лише блокує Publish, C-58) | 008 | М'який ліміт достатній для першої версії | 008b |
| Порожні атрибути `<html lang>` (`/blog`, `/about`) і `dir` (`/ar`) на публічних сторінках | 020 (фінальна перевірка) | Помічено під час браузерної перевірки, поза scope 020; не досліджувалось (Core чи playground) | Окрема перевірка |
| Device preview (мобільна ширина) | 008 | Без iframe медіа-запити не перемикаються чесно | 008b, якщо з'явиться iframe |
| Серверна перевірка файлів: magic bytes, SVG за allow-list (зараз SVG чиститься лише в браузері, API її обходить) | 009 | Upload іде напряму в Storage (C-71, C-75); server-only клієнт з'явився в 011, але вкладень форм немає | Разом із вкладеннями форм або server upload — за потребою |
| Подвійний «Leave site?» браузера при виході з «Текстів» з незбереженим текстом (на сторінку входу ведуть дві навігації: дія координатора й `leave()`) | 023 (помічено в 024) | Існувало до 024; окремий техборг за рішенням автора, 024 не розширюємо | Наступний епік, що торкається виходу |
| Нестабільний pgTAP `cms_forms_concurrency.test.sql` (rate limit форм: тести 7–8 один раз дали `ok` / 3 замість `rate_limited` / 2, повтор — PASS) | 011 (помічено в 024) | Не відтворюється стабільно, код 024 не торкається; окремий техборг за рішенням автора | Дослідити окремо (вікно часу / порядок у concurrency-тесті) |
| Replace одразу видаляє старий файл: HTML у публічному кеші покаже биту картинку до інвалідації | 009 | Публічного кешу ще немає (C-11), техборг за рішенням автора | 016 (разом з ISR / SWR) |
| Ресайз / WebP / `@nuxt/image` | 009 | Залежить від хостингу (C-73, R-09) | 016 |
| Документи й відео в медіатеці, таби Documents / Videos з макета | 009 | Немає споживача (C-75) | За потребою |
| Caption у `CmsImageValue` | 009 | Немає споживача (C-74) | За потребою, адитивно |
| Private files / signed URLs | 009 | Потрібні вкладенням форм; вкладення в 011 не робили (anti-scope) | Разом із вкладеннями форм — за потребою |
| Фізичне прибирання soft-deleted і невикористаних файлів | 009 | Revisions можуть посилатися на `mediaId` | 016 (System, C-136) |
| Людські назви місць у «Використовується» (зараз — ключ сторінки) | 009 | `fieldLabel` живе в коді Client | Після 015 (Pages list) |
| Пагінація медіатеки | 009 | Бібліотека V1 невелика | Коли знадобиться |
| `<link rel="icon">` з Brand автоматично в Core | 009 | Не у V1, разом із редагуванням favicon (C-139) | Поза V1 |
| Редагування favicon в адмінці | 024 (C-139) | Відкладено: формат ICO медіатека не приймає, дія рідкісна; favicon — код Client | За потребою |
| AI-переклад / кнопка «Translate» у полі (зараз панель показує оригінал) | 010 | Anti-scope 010 | Поза V1 |
| Мова URL без префікса ≠ мова оригіналу | 010d | Немає бізнес-вимоги; маршрутизація — Client (C-87) | За потребою, адитивно |
| Застарілі переклади: hash оригіналу, «Оригінал змінився — перевірте переклад» | 010d | 010c (C-125): лише перевірка оригіналу під час імпорту, без hash у БД | За потребою |
| Сповіщення про нові заявки (email, Telegram, CRM) | 011 | Бізнес-логіка сайту, не Core (C-97) | Client Project через `cms:forms:submitted` |
| Режими адреси відвідувача для інших платформ (Netlify тощо) і перевірка peer за списком адрес Cloudflare | 011 | Зараз для них — `none` або явний `proxy[:N]` / `cloudflare` (C-91) | 016 (deploy) |
| Ліміти форм, які налаштовує сайт; бакет на IPv6 /48 | 011 | Мінімальний варіант X-11: ризик стелі задокументовано, перша відмова логується | За потребою |
| Вкладення у формах | 011 | Приватне сховище, перевірка файлів, життєвий цикл | За потребою |
| UTM / referrer у заявці | 011 | Потребує зберігання на клієнті й згоди | За потребою |
| Автоматична реєстрація розміщень форм (через Edit Mode) | 011 | «Надходили зі сторінок» за заявками достатньо | За потребою |
| ~~Справжні назви сторінок в адмінці (замість назви з адреси)~~ | 011 | Закрито в 024: Заявки — `label` з `cms.content.ts` | — |
| Перехід «Редагувати тексти форми» на екран «Тексти» | 011 | «Тексти» не відкриваються на групі конкретної форми | За потребою |
| Строк зберігання заявок (автовидалення) | 011 | Є ручне видалення (C-94); політика залежить від сайту, описана в README | За потребою |
| ~~Сторінка з'являється на «Текстах» лише після відкриття в редакторі~~ | 010b / 010d | Закрито в 010c-2 (C-123): виявлення полів у фоні | — |
| Інші тексти settings по мовах (SEO, Social) | 010 | Таких полів ще немає | 021 (SEO); соцмережі — посилання без перекладу (C-130) |
| Структура меню (порядок, пункти) з адмінки | 010b | Підписи вже — тексти сайту; структура — код Client | Не у V1 (C-130) |
| ~~Тексти сайту для прихованої мови в Edit Mode~~ | 010b | Закрито в 010c-1 (C-120): Edit Mode читає робочий стан з `pages.edit` | — |
| Rich text у «Текстах сайту» | 010b | Лише прості тексти (C-85) | За потребою |
| ~~Тексти сайту в Activity~~ | 012 | Закрито в 010c (C-96): Publish / Restore групи — подія; збереження на blur подій не пише | — |
| Строк зберігання Activity (автоочищення) | 012 | Тисячі подій на рік; pg_cron був би першим розширенням пакета | За потребою |
| Попередній перегляд і порівняння версій у History | 012 | Diff не робили (C-96); логічне місце — History, не Activity | За потребою |
| CSV-експорт заявок в Activity | 012 | Збирає браузер, серверної точки для чесного запису немає | Разом із server-side експортом |
| Автор публікації в History | 012 | Видно в Activity; History показує лише дату | За потребою |
| Події Activity від користувачів | 012 | Сутностей ще немає; `entity_type` — текст, формат адитивний (записи — 014, C-96) | Зроблено в 015: `entity_type = 'user'`, категорія «Користувачі», лише owner (C-133) |
| Cookie consent / CMP для tracking аналітики | C-116 | Core дає лише `setConsent`; банер — сайт | Окремий епік |
| Live-вимкнення аналітики у відкритих вкладках | C-117 | Діє з наступного завантаження сторінки | За потребою |
| Заявки на графіку Analytics (по днях) | C-118 | Потрібен RPC з групуванням | За потребою |
| `hostName`-фільтр звітів GA4, Workload Identity Federation замість ключа | C-114 | Тег вантажиться лише в production; ключ — у server env | За потребою |
| Назви записів Content у Top pages, об'єднання мовних версій сторінок | C-118 | Лише точний збіг шляху сторінки | За потребою |
| Прибирання старих подій і бакетів лімітів від конкурентних pgTAP-тестів до 014 (нові прогони нічого не лишають) | 012 / 014 | Видаляти лише за точними id, за згодою автора | Окрема мала задача |
| Політика зберігання / видалення / анонімізації `actor_email` в Activity (R-21) | 012 | V1 зберігає знімок безстроково, також після видалення користувача | Перед сайтами з юридичними вимогами до персональних даних |
| Аудит `EXECUTE` старих внутрішніх SQL-функцій для `service_role` (нові функції 012 його відкликають, старі — ні) | 012 рев'ю | `BYPASSRLS` не робить зайві `EXECUTE` автоматично безпечними; перевизначення старих RPC зараз ризикованіше за користь | Security hardening |
| Заголовки SVG у hosted Supabase Storage (CSP, `nosniff`, `Content-Disposition`) | Аудит 006–012 (F-06) | Локально (`storage-api v1.69.0`) захисних заголовків немає; хмарного проєкту ще немає | 016, разом із першим хмарним проєктом; від результату залежить пріоритет серверної перевірки SVG |
| Smoke-тест пакета з tarball: `npm pack` → чистий Nuxt 4 проєкт → `dev`, `build`, `typecheck` Client, `check:bundle`, логін, сабміт форми | Аудит 001–005 (F-06) | Playground підключає Core symlink-ом, тож сценарій «Core у `node_modules`» (зокрема `exports` на `.ts`) ще не перевірявся. Перебудовувати exports без доказу проблеми не варто | 016, перед першим publish |
| Redirects і історія slug записів | 014 | Стара адреса — 404 (C-105); окрема таблиця додається без міграції даних | За потребою |
| Права на рівні типу записів (`require_slug` на сервері) | 014 | V1 — спільні `pages.*` (C-102); реєстр схем у БД є з 010c (C-121) | За потребою |
| Фільтри записів за полями, категорії, relations | 014 | Немає споживача; пошук — лише за назвою | За потребою |
| ~~Записи в «Текстах» і CSV-перекладі~~ | 014 | Зроблено в 010c-3 / 010c-4 (C-119) | — |
| Перейменування `cms_page_*` / `page_id` → document | 014 | Механічна зміна ~20 функцій без функціональної користі (C-100) | Перед першим npm-publish |
| Інші типи полів форми Content: файл / документ, галерея, теги (вільні значення), колір, лише час, повторюваний список / група, зв'язок з іншим записом | 014 (C-103) | V1 — 16 типів; розширення форми зупинено автором | За потребою, адитивно |
| Властивості полів: `pattern`, умовна видимість, розділи / групи | 014 (C-103) | Ширина, `default`, `placeholder` є | За потребою |
| Точка розширення «власне поле» (`type: 'custom'`, компонент Client з контрактом `value` / `issue` / `readonly`) | 014 (C-103) | `editor` прибрано; форма — лише зі схеми, щоб Client не ламав стилі й validation адмінки | Коли з'явиться поле, якого схема не виражає |
| Підписи обмежень завантаження в полі зображення (розмір, формати) | 014 (C-103) | Макет показує 10 MB; реальний ліміт — з медіа, підпис не додано (рішення автора) | Разом з `file` |
| Еволюція схеми полів: перейменоване / видалене поле лишає дані в документах; змінений тип показує поле порожнім і перезапише значення | 014 (C-103) | Інструментів міграції вмісту немає | За потребою |
| Захист файлів старих ревізій: Restore версії з видаленим файлом показує зображення з коду | 014 | Ревізії не вважаються використанням (C-72) | За потребою |
| Клік по запису у вибірці на сторінці відкриває його редактор | 014 | Вибірка — поле сторінки; запис відкривається з Pages / Content | За потребою |
| Дата першої публікації запису в Edit Mode (`firstPublishedAt` у прив'язці — null) | 014 | Editable-читання її не повертає; на сайті є | За потребою |
| Lock-банер і підтвердження виходу кажуть «сторінка» також для запису в діалозі Content | 014 | Тексти спільні з Edit Mode | За потребою |
| Назви сторінок з `cms.content.ts` (`label`) у «Текстах» і Activity | 014 | Зараз там ключ / шлях сторінки | За потребою |
| Slug-и перекладів у прихованих мовах видно anon через REST (`cms_entry_slugs`), без вмісту | 014 рев'ю (X-1) | Публічні метадані без контенту допустимі; RLS не ускладнюємо | За потребою |
| «Відкинути зміни» в Edit Mode і Content: видалити збережену чернетку й повернутись до опублікованої версії | 014 | *У 020 зроблено `cms_item_discard` (усі мови айтема) і кнопку «Повернути як на сайті» в «Текстах» (owner / admin).* В Edit Mode і Content кнопки немає: там лише Publish або Restore з History | Після 014, за потребою |
| Масове видалення записів (вибір рядків), кошик і відновлення | 014 (C-108) | V1: одиночне видалення з вікна редагування з підтвердженням | За потребою (багато сміття) |
| Індикатор перекладених мов у списку записів | 014 (C-111) | Повноту перекладу знає лише клієнт (схема полів). *Публікацію всіх мов однією дією зроблено в 020 (C-126).* | Після 014 |
| Жорстке блокування публікації за неперекладене (налаштування сайту) | 014 (C-111) | *Замінено в 020 (C-127):* нові пропуски й перша публікація запису без перекладу блокуються завжди; налаштування для старих пропусків — за потребою | За потребою |
| Банер «Запис знято з сайту» з кнопкою у вікні редагування | 014 (C-109) | Статус «Чернетка» і «Опублікувати» вже пояснюють | За потребою |
| Перемикання мови в Edit Mode сторінок і записів з маршрутом без запитання про збереження | 014 | Там мова міняється через URL (`EditorRoot`); у модалці вже тихе збереження | За потребою |
| «Є незбережені зміни» одразу після відкриття сторінки без рядка (About) | 014 | Повідомив автор; на ізольованому стеку й робочих даних не відтворилось, потрібні кроки автора | Відкрите питання |
| Запрошення поштою як додатковий спосіб (до посилання 015) | 023 (C-138) | Recovery вже використовує SMTP Auth, але запрошення 015 від пошти не залежать | За потребою |
| Листи з форм і сповіщення власнику (напр. про нові заявки) | 023 (C-138) | Auth SMTP — не API для довільних листів; потрібна окрема архітектура доставки (C-97). Той самий провайдер (Resend) можна буде використати окремим ключем; без SDK і UI налаштування SMTP у 023 | За потребою |
| Брендовані / локалізовані шаблони Auth-листів | 023 (C-138) | Шаблон «Reset password» Supabase не змінюємо | За потребою |
| Делегування recovery сайту при `siteAccounts: true` | 023 (C-138) | Зараз або recovery CMS, або recovery сайту за контрактом guide | За потребою |
| Telegram-сповіщення; Telegram як канал відновлення | 023 | Потребує прив'язки акаунта | За потребою |
| CLI аварійного відновлення доступу (замість ручного runbook C) | 023 (C-138) | Runbook C достатній для V1 | 016 |
| Захист незбережених змін у звичайних формах адмінки при завершенні сесії | 023 (C-137) | Закрито для «Налаштувань» у 024 (`useAdminUnsavedGuard`); інші форми — за потребою | За потребою |
| Перевірки 023 на hosted Supabase: «Require current password», «Secure password change», мінімальна довжина, відкликання сесій `updateUserById` (runbook C), Custom SMTP і реальна доставка листа через Resend, Redirect URL `/admin/recovery` на домені сайту, сумісність із Auth сайту при `siteAccounts: true` | 023 (C-137, C-138, R-27) | Хмарного проєкту ще немає; локально перевірено на ізольованому стеку (GoTrue v2.195, Mailpit). Чек-лист — guide «Deployment contract» | 016, перед першим клієнтським запуском |
| Загальний UX writing pass старих екранів: «Тексти» («Повернути текст із коду» → «Відновити початковий текст», «Повернути як на сайті» → «Відновити опубліковані тексти», «Зберегти зміни на сайті» → «Опублікувати зміни»; «адмінка старша за сайт», «проблема, яку адмінка не може назвати» в імпорті), статус тулбара «Є незбережені зміни», рядок «Ви увійшли як…» на «Огляді»; термінологія старих екранів — «Email» → «Електронна пошта» (редактор, форми, заявки, пошук), «адмінка» → «CMS», «людина» → «користувач»; узгодити англійські тексти | 023 (рев'ю текстів) | Ключі 008 / 011 / 020 з широким впливом на інструкції й тести; у 023 змінено екрани акаунта, входу, відновлення, запрошень і доступу, діалоги «Відхилити» / «Призупинити» / «Прибрати доступ», «Не збережено» і «Редагувати на сайті» | Окремий UX-прохід |

---

## 4. Фази та епіки V1

```
Фаза 0  Foundation        001 → 002 → 003 → 004a → 004b → 004c
Фаза 1  Content core      005 Pages → 006 Primitives → 007 Draft/Publish → 008 Edit Mode → 009 Media
Фаза 2  Мультимовність    010 Localization
Фаза 3  Operations        011 Forms → 012 Activity → 013 Analytics
Фаза 4  Business + Admin  014 Pages / Content → 015 Users & Access → 023 Account & Auth UX
                          → 024 Navigation & Settings → 025 Maintenance → 021 SEO → 022 Dashboard
                          → 017 Custom Admin Extensions
Фаза 5  Distribution      016 CLI / Updates / Deploy / Publishing
```

Чому так: без Auth немає безпечного запису; без репозиторію Pages немає чого редагувати;
без Draft/Publish Edit Mode писав би в Published (заборонено); один locale має пройти
read → draft → edit → publish до локалізації; Collections повторюють патерн, уже
відпрацьований на Pages; CLI автоматизує процес, який уже стабільний.

Формат епіку: **ціль · будуємо · anti-scope · залежності · блокуючі рішення · джерела**.
Епіки 001–004b закрито до появи цього формату. Їх тут немає: що зроблено і з яких блоків
архітектурної доки, записано в `docs/implementation/00N-*.md` (рядок «Джерела»).
«Блокуючі рішення» — ID з реєстру §6, їх закривають **до** плану епіку.

---

### 004c — Alignment (вирівнювання перед 005)

`done` · Фаза 0 · [запис](./implementation/004c-alignment.md)

- **Ціль.** Привести код і правила до канонічних рішень, щоб 005 стартував з чистої бази.
- **Будуємо.**
  - `project.mdc`: прибрати Tailwind, узгодити з C-23.
  - Ізоляція i18n адмінки (C-25): префікс ключів, без злиття з locales Client, i18n-плагін
    не в public chunk.
  - Перевірка public bundle: `vee-validate`, vue-i18n, admin CSS відсутні в public chunk.
  - Скрипти `typecheck` / `lint`, `@nuxt/test-utils`.
  - Тест синхронності `permissions.ts` ↔ `cms_can()`.
  - `package.json` готовий до публічного npm: без `private`, `bin` — заготовка під 016
    (без самого publish).
- **Anti-scope.** Нові фічі, рефакторинг робочого коду «для стилю», CI-пайплайн (016),
  повна автоматизація bundle-перевірки (006).
- **Блокуючі рішення.** D-01 → C-36, D-54 → C-37 (закрито).
- **Джерела.** §3, §9, §33; Б4, Б17, Б18, Б20 §45.

### 005 — Pages як content entity (published read)

`done` · Фаза 1 · [запис](./implementation/005-pages.md)

- **Ціль.** Перша контентна сутність із публічним читанням, як 002 для settings.
- **Будуємо.** Таблиці `cms_pages` + `cms_page_published` (C-41) і `PagesRepository` лише з read-методами (`getByKey` за C-43;
  `getAll` — лише зі споживачем); playground-сторінка рендерить published контент **одним** запитом;
  generated Supabase types; smoke-тест міграцій.
- **Anti-scope.** Draft, Revisions, Edit Mode, локалізація UI, колекції, SEO-сутності «на
  майбутнє», generic CRUD.
- **Залежності.** 002, 003.
- **Блокуючі рішення.** D-02 → C-41, D-03 → C-42, D-04 / D-05 → C-43 (закрито). Storage model вибирається **з урахуванням**
  007 (де живе Draft, C-06) і 010 (locale-ключ), щоб не робити міграцію даних пізніше.
- **Джерела.** §6–7, §12, §15; Б5, Б12; DB v1 → Pages.

### 006 — CMS Primitives, тільки Public Runtime

`done` · Фаза 1 · [запис](./implementation/006-primitives.md)

- **Ціль.** Playground виглядає як справжній сайт з editable-контрактом ще до редактора.
- **Будуємо.** `CmsText`, `CmsImage` (URL/placeholder до 009), `CmsButton`, `CmsLink`,
  `CmsRichText` як renderer без Tiptap. Легкі render-компоненти, жодного editor/admin import.
  `runtime.css` (не знадобився — C-23). Автоматична перевірка public bundle (скрипт).
  `CmsOptional` / `CmsCollection` — лише якщо є конкретний споживач на playground.
- **Anti-scope.** Tiptap, toolbar, hover/selection, Media Picker, `v-model`-контракт, generic `CmsField`.
- **Залежності.** 005.
- **Блокуючі рішення.** D-06 → C-47, D-07 → C-49, D-08 → C-48 (закрито).
  C-48 не закриває D-60: адреса поля не залежить від того, чи поле
  перекладається.
- **Джерела.** §8–9; Б3 §3, §5, §31; Б4; Б17.

### 007 — Draft / Publish / Revisions (дані)

`done` · Фаза 1 · [запис](./implementation/007-draft-publish.md)

- **Ціль.** Контракт даних і атомарний Publish до появи UI редактора.
- **Будуємо.** Editor State (ще не тут) / Saved Draft / Published / Revision як різні поняття;
  `saveDraft` / `getDraft` / `publish` у `PagesRepository`; Publish як Postgres-функція:
  permission → серверна validation → revision snapshot → promote → publish metadata,
  revalidation після commit (C-07, C-11); Restore = новий Draft; soft delete Pages (C-34).
  *Факт:* revalidation відкладено до першого кешу (C-11), soft delete Pages — не у V1 (C-131).
  Тести: Publish атомарний, Draft не світиться в public read.
- **Anti-scope.** Editor Engine, Undo/Redo, Lock UI, scheduled publish, approval workflow,
  персональні drafts, realtime collaboration, окремий lock на мову (lock спільний для мов, Publish —
  per-locale за C-46).
- **Залежності.** 005.
- **Блокуючі рішення.** D-09 → C-50, D-10 → C-51, D-11 → C-52, D-12 → C-53, D-13 → C-54,
  D-14 → C-56, D-56 → C-57, D-59 → C-58, D-57 → C-55 (закрито).
- **Джерела.** §18–20; Б8.

### 008 — Edit Mode (мінімальний вертикальний зріз)

`done` (перша версія UI, далі — правки автора) · Фаза 1 · [запис](./implementation/008-edit-mode.md)

- **Ціль.** Перший раз складається головний сценарій CMS.
- **Будуємо (перший зріз).**
  - **Spike на старті:** механізм `/admin/edit/[...path]`, що рендерить page-компонент і layout
    Client Project; edit/preview обходять SSR/ISR-кеш (D-15).
  - Editor Runtime через dynamic import; editable-гілка primitive — async, щоб не потрапити в public.
  - Editor Context (entity binding: тип, id, repository, `currentLocale` пізніше).
  - Editor Engine: draft, dirty, selected field, save status (включно з Error / Retry).
  - `CmsText` inline-editable; Save Draft + Publish; Preview без контролів.
  - Content Lock: acquire / heartbeat / timeout / release / force unlock, read-only для інших,
    перевірка lock-токена в saveDraft / publish.
  - Pinia — тут, якщо реально потрібна (C-26). `editor.css`.
- **Друга хвиля (008b — не планувати зараз).** Undo/Redo, ліміти символів, Reset поля/сторінки,
  toolbar, hotkeys, leave-without-saving, `CmsRichText` + Tiptap (лише коли є реальне rich-поле),
  `CmsCollection` (add/delete/duplicate/reorder зі стабільними id), `CmsOptional`.
  *Факт:* за рішенням автора друга хвиля майже вся увійшла в 008 (C-59…C-70). Що лишилось на 008b, —
  у реєстрі TODO (§3).
- **Anti-scope.** Page builder, окремий editable tree, iframe, Media Picker (009),
  collaborative editing, History UI як Undo, language switcher (після 010).
- **Залежності.** 006, 007.
- **Блокуючі рішення.** D-15 → C-59, D-16 → C-60, D-17 → C-61, D-18 → C-62, D-19 → C-63,
  D-20 → C-64 (закрито). D-57 закрито в 007 (C-55).
- **Дизайни.** Edit Mode — перший епік з UI після адмін-оболонки: тулбар Save Draft / Publish, save
  status, стани поля, Preview, UI lock. Попросити в автора до плану; токени — `--cms-*`.
- **DoD.** Public не імпортує Editor — `npm run check:bundle` входить у Definition of Done. Скрипт не
  бачить lazy-імпортів, які public-сторінка виконує безумовно, а editable-гілка підключається саме
  так. Тому DoD також включає перевірку в браузері (Network): `/` не запитує editor-чанки.
- **Джерела.** §10–11, §20; Б3; Б8 → Content Lock; дизайн-ТЗ §10.

### 009 — Media + Storage Adapter

`done` · Фаза 1 · [запис](./implementation/009-media.md)

- **Ціль.** Зображення в Edit Mode через Media Entity (сирий URL як джерело істини заборонено).
- **Будуємо.** `media` (display name, storage path, mime, size, dimensions, default alt/focal,
  `deleted_at`); `MediaRepository` + Storage Adapter (Supabase ізольований, як SDK у 002);
  Admin → Media: upload, list, replace, soft delete; `CmsImage` на `mediaId` з override
  alt / focal / decorative; вибір з бібліотеки в Edit Mode; Settings → Brand (лого, favicon).
  Replace — новий storage path при тому самому `mediaId` (без застарілого CDN-кешу).
  SVG — лише через `<img>`.
- **Anti-scope.** Image pipeline, auto WebP/AVIF, crop, version history файлів, власний CDN,
  DAM / folder permissions, транскодування відео, Copy URL як контракт контенту.
- **Залежності.** 008.
- **Блокуючі рішення.** D-21 → C-71, D-22 → C-72, D-23 → C-73, D-24 → C-74, D-25 → C-75, D-61 → C-76
  (закрито).
- **Дизайни.** Figma «Media» (сітка). Модал, Picker і Brand зроблено в стилі сітки, автор править.
- **Джерела.** §22; Б7; дизайн-ТЗ §4.

### 010 — Localization v2

`done` · Фаза 2 · [запис](./implementation/010-localization.md)

- **Ціль.** Мультимовність бізнес-даних після того, як один locale пройшов повний цикл.
- **Будуємо.** `languages` (source of truth, рівно одна active default, add / disable /
  reactivate / set default); для Pages документ на locale вже є (C-41), тож `*_translations`
  потрібен лише сутностям зі структурованими колонками; repository віддає плаский
  `page.title`; Settings → Languages; Edit Mode редагує поточну мову + language switcher;
  fallback-політика в Project Config; дані для hreflang/canonical.
- **Anti-scope.** AI translation, per-locale page trees, Translator role, ручні translation
  statuses / `outdated`, per-locale lock. *Видалення мови додано за рішенням автора (C-83).*
- **Залежності.** 007, 008 (і 009 — для alt по мовах).
- **Блокуючі рішення.** D-26 → C-46, D-27 / D-60 → C-78, C-79, D-28 → C-80, D-29 → C-81, D-30 → C-82
  (закрито); право мов — C-83.
- *Факт:* `*_translations` знадобився лише settings (C-82). Fallback-політика — дані для Client, а не
  config (C-83). Зміну мови за замовчуванням (set default) прибрано в 010d (C-87).
- **Ризик.** `@nuxtjs/i18n` вимагає список locales на build-time для prefix-маршрутів, а мови з
  БД — без deploy. Routing локалізованого сайту — відповідальність Client (`[[locale]]` +
  middleware); Core лише дає дані.
- **Джерела.** §21; Б9 (v2 + §22 «Доповнення»).

### 010b — Переклад усього сайту

`done` · Фаза 2 · [запис](./implementation/010b-texts.md)

- **Ціль.** Перекладати весь сайт в одному місці, разом із текстами, яких немає на сторінках.
- **Будуємо.** Реєстр полів сторінки (C-84), «Тексти сайту» (C-85), екран «Тексти» (C-86).
- **Anti-scope.** Машинний переклад, прогрес-бари, ручні статуси, rich text і медіа в «Текстах сайту»,
  редагування структури меню.
- **Залежності.** 010. Іде перед 011: тексти форм одразу стають текстами сайту.
- **Блокуючі рішення.** Закрито автором 2026-11-18 → C-84…C-86.
- **Джерела.** Б9 §13, §22; C-63; відгук автора 2026-11-18.

### 010d — Спрощення локалізації

`done` · Фаза 2 · [запис](./implementation/010d-simplify.md)

- **Ціль.** Прибрати непропорційну складність 010 / 010b, не змінюючи модель «база + переклад».
- **Будуємо.**
  - Незмінна мова оригіналу без конвертації (C-87).
  - Стабільні id елементів колекцій із коду (C-88).
  - «Тексти» як другий вхід у ті самі чернетки, publish і lock, зокрема для оригіналу. Публікація
    вибраних сторінок із перевіркою версії, page-mutex (C-89).
  - Playground англійською.
- **Anti-scope.** Окрема мова URL, hash застарілих перекладів, чернетки текстів сайту, автоматичний
  реєстр, translation service / TranslationUnit, `legacyId`, публікація окремих полів, CSV (010c), rich
  text у «Текстах».
- **Залежності.** 010, 010b.
- **Блокуючі рішення.** Закрито автором 2026-11-18 → C-87…C-89.
- **Джерела.** C-78, C-83…C-86; обговорення автора.

### 010c — Texts & Translation Management

`done` (2026-12-03) · Фаза 2, **після 014** · [запис](./implementation/010c-texts.md) · концепцію переглянуто автором 2026-11-30…12-01
(було «Переклад файлом»)

- **Ціль.** «Тексти» — центральне місце для текстів усього сайту (сторінки, тексти сайту, записи) основною мовою й
  перекладами: альтернатива переходам між сторінками в Edit Mode, для одномовних і мультимовних сайтів. Плюс переклад
  файлом: вивантажити, перекласти (людина чи AI), завантажити в чернетки.
- **Будуємо (етапи).**
  - **010c-1 — Дані.** Тексти сайту як документи `texts` з Draft / Publish (C-120), preview чернеток текстів сайту в
    Edit Mode, реєстр схем `cms_schema` (C-121), серверна валідація записів текстів (C-122), спільні `cms_texts_set` /
    `cms_texts_publish` / `cms_texts_discard` з перевіркою «лише тексти» (C-119), мінімальна адаптація наявного екрана.
  - **010c-2 — Виявлення полів** (C-123): сторінки з `cms.content.ts` видно одразу, поля — фонове сканування в iframe.
    *Закрито автором 2026-12-02 після перевірок; рев'ю — в кінці 010c.*
  - **010c-3 — Новий екран «Тексти»**: toolbar (мова контенту, глобальний пошук, Export / Import), навігація Pages /
    Site texts / Collections з лічильниками, таблиця `Поле | Текст` / `Поле | Оригінал | Переклад`, записи з lazy
    loading і пагінацією, `RichTextInput` (спільний з Edit Mode), «Скопіювати оригінал», серверні пошук і лічильники,
    autosave зі статусами й конфліктами. *Закрито автором 2026-12-02 після recheck.*
  - **010c-4 — Переклад файлом** (C-124, C-125): Export із вибором, Import Upload → Review → Complete у чернетки.
    *Реалізовано 2026-12-02; фінальний аудит 2026-12-02 виправлено, чекає recheck і погодження автора.*
- **Anti-scope.** AI / машинний переклад, Google Translate / DeepL, TMS / XLIFF, translation memory, glossary, ролі
  перекладачів, workflow погодження, slug у файлі, hash застарілих перекладів у БД, автопублікація після імпорту,
  окремі пошукові сервіси / індекс, build-manifest полів, редагування текстів сайту в Edit Mode, частковий Discard,
  глобальний lock контенту, нові права.
- **Залежності.** 010b, 010d, 014.
- **Блокуючі рішення.** Закрито автором → C-119…C-125.
- **Критерії приймання 010c-1.**
  1. Тексти сайту пишуться в чернетку (owner / admin / editor), публікує owner / admin; публічний сайт до Publish
     показує published.
  2. Edit Mode показує робочий стан текстів сайту (header, footer, форми), публічний SSR / payload — ні.
  3. Значення текстів сайту після міграції на сайті ті самі.
  4. Прямий RPC не змінює нетекстові значення примітивів (`mode`, `href`, `mediaId`…), slug / select запису, не пише
     невалідний rich text чи небезпечний href.
  5. «Тексти» не публікують і не скасовують чернетки з нетекстовими змінами; перша публікація перекладу запису на сайті
     працює; Discard не видаляє єдиний вміст неопублікованого запису.
  6. Стара вкладка після зміни схеми не пише (`schema_changed`); старший build не перезаписує новішу схему; без secret —
     fail closed для текстів записів і текстів сайту.
  7. Поточний екран «Тексти» не втрачає змін мовчки й не публікує після невдалого збереження.
  8. DoD: `typecheck`, `lint`, `test`, `test:db`, `build && check:bundle`, `gen:types` без розсинхрону.
- **Критерії приймання 010c-2.**
  1. Оголошені сторінки є в «Текстах» без відкриття в Edit Mode; поля нових і застарілих сторінок виявляються у фоні.
  2. Актуальна сторінка повторно не сканується; сторінка, змінена під час сканування, лишається застарілою.
  3. Поля з чернетки (нові елементи колекцій) виявляються.
  4. Застаріла вкладка не записує результат (`stale_scan`); Edit Mode новіший за сканування (`superseded`).
  5. Реєстр не втрачає полів без явної дії; «Прибрати непідтверджені поля» не чіпає вміст.
  6. Тип із маршрутом отримує мітки з одного запису або з Edit Mode будь-якого запису; whitelist записів не змінюється.
  7. Сайт, що забороняє фрейми, дає зрозумілу причину, без повторів.
  8. Discovery не створює вмісту, чернеток, ревізій, Activity, lock; режим discovery — лише в чанку редактора.
  9. Метадані типу не несуть текстів запису; вкладка старшого deployment не перезаписує метаданих; скан, що не
     дочекався рендеру чи спокою реєстру, не робить реєстр актуальним.
- **Критерії приймання 010c-3** — у [записі](./implementation/010c-texts.md) (розділ «010c-3 — План», §9).
- **Критерії приймання 010c-4** — у [записі](./implementation/010c-texts.md) (розділ «010c-4 — CSV Translation: план»,
  §11), з уточненнями фінального аудиту (розділ «010c — фінальний аудит»): частинами по 500 в одній підтранзакції
  документа, ліміт 1000 текстів перекладу документа, продуктивність на межах 8 с запиту (§9 запису).
- **Джерела.** C-49, C-78, C-84…C-89, C-100…C-112; [розвідка й рішення](./implementation/010c-texts.md).

### 011 — Forms infrastructure

`done` · Фаза 3 · [запис](./implementation/011-forms.md)

- **Ціль.** Lifecycle форм у Core; поля конкретної форми задає Client.
- **Будуємо.** Form і Submission — різні сутності; реєстрація форми runtime-кодом Client;
  `POST /api/forms/[key]` → server validation → honeypot + rate limit → збереження →
  secondary notifications; Admin: список форм, submissions з фільтрами
  (unread/read/archived/spam), detail, mark read / mark all read, archive, spam, CSV export,
  enable/disable.
  - *Факт 011:* форми — декларація `cms.forms.ts` (C-90), маршрут — `POST /api/cms/forms/[key]`
    (C-91); адмінка — один інбокс «Заявки» замість списку форм (C-94); сповіщень немає — сайт надсилає їх сам на `cms:forms:submitted` (C-97).
- **Anti-scope.** Form builder, `form_fields` / EAV, conditional logic, CRM, обов'язкова CAPTCHA,
  webhooks, auto-reply, Draft/Publish для форм. Нотифікації — Client Project через `cms:forms:submitted` (C-97); форми працюють і без них.
- **Залежності.** 003; Activity-події — 012; attachments (якщо будуть) — 009.
- **Блокуючі рішення.** Закрито автором 2026-11-19 → C-90…C-95 (було D-31…D-36).
- **Джерела.** §23; Б14; дизайн-ТЗ §5.

### 012 — Activity (Admin UI + Restore)

`done` · Фаза 3 · [запис](./implementation/012-activity.md)

- **Ціль.** Журнал значущих мутацій і Restore там, де це повернення Revision у Draft.
- **Будуємо.** Хто / що / коли / яка сутність; запис із repositories (не з Vue); фільтри;
  групування по датах; Restore для подій, прив'язаних до ревізій.
- **Anti-scope.** Infrastructure backup log, «відновити базу з Activity», field-level diff
  для всіх подій.
- **Залежності.** 007 (ревізії), 011 (події форм).
- **Блокуючі рішення.** Закрито автором → C-96 (було D-37). Activity у 007 не будувалась (C-56): запис
  Publish / Restore — insert у RPC.
  - *Факт 012:* запис — у RPC і тригерах БД, не з repositories; Restore — наявний у History, з Activity
    лише перехід (`?history=`); фільтри — категорії без «Мої дії».
- **Джерела.** Б8, Б21; дизайн-ТЗ §7.

### 013 — Analytics

`done` (2026-12-18) · Фаза 3 · [запис](./implementation/013-analytics.md) · `/epic-review 013` — OK з зауваженнями, виправлено; інтеграційна перевірка на тестовій GA4 Property пройдена (звіти, деталізація, квота, відмова від аналітики)

*Змінено (C-97):* замість універсального «Integrations (перший живий provider)». Integrations у V1 немає,
сповіщення форм — Client Project через `cms:forms:submitted`.

- **Ціль.** Власник бачить основну статистику сайту в CMS, не відкриваючи зовнішні сервіси.
- **Будуємо (вимоги; реалізацію визначить аналіз):**
  - метрики Visitors, Sessions, Page views, Form submissions з порівнянням із попереднім періодом;
  - періоди 7 / 30 / 90 днів і свій період (до 365 днів, додано в 013 рішенням автора);
  - графік відвідувачів у часі;
  - Top pages, Traffic sources, Devices, Countries;
  - підключення tracking на публічному сайті.
- **Anti-scope.** Універсальний модуль Integrations (C-97); custom reports і goals (§9); реалізація
  до закриття D-62 і D-63.
- **Залежності.** 011 (Form submissions — дані Core).
- **Передумова.** Окремий архітектурний аналіз: джерело даних, credentials, consent, CSP, public bundle.
- **Блокуючі рішення.** Закрито автором 2026-11-28 → C-113…C-118 (було D-62, D-63).
- **Запис.** [013](./implementation/013-analytics.md); сценарії — [analytics](./testing/analytics.md); гайд —
  [analytics](./guides/analytics.md).
- **Джерела.** Б15 §19–20; дизайн-ТЗ §6; R-17.

### 014 — Pages / Content: самостійні записи

`done` · Фаза 4

- **Ціль.** Client Project оголошує типи самостійних записів (блог, вакансії) у `cms.content.ts` і отримує
  для них той самий Draft / Publish / Revisions / Lock / переклад, що й для сторінок, без змін Core (C-99…C-112).
- **Будуємо.** `cms_documents` як спільна identity; `cms_entries`, адреси й RPC; розділи Pages і Content;
  Edit Mode записів із route за UUID; діалог Content з редактором Client; публічні `useCmsEntry` /
  `useCmsEntries`; Archive, ручний порядок; вибірка Automatic / Manual у `<CmsEntries>`; Media usage і Activity
  записів. 015.1 Pages list частково виконано тут (soft delete сторінок лишається в 015).
- **Anti-scope.** Generic form builder і схема полів, DB-реєстр типів і права на рівні типу, redirects / історія
  slug, кошик / відновлення видалених записів, фільтри за полями й relations, записи в «Текстах» (010c), custom admin pages (017),
  готові компоненти полів Core.
- **Залежності.** 005–012.
- **Блокуючі рішення.** Закрито автором 2026-11-23…24 → C-99…C-107 (було D-41…D-44); UX-рішення 2026-11-25…27 — C-108…C-112.
- **Запис.** [014](./implementation/014-content.md); сценарії — [content](./testing/content.md).
- **Джерела.** §7, §13; Б12, Б13; дизайн-ТЗ §2–3.

### 015 — Users & Access Management

`done` (2026-12-16) · Фаза 4 · [запис](./implementation/015-users.md) · deep-рев'ю FIX REQUIRED → виправлено →
recheck READY WITH ACCEPTED LIMITATIONS. Наступний епік — 023 (у роботі).

*Змінено 2026-12-11 / 12 (C-130, C-131, C-136):* колишній «Решта Admin + Configuration growth» розкладено — Account →
023, навігація й Settings → 024, maintenance → 025, SEO → 021, Dashboard → 022, System → 016; soft delete сиріт і
View / History / Publish зі списку Pages — не у V1.

- **Ціль.** Власник сайту сам керує доступом команди до CMS — без розробника й без SMTP.
- **Користувачі.** Owner (керує); запрошена людина без технічного досвіду.
- **Будуємо (C-133, C-134).** Таблиця `cms_invitations`; статуси членства `pending / active / disabled`; RPC під
  сесією owner (запросити, нове посилання, скасувати, надати доступ із кодом, відхилити, роль, призупинити /
  відновити, прибрати доступ); прийняття запрошення через server routes (новий акаунт / існуючий — своїм паролем /
  уже ввійшла акаунтом з тим самим email); екрани
  `/admin/users`, `/admin/invite`, `/admin/access` (очікування, призупинено, немає доступу); лічильник очікуючих на
  пункті «Користувачі»; Activity (лише owner); реакція відкритої адмінки й Edit Mode на втрату доступу. Прибрати
  непрацюючий перемикач maintenance у Налаштуваннях; приховати Налаштування для editor (C-135).
- **Anti-scope.** Мій акаунт, зміна пароля, recovery (023); меню й Settings (024); maintenance (025); SMTP і листи;
  аватарки; кастомні ролі; фільтри; сповіщення; Auth ban; видалення Auth-акаунтів.
- **Acceptance.** Повний flow «запросити → скопіювати → прийняти → код → надати доступ» проходить нетехнічний
  користувач без пояснень; усі дії лише owner (і прямими RPC); pending / disabled без привілеїв і зі зрозумілим
  екраном; старе / скасоване / використане посилання не створює членства; інваріант останнього owner (конкурентно й
  через cascade); токен і код не в Activity / logs / referrer; повний verify і `/epic-review 015` без блокерів.
- **Залежності.** 003 (Auth, ролі), 011 (server-only клієнт), 012 (Activity).
- **Джерела.** Б6 §5, §20–22; Б11 §12–13, §18; §27.

### 023 — Account & Authentication UX

`done` (2026-12-19) · Фаза 4 · [запис](./implementation/023-account.md) · рев'ю FIX REQUIRED → виправлено → recheck
FIX REQUIRED (C-5) → виправлено → фінальний recheck READY WITH ACCEPTED LIMITATIONS → дрібні Low виправлено

*План погоджено 2026-12-18 (C-137, C-138). Recovery: Q-1 закрито рішенням A + C.*

- **Ціль.** Кожен користувач сам керує своїм акаунтом і не застрягає на вході; завершення сесії не знищує
  незбережену роботу в редакторі.
- **Користувачі.** Будь-який активний член CMS (owner / admin / editor); останній owner, що забув пароль.
- **Scope.** Футер сайдбара з акаунтом (ім'я або email, роль) → `/admin/account`: ім'я (RPC `cms_my_name_set`, лише
  активне членство), email і роль — лише читання, зміна пароля (поточний + новий двічі; тимчасовий клієнт перевірки +
  нативний `current_password`). UI kit: `AdminPasswordInput` («Показати»), слот `#trailing` у `AdminInput`, caption
  auth-екранів — назва сайту, `AdminReloginDialog`. Login: причини (`signed_out` / `session_ended` /
  `password_reset`), нормалізовані помилки (rate limit, мережа, `email_not_confirmed`), «Забули пароль?» або порада.
  Invite — підтвердження нового пароля; access — «Вийти» з причиною. Мінімум 8 символів лише для нових паролів.
  Координатор завершення сесії за `user.id` для AdminShell і Edit Mode; пауза рушія редактора й повторний вхід на
  місці (Edit Mode, `EntryDialog`); код помилки `auth_rejected`. Recovery A (`/admin/recovery`, прапорець
  `NUXT_PUBLIC_CMS_PASSWORD_RECOVERY`, PKCE SDK, AMR `recovery`, вихід після успіху) і C (runbook). Guide: deployment
  contract Auth, пошта на прикладі Resend, runbook C.
  *Уточнення за рев'ю (погоджено автором 2026-12-19; механізми досягнення цілей, не нова функціональність):*
  recovery-сесія без прав CMS у базі (`cms_can()`, `cms_my_*`) і на сервері Nuxt; fetch-guard клієнта сесії проти
  запитів під іншим акаунтом (C-137); тригер правила імені (bidi, невидимі імена); координація відкритої recovery-форми
  між вкладками (Web Lock, запасна мітка в localStorage без секретів — не межа безпеки); стабільний акаунт вкладки в
  координаторі.
- **Anti-scope.** Скидання пароля іншому користувачу; аватарки; зміна email; теми; керування всіма сесіями; MFA;
  SMTP Settings UI; SDK поштового провайдера; власні токени recovery; `must_change_password`; nonce-flow «secure
  password change»; захист звичайних dirty-форм адмінки; збереження чернеток локально; індикатор складності пароля;
  реорганізація меню й місце «Вийти» (024).
- **Acceptance.** Користувач без допомоги змінює ім'я й пароль; кожен auth-екран пояснює стан і наступний крок;
  завершення сесії в Edit Mode / `EntryDialog` з незбереженими змінами не втрачає їх і не надсилає запитів під
  паузою; вхід іншим акаунтом у сусідній вкладці не дає старому редактору зберегти чужу роботу; recovery вимкнено
  без фіктивних повідомлень; recovery-сесія не лишається після зміни пароля; повний verify і `/epic-review 023`
  без блокерів.
- **Залежності.** 015 (екрани й статуси членства).
- **Джерела.** Б6 §5, §20–22; `docs/implementation/023-account.md`.

### 024 — Admin Navigation & Site Settings

`done` (2026-12-20; рев'ю FIX REQUIRED → виправлено → recheck ×4 → фінальний recheck — без блокерів; автор прийняв) · Фаза 4, після 023 ·
[запис](./implementation/024-navigation-settings.md)

- **Ціль.** Клієнт за секунди знаходить потрібний розділ і керує глобальними даними сайту без зайвого.
- **Scope (C-130, C-135).** Нове меню (футер з акаунтом зроблено в 023; остаточне місце «Вийти» — тут); «Мови» в «Системі» й перехід з «Текстів»; Settings —
  одна сторінка (загальне, контакти + адреса, соцмережі, бренд, аналітика) з одним Save для полів і прив'язок
  бренд-медіа; аналітика — окрема миттєва дія; попередження про незбережені зміни; захист від stale update;
  `https` + allow-list для соцмереж; Activity; redirect старих адрес `/admin/settings/*`; адреса й соцмережі
  доступні Client через `useSiteSettings()`.
- **Anti-scope.** Settings builder; кілька адрес; редактор навігації; колір бренду; maintenance (025).
- **Acceptance.** Нетехнічний користувач знаходить і змінює контакти / соцмережі / лого без пояснень; editor не
  бачить Налаштувань.
- **Залежності.** 023 (футер з акаунтом уже є).

### 025 — Maintenance & Site Availability

`done` (2026-12-25; рев'ю FIX REQUIRED → виправлено → recheck ×5 → READY WITH ACCEPTED LIMITATIONS; два UI/UX-аудити автора) · Фаза 4, після 024 ·
[запис](./implementation/025-maintenance.md) · C-140

- **Ціль.** Власник безпечно закриває й відкриває сайт однією дією.
- **Scope (C-35).** Перемикач із поясненням і підтвердженням; постійна смуга в адмінці й Edit Mode; HTTP 503 +
  `Retry-After` + `no-store` (без noindex); доступ лише активним членам (не pending / disabled); Admin / Auth /
  Account працюють; явна політика для форм, CMS API, API й webhooks Client; статичні assets за маніфестом збірки (без
  bypass «усе з розширенням»); безпечний HTML, локалізація, fallback, RTL, назва / лого / контакти; Nitro hook
  Client; кеш процесу (serverless), ISR / SWR / CDN — задокументовані обмеження; клієнтська навігація відкритих
  вкладок; fail-open при недоступності Supabase; перевірка production build і цільових presets.
  Maintenance не блокує `/admin/login`, `/admin/recovery`, `/admin/invite`, `/admin/access`, `/admin/account` і
  Auth-callback (C-138).
- **Anti-scope.** Розклад, редактор сторінки обслуговування, моніторинг; захист публічних RPC / Storage.
- **Acceptance.** Анонім отримує 503 на будь-якій публічній сторінці, активний член бачить сайт, вимкнення повертає
  сайт; обмеження кешів задокументовані. Maintenance увімкнено → останній owner відновлює пароль поштою → входить →
  вимикає maintenance.
- **Залежності.** 015 (статуси членства), 024 (Settings).

### 021 — SEO та індексація

`todo` · Фаза 4, після 025

- **Ціль.** Власник керує тим, як сайт бачать пошуковики й соцмережі; окремий пункт сайдбару «SEO» (C-130).
- **Будуємо (вимоги; деталі — план епіку).** Глобальні meta за замовчуванням (title, description, OG image);
  індексація (robots / noindex, C-35); sitemap; canonical (Site URL — D-45); redirects (зміни адрес сторінок, C-131,
  і slug записів); GA ID лише показ (C-115); верифікація Search Console. Meta окремих сторінок і записів — план епіку.
- **Anti-scope.** Custom code (C-130); власна аналітика (C-113).
- **Блокуючі рішення.** D-45.

### 022 — Dashboard

`todo` · Фаза 4, після 021

- **Ціль.** «Огляд» показує власнику, що відбувається на сайті, одним екраном.
- **Будуємо (вимоги).** Фіксований набір блоків, без конфігурованих віджетів: нові заявки, остання Activity, віджет
  аналітики (013: `GET /api/cms/analytics/overview`, `AdminLineChart`), «Чекають публікації» (020, `cms_item_drafts`),
  мови, не готові до активації; люди, що очікують доступу (015). Макет — від автора.
- **Anti-scope.** Drag-and-drop / налаштовувані віджети; System Diagnostics (016).
- **Блокуючі рішення.** D-49.

### 017 — Custom Admin Extensions

`todo` · Фаза 4, після 024 (остаточне меню) і перед першим стабільним publish (контракт входить у SemVer)

- **Ціль.** Сторонній розробник додає власні розділи адмінки (приклад: `Leads` — власна CRM) лише в Client
  Project, без змін Core і без нової версії npm-пакета. Таблиці, поля, статуси, бізнес-логіка,
  Vue-компоненти, API, інтеграції — код Client.
- **Обмеження.**
  - Namespace `/admin/*` контролює Core (C-98). Client не створює файлів у `pages/admin` і не
    перевизначає маршрути Core.
  - Розширення підключається публічним registration API.
  - Код розширення не потрапляє в public bundle (`check:bundle`).
  - Функціональність одного Client не потрапляє в інші сайти: вона живе в його репозиторії, Core нічого
    не зберігає.
- **Орієнтовний контракт (пропозиція):**
  - Серіалізована декларація (як `cms.content.ts`, C-27). Розділ задає `key`, `label`, `icon`, групу
    сайдбару, право з наявних `cms_can()` і шлях до кореневого компонента.
  - Core монтує сторінки через `extendPages` у зарезервованому піднамеспейсі `/admin/apps/<key>/**` зі
    своїм `cms-auth` і оболонкою `AdminShell`. Перевірка C-98 пропускає лише маршрути, змонтовані модулем.
  - **Авторизація UI** — `cms-auth` + право. **Дані** — власні таблиці Client з RLS через `cms_can()`
    (SQL-функція стає публічним контрактом). **Сервер** — власні Nitro-маршрути Client з публічним
    хелпером Core «перевірити CMS-користувача й право» (C-20: `getUser`, не cookie).
  - **UI-кіт** — стабільна підмножина `Admin*` і `useAdminI18n` через явний entry
    (`nuxt-cms-core/admin`), не через глобальні auto-imports (C-40).
- **Anti-scope.** Plugin marketplace, runtime-завантаження розширень, власні ролі й права розширень
  (окреме рішення), розширення Dashboard / Activity, перевизначення екранів Core.
- **Відкриті питання (закрити перед планом).** Права розширень поверх фіксованої матриці C-16, запис
  подій розширень в Activity (`cms_activity_log` клієнтським ролям недоступний), i18n підписів
  розширення, вкладені маршрути.
- **Залежності.** 014 (патерн декларацій і build-перевірок), 015 (Users), 024 (остаточне меню).

### 016 — CLI / Updates / Deploy / Publishing

`todo` · Фаза 5

- **Ціль.** Автоматизувати вже стабільний процес.
- **Будуємо.** `nuxt-cms create` (обгортка над офіційним Nuxt generator), `add`, `update`,
  `doctor` (лише читає); idempotent, не чіпає код Client і Runtime Settings; bootstrap Owner;
  schema version у БД + compatibility check з попередженням в Admin; перший publish на npm;
  CI для Core (typecheck, tests, build, migration check); Production Checklist.
  *Додано перед 015:* System — read-only огляд для owner (версії, environment, diagnostics; спільне джерело з
  `doctor`); перейменування ключа статичної сторінки з перенесенням контенту (C-131).
- **Anti-scope.** Власний генератор / package manager, cloud installer, wizard, автофікс
  конфліктів, Docker як вимога, Kubernetes / IaC, власний backup engine.
- **Acceptance (додано після 023).** На першому hosted-проєкті пройдено чек-лист 023 (guide
  `docs/guides/users-and-access.md`, «Перед першим клієнтським запуском»; §5, рядок «Перевірки 023 на hosted
  Supabase»): «Require current password» і інші Auth-політики, відкликання сесій runbook C, Custom SMTP і реальна
  доставка листа відновлення через Resend, Redirect URL `/admin/recovery`, шаблон листа, сумісність із
  `siteAccounts: true`. Результати записано; без цього перший клієнтський запуск не робимо.
- **Залежності.** Усі попередні.
- **Блокуючі рішення.** D-50, D-51, D-52, D-53, D-55.
- **Джерела.** §30–32, §35–37; Б16, Б20, Б21.

### 018 — Rich Text: Text Color Picker

`done` (2026-12-04) · мала задача, поза фазами · [запис](./implementation/018-text-color-picker.md)

- **Ціль.** Вибирати колір виділеного тексту в наявному rich text toolbar. Формат значення вже є (C-49:
  `textStyle` з `color: #RRGGBB`), його підтримують renderer, редактор, CSV і SQL-валідація.
- **Будуємо.** Кнопка кольору в наявному toolbar; зміна кольору виділення; візуальний picker
  (vanilla-colorful); довільний HEX; до 8 останніх кольорів у браузері; скидання до стандартного кольору;
  усюди, де використовується спільний rich text редактор (Edit Mode, «Тексти», форми). *Уточнено автором:*
  палітри в `cms.config.ts` немає; колір дозволений і в перекладі.
- **Anti-scope.** Окремий редактор, нова модель збереження, інші CSS-властивості (фон, розмір, шрифт).
- **Залежності.** Жодних нових контрактів; залежність Tiptap color — лише за погодженням.

### 019 — Texts & translations: UX polish

`done` (2026-12-05) · мала UX-задача поверх 010c / 018, поза фазами ·
[запис](./implementation/019-texts-ux-polish.md)

- **Ціль.** Екран «Тексти» простіший для власника сайту без втрати функцій: менше технічних колонок, лічильників і
  дублювання дій.
- **Будуємо.** Назва розділу «Texts & translations» / «Тексти та переклади» (маршрут `/admin/texts` той самий); таблиця без
  колонки Field (переклад — дві колонки мов, основна мова — одна), назва поля — малою міткою лише там, де без неї
  незрозуміло; галочка замість `N / N` у навігації; згортання груп Pages / Site texts / Collections (localStorage);
  одна кнопка «Review changes (N)» і одна модалка «Unpublished changes» з вкладками Ready to publish / Requires editor;
  один статус документа біля назви (Published, Draft saved, Saving…, Not saved, Conflict, Unpublished, Not translated).
- **Anti-scope.** SQL, міграції, RPC, permissions, Content Lock, Autosave, discovery, CSV-контракт, формат Rich Text,
  правила Draft / Publish; нові npm-залежності; редизайн адмінки; глобальні компоненти UI kit.
- **Залежності.** Нових контрактів немає: статус і лічильники — лише з даних, які екран уже читає.

### 020 — Публікація на рівні айтема

`done` (2026-12-11) · 020-1…020-9 — `done`; комплексне deep-рев'ю 020-1…020-9 (2026-12-10) — FIX REQUIRED, правки внесено; deep recheck — READY WITH ACCEPTED LIMITATIONS; робочу БД мігровано (45/45, без reset і втрати даних), фінальні браузерні сценарії пройдено · [запис](./implementation/020-item-publication.md)

- **Ціль.** «Тексти та переклади» і редактори не змушують розуміти внутрішню модель (окремі чернетки й публікації
  кожної мови). Айтем публікується цілком, усіма мовами; редагування лише зберігає; будь-яка зміна на сайті — явна
  дія admin з підтвердженням (C-126…C-129).
- **Зрізи.**
  - 020-1 Item-level publication (сервер-гарантії) і 020-2 Readiness (гейт) — одна поставка: item-RPC, маркер,
    версії, права, закриття старих шляхів, видимість запису за оригіналом, серіалізація з мовами; Edit Mode, Content
    і поточна модалка «Тексти» мінімально переведені на item-RPC, `translationGaps` — відповідь сервера.
  - 020-3 Texts UI · 020-4 Editor permissions · 020-5 Languages (перевірка готовності слайсами, активація) · 020-6 CSV
    · 020-7 History & Activity UI · 020-8 Integration (лише після неї — міграція робочої БД з дозволу автора)
    · 020-9 Texts publication UX (одна точка входу, вибір документів, часткове збереження).
- **Anti-scope 020-1 / 020-2.** Редизайн «Текстів», UI мов, CSV, UI історії версій; видалення старих функцій (020-8);
  робоча БД (усе на t10c).
- **Джерела.** План епіку 020 v2 + уточнення v3 / v4 (2026-12-06); C-41, C-108, C-109, C-119, C-123.

---

## 5. Наскрізні обмеження

Кожен план епіку перевіряє ці пункти.

| Тема | Правило |
| --- | --- |
| Performance (Б17) | Public не тягне Admin/Editor/Tiptap/admin CSS — перевірка бандла в DoD. Дані на рівні сторінки, без N+1 (`mediaId` резолвляться пакетно). Pagination і server search в Admin. Draft поза public cache. Третьосторонні скрипти — лише через явну конфігурацію (tracking — 013, C-115; C-97). |
| Testing (Б18) | Vitest + Nuxt Test Utils. Unit: permissions, validation, status transitions, error mapping. Integration на локальному Supabase: Publish → Revision, Content Lock, FormsService. Component: `CmsText` / `CmsImage` / `CmsCollection` (stable ids). Smoke-тест міграцій, bundle regression. Без E2E, snapshots, coverage-цілей. |
| Security (Б6, Б11) | `can()` в UI ≠ захист; RLS на кожну mutation; secret key лише server-side; заборона self-escalation у `cms_users`; останній Owner захищений у БД. |
| Configuration (Б10) | П'ять рівнів (C-28) не змішуються; `cms.config.ts` серіалізований (C-27). |
| Data Layer (Б5, Б12) | UI → Composable → Repository → Backend Adapter; domain types на виході; нормалізовані помилки (`CmsDataError` розширюється по факту: `validation`, `conflict`, `locked`, `lock_lost` — у 007). |
| Deployment (Б20) | Деплоїться Client Project; окрема БД на environment; міграція → deploy; backward-compatible міграції; noindex і вимкнений GA поза Production. |
| UX (Client-first, C-132) | Користувач — клієнт без технічного досвіду; основні дії очевидні й доступні без вкладених меню; мінімум кліків і переходів; проста мова без внутрішніх термінів; однакові патерни для однакових операцій; зрозумілі повідомлення про успіх, помилку й поточний стан; попередження перед небезпечними й незворотними діями з наслідками; зрозуміло, як виправити помилку й продовжити; empty / loading / error / permission states; жодних непрацюючих кнопок, заглушок і налаштувань без ефекту; клавіатура, видимий focus, доступність, адаптивність; компактність без втрати зрозумілості; UI kit `Admin*` і токени `--cms-*`; без декоративних карток, вкладених контейнерів, зайвих бейджів; не робити функцію лише тому, що вона є в інших CMS. |
| Backup (Б21) | Помилка редактора → Revision / Trash. Інфраструктура → backup провайдера. Storage-файли провайдер не бекапить — потрібен задокументований скрипт синхронізації (R-08). Власний backup engine не пишемо. |

---

## 6. Реєстр відкритих рішень

Рішення закриваються автором **перед планом** вказаного епіку. «Рекомендація» — пропозиція
з аудиту, не рішення. Після закриття рішення переходить у §2.

### Фаза 0–1

Відкритих немає: рішення 009 закрито (C-71…C-77).

### Фаза 2–3

| ID | Епік | Питання | Варіанти | Рекомендація |
| --- | --- | --- | --- | --- |

### Фаза 4–5

| ID | Епік | Питання | Варіанти | Рекомендація |
| --- | --- | --- | --- | --- |
| D-45 | 021 | Site URL | Runtime setting; env `NUXT_PUBLIC_SITE_URL` | Env (canonical залежить від environment) |
| D-49 | 022 | Dashboard health-checks і SEO-попередження | Спільне джерело з System Diagnostics; визначити критерії | Спільне джерело; лише перевірки з чітким критерієм |
| D-50 | 016 | Модель міграцій | (a) CLI копіює Core-міграції в `supabase/migrations` з новим timestamp; (b) окрема схема `cms` + власний runner; (c) одна історія, Core-міграції лише additive | (a) або (c) — без власного runner |
| D-51 | 016 | Schema version | Таблиця в БД + константа в Core; manifest-файл | Таблиця в БД (manifest лише службовий) |
| D-52 | 016 | Preview-environments і спільна Stage DB | Supabase Branching (платно); одна Stage-гілка; preview без міграцій | Одна Stage DB, міграції лише з main |
| D-53 | 016 | Хто застосовує міграції в Production | Розробник локально (`supabase db push`); CI | Розробник локально на старті |

### Додано після аудиту (дрібніші суперечності доки)

| ID | Епік | Питання | Варіанти | Рекомендація |
| --- | --- | --- | --- | --- |
| D-55 | 016 | Набір CI-перевірок: Б18 §29 — typecheck, lint, test, build; Б20 §15 — без lint; release Core — + migration check | Мінімальний (typecheck, test, build); повний (+ lint); release Core + migration check | typecheck + lint + test + build для Core; + migration smoke перед release; Client Project — typecheck + critical tests + build |

---

## 7. Технічні ризики

Факти, які дока не враховувала. Кожен уже прив'язаний до рішення або епіку.

| ID | Ризик | Наслідок | Де вирішується |
| --- | --- | --- | --- |
| R-01 | RLS рядкова | Draft / приватні поля в рядку, видимому anon, витікають | C-06, C-50 |
| R-02 | Supabase JS не має клієнтських транзакцій | Publish / Restore / Lock неатомарні без RPC | C-07 |
| R-03 | Validation з Vue-компонентів сервер не бачить | Прямий API-запит публікує невалідний контент | C-52: прийнятий ризик (лише довірена роль, безпечний рендер) |
| R-04 | Статичний import editable-гілки primitive | Editor-код у public bundle | Вирішено в 008: async-гілка + перевірка Network |
| R-05 | Nuxt не рендерить чужий page-компонент із layout «з коробки» | Edit Mode не відтворює сайт | Вирішено в 008 (C-59); лишається залежність від `PageRouteSymbol` |
| R-06 | Supabase CLI — одна лінійна історія міграцій | «Два незалежні джерела» не працюють as-is | D-50 |
| R-07 | `"private": true`, немає `bin`; `npx nuxt-cms` резолвиться за назвою пакета | Пакет не публікується, CLI не запускається | C-30, 016 |
| R-08 | Supabase не бекапить Storage-файли; daily DB backups — лише на платних планах | Втрата медіа при видаленні bucket/файлів | §5 Backup, 016 Checklist |
| R-09 | Image transformations Supabase — платні | Немає ресайзу / WebP на free-плані | C-73: оригінали у 009, ресайз — 016 |
| R-10 | In-memory rate limit у serverless не спільний; `X-Forwarded-For` можна підробити без довіреного проксі | Захист форм від спаму не працює | Ліміти в Postgres (C-91). Жодному заголовку за замовчуванням не довіряємо: джерело адреси — `NUXT_CMS_CLIENT_ADDRESS` (Vercel визначається сам; `proxy[:N]` лише з приватного peer; `cloudflare` — лише коли origin закритий для всіх, крім Cloudflare). Без адреси — лише стеля форми, без спільного бакета. Netlify й інші адаптери — `none`, доки заголовок не перевірено (016) |
| R-11 | Custom JWT claims застарівають до refresh (~1 год) | Деактивація / пониження ролі не миттєві | Закрито C-16: роль і статус читаються з `cms_users`; Auth-сесія лишається чинною для функцій Client до `jwt_expiry` (C-133) |
| R-12 | `inviteUserByEmail` падає для існуючого email; немає події `invited → active` | Invite існуючого користувача ламається | 015: власні запрошення без `inviteUserByEmail`, існуючий акаунт — вхід своїм паролем (C-133, C-134) |
| R-26 | Спільний Supabase Auth із публічними акаунтами сайту; підтверджений email ≠ доказ володіння (autoconfirm) | Привілейоване членство для чужого акаунта | C-134: код підтвердження власником, режим `auth.siteAccounts`, CMS не створює акаунтів поза своїм режимом |
| R-27 | Без налаштування Auth «Require current password» поточний пароль при зміні перевіряє лише UI CMS (C-137) | Викрадений access token дозволяє змінити пароль прямим запитом до Auth API | Deployment contract у guide (обов'язково для `siteAccounts: false`); перевірка в 016 `doctor` |
| R-28 | Сесія з листа відновлення (AMR `recovery`) може змінити пароль без поточного, і ця ознака переживає refresh (GoTrue, 023 S-1в) | Покинута recovery-сесія — шлях до чужого акаунта | 023: у CMS така сесія не має прав (`cms_recovery_session` у `cms_can`) і не вважається входом; CMS завершує її після успіху, на вході й на сторінці відновлення без коду. Прямий виклик Auth API нею до завершення — межа Supabase Auth |
| R-13 | Replace у той самий storage path | Застарілий CDN/браузерний кеш | Вирішено в 009: новий випадковий path при тому самому `mediaId` |
| R-14 | `@nuxtjs/i18n` в Core layer | Злиття locales із Client, vue-i18n у public | Вирішено в 004c (C-36) |
| R-15 | `cms.config.ts` серіалізується в client bundle | Функції губляться, «приватні» значення стають публічними | C-27 |
| R-16 | Custom scripts в Admin | Навмисний stored-XSS канал | Закрито: не у V1 (C-130) |
| R-17 | GA4 Data API для Analytics/Dashboard потребує OAuth / service account | Сторінка Analytics із ТЗ — окремий проєкт | Вирішено в 013: service account у server env (C-114); блокування ключів в організаціях — гайд |
| R-18 | `navigator.sendBeacon` не передає `Authorization` | Release lock при закритті вкладки не автентифікується | Вирішено в 008: `fetch keepalive` з кешованим токеном (C-69) |
| R-19 | SMTP-бібліотеки потребують Node runtime | Не працюють на edge-хостингах | Неактуально для Core (C-97): провайдера й runtime обирає Client Project (на edge — HTTP-API) |
| R-20 | Поле, яке мовою за замовчуванням ніколи не редагували (дефолт із коду), перекладене іншою мовою | Після зміни мови за замовчуванням стара мова показує там текст нової, а не дефолт із коду | **Закрито в 010d:** мова оригіналу незмінна, зміни й конвертації немає (C-87) |
| R-21 | `cms_activity.actor_email` — персональні дані; знімок лишається після видалення користувача, автоматичного очищення в V1 немає (C-96) | Безстрокове зберігання email не завжди допустиме юридично (право на видалення) | Відкладено: політика зберігання / анонімізації — TODO §3, перед сайтами з такими вимогами |
| R-22 | Кожна публікація пише знімок кожної мови на сайті; ретеншну ревізій немає (C-128) | Обсяг `cms_page_revisions` росте як публікації × мови (до 512 КБ на документ) | Окреме рішення про ретеншн (напр. N останніх версій), коли обсяг стане проблемою |
| R-23 | Холодна перевірка повноти мови на великому сайті (2200 записів t10c: ~7,5 с) близька до `statement_timeout` 8 с | Активація мови може не встигнути; відмова відкочує й мемо | **Вирішено в 020-5 для штатного сценарію:** UI спершу прогріває мемо `basis = published` слайсами окремими RPC (холодна перевірка ~11 с, найдовший слайс 0,52 с), фінальна активація після прогріву — ~0,33 с. Холодна активація без прогріву (прямий RPC, інший клієнт) не гарантовано вкладається в timeout за будь-якого обсягу даних; timeout не підвищуємо |
| R-24 | Повнота сторінки залежить від клієнтського реєстру полів (C-123) | Умовне поле, якого не бачили, не рахується; підроблений реєстр занижує вимогу | Прийнято як обмеження V1 (C-127); записи й тексти сайту — повна гарантія |
| R-25 | Гейт лише не дає збільшувати пропуски живого айтема (C-127) | Старі пропуски перекладу можуть лишатися на сайті довго | Лічильники «N з M» і preview показують їх; рішення про жорсткіший режим — окремо |

---

## 8. Дизайн-ТЗ ↔ архітектура

Макет — приклад UI (C-01). Розбіжності, які треба врахувати в планах екранів:

**Немає в ТЗ, але потрібно архітектурі**

- Settings → Users (015: `/admin/users`, пункт «Користувачі» в «Системі» — C-130, C-133).
- Розділ System (Owner-only) — на нього посилаються Diagnostics, schema warning, secrets (016).
- UI Content Lock: «Anna is editing», read-only, Force unlock, «сесія більше не активна».
- Save status Error / Retry.
- Archive / Spam / Restore у модалі submission. ~~Test connection в Integrations~~ — Integrations немає (C-97).

**Розходиться з архітектурою**

| Місце в ТЗ | Конфлікт | Рішення / ID |
| --- | --- | --- |
| Edit Mode: тулбар форматування на кожному тексті | Plain-text поля без форматування; тулбар — лише `CmsRichText` | 008b |
| Edit Mode: History «останні 10 змін» | Плутає Undo і Revisions | C-12; назвати розведено |
| Edit Mode: логотип як обов'язкове поле | Логотип — Settings → Brand | D-19 |
| Edit Mode: перемикач мов EN/UA/DE | Лише після 010 | 010 |
| Pages: статус Hidden, дія Publish/Hide | Немає в моделі Draft/Publish | C-53: без Hidden для статичних сторінок |
| Dashboard: «Create page» | Статичні сторінки задає розробник | C-43: запис template-типу колекції |
| Collections: Active/Hidden; Delete | Draft/Publish + зняття з сайту, остаточне видалення знятого запису з вікна редагування | C-104, C-108 |
| Activity: Restore з diff | Restore лише в History, Activity веде туди; diff немає | C-96 |
| Media: Replace «з медіатеки» | Змішує Replace Media і Change Image | 009: Replace — лише новий файл; інше зображення вибирають у полі |
| Integrations: 8 провайдерів | Універсального розділу немає; сервіси — Client Project, аналітика — 013 | C-97 |
| Settings → SEO: GA ID | Джерело правди Measurement ID — env (C-115); поле в SEO, якщо буде, лише показує його | 021 |
| Settings → Brand: основний колір | Механізм передачі в CSS Client не визначений | Не у V1 (C-130) |
| Settings → Languages: «увімкнення мультимовності» | Конфлікт із config-прапорцем | Прибрано: мов > 1 (C-81) |
| Settings → Advanced: custom scripts | Безпека і performance | Не у V1 (C-130) |
| Settings → Navigation, Social, Redirects; Integrations, Secrets | Навігація — структура в коді; Integrations / env — поза V1 | C-130: соцмережі — 024, redirects — 021, решта не у V1 |
| Analytics: повна сторінка | GA4 + Data API, без Connect (C-113…C-118) | Зроблено в 013 |

---

## 9. Поза V1

Не планувати й не закладати модулі «про запас» (§38, Б19):

Plugin Marketplace, Visual Page Builder, Workflow / approval engine, Dynamic Form Builder,
черги / Redis, multi-tenant SaaS, власна CRM / email platform, 2FA / sessions / login history,
scheduled publish, коментарі, AI-фічі (translation, SEO, alt), image optimization pipeline,
crop / WebP / AVIF, version history файлів, Backup Manager / Restore Wizard / Recovery Mode UI,
Update Checker, Setup Wizard, webhooks і retry, WhatsApp / Zapier / Slack / Discord,
платежі в Core, розширена аналітика (custom reports, goals), E2E / visual regression,
універсальний модуль Integrations (реєстр провайдерів, UI інтеграцій, owner-managed секрети) і
сповіщення про заявки в Core (C-97),
Docker / Kubernetes / IaC, canary / blue-green.

В адмінці Soon — лише те, що реально наступне, не десятки карток.

---

## 10. Errata до доки

Почищена копія [`docs/source/architecture.md`](./source/architecture.md) відрізняється від
Google Doc такими правками. Цей список — і чекліст для синхронізації Google Doc.

### Видалено

1. Блок 9 «Localization / Multilingual Architecture» (v1) — повністю; корисні правила
   перенесено в Б9 §22 «Доповнення з ранньої версії».
2. Блок «ТУТ БУДЕ ТЕКСТ, ЯКИЙ ПРИБИРАЄ СУПЕРЕЧКИ» у кінці доки — його 12 правок застосовано
   (див. нижче).
3. Фрагмент «Основний принцип Content Model» у Блоці 11 — дубль Summary §6 / §13.
4. Розмовні вставки AI-чату: після Б6, Б7, Б8 (рос.), Б11, Б12, Б13, «Єдине, що я б додав»
   (DB v1 — переписано як «Правило нової сутності»), службова примітка «НАЗВУ КРАЩЕ ЗМІНИТИ»
   перед Б17, «Cursor повинен / визначає».
5. «Content Manager» серед ролей (Б11 §3); FAQ Items серед Business Collections (Б13 §1).

### Замінено глобально

6. `@igor/cms-core` → `nuxt-cms-core`; `create-igor-cms` → `nuxt-cms create`;
   `igor-cms` → `nuxt-cms`; «Igor CMS» → «CMS».
7. `/edit/*` → `/admin/edit/*` (Summary §10, Б3 §4, §32, Б6, Б17).
8. «приватний npm-пакет» → «публічний npm-пакет» (TF, Б16, Б21).
9. `content.edit` / `content.publish` → `pages.edit` / `pages.publish` (Б6 §23, Б8 Lock).
10. `SUPABASE_PUBLIC_KEY` → `SUPABASE_KEY` + `SUPABASE_SECRET` (Б20 §11–12).

### Переписано

11. Summary §1 — ієрархія джерел з MASTER_PLAN на першому місці.
12. Summary §3, TF «Основний стек» — без Tailwind і SCSS у Core; VueUse; Pinia лише з Editor Engine; Playwright прибрано.
13. Summary §27 — publishable / secret ключі, `NUXT_*` override.
14. Summary §32 — additive міграції в minor.
15. Дизайн-ТЗ — заголовки розділів + примітка «приклади, не обмеження».
16. TF — «Client не містить логіку CMS» → wiring дозволений; секрети двох типів; `cms.config.ts`
    серіалізований; Manifest без версії Nuxt, стан схеми — у БД; мови — Owner, без видалення;
    міграції не синхронізуються автоматично; `page_translations` — лише з Localization;
    Editable* → Cms*.
17. DB v1 — Page як routable entity; repositories лише з потрібними методами; Products у Client;
    Business Collection ≠ local repeatable; History без Undo; media default + override;
    статуси інтеграцій; JSON-правило узгоджено з Summary §12.
18. Б3 §32 — у потік редагування додано acquire / release Content Lock; §34.18 — без конкуренції з ієрархією.
19. Б4 — `Base*` читати як `Admin*`; public primitives не будуються на admin UI; layouts.
20. Б5 §11 — плаский `CmsPage` без `translations[]`; дубль «§24» → §26.
21. Б6 правила 19–21 — з розмовної вставки (public signup ≠ CMS access; invite лише server-side).
22. Б7 «Ключовий принцип» — правило про alt / focal override.
23. Б8 §21–22 і правило 17 — Content Lock як основний механізм; Publish-транзакція — ревізія як відкрите рішення, RPC, revalidation після commit.
24. Б9 §2 — slug у перекладі, «permissions» прибрано з полів сутності.
25. Б10 §3 — `historyLimit` = Undo stack; маркер D-29.
26. Б11 §3 — ролі V1; §7 — integration secrets не в «Environment»; §11 і Б15 §43 — Setup Wizard поза V1.
27. Б16 §4–5 — Admin із layer, структура Nuxt 4.
28. Summary §27 «Project Config» — серед прикладів `cms.config.ts` лишились `registrations`.
    Реєстрації з функціями — runtime-код Client Project, а не конфіг (C-27). Модуль відкидає
    невідомі ключі `cms.config.ts` (після ревʼю 001–004c). При синхронізації Google Doc прибрати.
29. Б3 §18 та інші приклади `import type { … } from 'nuxt-cms-core'` — читати як
    `from 'nuxt-cms-core/types'`. Корінь пакета — `nuxt.config.ts` (Layer entry), тож типи мають
    окремий entry (006). При синхронізації Google Doc виправити.
30. Summary §29, Блок 15 і дизайн-ТЗ §8 — примітки «довгострокове бачення; у V1 — C-97». Analytics
    (дизайн-ТЗ §6, Б15 §19–20) — епік 013. При синхронізації Google Doc додати.

### Відкриті рішення в тексті

Позначені `⚠ Відкрите рішення` (Summary §10, TF «Міграції», DB v1 «Pages», Б3 §4, Б8 Publish,
Б9 §22, Б10 §3) і посилаються на реєстр §6.

### Не змінено свідомо

Решта формулювань, що розходяться з планом, але є відкритими питаннями, лишились як є —
їх закривають рішення з §6 перед відповідним епіком:

| Формулювання в доці | Рішення |
| --- | --- |
| `v-model` / `modelValue` у прикладах і API primitives (Б3 §5, §9, §31, Б4, Б12) | C-47: читати як `:value` + `field-key`, дефолт — slot |
| Два механізми реєстрації колекцій — config і `registerCollection` (Б13 §5 vs §39) | C-101: лише `cms.content.ts` |
| Docker «не вимагається» (Б20 §45) | C-37 |
| Різний набір CI-перевірок (Б18 §29, Б20 §15) | D-55 |
| Restore «створити / оновити Draft» (Б8 §14) | C-57 |
| Force unlock «з відповідними permissions» (Б8 Content Lock) | C-55 |
| History включає налаштування (DB v1) | C-135: без ревізій, лише Activity |
| «Базова» validation на Save Draft (Б3 §20 vs Б8 §28) | C-58 |
