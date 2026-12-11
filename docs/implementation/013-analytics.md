# 013 — Analytics (GA4)

> **Статус: реалізовано, рев'ю.** Рішення — MASTER_PLAN C-113…C-118 (були D-62, D-63). `done` — після рев'ю й
> підтвердження автора.

Власник бачить основну статистику сайту в адмінці, не відкриваючи Google. Дані — GA4 Standard + Data API; заявки — сама
CMS. Розробник налаштовує все один раз через env ([гайд](../guides/analytics.md)); власник нічого не підключає.

Передісторія: spike власної аналітики на Supabase ([звіт](../research/013-analytics-spike/013-analytics-spike-report.md))
→ рішення автора на користь GA4 → рев'ю інтеграції ([рев'ю](../research/013-analytics-ga4-review.md)) → план з
уточненнями зовнішнього рев'ю.

Свідомо **не** робили (свій період дат додано пізніше рішенням автора — див. «Зміна scope: свій період»): real-time, події й цілі, конверсію, UTM-звіти, Search Console, Web
Vitals, CSV, позначки Activity на графіку, статистику в Edit Mode, кілька провайдерів, `hostName`-фільтр, об'єднання
мовних версій, назви записів Content у Top pages, CMP, live-вимкнення у відкритих вкладках, Workload Identity
Federation, поле GA ID у SEO, заявки на графіку (TODO — MASTER_PLAN §3).

Джерела: architecture.md Б15 §19–20, Б21 §36; дизайн-ТЗ §6; R-17.

## Що зроблено

**Дані** (`supabase/migrations/20261210100000_cms_analytics.sql`):
- `cms_site_settings.analytics_enabled boolean default true` — публічне (anon читає з рядком налаштувань), `grant update`
  для `authenticated`.
- `cms_can()`: `analytics.view` (owner, admin), `analytics.manage` (owner). TS-матриця — `app/auth/permissions.ts`.
- Тригер `cms_site_settings_guard_analytics` (`before update`): зміна поля без `analytics.manage` → `42501`. RLS рядкова,
  а `settings.update` має й admin. Запис без CMS-користувача (міграції, secret key) не перевіряється.
- `cms_site_settings_activity()`: поле `analytics_enabled` з `from` / `to` → події «Увімкнено / Вимкнено збір
  статистики».
- pgTAP `supabase/tests/database/cms_analytics.test.sql` (11).

**Конфіг:**
- `cms.config.ts` → `analytics: { consent: 'required' | 'not-required', timeZone: IANA ('UTC'), exclude: string[] }`
  з перевіркою формату (`src/config.ts`). Playground — `consent: 'not-required'`.
- runtimeConfig (`src/module.ts`): `public.cms.analyticsMeasurementId`, `cms.analyticsPropertyId`,
  `cms.analyticsCredentials`.

**Сервер** (`server/cms/analytics/`, маршрут `server/api/cms/analytics/overview.get.ts`):
- `credentials.ts` — JSON ключа сирим / base64 / з `\n`; стани `not_configured` / `misconfigured`
  (`incomplete` / `property` / `credentials`).
- `ga4-reports.ts` — запити й мапінг у `CmsAnalyticsOverview` (чиста функція):
  - batch із 5 звітів (summary з `current` / `previous`, timeseries, pages, channels, devices) + окремий `countries`
    (`countryId`); усі breakdowns — `orderBys` за метрикою;
  - Visitors = `activeUsers`; пропущені дати — 0 лише коли якість чиста, інакше null; частки — серед категорій звіту;
    країни — top 5 + `__other`; обидва рядки summary відсутні → `collecting`; прапорці thresholding / sampling /
    `(other)` → `partial`.
- `ga4.ts` — `google-auth-library` (JWT, scope `analytics.readonly`) + REST, timeout 10 с; помилки за `error.status`
  → `misconfigured` / `quota` / `unavailable`; тіло й ключ не логуються; `returnPropertyQuota` — лише з `cms.debug`.
