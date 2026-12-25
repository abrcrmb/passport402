/** Protect the operator page and operator API from public access. */
import { NextResponse, type NextRequest } from "next/server";
import { isOperatorAuthorized, operatorAuthFailureResponse } from "./lib/operator-auth";

export function proxy(request: NextRequest): Response | NextResponse {
  if (isOperatorAuthorized(request.headers)) return NextResponse.next();
  return operatorAuthFailureResponse();
}

export const config = {
  matcher: ["/operator", "/operator/:path*", "/api/operator/:path*"],
};
