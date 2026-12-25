# Shop

Shop uses the Next.js App Router, Server Actions and Base UI to browse 5,000 products and manage a cart.

```sh
npm run dev -w examples/shop          # next dev on :3910 (generates the product images first)
npm run build -w examples/shop        # next build (also generates the images)
npm run start -w examples/shop        # next start on :3911
npm run native:build -w examples/shop # release iOS app: Home embedded, every other page from serverUrl (http://localhost:3911); Android the same
npm run native:dev -w examples/shop   # next-native dev ios
```

The simulator can reach the Mac at `localhost:3911`. On a phone, set
`NEXT_NATIVE_SERVER_URL` to an address the phone can reach before building.
For release testing, serve the same Next build that you bundled with the app.
To test another build, follow the [signed update guide](../../docs/pages/updates.md).

## Cloudflare Workers

Follow the [OpenNext setup](../../docs/guides/hosting.md#cloudflare-opennext) in a standalone copy.
With both `wrangler.jsonc` and `open-next.config.ts` beside `next.config.ts`, Shop renders every product
and review ID on request to avoid reload failures.
The table below describes the regular build.

## Data

`lib/data.ts` generates everything from fixed seeds, the same on every machine: 12 categories, 24 brands, 5,000
products (title, brand, category, price, rating, 3 image indices, ~60-word description, colors, sizes) and 50 reviews
per product, generated on demand (a product's rating is the mean of its reviews). `scripts/generate-images.mjs` draws
the 300 product images (600×600 JPEG, ~40 KB, 25 per category) into `public/img/` (gitignored). The cart and the
account (one shopper) live in `.data/shop.json` (gitignored, `lib/store.ts`).

## Screens

| Route | What | Rendering |
|---|---|---|
| `/` | Featured carousel, 12 categories, 100 popular products | static |
| `/category/[slug]` | ~417 rows; filters (brands, price, sort) in a bottom sheet, kept in the URL | static shell + list per request |
| `/product/[id]` | Gallery (horizontal paging), color and size, Add to cart (Server Action + toast), reviews preview | first 100 prerendered |
| `/product/[id]/reviews` | 50 reviews, sort menu (`?sort=`) | static summary + list per request |
| `/search` | Live filtering of all 5,000 products on the device, recent searches (localStorage) | static |
| `/account` | Name, email, newsletter switch, theme select; Server Action + toast | per request |
| Cart tab | Bottom sheet with detents (Base UI Drawer), quantity steppers (Server Action forms), checkout dialog | per request (root layout) |

## JSON API

Same data and store as the pages. Lists answer `{items, total, nextCursor}`.

| Request | Answer |
|---|---|
| `GET /api/categories` | `{items: [{slug, name, icon, image, productCount}]}` |
| `GET /api/products?category=&q=&sort=&cursor=&limit=&brand=&min=&max=` | ProductSummary page; `sort`: `featured` `price-asc` `price-desc` `rating`; `limit` ≤ 5000 (default 50); `brand` repeats |
| `GET /api/products/:id` | Product + `categoryName`, or 404 |
| `GET /api/products/:id/reviews?sort=&cursor=&limit=` | Review page; `sort`: `helpful` `newest` `highest` `lowest`; all 50 by default |
| `GET /api/cart` | `{items: [{id, productId, color, size, quantity, product, lineTotal}], count, subtotal, shipping, total}` |
| `POST /api/cart` `{productId, color?, size?, quantity?}` | Cart (the same variant again adds to its quantity) |
| `PATCH /api/cart` `{lineId, quantity}` | Cart (0 removes the line) |
| `DELETE /api/cart` | Checkout: the order placed (a Cart); the cart is empty afterwards |
| `GET /api/account`, `POST /api/account` `{name, email, newsletter, theme}` | Account, or 400 `{errors}` |

Images: `/img/p-000.jpg` … `/img/p-299.jpg` (`image` / `images` are indices).

## Choices worth knowing

* Server-rendered lists use shadcn's `buttonVariants` on plain `<button>`/`<Link>`: Base UI's `Button` is a client
  component, so every row would hydrate (and be a JavaScript island natively).
* Dark mode follows `prefers-color-scheme` (what the native app reads); the Account theme forces one on the web only
  (`app/globals.css`, `components/theme.tsx`).
* Toasts use shadcn's Base UI `toast`, not sonner (sonner and next-themes need a DOM natively).
* `next-native.config.json` keeps the defaults: next-native shims Base UI natively, so no island needs a
  WebView.