- `cache.ts` — *спочатку слот на період; замінено кешем за датами `from|to` (до 20 діапазонів, LRU), див. «Зміна scope:
  свій період»*: свіжий звіт 15 хв, in-flight, при помилці — останній успішний як `stale` з його днями, спільний
  cooldown провайдера (15 хв misconfigured, 5 хв решта).
- Діапазон дат — `app/primitives/analytics-range.ts` (спершу `server/cms/analytics/range.ts`, перенесено для
  календаря): період `{N}daysAgo..yesterday` і попередній тієї ж довжини; межі днів у часовому поясі з урахуванням
  переходу на літній час.
- `overview.ts` — збирає GA4, заявки (`forms.repository.countByRange`, inbox + archived) і перемикач; заявки
  рахуються **за датами того звіту, що показується** (і для `stale`); джерело, що впало, дає null, а не 0;
  `timeZoneMismatch`, `reportUrl`.
- Маршрут: `getAuthUser` → 401, `cms_can('analytics.view')` під сесією → 403, `?period=7|30|90` або `?from=&to=` (див. «Зміна scope: свій період»), інакше → 400,
  `Cache-Control: private, no-store`.

**Адмінка:**
- `/admin/analytics` (`app/pages/admin/analytics/index.vue`): періоди в `?period=`, дати й «оновлено N хв тому»,
  примітка про затримку Google, «Відкрити в Google Analytics»; банери станів (`analytics-view.ts →
  analyticsNotices`); 4 KPI (перші три — перемикачі графіка з `aria-pressed`, без нового запиту); графік; Top pages
  (назва з `cms.content.ts` / відомих сторінок за точним шляхом, посилання лише через `safeEditPath`), джерела,
  пристрої, країни (`Intl.DisplayNames`) з CSS-барами.
- `useAdminAnalytics` — завантаження після mount, лічильник запитів (стара відповідь не перезаписує нову).
- `AdminLineChart.vue` — Chart.js без обгортки (лише line-частини), кольори з `--cms-*`, без анімації, null — розрив,
  прихована таблиця для screen reader, `destroy()` при unmount; вантажиться як `LazyAdminLineChart` у `<ClientOnly>`.
- Сайдбар: пункт «Аналітика» з `analytics.view`. `AdminShell` ставить `localStorage['cms:staff']`.
- Settings → Загальні: секція «Статистика» лише з `analytics.manage`, перемикач зберігається одразу
  (`SettingsRepository.setAnalyticsEnabled`), підпис «не налаштовано розробником», коли немає Measurement ID.

**Сайт:**
- `app/plugins/cms-analytics.client.ts` — нічого без Measurement ID і в dev. Перший перегляд — на `app:mounted`;
  далі `router.afterEach` (лише зміна path) → надсилання на `page:finish` (або через 1,5 с); `beforeEach` у `/admin`
  одразу зупиняє тег. `analytics_enabled` — з payload `cms:site-settings:*`, інакше один anon-запит; помилка → не
  трекаємо.
- `app/primitives/analytics-tracker.ts` — один стан і `evaluate()` / `canTrack` для всіх входів; скрипт максимум раз;
  до його завантаження в data layer нічого не кладеться (відмова під час завантаження нічого не відправляє);
  перегляди прив'язані до навігацій (A → B → A — три, повторна згода не дублює); зупинка: `ga-disable` → consent
  `denied` → видалення `_ga*` (для відкликаної згоди).
- `app/primitives/analytics-url.ts` — `page_location` без query / hash крім `utm_source/medium/campaign`; referrer —
  зовнішній origin + шлях на першому перегляді, далі попередня публічна сторінка; `/admin` і `exclude` (цілі сегменти, з
  мовним сегментом попереду).
- `useCmsAnalytics().setConsent()` — публічний API для банера сайту; службове (`cms:staff`, стан згоди) — у
  `app/primitives/analytics-state.ts`, не в auto-imports.

