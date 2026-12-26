# 025 — Maintenance & Site Availability

> **Статус: `done` (2026-12-25).** Реалізовано 025-0…025-8. `/epic-review 025`: FIX REQUIRED → виправлено → recheck ×5 →
> READY WITH ACCEPTED LIMITATIONS. Два UI/UX-аудити автора; фінальний вердикт автора — READY WITH ACCEPTED LIMITATIONS.
> MASTER_PLAN §4 «025», C-140 (§2), C-35, C-132, C-135, C-138. Тестове середовище — ізольований стек t10c (робоча БД
> не змінювалась).

Власник або адміністратор однією дією закриває сайт для відвідувачів і відкриває його знову. Відвідувач на будь-якій
публічній адресі отримує 503 зі сторінкою обслуговування; активні члени команди бачать сайт; адмінка, вхід,
відновлення пароля й запрошення працюють.

## Користувацькі сценарії

S1 закрити (Налаштування → «Доступ для відвідувачів» → діалог) · S2 «Що побачать відвідувачі» · S3 смуга на кожній
сторінці адмінки · S4 відкрити зі смуги або з розділу · S5 відвідувач / pending → 503 · S6 член команди бачить сайт ·
S7 позначка в Edit Mode · S8 відкрита вкладка відвідувача · S9 форма з відкритої вкладки · S10 останній owner через
відновлення пароля · S11 запрошення · S12 два адміни · S13 збій Supabase. Ручні сценарії —
[docs/testing/maintenance.md](../testing/maintenance.md).

## Що зроблено

### 025-0. Факти Nitro 2.13.4 / Nuxt 4.5.2

Читання коду Nitro (`runtime/internal/app.mjs`, `cache.mjs`, `rollup` handlers) і перевірка на production build
t10c з тимчасовими `routeRules` у playground (`/about: { swr: 300 }`, `/careers: { cache: { maxAge: 300 } }`,
повернуто після перевірки):

| Сценарій | Очікування | Факт |
| --- | --- | --- |
| Звичайний SSR, анонім | 503 | 503, `no-store`, `Retry-After: 3600` |
| Звичайний SSR, активний член | 200, `private, no-store` | так (owner, editor) |
| Прогрітий SWR → закриття → анонім | 503 | 503: server middleware стоять у h3 до route handlers, кеш — обгортка handler |
| Холодний SWR → активний член | не в спільному кеші | кешований рендер Nitro отримує запит **без cookies** (лише `varies`), але спільний `event.context`: стан maintenance у payload не ставиться (перевірка `context.cache`), сесійний клієнт gate з контексту прибирається (`forgetSupabaseAuthClient`); відповідь члену — `private, no-store` (hook `beforeResponse` після кешу, який інакше записав би `s-maxage`) |
| Активний член → анонім | 503 | 503 |
| Оновлення auth-cookie | `Set-Cookie` не в спільному кеші | за кодом: cookie пишуться у зовнішню відповідь, не в запис кешу; відповідь `no-store`. Живий refresh не відтворено |
| Відкриття після maintenance | без закешованих 503 | 200 з кешу, без стану maintenance; 503 не кешуються (`validate` Nitro відкидає код ≥ 400, плюс `no-store`) |
| Серверний маршрут поза renderer | політика й заголовки | `/hooks/payments` (playground) — `page`, відкритий hook-ом |
| Dev-режим | адмінка й assets | службові шляхи Vite / devtools пропускаються лише в dev; у браузері в dev не перевірялось |
| `event.context` → `useState` | стан лише свого запиту | `cms:maintenance` у payload сторінки члена, у кешованому рендері — ні |
| `navigateTo(..., { external: true })` | повне завантаження | у middleware: `location.href` + `return false` (код Nuxt), `nuxtApp._scope.stop()`; у браузері — маркер `window` зник після переходу |
| Статика | — | `public/` і prerender віддає static handler Nitro **до** server middleware (node-server), Vercel / Netlify — CDN |

