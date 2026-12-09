import * as pulumi from "@pulumi/pulumi";

export const engineNames = [
  "datafusion",
  "ballista",
  "spark",
  "trino",
  "clickhouse",
] as const;

export type EngineName = (typeof engineNames)[number];

export interface SubnetCidrs {
  public: [string, string];
  private: [string, string];
}

export interface FoundationConfig {
  namePrefix: string;
  region: string;
  availabilityZones: [string, string];
  benchmarkAvailabilityZone: string;
  vpcCidr: string;
  subnetCidrs: SubnetCidrs;
  benchmarkInstanceType: string;
  benchmarkNodeCount: number;
  systemInstanceType: string;
  eksVersion: string;
  kubernetesApiAllowedCidrs: string[];
}

function requirePair(name: string, values: string[]): [string, string] {
  const [first, second] = values;
  if (values.length !== 2 || first === undefined || second === undefined) {
    throw new Error(`${name} must contain exactly two entries`);
  }
  if (first === second) {
    throw new Error(`${name} entries must be distinct`);
  }
  return [first, second];
}

function requirePositiveInteger(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function ipv4CidrRange(name: string, value: string): [number, number] {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(
    value,
  );
  if (!match) {
    throw new Error(`${name} must be a valid IPv4 CIDR`);
  }
  const octets = match.slice(1, 5).map(Number);
  const prefix = Number(match[5]);
  if (octets.some((octet) => octet > 255) || prefix > 32) {
    throw new Error(`${name} must be a valid IPv4 CIDR`);
  }
  const address = octets.reduce((value, octet) => value * 256 + octet, 0);
  const size = 2 ** (32 - prefix);
  const start = Math.floor(address / size) * size;
  return [start, start + size - 1];
}

export function validateFoundationConfig(
  config: FoundationConfig,
): FoundationConfig {
  if (
    !/^[a-z][a-z0-9-]*$/.test(config.namePrefix) ||
    config.namePrefix.length > 20
  ) {
    throw new Error(
      "namePrefix must start with a lowercase letter, contain only lowercase letters, numbers, and hyphens, and be at most 20 characters",
    );
  }

  requirePair("availabilityZones", config.availabilityZones);
  if (!config.availabilityZones.includes(config.benchmarkAvailabilityZone)) {
    throw new Error(
      "benchmarkAvailabilityZone must be one of availabilityZones",
    );
  }
  requirePair("subnetCidrs.public", config.subnetCidrs.public);
  requirePair("subnetCidrs.private", config.subnetCidrs.private);

  requirePositiveInteger("benchmarkNodeCount", config.benchmarkNodeCount);
  if (!/^1\.\d+$/.test(config.eksVersion)) {
    throw new Error(
      "eksVersion must be an exact EKS minor release such as 1.36",
    );
  }
  ipv4CidrRange("vpcCidr", config.vpcCidr);
  if (config.kubernetesApiAllowedCidrs.length === 0) {
    throw new Error(
      "kubernetesApiAllowedCidrs must contain at least one trusted CIDR",
    );
  }
  for (const cidr of config.kubernetesApiAllowedCidrs) {
    ipv4CidrRange("kubernetesApiAllowedCidrs", cidr);
    if (cidr === "0.0.0.0/0") {
      throw new Error(
        "kubernetesApiAllowedCidrs must not expose the Kubernetes API to the world",
      );
    }
  }

  return config;
}

export function loadFoundationConfig(): FoundationConfig {
  const config = new pulumi.Config();
  const awsConfig = new pulumi.Config("aws");
  const availabilityZones = requirePair(
    "availabilityZones",
    config.requireObject<string[]>("availabilityZones"),
  );
  return validateFoundationConfig({
    namePrefix: config.get("namePrefix") ?? "datafusion-bench",
    region: awsConfig.require("region"),
    availabilityZones,
    benchmarkAvailabilityZone:
      config.get("benchmarkAvailabilityZone") ?? availabilityZones[0],
    vpcCidr: config.get("vpcCidr") ?? "10.42.0.0/16",
    subnetCidrs: {
      public: requirePair(
        "subnetCidrs.public",
        config.requireObject<string[]>("publicSubnetCidrs"),
      ),
      private: requirePair(
        "subnetCidrs.private",
        config.requireObject<string[]>("privateSubnetCidrs"),
      ),
    },
    benchmarkInstanceType: config.get("benchmarkInstanceType") ?? "c5n.2xlarge",
    benchmarkNodeCount: config.getNumber("benchmarkNodeCount") ?? 12,
    systemInstanceType: config.get("systemInstanceType") ?? "m6i.large",
    eksVersion: config.get("eksVersion") ?? "1.36",
    kubernetesApiAllowedCidrs: config.requireObject<string[]>(
      "kubernetesApiAllowedCidrs",
    ),
  });
}
