import { vi } from "vitest";
import type { OboDb } from "@oboapp/db";
import type { Messaging } from "firebase-admin/messaging";
import { processNotificationWork } from "@/notifications/match-and-notify";
import { createSourceStore } from "./source-contract";

/** In-memory message storage and one subscribed resident for a crawler handoff. */
export function prepareSourceNotificationDelivery(store: ReturnType<typeof createSourceStore>) {
  const savedMessages = createSourceStore();
  const findUnnotified = vi.fn();
  const send = vi.fn<Messaging["send"]>().mockResolvedValue("test-delivery");
  const db = Object.assign(store.db, {
    messages: {
      ...savedMessages.sources,
      findByIds: vi.fn<OboDb["messages"]["findByIds"]>(async (ids) => {
        const documents = [];
        for (const id of new Set(ids)) {
          const message = savedMessages.records.get(id);
          if (message) {
            documents.push({ ...message, _id: id });
          }
        }
        return documents;
      }),
      createOne: (id: string, data: Record<string, unknown>) => {
        return savedMessages.sources.setOne(id, data);
      },
      findMany: vi.fn().mockResolvedValue([]),
    },
    notificationMatches: { findUnnotified, updateOne: vi.fn() },
    notificationSubscriptions: {
      findByUserId: vi.fn().mockResolvedValue([
        { _id: "device", userId: "resident", token: "test-token" },
      ]),
    },
  });

  async function deliver(messageId: string) {
    findUnnotified.mockResolvedValue([{
      _id: "match-1",
      messageId,
      userId: "resident",
      interestId: "home",
      matchedAt: new Date().toISOString(),
      notified: false,
    }]);
    await processNotificationWork(db, { send } as unknown as Messaging);
  }

  return { messages: savedMessages.records, deliver, send };
}