Порядок обробників: route rules (redirect / headers) → static → server middleware Core → route handlers / renderer.

### 025-1. Gate

- [server/middleware/cms-maintenance.ts](../../server/middleware/cms-maintenance.ts): внутрішні запити сервера
  (`__unenv__`: сторінка помилки Nuxt, `$fetch` під час SSR) — пропуск; класифікація → прапорець → hook
  `cms:maintenance:request` → членство → 503 або пропуск із `event.context.cmsMaintenance`.
- [classify.ts](../../server/cms/maintenance/classify.ts) — чиста функція. **Відхилення від плану:** префікс
  порівнюється з адресою як надісланою (регістр, `//`, кінцевий slash нормалізуються), **без декодування**:
  `/%61dmin` роутер сайту не вважає `/admin` і віддав би catch-all сторінці, тож декодування відкрило б сайт. Адреса з
  `..`, закодованим слешем / backslash чи `//host` — сторінка обслуговування.
- [flag.ts](../../server/cms/maintenance/flag.ts) — кеш процесу: 10 с свіже; далі читання з очікуванням, таймаут
  1,5 с з `AbortSignal`, single-flight; збій — останнє значення до 60 с, без нього fail-open. **Додано:** після збою
  наступне читання через 10 с (інакше під час збою кожен запит чекав би таймаут; виявлено на build з недоступним
  Supabase). Warning — раз на хвилину.
- [member.ts](../../server/cms/maintenance/member.ts) — `getAuthUser` + `createUsersRepository(event).myAccess()`;
  помилка перевірки → 503.
- Маніфест `public/`: nitro virtual `#cms/public-assets` (у `nitro:init`, після всіх модулів), точні шляхи всіх
  `publicAssets`, крім `buildAssetsDir`, плюс `encodeURI`-форма.
- [server/plugins/cms-maintenance.ts](../../server/plugins/cms-maintenance.ts) — `private, no-store` для відповіді
  члена під maintenance.
- `settingsRepository.getMaintenanceMode(signal)` (anon) і `setMaintenanceMode(enabled)` (сесія, PGRST116 →
  `permission_denied`).
- Build-warning для `prerender` / `isr` route rules.

### 025-2. Сторінка й перегляд

- [page.ts](../../server/cms/maintenance/page.ts) — чистий renderer: інлайн CSS, без JS, екранування, `toSafeHref`
  (лише `http(s)` для логотипа й соцмереж), `alt=""`, назва сайту завжди текстом.
- [page-response.ts](../../server/cms/maintenance/page-response.ts) — мова (hook → префікс активної мови → основна →
  bootstrap), тексти, дані settings одним колом (друге — лише коли вгадана мова не підтвердилась), кеш даних для
  відвідувачів 10 с (≤ 20 ключів), остання відома назва сайту, hook `cms:maintenance:render`.
- [texts.ts](../../server/cms/maintenance/texts.ts) / [locale.ts](../../server/cms/maintenance/locale.ts) — ланцюжок
  текстів цілими наборами (мова, її базова мова, основна, англійська Core) і RTL за кодом.
- `maintenance.texts` у [src/config.ts](../../src/config.ts): валідація (коди `CMS_LOCALE_PATTERN`, ключі, ліміти
  120 / 500 / 60), результат — `server.maintenanceTexts`, у `#cms/config` не потрапляє; шаблон `#cms/maintenance`
  (`write: true`). Build-warning, якщо для `defaultLocale` немає текстів.
- [preview.get.ts](../../server/api/cms/maintenance/preview.get.ts) — активний член, 200, `private, no-store`,
  noindex, `?locale=`.
- Типи hooks — [app/types/maintenance.ts](../../app/types/maintenance.ts), експорт із `nuxt-cms-core/types`,
  `NitroRuntimeHooks` — type template модуля.

### 025-3. Форми

