import { NextResponse, type NextRequest } from "next/server";
import { control } from "./control";

// the HTTP form of the logged-out redirect (Edge's proxy answers / with a 307 to /login when there is no session)
export function proxy(request: NextRequest) {
  const c = control();
  if (c.loggedIn === false && c.redirect === "http") return NextResponse.redirect(new URL("/login", request.url), 307);
  return NextResponse.next();
}

export const config = { matcher: ["/"] };