**Залежності:** `google-auth-library` ^11.3.4 (Apache-2.0, лише сервер), `chart.js` ^4.6.2 (MIT, лише чанк адмінки;
маркер у `check:bundle`).

**Тести:** `tests/analytics-server.test.ts` (діапазони й літній час, credentials, запити, мапінг, кеш, збирання),
`tests/analytics-tracker.test.ts` (URL, exclude, consent, адмінка, staff, A → B → A), `cms-config`, `auth-permissions`;
pgTAP `cms_analytics`. Сценарії — [analytics](../testing/analytics.md).

## Відхилення від плану

- Країни — `countryId` (ISO) замість `country`: адмінка підписує мовою адмінки.
- Назви сторінок у Top pages підставляє адмінка (реєстр `cms.content.ts` є лише там), а не сервер: у контракті немає
  `label`.
- `timeZoneMismatch` і `reportUrl` — у `provider`, без окремого `diagnostics`.
- Зміна лише query — не новий перегляд (фільтри, пагінація).

- `#cms/config` тепер пишеться на диск і видимий Nitro (`write: true`, як `#cms/forms`): його читає маршрут аналітики.
- P1-12 підтвердився без запасного варіанта: `getAuthUser(event)` працює в Nitro (запит без сесії → 401), окремий
  `server/cms/session.ts` не знадобився.
- «Оновлено N хв тому» — звичайний таймер: `useNow` у цій версії VueUse не має `interval`.

## Після рев'ю реалізації (2026-11-28)

Зовнішнє рев'ю звіту + перевірка гіпотез по коду. Підтверджене виправлено, з регресійними тестами:

- **Приватні шляхи блокуються до переходу** (`exclude`, не лише `/admin`): `leaving()` зупиняє тег і тримає його
  вимкненим до кінця навігації; поточна сторінка не змінюється.
- **Скасована навігація** (`afterEach` з `failure`) → `cancelled()`: трекінг поточної сторінки відновлюється через
  `canTrack`, без повторного `page_view`.
- **Очищена адреса для всіх подій:** `gtag('set', { page_location, page_referrer, page_title })` перед `config` (до
  зняття `ga-disable`), на кожній публічній навігації і перед `page_view`; приватний шлях не стає ні адресою, ні
  referrer. У гайді — GA4 Data Redaction як додатковий захист.
- **`cms:staff` ставить `cms-auth`** лише після допуску активного CMS-користувача (усі `/admin`, включно з прямим входом
  в Edit Mode); з `AdminShell` прибрано.
- **Абсолютні дати** в усіх запитах GA4 (`range.from/to/previousFrom/previousTo`): той самий діапазон для GA, заявок,
  кешу й UI.
- **Часткові помилки:** `Promise.allSettled` — впав countries → решта є (`partial`, `countries: null`); впав batch →
  країни є; обидва → помилка batch. Кеш не робить неповний звіт fallback-ом (`isComplete`).
- **Токен Google з таймаутом:** `transporterOptions.timeout` 10 с на HTTP-запит токена + загальний дедлайн 15 с
  (бібліотека повторює POST токена). Ключ, який Google відхиляє, — `misconfigured`, дедлайн — `unavailable`.
- **Відсутній рядок summary** → 0 лише за чистої якості, інакше null.
- pgTAP: anon і користувач без CMS-ролі не змінюють `analytics_enabled` (13 тестів).
- Документація: звірка Measurement ID і Property ID; обмеження V1 — синхронізація `cms:staff` між вкладками (з
  наступного переходу), кеш сторінок Client (prerender / ISR / SWR несуть старе `analytics_enabled`).

Не підтвердилось: гонки навігації (id навігації + `sentNavigation`), обхід прав через кеш (права до кешу), зміна
матриці `cms_can()`, секрети в публічних артефактах, дублюючий GA-код (SEO-розділу ще нема). Залишається
непідтвердженим без браузера: чи зупиняє `ga-disable` автоматичні події вже завантаженого тега.

