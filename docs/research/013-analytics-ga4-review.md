# 013 — GA4: рев'ю архітектури перед реалізацією

Дата: 2026-11-28. Це рев'ю, а не реалізація. Провайдера вже обрано: GA4 Standard + Data API. Код, міграції й
залежності не змінювались.

Позначки: **[Ф]** — факт з офіційної документації або коду, **[П]** — припущення чи неофіційне джерело, перевірити
на першому зрізі.

---

## 1. Вердикт

**Архітектура придатна. Блокерів (P0) не знайдено.** Більшість ризиків не в коді, а в семантиці даних GA4
(Users, часовий пояс, затримка, мінімальні пороги приховування даних), у тому, що саме відправляє gtag (Enhanced
Measurement, URL з query) і в consent. Рішення прості, нових таблиць і інфраструктури не потребують.

Мінімальна зміна БД:

- одна колонка `cms_site_settings.analytics_enabled`;
- право `analytics.view` (оновити `cms_can()` і TS-матрицю);
- рядок у тригері Activity для налаштувань.

Заявки рахуються наявними запитами з RLS, без нового RPC.

## 2. Підтверджені рішення

| Рішення | Статус | Чому |
|---|---|---|
| GA4 + Data API, service account, server-only env | ✅ | Інтеграція вкладається в квоти із запасом (§3, P1-9) |
| Без OAuth / Connect / Integrations | ✅ | Відповідає C-17, C-97 |
| `GET /api/cms/analytics/overview?period=7\|30\|90` | ✅ | Один маршрут, один нормалізований контракт (§7) |
| Перевірка `getUser()` + `cms_can('analytics.view')` | ✅ | Є готовий `getAuthUser(event)` у [supabase-auth.ts:110](../../app/data/supabase-auth.ts#L110) (див. P1-12) |
| Кеш у пам'яті на 15 хв | ✅ | Достатньо, Redis не треба (P1-10) |
| Заявки з Forms: inbox + archived, без spam | ✅ | Індекс `(location, created_at desc)` уже є [Ф: cms_forms.sql:162]; RLS `forms.view` = ті самі owner/admin |
| Chart.js | ✅ | chart.js 4.6.2, MIT, одна залежність `@kurkle/color` [Ф: npm]. Див. спрощення S-3 |
| Basic Consent Mode: без consent немає скрипта | ✅ | Google: у basic mode до згоди «nothing is sent to Google» [Ф][g-consent] |
| Мовні версії не об'єднуємо, без Activity markers, без custom range | ✅ | Без зауважень |

## 3. Знахідки

### P0

Не виявлено.

### P1 — врахувати у V1

**P1-1. «Visitors» = `activeUsers`, а не `totalUsers`.**

- *Проблема.* `totalUsers` — «users who have logged at least one event», `activeUsers` — «distinct users who visited»
  [Ф][g-schema]. У стандартних звітах GA4 стовпець «Users» показує саме Active users [П: сторонні джерела][users]. Якщо
  взяти `totalUsers`, цифра в CMS не збігатиметься з тим, що власник побачить після «Open in GA».
- *Рішення.* `activeUsers`. Перевірити на першому зрізі: число в CMS = «Users» у звіті GA за той самий період.

**P1-2. Унікальні за період — окремий звіт без `date`.**

- *Проблема.* Сума денних `activeUsers` перебільшує кількість унікальних відвідувачів. Документація не пояснює
  семантику `metricAggregations: TOTAL` для нескладних (неадитивних) метрик [Ф][g-run], тож покладатися на неї не
  можна.
- *Рішення.* Окремий summary-звіт без dimensions і з двома `dateRanges` (поточний і попередній). Кожен рядок містить
  індекс діапазону [Ф][g-run]. Графік — окремий звіт з `date`.

**P1-3. Періоди, часовий пояс, незавершений день.**

- *Проблема.*
  - День і `date` рахуються в часовому поясі Property. `ResponseMetaData.timeZone` повертає «the property's current
    timezone» (IANA) [Ф][g-meta].
  - Дані Standard — «typical 12 hours», вікно обробки «24-48 hours», цифри можуть змінюватися [Ф][g-fresh].
  - У Core немає налаштування часового поясу [Ф: grep].
- *Рішення.*
  - Поточний період: `{N}daysAgo` … `yesterday`. Попередній: `{2N}daysAgo` … `{N+1}daysAgo`. Однакова тривалість,
    відносні дати в поясі Property, сьогоднішній день не включаємо (як у «Last N days» в GA).
  - Межі для підрахунку заявок рахуємо в поясі з `metadata.timeZone` тієї ж відповіді. Окремий env не потрібен.
  - Якщо GA недоступний — UTC з підписом.
  - Під заголовком постійний текст: «Google оновлює дані із затримкою до 48 год». `fetchedAt` — час отримання даних,
    а не їхня актуальність.

**P1-4. Відсоток зміни.**

- *Проблема.* Попереднє значення 0 дає ділення на нуль. Також усі значення можуть бути null через недоступність.
- *Рішення.* `changePercent: number | null`. При `previous = 0`: null, у UI «—» (або «нове», якщо `current > 0`).
  Округлення до цілого. Значення не показуємо, якщо джерело недоступне: null, а не 0.

**P1-5. Знаменник у breakdowns.**

- *Проблема.* Сума сесій по каналах чи пристроях може не збігатися з summary: тут працюють пороги приховування,
  `(not set)` і окремий запит.
- *Рішення.*
  - Відсоток рахуємо від суми рядків **того самого звіту**.
  - Канали й пристрої: `limit` 25, отримуємо всі рядки.
  - Країни: top 5 плюс «Інші» = сума решти рядків. `limit` 250, щоб «Інші» були точними.
  - Top pages — абсолютні перегляди, без відсотків.
  - `(not set)` показуємо як «Невідомо».
- *Дублювання.* `sessionDefaultChannelGroup` і `deviceCategory` — атрибути сесії, тому сесія не дублюється між
  рядками [П: стандартна модель GA4]. Для сторінок рахуємо перегляди (`screenPageViews`), а не сесії, тож
  дублювання немає.

**P1-6. Прапорці якості даних у відповіді.**

- *Факт* [g-meta]:
  - `subjectToThresholding` — частину даних приховано мінімальними порогами;
  - `samplingMetadatas` — звіт семпльований;
  - `dataLossFromOtherRow` — частину об'єднано в `(other)`;
  - `emptyReason` — пояснення, чому звіт порожній.
- *Рішення.* Прокидати у контракт як `quality: { thresholded, sampled, otherRow }`, в UI — одна примітка «Дані
  приблизні». Google signals не вмикати (рекламні функції не потрібні): тоді приховування за порогами малоймовірне
  [П]. Порожній звіт без помилки означає стан «Збираємо дані».

**P1-7. Enhanced Measurement дублює page_view і відправляє зайве.**

- *Факт* [g-em]:
  - `page_view` в Enhanced Measurement «can't be turned off» і має опцію відправки за browser-history events;
  - site search читає параметри URL `q, s, search, query, keyword`;
  - form interactions шлють `form_id/name/destination` і текст кнопки (значення полів — ні).
- *Проблема.*
  - Ручний `page_view` у SPA разом з history-подіями дає подвійні перегляди.
  - History-подія спрацює й на клієнтський перехід у `/admin/login`.
  - Пошукові запити з URL потрапляють у GA.
- *Рішення.*
  - Ручний `page_view` через хук роутера, `send_page_view: false`.
  - **У чеклісті налаштування Property**: вимкнути history-based page views, а також site search, form interactions,
    scroll, outbound clicks, file downloads і video. V1 їх не показує, а site search і форми — зайві дані.
  - Перевірити в DebugView, що на один SPA-перехід приходить рівно один `page_view`. Як вимкнути history-опцію з коду,
    документація не описує, тож це крок налаштування [Ф: опис опції без назви поля].

**P1-8. Приватність URL і referrer.**

- *Проблема.* gtag бере повний `document.location` разом із query і hash, `document.referrer` теж може містити query.
  Водночас канали (Paid, Email тощо) визначаються за `utm_*` у `page_location` [П: стандартна модель GA4].
- *Рішення.* Перед кожною подією `page_location = origin + path` плюс лише параметри з allow-list `utm_source,
  utm_medium, utm_campaign`. Hash відкидаємо завжди. `page_referrer` — лише `origin + path` зовнішнього referrer-а.
  `page_title` — `document.title` (публічний контент CMS). Значень форм у подіях немає: наш plugin інших подій не
  шле.

**P1-9. Квоти — запас великий, але треба поводитися чемно з помилками.**

- *Факт* [g-quota]. Ліміти Standard:

  | Квота | Значення |
  |---|---|
  | Токенів на property за день | 200 000 |
  | Токенів на property за годину | 40 000 |
  | Токенів на project і property за годину | 14 000 |
  | Одночасних запитів на property | 10 |
  | Серверних помилок на project і property за годину | **10** |
  | Потенційно приховуваних за порогами запитів за годину | 120 |

  Більшість запитів коштує ≤ 10 токенів. `batchRunReports` — до 5 звітів в одному виклику, але кожен звіт
  рахується окремо в токенах і одночасності [Ф][g-quota][g-batch]. Як поводиться batch, коли падає один звіт, не
  описано [Ф: відсутнє].
- *Розрахунок.* Огляд = 6 звітів, тобто ~60 токенів [П: оцінка з «≤ 10»]. З кешем на 15 хв і трьома періодами це
  максимум 3 × 4 × 24 × 60 ≈ 17 000 токенів за день на один інстанс. Це 9 % денної квоти навіть у найгіршому
  випадку.
- *Рішення.*
  - `batchRunReports` з 5 звітами (summary, timeseries, pages, channels, devices) плюс паралельний `runReport`
    (countries).
  - Batch вважаємо атомарним: впав — секція GA недоступна, а заявки показуємо.
  - `returnPropertyQuota: true` — лише в debug-лог (`cms.debug`). Логуємо `tokensRemaining`, без тіла.

**P1-10. Кеш і помилки.**

- *Рішення.* Невеликий модуль `server/cms/analytics/cache.ts`: `Map<period, { value, fetchedAt, inFlight,
  retryAfter }>`.
  - TTL 15 хв.
  - Однакові паралельні запити об'єднуються в один `inFlight`.
  - При помилці показуємо **останню успішну відповідь** зі станом `stale`. Відповіді немає — `unavailable` з кодом.
  - Негативний кеш: 429 і 5xx — 5 хв (у Google ліміт лише 10 серверних помилок на годину). 403 і помилки
    налаштування — 15 хв зі станом `misconfigured`.
  - Timeout 10 с.
- *Serverless.* Кеш живе в межах інстансу. Холодний старт = новий запит до Google, що допустимо (P1-9).
- *Ізоляція.* У кеші лише дані property, нічого користувацького. Права перевіряються до звернення до кешу.
- *Заявки не кешуються:* це 2 дешеві `count` під сесією користувача.

**P1-11. Credentials і налаштування Google.**

- *Факт.*
  - Для організацій Google Cloud, створених з 3.05.2024, за замовчуванням діє політика «secure by default». Вона
    забороняє створювати ключі service account (`iam.disableServiceAccountKeyCreation`) [Ф][gcp-sbd].
  - Особистий Google-акаунт без організації цієї політики не має [П].
- *Рішення.*
  - **Одна змінна** `NUXT_CMS_ANALYTICS_CREDENTIALS` з JSON-ключем service account (сирий JSON або base64) замість
    пари `CLIENT_EMAIL` + `PRIVATE_KEY`. Так зникає проблема з переносами рядків у Vercel і ризик розсинхрону двох
    змінних. Якщо розробник вставить ключ з `\n`, парсер це прийме.
  - `NUXT_CMS_ANALYTICS_PROPERTY_ID` лишається окремо.
  - Мінімальні права:
    - Google Analytics Data API увімкнено в GCP-проєкті;
    - email service account додано в Property → Access management з роллю **Viewer**;
    - scope `https://www.googleapis.com/auth/analytics.readonly`.
  - Ротація: новий ключ → змінна в Vercel → redeploy → видалити старий ключ.
  - Секрет не потрапляє у відповідь і логи: помилку Google мапимо на код (`misconfigured | quota | unavailable`), тіло
    Google не логуємо.
  - Чекліст для розробника має описати обхід політики організації: виняток для проєкту або особистий акаунт.

**P1-12. Авторизація в Nitro-маршруті.**

- *Факт.*
  - `getAuthUser(event)` викликає `auth.getUser()` [Ф: supabase-auth.ts:110].
  - Але `readSupabasePublicConfig()` бере `useRuntimeConfig` з `#imports` Nuxt-застосунку [Ф: supabase.ts:2].
  - Маршрут форм цей клієнт не використовує.
  - Чи резолвиться цей імпорт у Nitro-бандлі, не перевірено [П].
- *Рішення.* Першим зрізом перевірити виклик `getAuthUser(event)` з `server/api`. Якщо не працює — створити
  server-only сесійний клієнт у `server/cms/`, так само як поруч лежить `supabase.ts` для secret-ключа.
  `cms_can('analytics.view')` викликати через `rpc` під сесією.

**P1-13. Дані з GA — недовірений вхід.**

- *Проблема.* Measurement ID публічний. Будь-хто може відправити хіт із довільним `page_location` [П: властивість
  gtag/collect], тому `pagePath` може містити розмітку або образливий текст. Шлях `edit_path` у CMS теж недовірений
  [Ф: edit-path.ts:1–12].
- *Рішення.*
  - Рендеримо лише текстом, без `v-html`.
  - Посилання «відкрити на сайті» — лише для шляху, що проходить перевірку безпечного шляху (`edit-path.ts`).
  - Обрізка до 200 символів.
  - Назву з CMS ставимо лише за точним збігом шляху.

**P1-14. Consent за замовчуванням «required» до появи CMP = нуль даних.**

- *Проблема.* Поки CMP немає, жоден сайт нічого не збиратиме, і власник бачитиме «Збираємо дані» без кінця.
- *Рішення.* Ключ у `cms.config.ts`: `analytics: { consent: 'required' | 'not-required' }`, за замовчуванням
  `'required'`. Розробник свідомо ставить `'not-required'` для сайтів, де це юридично допустимо, або викликає
  `setConsent()` зі свого банера.
- *Відкликання згоди* [Ф][g-privacy]: `window['ga-disable-ID']` «must be set before any calls to gtag()», тож після
  завантаження тега гарантії немає. `setConsent('denied')`:
  - припиняє наші `page_view`;
  - викликає `gtag('consent','update',{analytics_storage:'denied'})`;
  - видаляє cookie `_ga` і `_ga_<id>`;
  - ставить прапорець для наступних завантажень.
  Повне припинення автоматичних подій Google гарантоване **після перезавантаження** сторінки. У документації так і
  пишемо. CMP Client зазвичай перезавантажує сторінку сам.

**P1-15. Вимкнення власником (`analytics_enabled`).**

- *Факт.*
  - `cms_site_settings` читається anon-ом.
  - `useSiteSettings()` вантажить її через `useAsyncData` з ключем `cms:site-settings:<locale>` [Ф: useSiteSettings.ts].
  - Тригер Activity логує зміни налаштувань по полях [Ф: cms_activity.sql:550–600].
  - `settings.update` мають owner і admin [Ф: cms_activity.sql:77].
- *Рішення.*
  - Булева колонка в `cms_site_settings`. Public plugin читає її через той самий `useSiteSettings()`: SSR-payload
    спільний, тож окремого запиту на кожен перегляд немає. Якщо Client сам `useSiteSettings` не викликає, буде один
    невеликий запит на SSR-рендер сторінки.
  - Додати поле в тригер Activity.
- *Поведінка V1, яку чесно описуємо:*
  - діє з наступного повного завантаження сторінки;
  - відкриті вкладки рахуються до перезавантаження;
  - коли з'явиться публічний кеш (016), затримка дорівнюватиме TTL кешу;
  - звіти лишаються доступними, у звіті банер «Збір вимкнено».

**P1-16. Виключення трафіку.**

- *Рішення* — без коду визначення середовища:
  - plugin працює лише коли є `NUXT_PUBLIC_CMS_ANALYTICS_MEASUREMENT_ID` і не `import.meta.dev`;
  - у Vercel змінну задаємо **лише для Production scope**, тож preview, stage, local і playground її не мають;
  - маршрути `/admin/**` (зокрема Edit Mode) пропускаються в хуку роутера;
  - співробітники CMS: після входу `AdminShell` ставить у браузері `localStorage['cms:staff']=1` (VueUse
    `useLocalStorage` уже використовується [Ф]). Plugin його бачить і **не завантажує gtag зовсім**. Мережевих
    запитів немає, позначка лишається й після logout, тож власник, що дивиться свій сайт, теж не рахується.
  - Ціна: інший браузер чи пристрій співробітника буде порахований.
- `hostName`-фільтр у звітах — Deferred: тег вантажиться лише в production.

### P2 — бажано

- **P2-1. Перемикання графіка кліком по KPI** — лише Visitors / Visits / Page views. Ці три метрики вже є в
  timeseries-звіті, тож коштує це лише стан у компоненті. Form submissions по днях потребує нового RPC з
  групуванням (PostgREST не групує) — Deferred.
- **P2-2. Доступність графіка.** Canvas недоступний для screen reader. Додати `aria-label` з підсумком і приховану
  таблицю «дата — значення».
- **P2-3. Посилання «Open in Google Analytics».** `https://analytics.google.com/analytics/web/#/p{propertyId}/` [П:
  формат з UI, не документований]. Показувати завжди: якщо доступу немає, Google сам це скаже.

### Deferred

Form submissions по днях на графіку, `hostName`-фільтр, Workload Identity Federation (Vercel OIDC) замість ключа,
об'єднання мовних версій, назви записів Content у Top pages (потрібен резолвер route-шаблонів), live-вимкнення у
відкритих вкладках, CSP-nonce (Core CSP не задає; Client додає домени з §7).

## 4. Рекомендовані спрощення

- **S-1. Одна змінна з credentials** замість двох (P1-11).
- **S-2. Production визначає наявність Measurement ID** в env scope, без коду визначення середовища (P1-16).
- **S-3. Chart.js без vue-chartjs.** Один компонент: `onMounted` — `new Chart(...)`, `watch` — `chart.update()`,
  `onBeforeUnmount` — `chart.destroy()` (~40 рядків). Мінус одна залежність і проміжний шар. Реєструємо лише
  `LineController, LineElement, PointElement, LinearScale, CategoryScale, Tooltip, Filler`. Підписи дат —
  `CategoryScale` з `Intl.DateTimeFormat`, без date adapter. `animation: false`. Кольори — з
  `getComputedStyle(.cms-admin)` для `--cms-*` (темної теми в адмінці немає [Ф: grep]). `responsive: true,
  maintainAspectRatio: false` у контейнері фіксованої висоти. Компонент вантажимо через `defineAsyncComponent` і
  `<ClientOnly>`, тож Chart.js іде в окремий чанк адмінки. Маркер `chart.js` додаємо в `check:bundle`.
- **S-4. `google-auth-library` + REST**, без `@google-analytics/data`. Та бібліотека тягне `google-gax` (gRPC,
  protobuf-файли) [Ф: npm deps], що для Nitro зайве. `google-auth-library` 11.3.4 (Apache-2.0) підписує JWT і дає
  токен. Звіти — один `fetch` на `analyticsdata.googleapis.com/v1beta/properties/{id}:batchRunReports`. Власної
  криптографії немає.
- **S-5. Заявки без нового RPC:** два `select('id', { count: 'exact', head: true })` з `location in (inbox,
  archived)` і межами `created_at`. Метод `countByRange` у наявному `forms.repository.ts`.
- **S-6. Поле «GA ID» у Settings → SEO не робимо.** Єдине джерело правди — env. Прибрати з плану 015 і з §8 MASTER_PLAN.

## 5. Остаточний scope V1

**Адмінка `/admin/analytics`** (`analytics.view`: owner і admin):

- Шапка:
  - період 7 / 30 / 90 днів, за замовчуванням 30;
  - «Оновлено N хв тому» і примітка про затримку Google до 48 год;
  - Open in GA.
- 4 KPI зі зміною відносно попереднього періоду: Visitors (`activeUsers`), Visits (`sessions`), Page views
  (`screenPageViews`), Form submissions (з Core).
- Лінійний графік по днях. Перемикання Visitors / Visits / Page views — P2-1.
- Top pages: назва з CMS за точним збігом шляху або сам шлях, перегляди, top 10.
- Traffic sources: `sessionDefaultChannelGroup`, % сесій.
- Devices: % сесій, CSS-бари.
- Countries: top 5 + «Інші», % сесій.
- Стани:
  - `loading`;
  - `ready`;
  - `collecting` (порожньо без помилки);
  - `not_configured` (немає env; показує, що робити розробнику, і заявки);
  - `disabled` (банер, звіти є);
  - `partial` (прапорці якості або GA недоступний, а заявки є);
  - `stale` (остання успішна відповідь);
  - `unavailable`.

**Сайт:**

- Plugin gtag: production + Measurement ID + `analytics_enabled` + consent + не співробітник + не `/admin`.
- Ручний `page_view` з очищеним URL.
- `useCmsAnalytics().setConsent('granted' | 'denied')`.

**Settings:** перемикач «Збирати статистику» (`settings.update`), запис в Activity.

**Документація:** чекліст налаштування GA4 Property та GCP, CSP-домени.

## 6. Структура файлів

```
supabase/migrations/2026xxxx_cms_analytics.sql   analytics_enabled + cms_can('analytics.view') + рядок у тригері Activity
supabase/tests/cms_analytics.test.sql            pgTAP: право, колонка, Activity
app/auth/permissions.ts, app/types/auth.ts       analytics.view (owner, admin)
app/types/analytics.ts                           контракт (§7), реекспорт у nuxt-cms-core/types
app/data/repositories/forms.repository.ts        + countByRange(from, to)
app/data/repositories/analytics.repository.ts    getOverview(period) → $fetch('/api/cms/analytics/overview')
app/admin/useAdminAnalytics.ts                   стан сторінки, період, перемикач метрики
app/admin/analytics-view.ts                      форматування: дельта, відсотки, «Інші», (not set)
app/pages/admin/analytics/index.vue              сторінка (cms-auth + analytics.view)
app/components/admin/AdminLineChart.vue          Chart.js, async-чанк
app/admin/locales/{uk,en}.json                   cms.analytics.*
app/components/admin/AdminShell.vue              пункт сайдбару з permission; позначка cms:staff
app/plugins/cms-analytics.client.ts              gtag (public), без імпортів адмінки
app/composables/useCmsAnalytics.ts               setConsent (public API)
server/api/cms/analytics/overview.get.ts         auth → право → період → кеш → GA + заявки
server/cms/analytics/ga4.ts                      JWT (google-auth-library), batchRunReports + runReport, мапінг
server/cms/analytics/cache.ts                    TTL, inFlight, stale, negative cache
src/config.ts                                    analytics.consent; runtimeConfig: measurementId (public), propertyId + credentials (private)
scripts/check-public-bundle.mjs                  маркер chart.js
docs/guides/analytics.md                         налаштування для розробника
```

## 7. Контракти та ключові рішення

```ts
export type CmsAnalyticsPeriod = 7 | 30 | 90

export type CmsAnalyticsSourceStatus =
  | 'ready' | 'collecting' | 'not_configured' | 'misconfigured' | 'stale' | 'unavailable'

export interface CmsAnalyticsMetric {
  current: number | null          // null = unavailable, never a fake 0
  previous: number | null
  changePercent: number | null    // null when previous is 0 or unknown
}

export interface CmsAnalyticsShare {
  key: string                     // raw provider value, e.g. 'Organic Search', 'mobile', 'UA'
  label: string | null            // CMS page name for pages; null → UI translates/shows key
  value: number
  share: number | null            // 0..1 of the report's own sum; null for pages
}

export interface CmsAnalyticsOverview {
  period: CmsAnalyticsPeriod
  range: { from: string, to: string, previousFrom: string, previousTo: string } // YYYY-MM-DD in timeZone
  timeZone: string                // property time zone, 'UTC' when the provider is unavailable
  trackingEnabled: boolean
  provider: {
    id: 'ga4'
    status: CmsAnalyticsSourceStatus
    fetchedAt: string | null      // when Core fetched it, not data freshness
    quality: { thresholded: boolean, sampled: boolean, otherRow: boolean }
  }
  metrics: {
    visitors: CmsAnalyticsMetric
    visits: CmsAnalyticsMetric
    pageViews: CmsAnalyticsMetric
    formSubmissions: CmsAnalyticsMetric // own source, independent of provider.status
  }
  series: { date: string, visitors: number, visits: number, pageViews: number }[] | null // missing dates filled with 0
  topPages: CmsAnalyticsShare[] | null
  sources: CmsAnalyticsShare[] | null
  devices: CmsAnalyticsShare[] | null
  countries: CmsAnalyticsShare[] | null // top 5 + key '__other'
}
```

- **Межа провайдера** — один внутрішній модуль `server/cms/analytics/ga4.ts` з функцією
  `fetchGa4Overview(period) → Omit<CmsAnalyticsOverview, 'metrics.formSubmissions' | 'trackingEnabled'>`. Інший
  провайдер — сусідній файл з тією ж сигнатурою. Реєстру немає.
- **Dashboard (015)** використовує той самий маршрут і тип: бере `metrics` і `series`.
- **Звіти GA4** (усі — `{N}daysAgo..yesterday`):

  | Звіт | Dimensions | Metrics | Деталі |
  |---|---|---|---|
  | summary | — | activeUsers, sessions, screenPageViews | 2 dateRanges |
  | timeseries | date | ті самі три | |
  | pages | pagePath | screenPageViews | desc, limit 10 |
  | channels | sessionDefaultChannelGroup | sessions | limit 25 |
  | devices | deviceCategory | sessions | |
  | countries | country | sessions | limit 250 |

- **Конфіг:**

  | Змінна | Доступ |
  |---|---|
  | `NUXT_PUBLIC_CMS_ANALYTICS_MEASUREMENT_ID` | public, лише Production scope |
  | `NUXT_CMS_ANALYTICS_PROPERTY_ID` | server |
  | `NUXT_CMS_ANALYTICS_CREDENTIALS` | server, JSON або base64 |

  Неповна конфігурація (є Property ID без credentials або навпаки) дає `misconfigured` з текстом для розробника. Сам
  секрет у відповіді не з'являється.
- **CSP** для Client, з офіційного гайду [Ф][g-csp]:
  - `script-src-elem https://www.googletagmanager.com`;
  - `img-src https://www.googletagmanager.com https://*.google-analytics.com`;
  - `connect-src https://www.googletagmanager.com https://*.google-analytics.com https://*.google.com`.
- **Public bundle:** plugin ~1–2 KB, gtag — зовнішній async-скрипт після згоди й `app:mounted`. Chart.js,
  google-auth-library і код адмінки в public не потрапляють.

## 8. Мінімальні тести

- **Vitest (логіка):**
  - мапінг відповіді GA4 у контракт: dateRange-рядки, заповнення пропущених дат, `(not set)`, «Інші», частки від
    суми звіту, прапорці якості;
  - `changePercent` (0 → null, null → null);
  - періоди й межі в часовому поясі (зокрема перехід на літній час);
  - очищення URL і referrer (allow-list utm, без hash);
  - кеш: TTL, об'єднання in-flight запитів, stale при помилці, негативний кеш;
  - розбір credentials (JSON, base64, `\n`);
  - статус `not_configured` / `misconfigured`.
- **Permissions:** синхронізація `analytics.view` TS ↔ SQL (наявний тест підхопить).
- **pgTAP:** право, колонка, рядок Activity при зміні `analytics_enabled`.
- **Ручні сценарії** (`docs/testing/analytics.md`):
  - один `page_view` на SPA-перехід у DebugView;
  - `/admin` і `cms:staff` не трекаються;
  - preview без ID;
  - consent granted → denied → reload;
  - вимкнення в Settings;
  - 403 від Google (service account без доступу);
  - порожня Property;
  - `check:bundle`.

## 9. Трудомісткість і порядок [П]

| # | Зріз | Оцінка |
|---|---|---|
| 1 | Міграція + право + конфіг/env + контракт; перевірка авторизації в Nitro (P1-12) | 0,5–1 д |
| 2 | `ga4.ts` + кеш + маршрут + `countByRange`, тести мапінгу й кешу; перевірка на реальній Property (`activeUsers` = Users у GA) | 2 д |
| 3 | Сторінка адмінки: стани, KPI, breakdowns, i18n | 1,5–2 д |
| 4 | Графік (Chart.js, async-чанк, `check:bundle`) + P2-1 | 1 д |
| 5 | Public plugin + consent API + `cms:staff` + перемикач у Settings; перевірка в DebugView | 1,5 д |
| 6 | Гайд налаштування GA4/GCP, сценарії, запис 013 | 0,5–1 д |
| | **Разом** | **≈ 7–8,5 днів** |

## 10. Питання до автора

**Відповіді автора (2026-11-28):**

1. **Вимикає збір лише owner.** RLS рядкова (C-06), а `settings.update` має й admin. Тому потрібне окреме право
   `analytics.manage` (лише owner) і тригер, що відхиляє зміну `analytics_enabled` без нього. Альтернатива —
   колонка в окремій таблиці.
2. **Consent — головне, щоб можна було протестувати зараз.** Беремо `analytics.consent` у `cms.config.ts`
   (`'required'` за замовчуванням, `'not-required'` для playground і тестового сайту) плюс `setConsent()`.
3. **Visitors = `activeUsers` — так.** Це не «зараз онлайн», а унікальні відвідувачі за період; онлайн — real-time,
   поза V1.
4. **`cms:staff` — так.**
5. **GA ID у SEO — відкладено до плану розділу SEO (015).** Рекомендація для 015: Measurement ID лишається в env
   (поле в SEO, якщо буде, лише показує його read-only).
6. **Перемикач метрик — так**, Visitors / Visits / Page views. Підписи прості, вибрана картка підсвічена.

Нижче — початкові формулювання питань.

1. **Хто вимикає збір:** лише owner чи owner і admin? Зараз `settings.update` мають обоє; окреме право відкриває
   D-46.
2. **Consent за замовчуванням до появи CMP:** `'required'` (нуль даних, поки Client не викличе `setConsent`) чи
   дозволити розробнику ставити `'not-required'` у `cms.config.ts` (P1-14)?
3. **Visitors = `activeUsers`** (збігається з «Users» у GA) — підтвердити.
4. **Співробітники:** позначка браузера `cms:staff` після першого входу (лишається після logout) — прийнятно?
5. **Поле GA ID у Settings → SEO** прибираємо з планів 015 (S-6)?
6. **Перемикач метрик на графіку** (P2-1, без заявок) — у V1 чи лише Visitors?

---

[g-schema]: https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema
[g-run]: https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/runReport
[g-batch]: https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/batchRunReports
[g-meta]: https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/ResponseMetaData
[g-quota]: https://developers.google.com/analytics/devguides/reporting/data/v1/quotas
[g-fresh]: https://support.google.com/analytics/answer/11198161
[g-em]: https://support.google.com/analytics/answer/9216061
[g-consent]: https://developers.google.com/tag-platform/security/concepts/consent-mode
[g-privacy]: https://developers.google.com/tag-platform/security/guides/privacy
[g-csp]: https://developers.google.com/tag-platform/security/guides/csp
[gcp-sbd]: https://cloud.google.com/resource-manager/docs/secure-by-default-organizations
[users]: https://web.swipeinsight.app/posts/ga4-reports-users-metric-refers-to-active-users-not-total-users-4119
