import type { MessageRevisionHistory } from "@/lib/message-revision-history";

const dateTimeFormatter = new Intl.DateTimeFormat("bg-BG", {
  timeZone: "Europe/Sofia",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

interface RevisionHistoryProps {
  readonly history: MessageRevisionHistory | null;
}

export default function RevisionHistory({ history }: RevisionHistoryProps) {
  if (!history || history.entries.length < 2) {
    return null;
  }

  return (
    <div className="w-full max-w-lg">
      <table className="w-full table-fixed border-separate border-spacing-0 rounded-md border border-neutral-border text-left text-xs sm:text-sm">
        <caption className="mb-2 text-left text-sm font-medium text-neutral">
          История на прогнозата
        </caption>
        <thead className="text-neutral-dark">
          <tr>
            <th scope="col" className="rounded-tl-md bg-neutral-light px-3 py-2 font-medium">
              Записано на
            </th>
            <th scope="col" className="rounded-tr-md bg-neutral-light px-3 py-2 font-medium">
              Очаквано възстановяване
            </th>
          </tr>
        </thead>
        <tbody className="tabular-nums text-foreground">
          {history.entries.map(({ observedAt, estimatedEnd }) => (
            <tr key={observedAt}>
              <td className="border-t border-neutral-border px-3 py-2 align-top">
                <time dateTime={observedAt}>
                  {dateTimeFormatter.format(new Date(observedAt))}
                </time>
              </td>
              <td className="border-t border-neutral-border px-3 py-2 align-top">
                <time dateTime={estimatedEnd}>
                  {dateTimeFormatter.format(new Date(estimatedEnd))}
                </time>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {history.hasMore ? (
        <p className="mt-2 text-xs text-neutral">
          Показани са последните {history.entries.length} записа.
        </p>
      ) : null}
    </div>
  );
}