## Зміна scope: свій період (2026-11-28, рішення автора)

До 013 додано вибір свого діапазону дат (було в «не робили»):
- **Правила** (`app/primitives/analytics-range.ts`, спільні для сервера й календаря): 1–365 днів включно, не раніше ніж
  2 календарні роки тому (продуктове рішення V1, не ліміт GA4), до вчора; усі межі — дні `analytics.timeZone`.
  Попередній період — така сама кількість днів, закінчується напередодні (на нього межа 2 роки не діє).
- **API:** `?period=7|30|90` або `?from=YYYY-MM-DD&to=YYYY-MM-DD`, без параметрів — 30. Сервер відмовляє (400) на обидві
  форми разом, одну дату, повторений параметр, неіснуючу дату, майбутнє / сьогодні, зворотний порядок, > 365 днів,
  старіше 2 років. Контракт: `period: 7 | 30 | 90 | 'custom'` — те, що просили, навіть зі спільного кешу.
- **Кеш** (`server/cms/analytics/cache.ts`): ключ — фактичні `from|to` (пресет і ті самі дати — один звіт), до 20
  діапазонів з LRU, TTL 15 хв, in-flight; stale — звіт точно того діапазону (повний переважає неповний), для пресету ще
  його останній звіт будь-якого дня (до 3 слотів); custom ніколи не отримує чужий діапазон. Спільний cooldown провайдера
  в інстансі: quota / 5xx / timeout — 5 хв, misconfigured — 15 хв; зміна діапазону його не обходить; помилка аргументів
  одного запиту (`INVALID_ARGUMENT`, тип `request`) cooldown не вмикає.
- **UI:** поруч із 7 / 30 / 90 — той самий `AdminDatePicker` (`range`), що в модалках, без окремої панелі. Поле завжди
  показує дати звіту на екрані; свій період — вибір дат у ньому і «Застосувати» в самому календарі (нові необов'язкові
  параметри компонента `confirm` — кнопки календаря замість автозастосування, і `maxDays`; за замовчуванням поведінка
  полів у модалках та сама). Календар не дає вибрати недопустимий діапазон (min / max / 365 днів), сервер перевіряє
  знову. Активний свій період підсвічує поле. Вибір у URL (пресети теж — без `replace`, тож back / forward його
  відновлює); графік — щоденно, до 365 точок, підписи осі прорідженні (до 8).
- **Часовий пояс браузера:** межі календаря тепер передаються як локальні дні (`localDay` в `app/admin/dates.ts`), а не
  рядком, який бібліотека могла б прочитати як UTC-північ (на день раніше західніше UTC). Стосується й полів дат форм
  Content.
- `range.ts` перенесено з `server/cms/analytics/` у `app/primitives/analytics-range.ts`: його використовує й адмінка.
- Завантаження екрана — `app/admin/analytics-loader.ts` (лишає лише останню відповідь, не повторює запит, що вже йде).
- Тести: `tests/analytics-range.test.ts` (1 / 365 / 366 днів, неіснуючі / майбутні / старі дати, високосний рік, DST,
  попередній період, параметри, спільний ключ, пояси UTC−10 і UTC+14, loader), кеш і збирання — в
  `tests/analytics-server.test.ts`.
- `returnPropertyQuota` для 7, 90 і 365 днів — у перевірці з тестовою Property.

## Браузерна перевірка і ролі (2026-11-28)

Production-збірка playground на ізольованому стеку `-g1`, фейковий Measurement ID `G-TEST013XX` (скрипт Google для нього
віддається), синтетичні користувачі `anl-{owner,admin,editor}-013@example.test` у `-g1`, згенерований синтетичний ключ
service account (Google його відхиляє → `misconfigured`, так проходить весь шлях кешу). Запити до Google — у вкладці
мережі headless-браузера (параметри `en`, `dl`, `dr`, `dt`).

