import { NextRequest } from "next/server";
import { POST as runsPost } from "../route";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const enrichedBody = {
    ...body,
    action: "calculate",
    batch: true,
  };
  const proxied = new NextRequest(request.url, {
    method: "POST",
    headers: request.headers,
    body: JSON.stringify(enrichedBody),
  });
  return runsPost(proxied);
}
