export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export interface ModeInfo {
  llm: string;
  adapter: string;
  adapter_mode?: string;
  execution: string;
  execution_mode?: string;
  live_execution?: boolean;
  live_read_only?: boolean;
  mode_label?: string;
  label?: string;
}

export interface ProfileOption {
  name: string;
  description: string;
}

export interface LimitsInfo {
  max_workers: number;
  request_deadline_sec: number;
  auth_required: boolean;
}

export interface CatalogNetwork {
  id: string;
  label: string;
  short: string;
  kind?: string;
}

export interface CatalogToken {
  symbol: string;
  default_chain: string;
  chains: string[];
  aliases?: string[];
  verification?: string;
}

export interface CatalogBscAsset {
  symbol: string;
  asset_id: string;
  decimals: number;
  verification: string;
}

export interface CatalogPayload {
  networks?: CatalogNetwork[];
  tokens?: CatalogToken[];
  bsc?: {
    chain: string;
    label: string;
    verified_preflight_assets?: CatalogBscAsset[];
  };
  verification?: {
    asset_ids?: string;
    mock_prices?: string;
    live_prices?: boolean;
  };
}

export interface ConfigPayload {
  profiles: ProfileOption[];
  default_profile: string;
  mode: ModeInfo;
  limits: LimitsInfo;
  catalog?: CatalogPayload;
  verification?: {
    adapter?: string;
    adapter_mode?: string;
    execution_mode?: string;
    mode_label?: string;
    mock_prices?: string;
    live_execution?: boolean;
    assets?: string;
    dry_quotes?: string;
  };
}

export interface ReadyPayload {
  ready: boolean;
  mode?: ModeInfo | null;
  adapter: {
    ready: boolean;
    mode: string;
    reasons: string[];
  };
  error?: string;
  code?: string;
}

export interface IntentFields {
  from_token: string;
  to_token: string;
  amount: string;
  privacy_level: string;
  max_slippage_bps: number;
  deadline_sec: number;
  notes: string;
  from_chain?: string;
  to_chain?: string;
}

export interface PlannerOutput {
  status: "ok" | "needs_input" | string;
  intent: IntentFields | null;
  missing?: string[];
  questions?: string[];
  warnings?: string[];
}

export interface FirewallOutput {
  risk_score: number;
  decision: "ALLOW" | "WARN" | "BLOCK" | string;
  reasons: string[];
  flags: string[];
  suggested_fix: string | null;
  checks?: Record<string, number>;
}

export interface UserOutput {
  confirmed: boolean | null;
  sanitized?: boolean;
  sanitized_intent?: IntentFields;
  note?: string;
}

export interface Quote {
  quote_id: string;
  solver: string;
  fee_bps: number;
  slippage_bps: number;
  output_amount: string;
  privacy_rating: number;
  memo?: string | null;
  eta_sec?: number | null;
  from_chain?: string;
  to_chain?: string;
  route?: string;
  verification?: string;
}

export interface RejectedQuote {
  quote_id: string;
  reasons: string[];
}

export interface SubmissionReceipt {
  status?: string;
  intent_id?: string;
  quote_id?: string;
  chain?: string;
  from_chain?: string;
  to_chain?: string;
  route?: string;
  verification?: string;
  dry_run?: boolean;
  live?: boolean;
  mode?: string;
  note?: string;
  [key: string]: unknown;
}

export interface ValidatorOutput {
  decision: "selected" | "reject_all" | string;
  selected: Quote | null;
  rejected: RejectedQuote[];
  explanation: string;
  submission: SubmissionReceipt | null;
  quotes: Quote[];
}

export interface PlannerStep {
  step: "planner";
  title: string;
  output: PlannerOutput;
}

export interface FirewallStep {
  step: "firewall";
  title: string;
  output: FirewallOutput;
}

export interface UserStep {
  step: "user";
  title: string;
  output: UserOutput;
}

export interface ValidatorStep {
  step: "validator";
  title: string;
  output: ValidatorOutput;
}

export interface GenericStep {
  step: string;
  title: string;
  output: unknown;
}

export type PipelineStep =
  | PlannerStep
  | FirewallStep
  | UserStep
  | ValidatorStep
  | GenericStep;

export interface WarnDiffRow {
  field: string;
  original: unknown;
  sanitized: unknown;
  changed: boolean;
}

export interface WarnReview {
  risk_score: number | null;
  reasons: string[];
  suggested_fix: string | null;
  original_intent: IntentFields;
  sanitized_intent: IntentFields;
  changes: string[];
  diff: WarnDiffRow[];
}

export interface Timings {
  planner?: number;
  firewall?: number;
  validator?: number;
  total?: number;
  [key: string]: number | undefined;
}

export interface RunPayload {
  request_id: string;
  mode: ModeInfo;
  profile: string;
  final_status: string;
  timings_ms: Timings;
  pending_warn: boolean;
  warn_review: WarnReview | null;
  steps: PipelineStep[];
  audit_md: string;
}

export interface RunRequest {
  input: string;
  policy: string;
  warn_action?: "sanitize" | "original" | "cancel";
}
