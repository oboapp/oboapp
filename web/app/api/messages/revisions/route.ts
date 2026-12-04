import { NextResponse } from "next/server";
import { captureException } from "@sentry/nextjs";
import { isValidMessageId } from "@oboapp/shared";
import { getDb } from "@/lib/db";
import { getMessageRevisionHistory } from "@/lib/message-revision-history";

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("id");
  if (!id || !isValidMessageId(id)) {
    return NextResponse.json({ error: "Invalid message id" }, { status: 400 });
  }

  try {
    const db = await getDb();
    const message = await db.messages.findById(id);
    if (!message) {
      return NextResponse.json({ error: "Message not found" }, { status: 404 });
    }

    return NextResponse.json({ history: await getMessageRevisionHistory(db, message) });
  } catch (error) {
    captureException(error);
    return NextResponse.json({ error: "Failed to fetch revision history" }, { status: 500 });
  }
}
