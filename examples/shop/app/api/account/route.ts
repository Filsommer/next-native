import { getAccount, parseAccount, saveAccount } from "@/lib/store";

/** GET /api/account → `{name, email, newsletter, theme}` */
export async function GET() {
  return Response.json(await getAccount());
}

/** POST /api/account `{name, email, newsletter, theme}` → the saved account, or 400 `{errors}`. */
export async function POST(request: Request) {
  const { account, errors } = parseAccount(await request.json().catch(() => ({})));
  if (errors) return Response.json({ errors }, { status: 400 });
  return Response.json(await saveAccount(account));
}
