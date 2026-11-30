# Аналітика сайту (GA4)

> Інструкція для розробника сайту на Core. Відповідає стану Core після епіку 013 (MASTER_PLAN C-113…C-118).

**Що отримує власник.** Розділ «Аналітика» в адмінці: відвідувачі, візити, перегляди сторінок і заявки за 7 / 30 / 90
днів або свій період (до 365 днів, не раніше ніж 2 роки тому) із порівнянням, графік по днях, популярні сторінки, джерела трафіку, пристрої, країни. Дані дає Google Analytics 4,
заявки — сама CMS. Власник нічого не підключає: усе налаштовує розробник один раз.

**Що потрібно.** Дві окремі GA4 Property: **тестова** для розробки і **production** для сайту клієнта. Тестові
перевірки ніколи не робимо на production Property клієнта.

## 1. GA4 Property і потік даних

1. [analytics.google.com](https://analytics.google.com) → Admin → Create property. Часовий пояс Property запам'ятайте:
   він потрібен у кроці 5.
2. Data streams → Web → адреса сайту. Скопіюйте **Measurement ID** (`G-XXXXXXX`).
3. У потоці → **Enhanced measurement** → шестерня. Core сам відправляє перегляди сторінок (зокрема при переходах у
   SPA), тому вимкніть:
   - у «Page views» → Show advanced settings → **page changes based on browser history events** (інакше перегляди
     рахуються двічі, а перехід в адмінку потрапляє в статистику);
   - **Site search** (відправляє в Google пошукові запити з адреси);
   - **Form interactions**, **Scrolls**, **Outbound clicks**, **File downloads**, **Video engagement** (V1 їх не
     показує).
4. Admin → Data collection → **Google signals — вимкнено**. Рекламні функції Core не використовує.
5. У потоці → Redact data: увімкнути **Data redaction** для email і для query-параметрів на кшталт `token`, `email`,
   `code`. Це додатковий захист: Core уже прибирає query з адреси, але Google сам гарантій повного видалення персональних
   даних не дає.
6. Admin → Data retention: 14 місяців (на звіти Core не впливає, лише на Explorations у самому GA).

## 2. Ключ для звітів (service account)

Адмінка читає звіти через Google Analytics Data API від імені технічного акаунта.

1. [console.cloud.google.com](https://console.cloud.google.com) → проєкт (можна один на кілька сайтів агенції).
2. APIs & Services → Library → **Google Analytics Data API** → Enable.
3. IAM & Admin → Service accounts → Create. Ролей у Cloud не потрібно.
4. Service account → Keys → Add key → JSON. Файл завантажиться один раз, зберігайте його як пароль.
5. У GA4: Admin → Property access management → додати email service account (`…@….iam.gserviceaccount.com`) з
   роллю **Viewer**.

### Якщо створення ключа заблоковано

Організації Google Cloud, створені з 3 травня 2024 року (зокрема ті, що з'являються автоматично для пошти на домені
компанії через Google Workspace), за замовчуванням забороняють ключі service account політикою
`iam.disableServiceAccountKeyCreation` («secure by default»). Ознака — помилка на кшталт *Service account key
creation is disabled* / *Key creation is disabled by organization policy*.

Що робити: **попросити адміністратора організації** дати погоджений виняток із цієї політики саме для проєкту з
аналітикою (Organization policies → `Disable service account key creation` → override для проєкту). Обходити політику
організації клієнта через особистий акаунт не рекомендуємо: це рішення має погодити клієнт. Довідка Google:
[Secure by default organizations](https://cloud.google.com/resource-manager/docs/secure-by-default-organizations).

## 3. Змінні оточення

| Змінна | Де | Значення |
| --- | --- | --- |
| `NUXT_PUBLIC_CMS_ANALYTICS_MEASUREMENT_ID` | **лише production** | `G-XXXXXXX`. Без неї сайт не вантажить тег Google зовсім |
| `NUXT_CMS_ANALYTICS_PROPERTY_ID` | сервер (усі оточення, де потрібні звіти) | Число Property ID (Admin → Property details). **Має бути тією самою Property, у потоці якої взято Measurement ID** — інакше сайт пише в одну Property, а адмінка читає іншу |
| `NUXT_CMS_ANALYTICS_CREDENTIALS` | сервер | Увесь JSON-файл ключа. Можна сирим текстом або в base64 (`base64 -i key.json`) |

- **Vercel:** Measurement ID додавайте **тільки в Production scope**. Preview-збірки — теж production build, тож саме
  відсутність ID захищає статистику від preview і stage. Те саме на інших хостингах: ID лише в production-оточенні.
- У dev-режимі (`nuxi dev`) тег не вантажиться ніколи.
- Ключ і Property ID — лише на сервері: вони не потрапляють у браузер, відповіді API чи логи.
- **Ротація ключа:** створити новий ключ → оновити `NUXT_CMS_ANALYTICS_CREDENTIALS` → redeploy → видалити старий ключ у
  Cloud Console.

## 4. `cms.config.ts`

```ts
export default defineCmsConfig({
  analytics: {
    consent: 'required',           // 'required' (за замовчуванням) | 'not-required'
    timeZone: 'Europe/Kyiv',       // = часовий пояс GA4 Property
    exclude: ['/account', '/checkout'],
  },
})
```

- **`timeZone`** — дні звітів і підрахунок заявок. Має збігатися з поясом Property, інакше адмінка покаже
  попередження, а дні можуть не збігатися. За замовчуванням `UTC`.
- **`exclude`** — шляхи, які не трекаються: особистий кабінет, оформлення замовлення, відновлення пароля. Префікс
  збігається цілими сегментами (`/account` → `/account/orders`, але не `/accounts`) і за мовою попереду (`/uk/account`).
  Перекладену адресу (`/uk/kabinet`) додайте окремо. `/admin` не трекається ніколи.
- Core прибирає з адреси query і hash, крім `utm_source`, `utm_medium`, `utm_campaign`. **Персональні дані в самому
  шляху, заголовку сторінки чи UTM-значеннях Core не прибирає** — такі сторінки додавайте в `exclude`.

### Звідки прийшли: соцмережі

У «Звідки приходять» розгортаються «Соцмережі» (Instagram, LinkedIn, Facebook…) та «Інші сайти» (з яких сайтів перейшли).
Вбудовані браузери Instagram, TikTok та інших часто не передають, звідки прийшов відвідувач, і такий візит потрапляє в
«Прямі заходи». Щоб рахувалось правильно, у посиланнях з біо, постів і розсилок ставте UTM-мітки, наприклад
`https://site.com/?utm_source=instagram&utm_medium=social&utm_campaign=bio`. Core передає `utm_source`, `utm_medium` і
`utm_campaign` у Google.

## 5. Згода відвідувача (consent)

Cookie banner (CMP) робить сайт; Core дає одну функцію:

```ts
const { setConsent } = useCmsAnalytics()
setConsent('granted') // або 'denied'
```

- Викликайте з вибором відвідувача **на кожному завантаженні сторінки** (CMP зберігає вибір сам; Core — ні).
- `consent: 'required'`: до `granted` скрипт Google не вантажиться і нічого не відправляється (Basic Consent Mode).
- `consent: 'not-required'`: трекінг стартує без очікування — лише якщо це юридично допустимо для сайту.
- Явне `denied` зупиняє трекінг в обох режимах: спершу блокується відправка, потім видаляються cookie `_ga`.
  Автоматичні події вже завантаженого тега гарантовано зупиняються **після перезавантаження сторінки** — більшість
  CMP перезавантажує сторінку після відкликання згоди.
- Consent Mode сам по собі не робить сайт юридично відповідним. Для ЄС і Великої Британії зазвичай потрібна
  попередня згода; у США й ОАЕ вимоги залежать від штату / емірату. Рішення — за власником сайту і його юристом.

## 6. Що не трекається

- Сайт без Measurement ID і dev-режим.
- Коли власник вимкнув «Збирати статистику відвідувань» (Налаштування → Загальні; змінює лише owner). Діє з наступного
  відкриття сторінок; вкладки, відкриті до зміни, рахуються до перезавантаження. Стара статистика лишається.
  **Кеш сторінок:** Core сам публічні сторінки не кешує, тож значення свіже на кожне завантаження. Якщо сайт вмикає
  prerender, ISR або SWR (`routeRules`), закешована сторінка несе старе значення до оновлення кешу.
- Будь-яка сторінка `/admin/**`, включно з Edit Mode і першим відкриттям `/admin/login`.
- Браузери співробітників CMS: щойно активний CMS-користувач відкриває будь-яку сторінку `/admin` (включно з Edit Mode),
  браузер позначається (`localStorage['cms:staff']`) і більше не трекається, навіть після виходу. Відвідувач без
  CMS-ролі, який відкрив `/admin`, не позначається. На спільному комп'ютері позначку прибирає очищення даних сайту.
  Обмеження: інший браузер співробітника, де адмінку ще не відкривали, трекається; вкладка сайту, відкрита до входу в
  іншій вкладці, перестає трекати з наступного переходу.
- Шляхи з `analytics.exclude`.

## 7. CSP

Якщо сайт задає Content-Security-Policy, додайте (з
[гайду Google](https://developers.google.com/tag-platform/security/guides/csp)):

```
script-src-elem https://www.googletagmanager.com
img-src https://www.googletagmanager.com https://*.google-analytics.com
connect-src https://www.googletagmanager.com https://*.google-analytics.com https://*.google.com
```

## 8. Перевірка

1. Production-збірка з **тестовим** Measurement ID: `npm run build`, потім
   `NUXT_PUBLIC_CMS_ANALYTICS_MEASUREMENT_ID=G-TEST… node .output/server/index.mjs`.
2. GA4 → Admin → **DebugView** (або розширення Tag Assistant) і вкладка Network браузера (фільтр `collect`):
   - один `page_view` на кожен перехід між сторінками;
   - жодного запиту на `/admin/**`, з позначкою `cms:staff`, після `denied`, на шляху з `exclude`.
3. Адмінка → Аналітика: перші дані з'являються протягом 24–48 годин. Число «Відвідувачі» = «Users» у звіті GA за ті
   самі дати.

Сценарії перевірки — [docs/testing/analytics.md](../testing/analytics.md).