- Міграція [`20261228100000_cms_form_submit_maintenance.sql`](../../supabase/migrations/20261228100000_cms_form_submit_maintenance.sql):
  те саме тіло 011 + перевірка після advisory lock і токена, до очистки й лімітів. Привілеї повторено.
- `form-store` → `maintenance`; маршрут → 503 `{ status: 'maintenance' }` + `Retry-After`; `useCmsForm` — причина
  `maintenance` (адитивна зміна публічного `CmsFormProblem`, нижче).
- Playground: `forms.problems.maintenance`, `maintenance.texts.de`, hook для webhook `/hooks/payments`.
- `database.types.ts` не змінюється (сигнатура та сама).

### 025-4. Адмінка й Edit Mode

- [useAdminSiteAccess.ts](../../app/admin/useAdminSiteAccess.ts) — спільний стан (`useState`), дія без оптимістичної
  зміни; після неоднозначної помилки (не `CmsDataError` або `unknown`) значення перечитується, і якщо воно вже
  цільове — це успіх.
- [AdminSiteAccessDialog.vue](../../app/components/admin/AdminSiteAccessDialog.vue) і
  [AdminSiteClosedBanner.vue](../../app/components/admin/AdminSiteClosedBanner.vue) в `AdminShell`; смуга оновлюється
  на focus, `visibilitychange`, зміну маршруту.
- Розділ «Доступ для відвідувачів» останнім у [Налаштуваннях](../../app/pages/admin/settings/index.vue): стан з
  іконкою й кольором, ⓘ-пояснення, кнопка, посилання перегляду (нова вкладка), «Показує збережені дані» при dirty.
  Форму й `revision` не чіпає.
- Позначка в [EditorToolbar.vue](../../app/editor/EditorToolbar.vue): кнопка-позначка з текстом, на ≤ 560 px лише
  іконка, тап — пояснення (`aria-expanded`, Esc, клік поза).
- Локалі `cms.maintenance.*` (uk, en). Тексти toast містять «Оновлення може тривати кілька секунд» (окремий ключ
  `toast.delay` не знадобився).

### 025-5. Клієнтська навігація

[app/middleware/cms-maintenance.global.ts](../../app/middleware/cms-maintenance.global.ts) +
[maintenance-navigation.ts](../../app/primitives/maintenance-navigation.ts): сервер — `useState('cms:maintenance')`
з контексту gate (не в кешованому рендері); клієнт — нічого на гідратації, під `/admin` і при зміні лише hash; інакше
відомий maintenance або anon-перевірка не частіше 15 с → `navigateTo(fullPath, { external: true })`. `check:bundle`
чистий.

### 025-6. Доопрацювання після зовнішнього аудиту

- **Тулбар Edit Mode** ([EditorToolbar.vue](../../app/editor/EditorToolbar.vue)); виправлення погоджено автором у
  межах 025 (переповнення існувало й раніше, але перекривало позначку maintenance і критичні дії). До 1279 px — два рядки: зверху «де я»
  (Вийти, позначка, Undo / Redo, сторінка, мова), знизу «що робити» (стан, проблеми, дії). На телефоні (≤ 560 px)
  історія, підсвітка, перегляд, «Скасувати зміни» й видалення запису — у меню «⋯» (пункти 44 px, Esc повертає фокус),
  «Зберегти» — коротким підписом; позначка «Сайт закрито» — іконка, пояснення відкривається на всю ширину під тулбаром.
  В одному рядку стискаються лише назва сторінки, текст стану й підпис проблем. Нові ключі `cms.editor.toolbar.saveShort`
  і `.more`. LockBanner і LocaleBanner переносять кнопку під текст, коли поруч не вміщається. Знімки до й після — нижче.
