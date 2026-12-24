import type { AcceptanceFlow, VerificationCheck, VerificationReport } from "@/lib/verify/spec";

export type RunKind = "plan" | "generate" | "modify" | "fix";

export type StepStatus = "pending" | "running" | "success" | "failed" | "retrying";

export type PlanStep = {
  title: string;
  criteria?: string;
  status?: StepStatus;
};

export type Run = {
  id: string;
  kind: RunKind;
  status: "running" | "succeeded" | "failed";
  steps: PlanStep[];
  error: string | null;
  created_at: number;
  verification?: VerificationReport | null;
  latestCandidate?: {
    id: string;
    attempt: number;
    status: "pending" | "passed" | "failed";
  } | null;
};

export type Version = {
  id: string;
  seq: number;
  run_id: string | null;
  summary: string;
  html: string;
  created_at: number;
  verification?: VerificationReport | null;
};

export type PendingCandidate = {
  id: string;
  run_id: string;
  project_id: string;
  kind: RunKind;
  html: string;
  instruction: string;
  flows: AcceptanceFlow[];
  attempt: number;
  status: "pending" | "passed" | "failed";
  report: VerificationReport | null;
  created_at: number;
  updated_at: number;
  runKind: RunKind;
  condition_id?: string | null;
  conditionId?: string;
  baselinePassed?: number;
  baselineTotal?: number;
  baseReport?: VerificationReport | null;
};

export type LiveVerification = {
  status: "running" | "passed" | "partial" | "failed";
  progress: VerificationCheck[];
  report?: VerificationReport;
  note?: string;
};

export type CandidatePayload = {
  id: string;
  runId: string;
  kind: RunKind;
  html: string;
  flows: AcceptanceFlow[];
  instruction?: string;
  attempt: number;
  maxAttempts: number;
  note?: string;
  conditionId?: string;
  baselinePassed?: number;
  baselineTotal?: number;
  baseReport?: VerificationReport | null;
};

export type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  created_at: number;
};

export type Project = {
  id: string;
  title: string;
  status?: string;
  created_at?: number;
  version_count?: number;
  updated_at?: number;
};

export type Publication = {
  slug: string;
  version_id: string;
  version_seq: number;
  published_at: number;
  updated_at: number;
};

export type ProjectDetail = {
  project: {
    id: string;
    title: string;
    status: string;
    current_version_id: string | null;
    created_at: number;
  };
  messages: Message[];
  versions: Version[];
  runs: Run[];
  pendingCandidate?: PendingCandidate | null;
  workingDraft?: {
    id: string;
    runId: string;
    instruction: string;
    attempt: number;
    createdAt: number;
  } | null;
  publication?: Publication | null;
};

export type Seed = { slug: string; title: string; description: string };

export type LiveRun = {
  kind: RunKind;
  steps: PlanStep[];
  chars: number;
  userText?: string | null;
  verification?: LiveVerification | null;
};