| Сценарій | Результат |
| --- | --- |
| Позитивний контроль: `/?utm_source=…&email=…` | скрипт вантажиться, рівно один `page_view`; `dl` з `utm_source`, без `email` |
| SPA-перехід на `/about` | один `page_view`, `dr` — попередня сторінка, `dt` — «About — Luminary» |
| SPA-перехід у `/admin` | жодного запиту |
| Назад на `/` | трекінг відновлюється, один `page_view` |
| «Decline analytics» на сторінці з активним тегом, далі SPA-перехід | жодного запиту; cookie `_ga`, `_ga_TEST013XX` видалені |
| Позначка `cms:staff`, нове завантаження | скрипт Google не вантажиться |
| Перше відкриття `/admin/login` у чистому стані | скрипт не вантажиться |
| Контроль: `/` у тому ж чистому стані | скрипт і `page_view` є |
| Ролі | anon 401 · owner 200 · admin 200 · editor 403 (і після запитів owner на ті самі адреси) · зіпсована сесія 401 · неіснуюча дата, обидві форми, повторений параметр, майбутнє — 400; `Cache-Control: private, no-store` |

**Знайдено й виправлено перевіркою:**
- `dt` при SPA-переході був заголовком попередньої сторінки: `page:finish` настає раніше, ніж head-менеджер пише title.
  Тепер перегляд іде на `dom:rendered` unhead (`injectHead(nuxtApp).hooks`), запасні таймери — 500 мс після
  `page:finish` і 1,5 с.
