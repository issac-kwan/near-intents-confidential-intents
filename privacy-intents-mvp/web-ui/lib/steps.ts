import type {
  FirewallStep,
  PipelineStep,
  PlannerStep,
  UserStep,
  ValidatorStep,
} from "@/lib/types";

export function getPlannerStep(steps: PipelineStep[]): PlannerStep | undefined {
  return steps.find((step): step is PlannerStep => step.step === "planner");
}

export function getFirewallStep(steps: PipelineStep[]): FirewallStep | undefined {
  return steps.find((step): step is FirewallStep => step.step === "firewall");
}

export function getUserStep(steps: PipelineStep[]): UserStep | undefined {
  return steps.find((step): step is UserStep => step.step === "user");
}

export function getValidatorStep(steps: PipelineStep[]): ValidatorStep | undefined {
  return steps.find((step): step is ValidatorStep => step.step === "validator");
}
