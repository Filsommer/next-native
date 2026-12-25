// Formatting shared by server and client components.

const cents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const whole = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/** "$1,234.99", or "$50" for whole dollars. */
export const formatPrice = (dollars: number) => (Number.isInteger(dollars) ? whole : cents).format(dollars);

/** "Sep 30, 2026" from "2026-09-30" (UTC, so server and client agree). */
export function formatDate(isoDate: string) {
  const [y, m, d] = isoDate.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** public/img path of a product image index. */
export const imageSrc = (index: number) => `/img/p-${String(index).padStart(3, "0")}.jpg`;

export const pluralize = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
