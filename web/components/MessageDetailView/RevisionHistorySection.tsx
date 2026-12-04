"use client";

import { useQuery } from "@tanstack/react-query";
import { isValidMessageId } from "@oboapp/shared";
import type { MessageRevisionHistory } from "@/lib/message-revision-history";
import RevisionHistory from "./RevisionHistory";

function ToploRevisionHistory({ messageId }: Readonly<{ messageId: string }>) {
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

interface RevisionHistorySectionProps {
  readonly source?: string;
  readonly messageId?: string;
}

export default function RevisionHistorySection({ source, messageId }: RevisionHistorySectionProps) {
  if (source !== "toplo-bg" || !messageId || !isValidMessageId(messageId)) {
    return null;
  }

  return <ToploRevisionHistory messageId={messageId} />;
}
