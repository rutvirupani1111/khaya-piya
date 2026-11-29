import { NextResponse } from "next/server";

/** Any API address that does not exist answers 404 in JSON, for every method, instead of a page. */
const notFound = () => NextResponse.json({ error: "Not found", code: "not_found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
export const GET = notFound;
export const POST = notFound;
export const PUT = notFound;
export const PATCH = notFound;
export const DELETE = notFound;
export const HEAD = notFound;
export const OPTIONS = notFound;
