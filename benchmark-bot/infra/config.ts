import { readFileSync } from "node:fs";
import path from "node:path";

import * as pulumi from "@pulumi/pulumi";

import { repositoryRoot } from "./paths.js";
import { controllerToolVersions } from "./versions.js";

const authorizedGithubLoginsFile = "authorized-github-logins.txt";

export interface ControllerConfig {
  namePrefix: string;
  region: string;
  controllerSubnetId: string | undefined;
  controllerInstanceType: string;
  controllerVolumeSizeGiB: number;
  clusterName: string;
  benchmarkAvailabilityZone: string;
  datasetBucketName: string;
  benchmarkWorkloadRoleArn: string;
  githubRepository: string;
  authorizedGithubLogins: string[];
  sourceRepositoryUrl: string;
  nodeVersion: string;
  nodeSha256: string;
}

function positiveInteger(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

export function parseAuthorizedGithubLogins(contents: string): string[] {
  return contents
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function loadAuthorizedGithubLogins(): string[] {
  return parseAuthorizedGithubLogins(
    readFileSync(
      path.join(repositoryRoot(), authorizedGithubLoginsFile),
      "utf8",
    ),
  );
}

export function validateControllerConfig(
  config: ControllerConfig,
): ControllerConfig {
  if (!/^[a-z][a-z0-9-]{0,19}$/.test(config.namePrefix)) {
    throw new Error(
      "namePrefix must start with a lowercase letter, contain only lowercase letters, numbers, and hyphens, and be at most 20 characters",
    );
  }
  positiveInteger("controllerVolumeSizeGiB", config.controllerVolumeSizeGiB);
  if (!/^[0-9a-f]{64}$/.test(config.nodeSha256)) {
    throw new Error("nodeSha256 must be a lowercase SHA-256 digest");
  }
  if (
    !/^arn:[^:]+:iam::[0-9]{12}:role\/.+/.test(config.benchmarkWorkloadRoleArn)
  ) {
    throw new Error("benchmarkWorkloadRoleArn must be an IAM role ARN");
  }
  if (
    config.authorizedGithubLogins.length === 0 ||
    config.authorizedGithubLogins.some(
      (login) => !/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/.test(login),
    )
  ) {
    throw new Error(
      "authorizedGithubLogins must contain valid lowercase GitHub logins",
    );
  }
  return config;
}

export function loadControllerConfig(): ControllerConfig {
  const config = new pulumi.Config();
  const aws = new pulumi.Config("aws");
  return validateControllerConfig({
    namePrefix: config.get("namePrefix") ?? "df-pr-bot",
    region: aws.require("region"),
    controllerSubnetId: config.get("controllerSubnetId"),
    controllerInstanceType:
      config.get("controllerInstanceType") ?? "c7i.4xlarge",
    controllerVolumeSizeGiB: config.getNumber("controllerVolumeSizeGiB") ?? 500,
    clusterName: config.require("clusterName"),
    benchmarkAvailabilityZone: config.require("benchmarkAvailabilityZone"),
    datasetBucketName: config.require("datasetBucketName"),
    benchmarkWorkloadRoleArn: config.require("benchmarkWorkloadRoleArn"),
    githubRepository: config.require("githubRepository"),
    authorizedGithubLogins: loadAuthorizedGithubLogins(),
    sourceRepositoryUrl: config.require("sourceRepositoryUrl"),
    nodeVersion:
      config.get("nodeVersion") ?? controllerToolVersions.node.version,
    nodeSha256: config.get("nodeSha256") ?? controllerToolVersions.node.sha256,
  });
}
