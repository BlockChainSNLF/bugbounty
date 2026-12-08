import { requireChainConfig } from "./chain.js";

export type Intent = {
  contract: "registry" | "manager";
  address: string;
  functionName: string;
  args: Array<string | boolean>;
  value: string;
};

export function registryIntent(functionName: string, args: Array<string | boolean>, value = "0"): Intent {
  return { contract: "registry", address: requireChainConfig().registry, functionName, args, value };
}

export function managerIntent(functionName: string, args: Array<string | boolean>, value = "0"): Intent {
  return { contract: "manager", address: requireChainConfig().disputeManager, functionName, args, value };
}

export const ELIGIBLE_VOTER_SQL = `
  exists (
    select 1 from arbitrators a
    where a.address = $ACTOR
      and a.since_seq <= d.opened_seq
      and (a.removed_seq = 0 or a.removed_seq > d.opened_seq)
      and a.address <> d.hunter
      and a.address <> d.company
  )`;

export function eligibleVoter(actorParam: string) {
  return ELIGIBLE_VOTER_SQL.replace("$ACTOR", actorParam);
}
