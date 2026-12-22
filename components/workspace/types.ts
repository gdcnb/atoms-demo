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
};

export type Version = {
  id: string;
  seq: number;
  run_id: string | null;
  summary: string;
  html: string;
  created_at: number;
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
  publication?: Publication | null;
};

export type Seed = { slug: string; title: string; description: string };

export type LiveRun = {
  kind: RunKind;
  steps: PlanStep[];
  chars: number;
  userText?: string | null;
};
