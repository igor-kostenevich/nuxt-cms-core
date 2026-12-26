# Налаштування сайту: назва, логотип, контакти, соцмережі

> Інструкція для розробника сайту на Core. Відповідає стану Core після епіку 024 (MASTER_PLAN C-130, C-135, C-139).

**Що отримує власник.** «Система → Налаштування» — одна сторінка з одною кнопкою «Зберегти»: назва сайту, логотип,
пошта, телефон, адреса (з перекладами назви й адреси на мультимовному сайті), соцмережі (Instagram, Facebook,
YouTube, TikTok, Telegram — по одній адресі) і, для власника, перемикач збору статистики (якщо підключено GA4,
[analytics.md](./analytics.md)). Змінюють owner і admin; editor розділу не бачить. Окремої публікації немає:
збережене одразу доступне сайту.

**Що робить розробник.** Показує ці значення там, де їм місце в дизайні сайту. Core нічого не вставляє в сторінки
сам: де і як показати лого, контакти чи іконки соцмереж — рішення сайту.

## Читання

```vue
<script setup lang="ts">
import type { CmsSocialLink } from 'nuxt-cms-core/types'

const { settings } = useSiteSettings()
const address = computed(() => settings.value?.address ?? null)
const socialLinks = computed<CmsSocialLink[]>(() => settings.value?.socialLinks ?? [])
</script>
```

`SiteSettings` (`nuxt-cms-core/types`):

| Поле | Тип | Примітка |
| --- | --- | --- |
| `siteName` | `string` | Мовою поточної сторінки (`useCmsLocale()`), без перекладу — основною мовою |
| `contactEmail`, `contactPhone` | `string \| null` | Спільні для всіх мов |
| `address` | `string \| null` | Багаторядковий текст; перекладається як назва |
| `socialLinks` | `CmsSocialLink[]` | `{ network, url }` лише заданих мереж, завжди в порядку `instagram, facebook, youtube, tiktok, telegram` |
| `logo` | `CmsMedia \| null` | `null`, якщо не вибрано або файл видалено з медіатеки |
| `favicon` | `CmsMedia \| null` | Збережене значення для сумісності; в адмінці не редагується (нижче) |
| `analyticsEnabled` | `boolean` | Службове: перемикач збору статистики (013) |
| `maintenanceMode` | `boolean` | Сайт закрито для відвідувачів (025). Відвідувачам Core сам віддає сторінку обслуговування; на сайті прапорець бачать лише активні члени CMS — для власної позначки ([site-availability.md](./site-availability.md)) |

`CmsSocialNetwork` — `'instagram' | 'facebook' | 'youtube' | 'tiktok' | 'telegram'`. Нова мережа — зміна Core, не
налаштування; код сайту має бути готовий, що список коротший або порожній.

## Безпечний рендер

Значення з БД — недовірений вхід (MASTER_PLAN §2):

- **Адреса — текст, не HTML.** Інтерполяція `{{ address }}`, переноси рядків — CSS `white-space: pre-line`.
  Ніколи `v-html`.
- **Соцмережі.** `url` — завжди `https://` на домені самої мережі (`instagram.com`, `www.instagram.com`, `fb.com`,
  `youtu.be`, `t.me` …), без логіна, порту й порожнього шляху: так перевіряє база (CHECK), а не лише форма. Крім
  того, Core, формуючи `socialLinks`, пропускає кожне посилання через той самий allow-list `href`, що й primitives, і
  віддає лише `https://`. Тому звичайне `<a :href="link.url" target="_blank" rel="noopener noreferrer">` безпечне без
  додаткової перевірки на боці сайту; іконку й підпис мережі обирає сайт.
- **Пошта й телефон** — текст; для `mailto:` / `tel:` будуйте посилання самі з очищеного значення.

Приклад — футер playground ([playground/app/layouts/default.vue](../../playground/app/layouts/default.vue)):

```vue
<address v-if="address" class="footer__address">{{ address }}</address>
<ul v-if="socialLinks.length">
  <li v-for="link in socialLinks" :key="link.network">
    <a :href="link.url" target="_blank" rel="noopener noreferrer">{{ names[link.network] }}</a>
  </li>
</ul>

<style>
.footer__address { font-style: normal; white-space: pre-line; }
</style>
```

## Favicon

Favicon — код сайту: файл у `public/` і `<link rel="icon">` у `app.vue` / layout (`useHead`). Редагування favicon в
адмінці відкладено (C-139: формат ICO медіатека не приймає, дія рідкісна). Поле `favicon` у `useSiteSettings()`
лишається, тож сайт, який уже бере favicon з налаштувань, працює далі.

## Старі адреси адмінки

`/admin/settings/brand` → `/admin/settings#logo`, `/admin/settings/languages` → `/admin/languages` (307, route rules
Core). Посилання в листах чи нотатках клієнта продовжують працювати.
