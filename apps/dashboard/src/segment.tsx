import { type MarketingResult, type SegmentFilter, segmentFilter } from "@sendock/contracts";
import { useState } from "react";
import { useFieldArray, useForm, type UseFormReturn } from "react-hook-form";
import { useChange, useMarketing } from "./marketing-api";
import { Dialog, ErrorState, Loading } from "./ui";

type Condition = SegmentFilter["groups"][number]["conditions"][number];
type Audiences = NonNullable<MarketingResult["audiences"]>;
type SavedSegment = NonNullable<MarketingResult["segments"]>[number];
const labels = {
  email: "Email",
  firstName: "First name",
  lastName: "Last name",
  tag: "Tag",
  status: "Status",
  audience: "Audience",
  property: "Property",
  createdAt: "Created (UTC)",
};
function rule(c: Condition = { field: "status", value: "subscribed" }) {
  return {
    field: c.field,
    key: "key" in c ? c.key : "",
    op: "op" in c ? c.op : "eq",
    type: typeof c.value,
    value: c.field === "createdAt" ? c.value.slice(0, -1) : String(c.value),
  };
}
function draft(
  filter: SegmentFilter = {
    join: "and",
    groups: [{ join: "and", conditions: [{ field: "status", value: "subscribed" }] }],
  },
) {
  return {
    join: filter.join,
    groups: filter.groups.map((g) => ({ join: g.join, conditions: g.conditions.map(rule) })),
  };
}
type Draft = ReturnType<typeof draft>;
function toFilter(d: Draft) {
  return segmentFilter.safeParse({
    join: d.join,
    groups: d.groups.map((g) => ({
      join: g.join,
      conditions: g.conditions.map(({ field, key, value, type, op }) => {
        if (field === "property")
          return {
            field,
            key,
            op,
            value:
              type === "number"
                ? value === ""
                  ? NaN
                  : Number(value)
                : type === "boolean"
                  ? value === "true"
                  : value,
          };
        if (field === "createdAt") return { field, op, value: `${value}Z` };
        if (field === "audience" || field === "tag" || field === "status") return { field, value };
        return { field, op, value };
      }),
    })),
  });
}
function Group({
  form,
  index,
  resetPreview,
  audiences,
}: {
  form: UseFormReturn<Draft>;
  index: number;
  resetPreview: () => void;
  audiences: Audiences;
}) {
  const { register, control, watch } = form;
  const path = `groups.${index}.conditions` as const;
  const { fields, append, remove } = useFieldArray({ control, name: path });
  return (
    <div className="stack">
      <label>
        Within group {index + 1}
        <select {...register(`groups.${index}.join`)}>
          <option value="and">AND · all conditions</option>
          <option value="or">OR · any condition</option>
        </select>
      </label>
      {fields.map((item, i) => {
        const base = `${path}.${i}` as const;
        const field = watch(`${base}.field`);
        const type = watch(`${base}.type`);
        const value = register(`${base}.value`);
        return (
          <fieldset className="field" key={item.id}>
            <legend className="muted text-sm">Condition {i + 1}</legend>
            <div className="row">
              <select
                aria-label="Field"
                {...register(`${base}.field`, {
                  onChange: (e) => {
                    const next = e.target.value;
                    form.setValue(`${base}.op`, next === "createdAt" ? "gt" : "eq");
                    form.setValue(`${base}.type`, "string");
                    form.setValue(`${base}.value`, next === "status" ? "subscribed" : "");
                  },
                })}
              >
                {Object.entries(labels).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
              {fields.length > 1 && (
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => {
                    remove(i);
                    resetPreview();
                  }}
                >
                  Remove
                </button>
              )}
            </div>
            {field === "property" && (
              <>
                <input
                  aria-label="Property key"
                  placeholder="Property key"
                  required
                  {...register(`${base}.key`)}
                />
                <select
                  aria-label="Value type"
                  {...register(`${base}.type`, {
                    onChange: (e) =>
                      form.setValue(`${base}.value`, e.target.value === "boolean" ? "true" : ""),
                  })}
                >
                  <option value="string">Text</option>
                  <option value="number">Number</option>
                  <option value="boolean">Boolean</option>
                </select>
              </>
            )}
            {!["audience", "status", "tag"].includes(field) && (
              <select aria-label="Comparison" {...register(`${base}.op`)}>
                {field !== "createdAt" && <option value="eq">Equals</option>}
                {field === "property" || field === "createdAt" ? (
                  <>
                    <option value="gt">{field === "property" ? "Greater than" : "After"}</option>
                    <option value="lt">{field === "property" ? "Less than" : "Before"}</option>
                  </>
                ) : (
                  <option value="contains">Contains</option>
                )}
              </select>
            )}
            {field === "status" ? (
              <select aria-label="Status" {...value}>
                <option value="pending">Pending</option>
                <option value="subscribed">Subscribed</option>
                <option value="unsubscribed">Unsubscribed</option>
              </select>
            ) : field === "audience" ? (
              <select aria-label="Audience" required {...value}>
                <option value="">Choose audience</option>
                {audiences.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            ) : field === "property" && type === "boolean" ? (
              <select aria-label="Value" {...value}>
                <option value="true">True</option>
                <option value="false">False</option>
              </select>
            ) : (
              <input
                aria-label="Value"
                required
                type={
                  field === "createdAt"
                    ? "datetime-local"
                    : field === "property" && type === "number"
                      ? "number"
                      : "text"
                }
                step="any"
                {...value}
              />
            )}
          </fieldset>
        );
      })}
      {fields.length < 10 && (
        <button
          className="btn"
          type="button"
          onClick={() => {
            append(rule());
            resetPreview();
          }}
        >
          Add condition
        </button>
      )}
    </div>
  );
}
function Preview({ filter }: { filter: SegmentFilter }) {
  const { data, error, isPending } = useMarketing({ action: "list", filter, limit: 5 });
  if (error) return <ErrorState error={error} />;
  if (isPending) return <Loading />;
  return (
    <div className="wrap-anywhere text-sm" role="status">
      <strong>{data.count} matching contacts</strong>
      {data.contacts?.map((c) => (
        <p key={c.id}>
          {c.email} · {c.status}
        </p>
      ))}
    </div>
  );
}
export function Segment({
  item,
  audiences,
  initialFilter,
  close,
  apply,
}: {
  item: SavedSegment | undefined;
  initialFilter?: SegmentFilter | undefined;
  audiences: Audiences;
  close: () => void;
  apply: (filter: SegmentFilter) => void;
}) {
  const { write, pending, error, save } = useChange();
  const form = useForm<Draft>({ defaultValues: draft(item?.filter ?? initialFilter) });
  const { fields, append, remove } = useFieldArray({ control: form.control, name: "groups" });
  const [preview, show] = useState<SegmentFilter>();
  function resetPreview() {
    show(undefined);
    setInvalid(false);
  }
  const [invalid, setInvalid] = useState(false);
  return (
    <Dialog
      title={item ? "Edit segment" : "Filter contacts"}
      description="Segments match current contact data. Matching does not grant permission to send."
      onClose={() => {
        if (!pending) close();
      }}
    >
      <form
        className="stack"
        onChange={(e) => {
          if (e.target.name !== "name") resetPreview();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          const result = toFilter(form.getValues());
          if (!result.success) {
            setInvalid(true);
            return;
          }
          const data = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
          const action = data.get("action");
          if (action === "save" && write)
            void save(
              {
                action: "segment",
                id: item?.id,
                name: String(data.get("name")),
                filter: result.data,
              },
              close,
            );
          else if (action === "apply") apply(result.data);
          else show(result.data);
        }}
      >
        <label>
          Combine groups
          <select {...form.register("join")}>
            <option value="and">AND · all groups</option>
            <option value="or">OR · any group</option>
          </select>
        </label>
        {fields.map((group, i) => (
          <div className="panel panel-body stack" key={group.id}>
            <Group form={form} index={i} audiences={audiences} resetPreview={resetPreview} />
            {fields.length > 1 && (
              <button
                type="button"
                className="btn danger"
                onClick={() => {
                  remove(i);
                  resetPreview();
                }}
              >
                Remove group
              </button>
            )}
          </div>
        ))}
        {fields.length < 10 && (
          <button
            className="btn"
            type="button"
            onClick={() => {
              append({ join: "and", conditions: [rule()] });
              resetPreview();
            }}
          >
            Add group
          </button>
        )}
        {invalid && (
          <div className="notice error" role="alert">
            Check all conditions and property keys.
          </div>
        )}
        <div className="row flex-wrap">
          <button className="btn" type="submit" name="action" value="preview">
            Preview
          </button>
          <button className="btn primary" type="submit" name="action" value="apply">
            Apply filters
          </button>
        </div>
        {preview && <Preview filter={preview} />}
        {write && (
          <>
            <label>
              Segment name
              <input name="name" maxLength={100} defaultValue={item?.name} />
            </label>
            {!!error && <ErrorState error={error} />}
            <button className="btn" type="submit" name="action" value="save" disabled={pending}>
              Save segment
            </button>
          </>
        )}
      </form>
    </Dialog>
  );
}
