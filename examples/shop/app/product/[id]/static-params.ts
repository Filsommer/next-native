// OpenNext 1.21.2 can fail a reload while upgrading a fallback shell for an unlisted id.
// On Workers keep the shared shell and resolve every id at request time instead.
export const generateStaticParams = process.env.SHOP_CLOUDFLARE === "1"
  ? undefined
  : () => Array.from({ length: 100 }, (_, i) => ({ id: String(i + 1) }));
