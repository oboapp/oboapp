"use client";

import { useQuery } from "@tanstack/react-query";
import type { MessageRevisionHistory } from "@/lib/message-revision-history";
import RevisionHistory from "./RevisionHistory";

export default function RevisionHistorySection({ messageId }: Readonly<{ messageId: string }>) {
  const { data } = useQuery<{ history: MessageRevisionHistory | null }>({
    queryKey: ["message-revision-history", messageId],
    queryFn: async ({ signal }) => {
      const response = await fetch(`/api/messages/revisions?id=${encodeURIComponent(messageId)}`, { signal });
      if (!response.ok) {
        throw new Error("Failed to fetch message revision history");
      }
      return response.json();
    },
  });

  return <RevisionHistory history={data?.history ?? null} />;
}
