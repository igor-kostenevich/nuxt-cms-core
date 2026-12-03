# npm audit після 010c (2026-12-02)

Окремо від виправлень 010c: залежності **не оновлювались**, `npm audit fix` не запускався.
`npm audit`: 37 advisories (4 critical, 14 high, 18 moderate, 1 low). Лише `--omit=dev`: 7 (1 critical, 4 high, 2 moderate).

## Production-залежності (потрапляють у runtime або в збірку Client)

| Пакет | Серйозність | Що | Чи застосовується |
| --- | --- | --- | --- |
| `vue` / `@vue/server-renderer` | high | XSS через відсутній CR у чорному списку імен атрибутів при SSR | Застосовується до SSR з довільними іменами атрибутів. Core / playground не рендерять імена атрибутів зі значень БД (значення — лише вміст; `href` — allow-list). Оновити в першу чергу |
| `source-map-js` | high | DoS через індексовані source-map | Збірка / dev, не runtime |
| `vite` | high | `launch-editor` на Windows | Dev-сервер на Windows, не production |
| `cross-spawn` | critical | Command injection на Windows (batch-файли) | Dev / build інструменти, не runtime |
| `@nuxt/schema` | moderate | Dev-сервер віддає файли батьківського каталогу | Лише `nuxi dev` |
| `terser` | moderate | Витік `sourcesContent` | Лише коли sourcemap публікуються |

## Лише build / dev / test

`@nuxt/devtools`, `simple-git` та `@simple-git/argv-parser` (critical), `shell-quote` (critical), `@nuxt/nitro-server`
(case-variant path для route rules — застосовне до **runtime Nitro**: перевірити, що `routeRules` для `/admin/**` не
покладаються лише на регістр шляху), `@nuxt/vite-builder`, `nitropack`, `archiver*`, `glob`, `minimatch`,
`brace-expansion`, `tar`, `node-forge`, `svgo`, `ws`, `undici`, `seroval`, `devalue`, `serialize-javascript`,
`@typescript-eslint/*`, `vitest`, `@vitest/mocker`.

> Позначки «build / dev» — за призначенням пакета; `devalue`, `seroval`, `undici`, `ws` і `nuxt` (прямий) також бувають
> у runtime Nitro: їх застосовність треба перевірити під час оновлення.

## План (окремий епік-зріз після закриття 010c)

1. `nuxt` (і разом `@nuxt/*`, `nitropack`, `vue`, `vue-router`) до патч-версій, що закривають advisories; після кожного
   кроку — `typecheck`, `lint`, `test`, `build`, `check:bundle`, `test:db`.
2. Перевірити `routeRules` `/admin/**` (advisory про регістр шляху): тест `/ADMIN/texts` → має вимагати авторизації.
3. `vitest`, `@typescript-eslint/*`, інструменти збірки — окремим комітом (dev-only).
4. Без `npm audit fix --force`; кожна мажорна зміна — окремо, зі своїм запуском повного DoD.
