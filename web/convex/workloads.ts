import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";

// Kubernetes workload labels, in the order a producer's own `workload_type` is trusted first.
// kube-state-metrics names a Job `job_name`; `job` is Prometheus' scrape job, never a workload.
const KIND_LABELS = [
  ["deployment", "deployment"],
  ["statefulset", "statefulset"],
  ["daemonset", "daemonset"],
  ["cronjob", "cronjob"],
  ["job_name", "job"],
] as const;
const KINDS = new Set<string>(KIND_LABELS.map(([, kind]) => kind));

export type WorkloadName = { key: string; name: string };

// A label value usable as one part of a workload key: a non-empty string without "/".
function part(value: unknown) {
  return typeof value === "string" && value !== "" && !value.includes("/") ? value : undefined;
}

function named(cluster: string, namespace: string, kind: string, name: string): WorkloadName {
  return {
    key: [cluster, namespace, kind, name].join("/"),
    name: `${cluster ? `${cluster} · ` : ""}${namespace}/${name}`,
  };
}

/**
 * The workload an alert's producer labels name: cluster when sent, namespace, kind and name.
 * Undefined when the labels do not name one reliably; never guessed from a pod, title or
 * fingerprint.
 */
export function workloadFromLabels(labels: Record<string, unknown>): WorkloadName | undefined {
  const namespace = part(labels.namespace);
  if (!namespace) return undefined;
  const cluster = labels.cluster === undefined ? "" : part(labels.cluster);
  if (cluster === undefined) return undefined;
  const typed = part(labels.workload_type)?.toLowerCase();
  const found =
    typed && KINDS.has(typed) && part(labels.workload)
      ? [typed, part(labels.workload)!]
      : KIND_LABELS.map(([label, kind]) => [kind, part(labels[label])]).find(([, name]) => name);
  return found ? named(cluster, namespace, found[0]!, found[1]!) : undefined;
}

/** The workload a key names, or undefined when the key is not one `workloadFromLabels` makes. */
export function parseWorkloadKey(key: string): WorkloadName | undefined {
  const parts = key.split("/");
  if (parts.length !== 4) return undefined;
  const [cluster, namespace, kind, name] = parts as [string, string, string, string];
  if (!namespace || !name || !KINDS.has(kind)) return undefined;
  return named(cluster, namespace, kind, name);
}

// Only Alertmanager alerts carry producer labels that can name a workload.
export const WORKLOAD_SOURCE = "alertmanager";

export async function itemWorkload(
  ctx: QueryCtx,
  item: Pick<Doc<"items">, "source" | "alertId">,
): Promise<WorkloadName | undefined> {
  if (item.source !== WORKLOAD_SOURCE || !item.alertId) return undefined;
  const alert = await ctx.db.get(item.alertId);
  return alert?.labels ? workloadFromLabels(alert.labels) : undefined;
}
