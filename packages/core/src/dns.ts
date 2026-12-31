import { Resolver } from "node:dns/promises";
import { domainToASCII } from "node:url";
import type { DnsResult } from "@sendock/contracts";
import { SendockError } from "./access.js";

export type RecordRequirement = Pick<DnsResult, "name" | "type" | "expected">;
export type DnsResolver = (name: string, type: RecordRequirement["type"]) => Promise<string[]>;
export interface ProviderDomains {
  policy: string;
  conflict?(result: DnsResult): string | undefined;
  inspect(
    name: string,
    provision: boolean,
  ): Promise<{ ready: boolean; records: RecordRequirement[]; message: string }>;
}
export type DnsOptions = {
  providerDomains?: ProviderDomains;
  resolver?: DnsResolver;
  dnsTimeoutMs?: number;
  providerDns?: (name: string) => RecordRequirement[];
};

export function normalizeDomain(input: string) {
  const name = input.trim();
  const invalid = new SendockError(
    "invalid_request",
    "Use a fully qualified sender domain, without scheme, port, path or wildcard.",
  );
  // Reject URL syntax BEFORE IDNA conversion; domainToASCII also accepts URL host delimiters.
  if (!/^[\p{L}\p{M}\p{N}.\u3002\uff0e\uff61-]+$/u.test(name)) throw invalid;
  const ascii = domainToASCII(name).toLowerCase().replace(/\.$/, "");
  const labels = ascii.split(".");
  if (
    ascii.length > 244 ||
    labels.length < 2 ||
    !/^(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(labels.at(-1) ?? "") ||
    labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    throw invalid;
  return ascii;
}

const canonical = (name: string) => name.toLowerCase().replace(/\.$/, "");
const resolve: DnsResolver = async (name, type) => {
  const dns = new Resolver({ timeout: 2000, tries: 2 });
  if (type === "MX")
    return (await dns.resolveMx(name)).map((r) => `${r.priority} ${canonical(r.exchange)}`);
  if (type === "CNAME") return (await dns.resolveCname(name)).map(canonical);
  return (await dns.resolveTxt(name)).map((parts) => parts.join(""));
};

export async function checkDns(
  record: RecordRequirement,
  { resolver = resolve, dnsTimeoutMs = 5000 }: DnsOptions,
): Promise<DnsResult> {
  let timer: NodeJS.Timeout | undefined;
  let actual: string[];
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), dnsTimeoutMs);
    });
    actual = await Promise.race([resolver(record.name, record.type), timeout]);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? error.code : null;
    if (code !== "ENODATA" && code !== "ENOTFOUND")
      return {
        ...record,
        actual: [],
        status: "temporary_failure",
        message: "DNS lookup failed or timed out. Retry later; do not change records yet.",
      };
    actual = [];
  } finally {
    clearTimeout(timer);
  }
  if (actual.includes(record.expected))
    return { ...record, actual, status: "match", message: "Record matches." };
  if (!actual.length)
    return {
      ...record,
      actual,
      status: "missing",
      message: "Publish the expected record at this name and allow time for propagation.",
    };
  return {
    ...record,
    actual,
    status: "incorrect",
    message: "Check the record name and expected value. Preserve unrelated records.",
  };
}
