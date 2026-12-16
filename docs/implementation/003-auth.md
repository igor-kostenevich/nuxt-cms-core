# 003 — Auth, CMS Users, Permissions

Третій implementation step: відокремити identity від доступу до CMS. `auth.users` відповідає
на питання «хто це». `cms_users` — «чи є доступ до CMS і з якою роллю». Запис у `auth.users`
сам по собі не відкриває `/admin`.

Джерела: architecture.md Б6 (§5, §11–16, §21–24, §28, §33), Б11.

## Що зроблено

- Сесійний адаптер: `app/data/supabase-auth.ts`. Єдине місце, яке імпортує `@supabase/ssr`.
- Anon-клієнт у `app/data/supabase.ts` лишився з `persistSession: false`.
- Таблиця `cms_users`, RLS на читання лише свого рядка, функції `is_active_cms_user()` і `cms_can()`.
  Після ревʼю `is_active_cms_user()` видалено: її не викликали ні policies, ні код.
- Статична матриця прав у `app/auth/permissions.ts` і та сама матриця в SQL.
- `useCmsAuth()`, `usePermissions()`, named middleware `cms-auth`.
- Сторінки `/admin/login` і `/admin`. Редагування сайту теж під адмінкою: playground
  доводить гейт сторінкою `/admin/edit`.
- Локальний `supabase/seed.sql`: owner, editor, customer без рядка, disabled.
- Тести `roleCan()`, `safeRedirect()` і `auth-access` (gate, `loginAccess`, `sessionFromAccess`).
  Після ревʼю додано `permissions-sync` (004c) і `classifySessionError`.

Потік:

```
/admin → cms-auth → useCmsAuth() → auth adapter + CmsUsersRepository → Supabase Auth + cms_users
/             → useSiteSettings() → anon client → cms_site_settings
```

## Ключові рішення

**`auth.users` і `cms_users` — різні відповіді.** Authenticated customer може існувати в Auth і
не мати рядка в `cms_users`. Тоді `/account` у майбутньому клієнтському сайті йому доступний, а
`/admin` — ні. Публічну реєстрацію в Supabase не вимикали: вона не створює CMS access.

**Anon-клієнт не отримав сесію.** Другий клієнт, а не `persistSession: true` на старому.
Публічне читання лишається роллю `anon`, навіть якщо в браузері є CMS cookie. `@supabase/ssr`
потрапляє лише в чанк сторінок, які викликають `useCmsAuth()`.

**Серверний клієнт живе на запиті.** Його створюють у middleware або setup, поки є Nuxt-контекст,
і кладуть у `event.context`. Після `await` контекст зникає, тому повторний виклик читає вже
створений клієнт і не кличе `useRequestEvent()`. У module scope серверний клієнт не кешується:
інакше cookie одного запиту дісталися б наступному. Особу читає `getUser()`, не `getSession()`.

**Матриця продубльована в TypeScript і SQL.** UI кличе `can('pages.edit')` і ніколи
`role === 'admin'`. Це не захист. Запис у 004 піде через `cms_can('settings.update')`, а не через
список ролей у кожній таблиці. Два копії тримаються однаковими навмисно: спільної генерації немає,
бо вона була б окремим механізмом заради чотирьох рядків.

**Editor не публікує.** `pages.edit` є в owner, admin і editor. `pages.publish` — лише owner і
admin. `users.manage` є тільки в owner, інакше owner і admin у V1 не відрізняються. Екрана для
цього permission ще немає.

**Middleware не глобальний.** Глобальний middleware затягнув би auth у кожен публічний роут.
Його ставлять на сторінки `/admin`, включно з `/admin/edit`. У V1 усі три ролі проходять
`pages.edit`; перевірка стоїть уже на `/admin/edit`, щоб viewer-роль потім не вимагала
переписувати middleware.

**Невдалий CMS-login робить `signOut`, middleware — ні.** Форма сама щойно створила сесію. Якщо
після пароля немає active membership, сесію закривають і показують одне повідомлення і для
customer, і для disabled. Якщо людина вже була залогінена (майбутній `/account`) і просто відкрила
`/admin`, middleware відправляє на головну і не розлогінює: це одна Auth-система, і вихід із CMS був би
виходом із сайту. Окремого екрана про відсутність доступу немає.