- **Без оболонки сайту.** Підтверджено: відсутній `robots.txt` / файл `/.well-known/…`, невідома `/admin/…` або GET
  на webhook, відкритий hook-ом, віддавали відвідувачу сторінку помилки Nuxt із бандлом сайту (з власним `error.vue`
  Client — повна оболонка й клієнтські плагіни). Тепер, поки сайт закрито:
  - renderer Nuxt рендерить сторінку сайту лише для активного члена — hook `render:route` у
    [server/plugins/cms-maintenance.ts](../../server/plugins/cms-maintenance.ts) відмовляє (503) адресам, що пройшли за
    префіксом, коли їх не обслуговує файл чи server route (поза `/admin`); відмова стає сторінкою обслуговування;
  - сторінка помилки (`/__nuxt_error`) для не-члена — простий текст (`Not Found` / `Error`, той самий статус,
    `no-store`), для 503 — сторінка обслуговування ([server/middleware/cms-maintenance.ts](../../server/middleware/cms-maintenance.ts)).
- **Після `/epic-review 025`:**
  - X-1: gate пропускав будь-який запит із `__unenv__`, а його має кожен mock-запит Nitro — на presets з `localCall`
    (Netlify, edge, Cloudflare…) gate не діяв, на node-server його обходив локальний `proxy` route rule. Тепер
    внутрішнім вважається лише запит із контекстом батьківського, якого gate пропустив (`cmsMaintenancePassed`;
    h3 передає контекст у `__unenv__` при `event.$fetch`). Перевірено викликом handler функції Netlify.
  - X-2: безумовний пропуск `OPTIONS` прибрано (renderer відповідав на `OPTIONS /about` повною сторінкою);
    класифікатор більше не бере метод.
  - X-3: hook `render:route` (вище).
  - C-1: клієнтська перевірка прапорця з таймаутом 1,5 с (`AbortSignal.timeout`), як на сервері.
  - C-2: `known` у `useAdminSiteAccess` бере значення після кожного перечитування, а пізніший споживач не перезаписує
    його старими settings.
  - C-4: позначка тулбара Edit Mode — зі спільного `useAdminSiteAccess().closed`, перечитується на focus /
    `visibilitychange`.
  - A-1: мови Core для текстів — `CMS_MAINTENANCE_CORE_LOCALES` у `src/config.ts`; тип словника `texts.ts` прив'язано
    до нього.
- **Після recheck:**
  - X-4: сторінка сайту `[[locale]]/about` відповідала на `/admin/about` (`locale = "admin"`) — повз `cms-auth`, а на
    закритому сайті й повз gate (відтворено: 200 з вмістом сторінки). Catch-all Core
    [`app/pages/admin/[...slug].vue`](../../app/pages/admin/[...slug].vue) з `cms-auth` і 404: статичний сегмент
    `admin` має вищий ранг, тож під `/admin` відповідають лише маршрути Core. Закриває й діру простору імен C-98 на
    відкритому сайті.
  - X-6: gate і захист renderer'а пропускають `/admin` лише в нижньому регістрі — за `router.options.sensitive`
    сторінка сайту відповіла б на `/ADMIN/about`; інший регістр тепер сторінка обслуговування.
  - Документовано як обмеження (guide): X-5 — подвійна перевірка членства на адресі за префіксом без обробника;
    C-5 — кеш Nitro і «м'який 404» Client; C-6 — глобальний `$fetch` під час SSR члена; S-1 — відсутній `robots.txt`
    відповідає 503.
  - X-7 (після recheck 3): клієнтська перевірка навігації визначала `/admin` без урахування регістру, а сервер — з
    урахуванням; виправлено в 025-7 разом із C-3.
- **RTL** ([page.ts](../../server/cms/maintenance/page.ts)): телефон і email з `dir="ltr"` — у `ar` номер показувався
  як «67 45 123 44 380+».
- **Стан доступу в адмінці** ([useAdminSiteAccess.ts](../../app/admin/useAdminSiteAccess.ts)): `useAsyncData` у Nuxt 4
  при помилці скидає дані в `undefined`, що читалося як «відкрито». Наслідки: дія «Відкрити» в офлайні закривала
  діалог і ховала смугу, хоча сайт лишався закритим; будь-яке невдале перечитування (focus, перехід) ховало смугу.
  Тепер діє останнє відоме значення, а після неоднозначної помилки збережене значення читається прямо (anon,
  `getMaintenanceMode`); не прочиталось — помилка в діалозі. Тест `tests/admin-site-access.test.ts`.
