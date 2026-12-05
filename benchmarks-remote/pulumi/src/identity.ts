import * as aws from "@pulumi/aws";
import * as pulumi from "@pulumi/pulumi";

import { type FoundationConfig } from "./config";
import { type BenchmarkStorage } from "./storage";

export interface BenchmarkIdentity {
  workloadRole: aws.iam.Role;
}

const podIdentityAssumeRolePolicy = JSON.stringify({
  Version: "2012-10-17",
  Statement: [
    {
      Effect: "Allow",
      Principal: { Service: "pods.eks.amazonaws.com" },
      Action: ["sts:AssumeRole", "sts:TagSession"],
    },
  ],
});

export function createIdentity(
  config: FoundationConfig,
  storage: BenchmarkStorage,
): BenchmarkIdentity {
  const workloadRole = new aws.iam.Role("benchmark-workload-role", {
    assumeRolePolicy: podIdentityAssumeRolePolicy,
    tags: { Name: `${config.namePrefix}-workloads` },
  });

  new aws.iam.RolePolicy("benchmark-workload-policy", {
    role: workloadRole.id,
    policy: pulumi
      .all([storage.datasetBucket.arn, storage.tracesBucket.arn])
      .apply(([datasetArn, tracesArn]) =>
        JSON.stringify({
          Version: "2012-10-17",
          Statement: [
            {
              Sid: "ListDatasets",
              Effect: "Allow",
              Action: ["s3:ListBucket", "s3:GetBucketLocation"],
              Resource: datasetArn,
            },
            {
              Sid: "ReadDatasets",
              Effect: "Allow",
              Action: ["s3:GetObject"],
              Resource: `${datasetArn}/*`,
            },
            {
              Sid: "WriteTraces",
              Effect: "Allow",
              Action: ["s3:PutObject"],
              Resource: `${tracesArn}/*`,
            },
          ],
        }),
      ),
  });

  return { workloadRole };
}
