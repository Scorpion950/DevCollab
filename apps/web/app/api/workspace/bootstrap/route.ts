import { NextResponse } from "next/server";
import { getWorkspaceBootstrap } from "@/lib/server/dal";

export async function GET() {
  const ctx = await getWorkspaceBootstrap();
  if (!ctx) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.json(ctx.bootstrap, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
