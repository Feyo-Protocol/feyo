import { NextResponse, type NextRequest } from "next/server";
import { ASSET_INFORMATION_ORIGINS } from "./lib/stellar/asset-info-policy";
import { STELLAR_TESTNET_FRIENDBOT_URL, STELLAR_TESTNET_HORIZON_URL } from "./lib/stellar/network";

export function proxy(request: NextRequest) {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const dev = process.env.NODE_ENV === "development";
  // Only the two federation entry routes need user-selected HTTPS domains.
  // The resolver itself refuses redirects, credentials and unaccepted accounts.
  const federationRoute = request.nextUrl.pathname === "/app" || request.nextUrl.pathname === "/app/requests";
  const policy = [
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "form-action 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    `connect-src 'self' ${STELLAR_TESTNET_HORIZON_URL} ${STELLAR_TESTNET_FRIENDBOT_URL} https://soroban-testnet.stellar.org ${ASSET_INFORMATION_ORIGINS.join(" ")}${federationRoute ? " https:" : ""}${dev ? " ws: wss:" : ""}`,
  ].join("; ");
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", policy);
  headers.set("x-nonce", nonce);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