*Змінено в 015 (C-133):* без активного членства middleware веде на екран `/admin/access` («Чекає на доступ»
з кодом, «Доступ призупинено», «Немає доступу до адмінки») замість головної, і так само не розлогінює. Форма
CMS-login закриває сесію лише акаунта без членства; `pending` і `disabled` лишаються в сесії й бачать свій стан.

**Вихід — лише поточна сесія.** `signOut({ scope: 'local' })`, а не дефолтний `global`: з тієї ж
причини вихід із CMS не повинен закривати сесії на інших пристроях (MASTER_PLAN C-39, після ревʼю).

**Немає `SUPABASE_SECRET` і invite.** Login працює publishable-ключем, ідентичність запиту — user
JWT у cookie. Invite через Admin Auth API потребує секрету і з'явиться разом із Settings → Users.

**Owner seed лежить у `seed.sql`, не в міграції.** Core-міграція їде в усі клієнтські проєкти.
`supabase db reset` застосовує seed, `supabase db push` — ні. Хмарний bootstrap Owner лишається за
CLI. Пароль `local-dev-password` — фікстура локального CLI, не секрет продакшена.

**`safeRedirect` пускає лише шляхи `/admin`.** `?redirect=https://evil.example` після логіну
веде на `/admin`. Сторінка login теж не є ціллю, інакше виходить цикл.

## Перевірено

- `supabase db reset` створює п’ятьох користувачів. Owner, admin і editor логіняться. Customer і
  disabled отримують одне `no_cms_access` і не лишають cookie.
- Хибний пароль дає `invalid_credentials`, без підказки, чи існує email.
- Без сесії `/admin` і `/admin/edit` йдуть на `/admin/login?redirect=...`.
- `?redirect=https://evil.example` після логіну відкриває `/admin`.
- Owner бачить `pages.publish = true` і `users.manage = true`. Жорстке перезавантаження `/admin`
  лишає сесію.
- Editor бачить `pages.publish = false`, `users.manage = false`, і відкриває `/admin/edit`.
- Якщо active-користувача вимкнути в базі, не чіпаючи cookie, `/admin` відправляє на головну і не
  розлогінює сам. Це спрацьовує на SSR і після перезавантаження. Під час клієнтської навігації
  middleware бере закешований `cms:auth-session`, тож вимкнення або зміна ролі доходять до UI
  лише після reload. Безпеку це не ламає: RLS і `cms_can()` читають `cms_users` на кожен запит.
- Після ревʼю: cookie з невалідним JWT або з мертвим refresh token. `/admin` → 302 на
  `/admin/login?redirect=/admin`, `/admin/login` → 200 з формою, і обидва чистять cookie
  (`Max-Age=0`). Раніше обидва давали помилку.
- Публічний `/` читає site settings. Запит `cms_site_settings` не несе user JWT.
- У production HTML `/` немає `@supabase/ssr`. `build:manifest` прибирає `dynamicImports`
  (після ревʼю хук у `src/module.ts` лишає prefetch для власних модулів Client поза `pages/admin`, див. 004c),
  інакше Vite ставить prefetch на кожну async-сторінку і публічна сторінка стягує auth-чанк.
  Посилання playground на `/admin` має `prefetch: false`. Чанк `@supabase/supabase-js` на `/` є,
  бо публічне читання settings уже залежить від нього з блоку 002; рядок `signInWithPassword`
  усередині цього SDK, а не наш login.
- `npm test` (матриця і redirect), `npm run build`.

**Зламана сесія — це вихід, а не помилка (після ревʼю).** `classifySessionError` ділить помилки
читання сесії на `missing`, `stale` і `failure` через type guards SDK, а не за текстом повідомлення.
`stale` — це 4xx від auth-сервера, крім 429: протухлий або повторно використаний refresh token,
видалений користувач, невалідний JWT. Вона означає «не залогінений», і адаптер робить
`signOut({ scope: 'local' })`, щоб cookie не валила кожен наступний запит. Помилкою лишається лише
`failure` (мережа, 5xx, 429). Сторінка логіну не падає навіть на `failure`: показує помилку в алерті
над формою, бо форма і є виходом зі зламаної сесії.