- **Прапорець** — тести MNT-TTL-05…07: пауза після збою не тримає значення довше 60 с від читання; вдале читання після
  паузи повертає звичайний цикл; single-flight очищається після успіху, відмови, синхронного винятку й таймауту.
- **Документація:** guide — SEO без категоричних обіцянок, сторінки помилок, пауза прапорця;
  [testing](../testing/maintenance.md) — DIRTY-01 і DIRTY-02 окремо, нові ROUTES-02, SESSION-02, CLOSE-02,
  BANNER-ERR-02, DEV-01, фактичні результати.

**Знімки тулбара** (t10c, закритий сайт): до — на 320 / 360 / 390 px ширина тулбара 549 px (uk) / 438 px (en),
«Зберегти» й «Опублікувати» за екраном, позначка під перемикачем мови; на 768 px центральна група налізала на
позначку. Після — 64 комбінації без overflow і перекриттів (MNT-EDIT-01). Файли знімків передано автору для
UI/UX-аудиту (не в репозиторії).

### 025-7. Фінальний аудит автора (25.12.2026)

Рішення автора: архітектуру прийнято; точкові зміни без нової редакції плану.

- **C-3 → змінено C-140.** Член команди під maintenance: повне завантаження лише при зміні path; зміна лише query чи
  hash лишається SPA-навігацією (пошук `?q=`, пагінація, фільтри). Вкладка відвідувача, відкрита до закриття, як і
  раніше перевіряє прапорець на зміну path або query. Одна чиста функція
  `maintenanceNavigationAction` (`none` / `reload` / `check`) замість `needsMaintenanceCheck`; `/admin` — з урахуванням
  регістру, як на сервері (X-7). Компроміс (guide): членство на query-only переході повторно не перевіряється; на
  `swr` / `cache`-сторінках стану члена немає, там зміна query — повне завантаження.
- **Відсутній `robots.txt` / файл `/.well-known/…`** на закритому сайті — простий `404` (`text/plain`, без HTML сайту,
  бандла й redirect; GET і HEAD): `refusedRenderStatus` у [classify.ts](../../server/cms/maintenance/classify.ts) для
  відмови renderer'а. Наявний файл — 200 як завжди; помилка server route лишається своїм статусом (500).
- **U-1** — без змін (розділ останній).
- **Тулбар, desktop:** один рядок з 1440 px (було 1280): на 1280 px у найширшому випадку назва й стан скорочувались до
  «D…» / «Є н…». До 1439 px — два рядки.
- **Тулбар, телефон:** назва сторінки займає місце декоративної 🌐 (на 360 px видно кілька символів, на ≤ 359 px — лише
  🌐 і ▾); стан — крапка-кнопка, тап показує текст («Є незбережені зміни» тощо); підказка «Очікує адміністратора»
  відкривається й тапом (`:focus`); на ≤ 359 px дії ближче одна до одної. LockBanner і LocaleBanner на телефоні
  компактніші; LocaleBanner — режим і фільтр в один рядок, пояснення лише на ширших екранах (Edit Mode однаково
  ігнорує зміни, яких переклад не тримає). Коротший текст `cms.editor.lock.lockedBy`; `cms.editor.locale.bannerBody`
  уточнено: перекладаються й підписи посилань, а мовою оригіналу змінюються їхні адреси (uk, en). Шапка Edit Mode з обома банерами на 360×480 — 243 px замість 311.
