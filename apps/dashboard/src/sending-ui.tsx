export const when = (value: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(value),
  );

const statusLabels: Record<string, string> = {
  submitted: "Submitted",
  delivered: "Delivered",
  unknown: "Outcome unknown",
  temporary_failure: "Temporary DNS failure",
  not_checked: "Not checked",
};
export function Status({ value }: { value: string }) {
  const tone = ["enabled", "verified", "active", "delivered", "match", "ready"].includes(value)
    ? "positive"
    : ["failed", "bounced", "complained", "rejected", "revoked", "incorrect", "suspended"].includes(
          value,
        )
      ? "negative"
      : [
            "pending",
            "accepted",
            "submitted",
            "deferred",
            "unknown",
            "missing",
            "temporary_failure",
          ].includes(value)
        ? "waiting"
        : "neutral";
  const label = statusLabels[value] ?? value.replaceAll("_", " ");
  return (
    <span className={`badge sending-status ${tone}`}>
      <span aria-hidden="true" />
      {label.charAt(0).toUpperCase() + label.slice(1)}
    </span>
  );
}