- Owner і admin отримували 500: Nuxt розбирає env, тож `NUXT_CMS_ANALYTICS_PROPERTY_ID=123456789` приходить числом (а
  сирий JSON ключа — об'єктом). `readGa4Setup` тепер приймає число й об'єкт; тест.
- Playground: кнопка «Decline analytics» у футері — замість банера сайту (`useCmsAnalytics().setConsent('denied')`).

**Не доведено:** чи зупиняються **автоматичні** події вже завантаженого тега після відмови. Контроль (вкладка
прихована, прокрутка при активному тезі) з фейковим ID автоматичних подій не дав — тож їхня відсутність після `denied`
нічого не доводить. Лишається для тестової GA4 Property (DebugView).

## Числа поруч із відсотками (2026-11-29, рішення автора)

- Джерела, пристрої, країни: у рядку кількість візитів і частка (`3 270 · 41%`), підпис блоку «візити · частка».
  Числа — це `sessions` з GA4 (`CmsAnalyticsShare.value`), частку рахує Core; сума рядків може трохи відрізнятися від
  «Візитів» у картці (пороги, `(other)`), про це вже каже примітка «Частина даних приблизна».
- KPI-картки: під дельтою — значення попереднього періоду («було 4 282»), база відсотка.

## Деталізація всередині груп (2026-11-29, рішення автора)

- Ті самі звіти з другим виміром, без нових запитів: група каналу → `sessionSource`, тип пристрою → `operatingSystem`.
  Розгортаються лише «Соцмережі», «Реклама в соцмережах» та «Інші сайти» (`Referral`); пошук, email та решта — одним
  рядком, країни — без міст (рішення автора: зайва деталізація). Ліміт 250 рядків; звіт, обрізаний по ліміту,
  позначається як приблизний (`quality.otherRow`), Top pages — ні (там обрізання — норма).
- Назви каналів: `Referral` — «Інші сайти» / «Other websites», `Unassigned` — «Невідомо» / «Unknown»; додано назви
  рідших каналів GA4 (відео- та банерна реклама, Google Ads, покупки, партнери, SMS, push, аудіо).
- Контракт адитивний: `CmsAnalyticsShare.children` — шість найбільших і `__other`; нема, коли нема що розрізняти
  (лише `(direct)` / `(not set)` / сама група).
- Назви джерел зводяться до зрозумілих (`l.instagram.com`, `instagram.com`, `ig` → Instagram; `lnkd.in` → LinkedIn;
  `t.co` → X (Twitter); `m.facebook.com` → Facebook; Google, Bing, ChatGPT…), `Macintosh` → macOS; невідоме — як є,
  лише текстом.
- Екран: рядок групи — кнопка з `aria-expanded` / `aria-controls`, всередині — назва, кількість візитів і смужка відносно
  групи. Гайд: UTM-мітки для соцмереж (вбудовані браузери часто не передають referrer).
- Тести: групування, нормалізація, шість + «Інші», які канали розгортаються, системи, країни без міст, позначка
  обрізаного звіту.

## Розкладка й donut для пристроїв (2026-11-29, рішення автора)

- Дві незалежні колонки (ліва: популярні сторінки; права: джерела, під ними пристрої) і під ними «Країни» на всю ширину
  (третій рядок сітки — починається після вищої з колонок), з рядками у дві колонки (на мобільному — в одну). Картка має
  природну висоту, а верхні колонки закінчуються на одній лінії: остання картка кожної колонки добирає вільне місце (вміст
  — угорі); без фіксованих висот і внутрішньої прокрутки; на мобільному — одна колонка.
- Пристрої: `AdminDonutChart.vue` (Chart.js `DoughnutController` + `ArcElement`, токени, без анімації, прихована таблиця,
  `destroy()`; фіксований квадрат 168 px — не змінюється при розгортанні легенди; у центрі — сума сегментів) поруч із
  легендою, під ним у вузькій картці (container query). Кольори за типом пристрою, не за порядком (`deviceColor`).
- `AdminAnalyticsList.vue` — спільний список зі смужками й розгортанням (джерела, країни, легенда пристроїв).
- Решта списків і розгортання соцмереж / інших сайтів без змін; donut — лише для пристроїв.

## Після рев'ю 013 (2026-11-29)

- **SEC-1.** `isAdminPath` / `isExcludedPath` (`app/primitives/analytics-url.ts`) порівнюють шлях без урахування регістру
  й після `decodeURIComponent`, як vue-router (`/Admin`, `/%61dmin`, `/Account/x` більше не обходять перевірку).
  Некоректне кодування (`/about%zz`) вважається приватним — tracking не стартує. Нормалізація лише для перевірки, адреса
  в Google не змінюється; межі сегментів і мовний префікс збережено. Тести: регістр, кодування, некоректне кодування,
  локалізовані й схожі дозволені шляхи, сам трекер.
- **ARCH-3.** Графіки беруть кольори через `app/admin/chart-token.ts`: токен `--cms-*` читається з елемента всередині
  `.cms-admin`, де він завжди визначений; якщо його немає — `undefined`, і Chart.js використовує власне значення, а не
  дубль кольору в коді.
- **ARCH-4.** Виправлено коментар `AdminLineChart` (`LazyAdminLineChart`, а не `defineAsyncComponent`).
- **ARCH-5.** `tests/analytics-repository.test.ts`: запит, 401 / 403 → `permission_denied`, інше → `unknown` із `cause`.
- **Тимчасовий mock видалено:** `server/cms/analytics/mock.ts`, гілки `TEMPORARY (013 mock)` у `overview.get.ts`,
  `CMS_ANALYTICS_MOCK` у `playground/.env`. У production-коді залишків немає.
- **Doc drift:** запис (кеш, `range`, параметри маршруту), MASTER_PLAN C-114 і C-118, сценарії ANL-ADM-07…09 та
  ANL-TRK-11.
- **Знайдено на реальній Property (2026-11-30):** хибне попередження «Часові пояси відрізняються» — Google повертає
  `Europe/Kiev`, у конфігу `Europe/Kyiv` (та сама зона). Порівняння за назвою замінено на `sameTimeZone`
  (`app/primitives/analytics-range.ts`): рівні зсуви UTC протягом 2024–2028 років, невідома назва — не збіг. Тести.
- Без змін за рішенням автора: SEC-2 (виняток `auth.uid() is null` — навмисний), ARCH-1 (маршрут ходить у Supabase як
  інші `server/` модулі, напр. `form-store.ts`), ARCH-2 (`index.vue` не розбиваємо; повернутися при Dashboard 015).

## Перевірка на тестовій GA4 Property (2026-12-11)

Property «CMS Core TEST» (Europe/Kyiv), production-збірка playground на ізольованому стеку `-g1`, трафік — звичайний
Chrome з чистим профілем (headless GA4 відсіює як ботів).

| Що | Результат |
| --- | --- |
| Звіти | 7 / 30 / 90 / 365 днів і свій період — `ready`; цифри CMS збігаються з прямим `runReport` (2 / 5 / 14, сторінки, джерела, пристрої, країни) |
| Квота (`returnPropertyQuota`) | запит звіту — 1 токен; залишок ~199 880 з 200 000 на добу |
| Екран | періоди, перемикання метрики без запиту, свій період лише після «Застосувати», Back, розгортання пристроїв — працюють |
| Адреса | `email` і query referrer-а в Google не йдуть, `utm_*` лишаються |
| «Decline analytics» | після кліку — жодного запиту (SPA-переходи, прокрутка, прихована вкладка), cookie `_ga*` видалені |
| `/admin`, `/Admin`, `/%61dmin` | жодного запиту |

**Знайдено й виправлено:**
- **Подвійний `page_view` на кожному повному завантаженні.** Зі справжньою Property тег сам надсилає `page_view` на
  `config`, хоча там `send_page_view: false` (з вигаданим ID цього не видно). Допомагає лише `gtag('set',
  { send_page_view: false })` **перед** `gtag('js')`. Після виправлення — рівно один перегляд на сторінку, і він
  відправляється одразу, а не через 5 с.
- **Графік не стискався разом із вікном** (звуження вікна, поворот планшета → горизонтальний скрол): неявні колонки
  `.analytics` і `.analytics-panel` росли під canvas — тепер `minmax(0, 1fr)`. На 390 px кнопки періодів тепер
  вміщуються в один рядок.

**Деталізація на даних Google (2026-12-11, звіт за 11.12 через `fetchGa4Overview` + мапінг):** 12 відвідувачів / 12 візитів /
32 перегляди, збігається з прямим запитом. Соцмережі → Instagram (з `instagram.com`), Реклама в соцмережах → Facebook,
Інші сайти → `example.org`, пристрої: desktop → macOS, mobile → Android, країни без міст, Top pages `/ 20 · /blog 6 ·
/about 3 · /careers 3` — це рівно сума запусків (до виправлення дубля кожне завантаження давало 2 перегляди, після —
1). Звіт за сьогодні екран не показує (діапазон до вчора), тому візуально розгортання соцмереж на реальних даних
дивимось з 12.12.

Спостереження: сума джерел (16) більша за «Візити» (12) — GA віддає 4 сесії як `Unassigned (not set)`, а прапорців
якості (thresholding / `(other)`) немає, тож примітки «Частина даних приблизна» екран не показує. Схоже на наслідок
тестового трафіку (подвійні `page_view` до виправлення); якщо повториться на живому сайті — розглянути.

## Перевірки на кінець

2026-11-28, після виправлень рев'ю, свого періоду й браузерної перевірки: vitest 758 / 66 файлів; pgTAP `cms_analytics` (13) + `cms_permissions` + `cms_activity` — 88 (ізольований стек
`-g1`, робочий стек не змінювався); typecheck; lint; build; `check:bundle` (public без Admin / Editor / Chart.js);
зібраний сервер: `/api/cms/analytics/overview` без сесії → 401. **Не перевірено:** реальна GA4 Property (звіти, DebugView,
сценарії [analytics](../testing/analytics.md)) — потрібні тестова Property і service account від автора.