## Обмеження

- ~~Немає invite, deactivate, change role і захисту останнього Owner.~~ Закрито в 015.
- ~~Немає `SUPABASE_SECRET` і server-only клієнта.~~ Закрито в 011.
- Хмарний проєкт не отримує seed. Першого Owner там ще нічим створити, крім ручного SQL.
- ~~Запису settings досі немає.~~ Закрито в 004b.
- Нові таблиці Supabase більше не отримують Data API grant автоматично, а старіший проєкт може
  видавати все за замовчуванням. Тому міграції не покладаються на дефолтні гранти: кожна спершу
  робить `revoke all` для `anon` і `authenticated`, а потім видає лише потрібне. Без явного
  `select` публічне читання settings після `db reset` падало з `permission denied`, попри наявну
  RLS-політику.
- Після ревʼю міграцію переписано на місці (див. 002, «Змінено пізніше»):
  - `cms_users` має лише `select` для `authenticated`, тож спроба editor'а змінити собі роль
    дає `42501` ще до RLS;
  - `anon` не має `execute` на `cms_can()`;
  - `cms_can()` отримала `search_path = ''`;
  - `updated_at` ставить тригер;
  - у коментарі таблиці виправлено `/edit` → `/admin/edit`.
- ~~Заборона self-escalation з `with check` і тестом — вимога до 015.2.~~ Закрито в 015: клієнти не пишуть у
  `cms_users`, зміни — лише RPC owner-а, свій рядок змінювати не можна (pgTAP `cms_users_access`).

## Після аудиту 001–005

Незалежний аудит (2026-11-22) перевірив гіпотези зовнішнього ревʼю на коді. Відхилено:
- read-after-write у cookie-адаптері: `@supabase/ssr` 0.12 сам тримає зміни сесії на запит;
- `Cache-Control` при refresh: на `/admin/**` обидва значення мають `no-store`, а кешований handler
  Nitro не пересилає cookie в рендер.

Підтверджено й закрито:

- **Гейт адмінки можна було мовчки обійти через layer (C-98).** Сторінка Client Project з тим самим
  шляхом перекриває сторінку Core, а `app/middleware/cms-auth.ts` проєкту — сам гейт. RLS це не
  обходило, але інтерфейс адмінки можна було підмінити. Тепер модуль перевіряє маршрути після
  резолву (`src/admin-routes.ts`, хуки `pages:resolved` і `app:resolve`):
  - маршрут не з Core під `/admin/*` (включно з `alias`, `definePageMeta({ path })`, регістром і
    `/:locale?/admin/...`) — помилка;
  - сторінка Core під `/admin` без `cms-auth` (сама чи через батька), крім `/admin/login`, — помилка;
  - `cms-auth` не з Core — помилка.

  `build` падає, dev-сервер лише показує помилку: `throw` під час HMR лишав його без відповіді до
  перезапуску (перевірено). Тест — `admin-routes`. Сценарії — AUTH-NS-01…03.
- **`cms_can()` не мала тесту поведінки в самій БД.** Фактичний стан був правильний, але регресію (grant
  `update` на `cms_users`, `execute` для anon) ніщо б не зловило. Додано
  `supabase/tests/database/cms_permissions.test.sql`, 14 перевірок під ролями й identity:
  - anon не викликає `cms_can()`;
  - disabled і користувач без `cms_users` не отримують прав;
  - editor не змінює собі роль, disabled не активує себе, auth-користувач не дає собі доступ;
  - RLS settings відсікає editor і пропускає owner.

  Тест чутливий: з тимчасовим `grant update` на `cms_users` і `execute` для anon падають три
  перевірки. Повну матрицю прав, як і раніше, звіряє `permissions-sync`.

## Що свідомо не робили

Invite, Settings → Users, admin layout, запис settings, `profiles`, public `/register`,
database-driven RBAC, custom JWT claims, 2FA, sessions UI, `@nuxtjs/supabase`.
