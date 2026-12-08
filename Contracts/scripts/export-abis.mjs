import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const contracts = ["BountyRegistry", "DisputeManager"];

const lines = [];
for (const name of contracts) {
  const artifact = JSON.parse(readFileSync(`${root}artifacts/contracts/v2/${name}.sol/${name}.json`, "utf8"));
  const exportName = name.charAt(0).toLowerCase() + name.slice(1);
  lines.push(`export const ${exportName}Abi = ${JSON.stringify(artifact.abi, null, 2)} as const;`);
}

lines.push(`export const registryReportStatusLabels = ["NONE", "PENDING", "ACCEPTED", "REJECTED", "DISPUTED", "REJECTION_FINAL", "NO_DECISION"] as const;`);
lines.push(`export const rulingLabels = ["NONE", "UPHELD", "DISMISSED", "NO_QUORUM"] as const;`);

writeFileSync(`${root}../packages/shared/src/contracts-v2.ts`, `${lines.join("\n\n")}\n`);
console.log(`Wrote ABIs for ${contracts.join(", ")}`);