- **Після recheck 4:** X-8 — адреса повного завантаження будується через router і лише на цьому сайті
  (`sameOriginReload`): шлях `//host/…` більше не веде на інший хост, `app.baseURL` враховано; C-7 / X-9 — вкладка, відкрита на prerender-сторінці
  (файл віддається повз gate), не перевіряє й не перезавантажує саме її адресу: інакше сторінка, відкрита з query
  (`?utm_source=…`), перезавантажувалась би без кінця; інші сторінки гібридного сайту перевіряються як завжди.
- **C-5 (пояснення для автора):** сайт із `swr` на `/**`, catch-all якого відповідає на невідому адресу статусом 200
  («м'який 404»). На відкритому сайті хтось відкрив `/api/щось` — відповідь лягла в кеш. Після закриття відвідувач на
  тій самій адресі отримає закешовану сторінку «не знайдено» в оформленні сайту, а не сторінку обслуговування. Чернеток і
  даних членів там немає; звичайна відповідь 404 не кешується; виправлення — на боці сайту (статус 404).

### 025-8. Закриття (25.12.2026)

Фінальний UI/UX-аудит автора: READY WITH ACCEPTED LIMITATIONS. Три точкові перевірки:

- **Затемнення меню «⋯» і підказки стану.** Підтверджено: шар підсвітки Edit Mode малювався поверх відкритих меню
  тулбара (усі popover, що виходять нижче шапки). Дві причини: (1) у production-збірці мініфікатор CSS округлив z-index
  шарів Edit Mode (2147482000…2147483100) до одного `2147480000`, тож порядок вирішував DOM — вада ще з 008; тепер
  значення мають ≤ 6 значущих цифр ([editor.css](../../app/editor/editor.css)); (2) overlay телепортувався в `<body>`,
  а `.cms-edit` (position: fixed) — окремий stacking context; тепер overlay Edit Mode — у корені `.cms-edit`
  (проп `layer` в [OverlayLayer.vue](../../app/editor/OverlayLayer.vue)), діалог запису — як був.
- **Тексти.** `lockedBy` (en): «… You can only view this page.»; стан тулбара коротший — «Не збережено» / «Unsaved»
  (було «Є незбережені зміни» / «Unsaved changes»); щоб не було двозначності, помилка збереження — «Не вдалося
  зберегти» / «Save failed» (було «Не збережено» / «Not saved»).
- **Підказка «Очікує адміністратора» на touch** (Playwright, `hasTouch`, `isMobile`, 390 px, чернетка editor на t10c,
  прибрано): до тапу прихована, тап показує її в межах екрана, тап деінде ховає.

**Прийняті обмеження** (автор, 25.12.2026): X-5 — подвійна перевірка членства на адресі за префіксом без обробника;
C-3 на `swr` / `cache`-сторінках — зміна query в члена команди є повним завантаженням (повернутись, коли заважатиме
реальному сайту); C-5 — кеш Nitro разом із «м'яким 404» сайту; C-6 — глобальний `$fetch` під час SSR члена на адресу поза
`/api`; два `GET /user` на сторінку члена; білий прозорий логотип майже не видно на світлому тлі; prerender / ISR /
CDN-кеш HTML — обмеження guide; реальний деплой Vercel / Netlify — епік 016.

## Публічний API (адитивно)

- `CmsFormProblem` + `'maintenance'`; маршрут форм — статус `maintenance` (503). Сайт, що перебирає причини
  `switch` без `default`, має додати гілку (playground — через текст `forms.problems.${problem}`).
- `CmsConfig.maintenance.texts`; hooks `cms:maintenance:request | locale | render` і їхні типи.
- `SiteSettings.maintenanceMode` тепер діє.

## Перевірки

- **Vitest:** 93 файли, 1277 тестів — зелені (у 025-6: `admin-site-access` 7, `maintenance-flag` +3,
  `maintenance-page` +1; тест «OPTIONS проходить» прибрано разом із пропуском, X-2; у 025-7:
  `maintenanceNavigationAction` 6 замість 3 тестів `needsMaintenanceCheck`, `sameOriginReload` 2, `refusedRenderStatus` 1).
- **pgTAP, typecheck, lint, build + check:bundle, drift `gen:types`** — результати `/epic-review 025` нижче.
- **Production build на t10c:** MNT-ANON, MEMBER, AUTH, ROUTES-01/02, PREVIEW, RPC, CACHE-01…03 (з персональним SSR і
  записами кешу на диску), SESSION-01 (справжній refresh), FAILOPEN-01, PUBLISH-01.
- **Браузер (Playwright, t10c):** CLOSE-01/02 (owner, реальний admin, editor), DIRTY-01/02, CONCURRENT-01,
  BANNER-ERR-01, PREVIEW, EDIT-01/02, TAB-01, NAV-01/02 (у т. ч. програмний redirect), DISC-01, FORM-02…04,
  SESSION-02, LOGO / LOCALE / RTL, RECOVERY-01 (Mailpit), INVITE-01; dev-режим — DEV-01.
- **Presets** `vercel` / `netlify` — build успішний (025-0). Vercel: `handle: filesystem` (статика з CDN) → усі інші
  маршрути у функцію `__fallback` з gate; Netlify: gate у `functions-internal/server`, статика — `dist`.

### Матриця підтримки

| Режим | Статус |
| --- | --- |
| SSR `node-server` | підтримується (production build) |
| Nitro `swr` / `cache` | підтримується (025-0) |
| Vercel / Netlify SSR | build і вивід перевірено; handler Netlify викликано локально; деплой — 016 |
| ISR (CDN) | обмежено: CDN може віддати HTML повз gate |
| Prerender / static | не підтримується; warning на build |
| CDN-кеш HTML | налаштування або purge (guide) |
| Публічні RPC / Storage | доступні (anti-scope) |

## Відкрите й знахідки

- **Не пройдено:** реальний деплой Vercel / Netlify, ISR і CDN-кеш HTML (епік 016, нема хостингу); MNT-BANNER-ERR-02
  у браузері окремо (покрито тестом); `cms:forms:submitted` у браузері (у playground hook-а немає; покрито vitest).
- **Вирішено автором (25.12.2026):** C-3 — змінено C-140 (025-7); U-1 — розділ лишається останнім; відсутній
  `robots.txt` — 404.
- **Робоча БД:** `maintenance_mode` був `true` з 2026-11-24 (до 025 поле не діяло), тож `check:bundle` на робочій БД
  отримував 503; за згодою автора вимкнено.
- **Залишкові обмеження:** член команди під maintenance робить два запити `GET /user` на сторінку (gate і
  `useCmsAuth` сторінки, без кешу між ними); на `swr` / `cache`-маршрутах член бачить версію з кешу (без персонального
  SSR) — так задумано, щоб кеш не отримав сесію; Back у вкладці відвідувача може показати збережену браузером копію
  сторінки (bfcache) — наступний перехід уже йде на сервер; `/favicon.ico` без файлу в `public/` — 503 (лише помилка в
  консолі); білий прозорий логотип на світлому тлі сторінки майже не видно (назва видна) — прийнято автором; на
  1440 px у найширшому випадку тулбара назва сторінки скорочується «…» (поріг одного рядка — 1440 px, 025-7). Повний
  перелік прийнятих обмежень — 025-8.
- **Тестові дані t10c:** користувачі `owner-025@`, `editor-025@`, `pending-025@`, `disabled-025@`, `site-025@`,
  `admin-025@example.test` (admin, створений запрошенням у MNT-INVITE-01; пароль — у scratchpad сесії, не в
  репозиторії); події Activity `maintenance_mode`, налаштувань і медіа з перевірок; `revision` налаштувань 70 → 78
  (DIRTY-01 двічі: збереження й повернення телефону; MNT-LOGO: чотири зміни логотипа). Тестову заявку, логотипи, мови
  `de` / `fr` / `ar`, чернетку editor (`careers`) і блокування сторінок з перевірок видалено; `jwt_expiry` t10c повернуто
  3600; `maintenance_mode` — `false`.
