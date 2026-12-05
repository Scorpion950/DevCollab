"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  FileCode2,
  FlaskConical,
  GitBranch,
  History,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  TerminalSquare,
  XCircle,
} from "lucide-react";
import type {
  AgentCapabilityStatusDto,
  AgentProposalDto,
  AgentRunDetailDto,
  AgentRunStatus,
  AgentRunSummaryDto,
  TaskAgentWorkspaceDto,
} from "@devcollab/shared";
import { formatAiProviderLabel } from "@/lib/ai-provider";
import { Button } from "@/components/ui/button";
import { MarkdownRenderer } from "@/components/ui/markdown-renderer";
import { StatusBanner } from "@/components/ui/status-banner";
import {
  AgentPlanStatusBadge,
  AgentProposalStatusBadge,
  AgentRunStatusBadge,
  AgentTestStatusBadge,
  formatUsd,
} from "./ai-badges";
import { CodeDiffViewer } from "./code-diff-viewer";
import { formatDateTime, TaskPriorityBadge, TaskStatusBadge } from "./task-badges";

function isRunPollingStatus(status: AgentRunStatus | undefined): boolean {
  return status === "QUEUED" || status === "PLANNING" || status === "RUNNING";
}

type StageState = "done" | "active" | "failed" | "cancelled" | "pending";

function buildStageSteps(run: AgentRunDetailDto | null): Array<{
  key: string;
  label: string;
  state: StageState;
}> {
  if (!run) {
    return [
      { key: "plan", label: "1. Generate plan", state: "active" },
      { key: "approve", label: "2. Approve plan", state: "pending" },
      { key: "execute", label: "3. Execute & validate", state: "pending" },
      { key: "review", label: "4. Review changes", state: "pending" },
    ];
  }

  const s = run.status;
  const planApproved =
    run.activePlan?.status === "APPROVED" ||
    run.plans.some((p) => p.status === "APPROVED");
  const hasProposal = run.proposals.length > 0;
  const hasPlan = Boolean(run.activePlan) || run.plans.length > 0;

  let planState: StageState = "pending";
  let approveState: StageState = "pending";
  let execState: StageState = "pending";
  let reviewState: StageState = "pending";

  if (s === "QUEUED" || s === "PLANNING") {
    planState = "active";
  } else if (s === "AWAITING_APPROVAL") {
    planState = "done";
    approveState = "active";
  } else if (s === "RUNNING") {
    planState = "done";
    approveState = "done";
    execState = "active";
  } else if (s === "AWAITING_REVIEW") {
    planState = "done";
    approveState = "done";
    execState = "done";
    reviewState = "active";
  } else if (s === "COMPLETED") {
    planState = "done";
    approveState = "done";
    execState = "done";
    reviewState = "done";
  } else if (s === "REJECTED") {
    planState = hasPlan ? "done" : "failed";
    if (run.currentStage === "PROPOSAL_REJECTED" || hasProposal) {
      approveState = "done";
      execState = "done";
      reviewState = "failed";
    } else {
      approveState = "failed";
    }
  } else if (s === "FAILED") {
    if (planApproved) {
      planState = "done";
      approveState = "done";
      if (hasProposal && run.currentStage === "REVIEWER_MODEL") {
        execState = "done";
        reviewState = "failed";
      } else {
        execState = "failed";
      }
    } else if (hasPlan) {
      planState = "done";
      approveState = "failed";
    } else {
      planState = "failed";
    }
  } else if (s === "CANCELLED") {
    planState = hasPlan ? "done" : "cancelled";
    if (planApproved) {
      approveState = "done";
      if (hasProposal) {
        execState = "done";
        reviewState = "cancelled";
      } else {
        execState = "cancelled";
      }
    } else if (hasPlan) {
      approveState = "cancelled";
    }
  }

  return [
    { key: "plan", label: "1. Generate plan", state: planState },
    { key: "approve", label: "2. Approve plan", state: approveState },
    { key: "execute", label: "3. Execute & validate", state: execState },
    { key: "review", label: "4. Review changes", state: reviewState },
  ];
}

function formatRunError(run: AgentRunDetailDto): { title: string; detail: string } {
  const code = run.errorCode ?? "";
  const msg = run.errorMessage ?? "The AI run could not finish cleanly.";

  if (code === "PatchValidationError" || /patch|diff|hunk|edit #/i.test(msg)) {
    return {
      title: "Code changes could not be validated.",
      detail: "The AI generated an invalid or mismatched patch. Retry implementation or request a revised plan.",
    };
  }
  if (code === "AI_QUOTA_EXHAUSTED") {
    return {
      title: "AI provider quota reached.",
      detail: "The configured provider account reported exhausted credits or quota. Update billing before retrying.",
    };
  }
  if (code === "AI_RATE_LIMITED") {
    return {
      title: "AI provider rate limit reached.",
      detail: "Too many concurrent requests were sent to the AI provider. Wait briefly and retry.",
    };
  }
  if (code === "AI_AUTH_ERROR") {
    return {
      title: "AI provider authentication failed.",
      detail: "Verify the configured AI API key on the server before retrying.",
    };
  }
  if (code === "AI_MODEL_NOT_FOUND") {
    return {
      title: "Configured AI model was not found.",
      detail: "Verify the configured AI model identifier matches a supported model on the provider.",
    };
  }
  if (code === "AI_TIMEOUT") {
    return {
      title: "AI request timed out.",
      detail: "The model did not respond within the configured request timeout. Retry or narrow instructions.",
    };
  }
  if (code === "AI_INVALID_JSON_OUTPUT" || code === "AI_INVALID_PLAN_SCHEMA" || code === "AI_INVALID_PATCH_SCHEMA") {
    return {
      title: "AI returned unexpected structured output.",
      detail: "The model response could not be parsed cleanly. Retry execution to run a fresh attempt.",
    };
  }
  return {
    title: "AI execution failed.",
    detail: msg,
  };
}

function humanStageLabel(stage: string | null): string {
  switch (stage) {
    case "QUEUED_PLANNING":
      return "Queued for planning";
    case "COLLECTING_CONTEXT":
      return "Collecting bounded repository files";
    case "PLANNER_MODEL":
      return "Generating structured plan";
    case "AWAITING_PLAN_APPROVAL":
      return "Waiting for plan approval";
    case "QUEUED_EXECUTION":
    case "PREPARING_EXECUTION":
      return "Preparing base commit workspace";
    case "IMPLEMENTER_MODEL":
      return "Generating and verifying code changes";
    case "SANDBOX_CHECKS":
      return "Checking verification environment";
    case "REVIEWER_MODEL":
      return "Running automated code review";
    case "AWAITING_HUMAN_REVIEW":
      return "Ready for human review";
    case "COMPLETED":
      return "Accepted internally";
    case "FAILED":
      return "Failed";
    case "CANCELLED":
      return "Cancelled";
    default:
      return (stage ?? "ready").replace(/_/g, " ").toLowerCase();
  }
}

type SecondaryTab = "preflight" | "files" | "usage" | "events" | "history";

export function TaskAgentWorkspace({
  projectId,
  initialWorkspace,
}: {
  projectId: string;
  initialWorkspace: TaskAgentWorkspaceDto;
}) {
  const router = useRouter();
  const [task, setTask] = useState(initialWorkspace.task);
  const [capability, setCapability] = useState<AgentCapabilityStatusDto>(
    initialWorkspace.capability,
  );
  const [runs, setRuns] = useState<AgentRunSummaryDto[]>(initialWorkspace.runs);
  const [run, setRun] = useState<AgentRunDetailDto | null>(initialWorkspace.selectedRun);

  const [showNewRunForm, setShowNewRunForm] = useState(!initialWorkspace.selectedRun);
  const [instructions, setInstructions] = useState("");
  const [baseBranch, setBaseBranch] = useState(initialWorkspace.capability.defaultBranch ?? "");
  const [starting, setStarting] = useState(false);

  const [planNote, setPlanNote] = useState("");
  const [ackStale, setAckStale] = useState(false);
  const [planBusy, setPlanBusy] = useState(false);
  const [planExpanded, setPlanExpanded] = useState(true);

  const [proposalNote, setProposalNote] = useState("");
  const [proposalBusy, setProposalBusy] = useState(false);
  const [selectedProposalId, setSelectedProposalId] = useState<string>(
    initialWorkspace.selectedRun?.activeProposal?.id ?? "",
  );

  const [actionBusy, setActionBusy] = useState(false);
  const [testLogsExpanded, setTestLogsExpanded] = useState(false);
  const [secondaryTab, setSecondaryTab] = useState<SecondaryTab>("preflight");
  const [secondaryOpen, setSecondaryOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setTask(initialWorkspace.task);
    setCapability(initialWorkspace.capability);
    setRuns(initialWorkspace.runs);
    setRun(initialWorkspace.selectedRun);
    setSelectedProposalId(initialWorkspace.selectedRun?.activeProposal?.id ?? "");
    if (!baseBranch && initialWorkspace.capability.defaultBranch) {
      setBaseBranch(initialWorkspace.capability.defaultBranch);
    }
    if (!initialWorkspace.selectedRun) {
      setShowNewRunForm(true);
    }
  }, [initialWorkspace, baseBranch]);

  useEffect(() => {
    // Collapse approved plan automatically when proposal review takes focus
    if (run?.status === "AWAITING_REVIEW" || run?.status === "COMPLETED") {
      setPlanExpanded(false);
    } else if (run?.status === "AWAITING_APPROVAL") {
      setPlanExpanded(true);
    }
  }, [run?.id, run?.status]);

  const activeRunId = run?.id ?? null;
  const activeRunStatus = run?.status;

  async function refreshWorkspace(targetRunId?: string | null) {
    const qs = targetRunId ? `?runId=${encodeURIComponent(targetRunId)}` : "";
    const res = await fetch(
      `/api/workspace/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(task.id)}/ai-runs${qs}`,
      { cache: "no-store" },
    );
    if (!res.ok) return;
    const data = (await res.json()) as TaskAgentWorkspaceDto;
    setTask(data.task);
    setCapability(data.capability);
    setRuns(data.runs);
    setRun(data.selectedRun);
    if (data.selectedRun?.status === "FAILED") {
      setNotice(null);
    }
    if (data.selectedRun?.activeProposal?.id) {
      setSelectedProposalId((prev) =>
        data.selectedRun?.proposals.some((p) => p.id === prev)
          ? prev
          : data.selectedRun?.activeProposal?.id ?? "",
      );
    }
  }

  useEffect(() => {
    if (!activeRunId || !isRunPollingStatus(activeRunStatus)) return;
    let cancelled = false;
    const poll = async () => {
      if (document.visibilityState !== "visible") return;
      const res = await fetch(
        `/api/workspace/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(task.id)}/ai-runs?runId=${encodeURIComponent(activeRunId)}`,
        { cache: "no-store" },
      );
      if (!res.ok || cancelled) return;
      const data = (await res.json()) as TaskAgentWorkspaceDto;
      if (cancelled) return;
      setTask(data.task);
      setCapability(data.capability);
      setRuns(data.runs);
      setRun(data.selectedRun);
      if (data.selectedRun?.status === "FAILED") {
        setNotice(null);
      }
      if (data.selectedRun?.activeProposal?.id) {
        setSelectedProposalId((prev) =>
          data.selectedRun?.proposals.some((p) => p.id === prev)
            ? prev
            : data.selectedRun?.activeProposal?.id ?? "",
        );
      }
    };
    const interval = setInterval(() => {
      void poll();
    }, 2500);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [activeRunId, activeRunStatus, projectId, task.id]);

  async function handleStartRun(event: React.FormEvent) {
    event.preventDefault();
    setStarting(true);
    setError(null);
    setNotice(null);
    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const res = await fetch(
        `/api/workspace/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(task.id)}/ai-runs`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            userInstructions: instructions.trim() || undefined,
            baseBranch: baseBranch.trim() || undefined,
            idempotencyKey,
          }),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(data?.message || "Could not start AI run.");
        return;
      }
      const created = data as AgentRunDetailDto;
      setRun(created);
      setInstructions("");
      setAckStale(false);
      setShowNewRunForm(false);
      await refreshWorkspace(created.id);
      setNotice("AI planning run queued.");
    } catch {
      setError("Network error while starting AI run.");
    } finally {
      setStarting(false);
    }
  }

  async function handlePlanDecision(decision: "APPROVE" | "REJECT" | "REVISE") {
    if (!run) return;
    if (decision === "REVISE" && !planNote.trim()) {
      setError("Describe what should change in the revised plan.");
      return;
    }
    setPlanBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/workspace/projects/${encodeURIComponent(projectId)}/ai/runs/${encodeURIComponent(run.id)}/plan-decision`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            decision,
            note: planNote.trim() || undefined,
            acknowledgeStaleContext: ackStale,
          }),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(data?.message || "Could not submit plan decision.");
        return;
      }
      setPlanNote("");
      setAckStale(false);
      setRun(data as AgentRunDetailDto);
      await refreshWorkspace(run.id);
      setNotice(
        decision === "APPROVE"
          ? "Plan approved. Implementation queued."
          : decision === "REVISE"
            ? "Revision requested. Generating updated plan."
            : "Implementation plan rejected.",
      );
    } catch {
      setError("Network error while saving plan decision.");
    } finally {
      setPlanBusy(false);
    }
  }

  async function handleProposalDecision(decision: "ACCEPT" | "REJECT" | "REVISE") {
    if (!run) return;
    if (decision === "REVISE" && !proposalNote.trim()) {
      setError("Enter revision notes explaining what code changes are needed.");
      return;
    }
    setProposalBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/workspace/projects/${encodeURIComponent(projectId)}/ai/runs/${encodeURIComponent(run.id)}/proposal-decision`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            decision,
            note: proposalNote.trim() || undefined,
          }),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(data?.message || "Could not save proposal decision.");
        return;
      }
      setProposalNote("");
      const updated = data as AgentRunDetailDto;
      setRun(updated);
      await refreshWorkspace(updated.id);
      setNotice(
        decision === "ACCEPT"
          ? "Proposal accepted inside DevCollab. No external commits or task status updates were performed."
          : decision === "REVISE"
            ? "Revision requested. Previous proposal remains recorded in version history."
            : "Proposal rejected internally.",
      );
    } catch {
      setError("Network error while saving proposal review.");
    } finally {
      setProposalBusy(false);
    }
  }

  async function handleRunControl(action: "cancel" | "retry") {
    if (!run) return;
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/workspace/projects/${encodeURIComponent(projectId)}/ai/runs/${encodeURIComponent(run.id)}/${action}`,
        { method: "POST" },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(data?.message || `Could not ${action} AI run.`);
        return;
      }
      setRun(data as AgentRunDetailDto);
      await refreshWorkspace(run.id);
      setNotice(action === "cancel" ? "AI run cancelled." : "AI run queued with active provider.");
    } catch {
      setError(`Network error while attempting to ${action} run.`);
    } finally {
      setActionBusy(false);
    }
  }

  const displayedProposal: AgentProposalDto | null =
    run?.proposals.find((p) => p.id === selectedProposalId) ?? run?.activeProposal ?? null;
  const activePlan = run?.activePlan ?? null;
  const stages = useMemo(() => buildStageSteps(run), [run]);
  const canStart = capability.blockingReasons.length === 0;

  const activeProviderLabel =
    capability.providerLabel ?? formatAiProviderLabel(capability.provider, capability.model);
  const runProviderLabel = run
    ? formatAiProviderLabel(run.provider, run.model)
    : activeProviderLabel;
  const displayedModel = run?.model ?? capability.model;

  const runErrorInfo = run?.status === "FAILED" ? formatRunError(run) : null;

  return (
    <div className="ai-guided-root form-stack">
      {/* COMPACT WORKSPACE HEADER */}
      <section className="app-card ai-guided-header" aria-label="Task AI header">
        <div className="ai-header-top">
          <div className="ai-header-identity">
            <div className="inline-actions" style={{ gap: ".45rem", flexWrap: "wrap" }}>
              <Link
                href={`/app/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(task.id)}`}
                className="button button-secondary button-compact"
              >
                <ArrowLeft size={13} /> Back to task
              </Link>
              <span className="project-key">{task.identifier}</span>
              <TaskStatusBadge status={task.status} />
              <TaskPriorityBadge priority={task.priority} />
            </div>
            <h2 className="ai-task-heading">{task.title}</h2>
          </div>

          <div className="ai-header-actions">
            {run && <AgentRunStatusBadge status={run.status} />}
            <span className="badge badge-neutral mono-badge" title="Active or recorded AI model">
              <Sparkles size={11} aria-hidden="true" />
              {run ? runProviderLabel : activeProviderLabel}
              {displayedModel ? ` · ${displayedModel}` : ""}
            </span>

            {runs.length > 0 && (
              <select
                aria-label="Select task AI run"
                className="field-select ai-run-switcher"
                value={run?.id ?? ""}
                onChange={(e) => {
                  const nextId = e.target.value;
                  if (!nextId) return;
                  setShowNewRunForm(false);
                  router.replace(
                    `/app/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(task.id)}/agent?runId=${encodeURIComponent(nextId)}`,
                  );
                  void refreshWorkspace(nextId);
                }}
              >
                {runs.map((item, idx) => (
                  <option key={item.id} value={item.id}>
                    Run #{runs.length - idx} · {item.status} ({formatAiProviderLabel(item.provider, item.model)})
                  </option>
                ))}
              </select>
            )}

            {run?.canControlRun && run.status === "FAILED" && (
              <Button
                type="button"
                size="compact"
                disabled={actionBusy}
                onClick={() => void handleRunControl("retry")}
              >
                <RotateCcw size={13} /> {activePlan?.status === "APPROVED" ? "Retry implementation" : "Retry run"}
              </Button>
            )}

            {run?.canControlRun &&
              ["QUEUED", "PLANNING", "AWAITING_APPROVAL", "RUNNING", "AWAITING_REVIEW"].includes(
                run.status,
              ) && (
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  disabled={actionBusy}
                  onClick={() => void handleRunControl("cancel")}
                >
                  <XCircle size={13} /> Cancel run
                </Button>
              )}

            {canStart && (
              <Button
                type="button"
                variant={showNewRunForm ? "primary" : "secondary"}
                size="compact"
                onClick={() => setShowNewRunForm((v) => !v)}
              >
                <Plus size={13} /> New run
              </Button>
            )}
          </div>
        </div>

        {/* SIMPLIFIED 4-STAGE PROGRESS INDICATOR */}
        <div className="ai-stage-stepper" role="list" aria-label="AI workflow stages">
          {stages.map((st) => (
            <div
              key={st.key}
              role="listitem"
              className={`ai-stage-step ${
                st.state === "done"
                  ? "is-done"
                  : st.state === "active"
                    ? "is-active"
                    : st.state === "failed"
                      ? "is-failed"
                      : ""
              }`}
            >
              {st.label}
            </div>
          ))}
        </div>
      </section>

      {error && (
        <StatusBanner
          tone="error"
          title="Action failed"
          message={error}
          onDismiss={() => setError(null)}
        />
      )}
      {notice && (
        <StatusBanner
          tone="success"
          message={notice}
          onDismiss={() => setNotice(null)}
        />
      )}

      {run && isRunPollingStatus(run.status) && capability.workerStatus === "OFFLINE" && (
        <StatusBanner
          tone="warning"
          title="Worker queued"
          message="This run is queued and waiting for the background worker process to claim it."
        />
      )}

      {run?.isStaleContext && (
        <StatusBanner
          tone="warning"
          title="Stale baseline context"
          message={run.staleReason}
        />
      )}

      {/* FAILURE CARD (only for actual failed runs) */}
      {runErrorInfo && run && (
        <StatusBanner
          tone="error"
          title={runErrorInfo.title}
          message={runErrorInfo.detail}
          action={
            run.canControlRun ? (
              <Button
                type="button"
                size="compact"
                disabled={actionBusy}
                onClick={() => void handleRunControl("retry")}
              >
                <RotateCcw size={13} /> {activePlan?.status === "APPROVED" ? "Retry implementation" : "Retry run"}
              </Button>
            ) : undefined
          }
        >
          <details className="ai-diagnostics-details">
            <summary>Technical diagnostics</summary>
            <div className="ai-diagnostics-body">
              <div>
                <strong>Stage:</strong> {humanStageLabel(run.currentStage)}
              </div>
              <div>
                <strong>Recorded run model:</strong> {runProviderLabel} · <code>{run.model}</code>
              </div>
              <div>
                <strong>Current retry provider:</strong> {activeProviderLabel} ·{" "}
                <code>{capability.model ?? "unconfigured"}</code>
              </div>
              {run.errorCode && (
                <div>
                  <strong>Error code:</strong> <code>{run.errorCode}</code>
                </div>
              )}
              {run.errorMessage && (
                <div>
                  <strong>Detail:</strong> <code>{run.errorMessage}</code>
                </div>
              )}
            </div>
          </details>
        </StatusBanner>
      )}

      {/* NEW RUN LAUNCHER (when no run selected or toggled open) */}
      {(!run || showNewRunForm) && (
        <section className="app-card form-stack" aria-labelledby="ai-launcher-heading">
          <div className="app-card-header">
            <div>
              <h2 id="ai-launcher-heading" className="inline-actions">
                <Sparkles size={17} /> Start AI Run
              </h2>
              <p className="field-hint">
                Repository: <code>{capability.repoFullName ?? "Not connected"}</code> · Provider:{" "}
                {activeProviderLabel}
                {capability.model ? ` (${capability.model})` : ""}
              </p>
            </div>
            {run && (
              <button type="button" className="text-action-link" onClick={() => setShowNewRunForm(false)}>
                Close launcher
              </button>
            )}
          </div>

          {task.description && (
            <div className="ai-task-req-box">
              <strong>Task requirements</strong>
              <p className="field-hint" style={{ whiteSpace: "pre-wrap", margin: ".35rem 0 0" }}>
                {task.description}
              </p>
            </div>
          )}

          {capability.blockingReasons.length > 0 && (
            <StatusBanner tone="warning" title="Cannot start new run yet">
              <ul style={{ margin: ".25rem 0 0", paddingLeft: "1.1rem" }}>
                {capability.blockingReasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </StatusBanner>
          )}

          <form onSubmit={handleStartRun} className="form-stack">
            <div className="field-grid">
              <label className="field-group">
                Target base branch
                <input
                  type="text"
                  className="field-input mono-input"
                  value={baseBranch}
                  onChange={(e) => setBaseBranch(e.target.value)}
                  placeholder={capability.defaultBranch ?? "Repository base branch"}
                  disabled={starting || !canStart}
                />
                <span className="field-hint">Branch snapshot used for planning and diff validation.</span>
              </label>

              <label className="field-group">
                Implementation guidance (optional)
                <input
                  type="text"
                  className="field-input"
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder="Constraints, edge cases, or files to prioritize…"
                  maxLength={2000}
                  disabled={starting || !canStart}
                />
                <span className="field-hint">Optional hints passed alongside task requirements.</span>
              </label>
            </div>

            <div className="inline-actions">
              <Button type="submit" size="compact" disabled={starting || !canStart}>
                {starting ? (
                  <>
                    <Loader2 size={14} className="spin-icon" /> Queuing…
                  </>
                ) : (
                  <>
                    <Play size={14} /> Run with AI
                  </>
                )}
              </Button>
            </div>
          </form>
        </section>
      )}

      {/* LIVE STAGE PROGRESS CARD (during QUEUED / PLANNING / RUNNING) */}
      {run && isRunPollingStatus(run.status) && (
        <section className="app-card ai-progress-focus" aria-live="polite">
          <div className="inline-actions" style={{ gap: ".65rem" }}>
            <Loader2 size={18} className="spin-icon" aria-hidden="true" />
            <div>
              <strong>
                {run.status === "RUNNING"
                  ? "Implementing & verifying approved plan"
                  : "Analyzing repository & drafting plan"}
              </strong>
              <p className="field-hint" style={{ margin: ".15rem 0 0" }}>
                Current stage: {humanStageLabel(run.currentStage)} · {run.repoFullName} ({run.baseBranch} @{" "}
                <code>{run.baseCommitSha?.slice(0, 7) ?? "head"}</code>)
              </p>
            </div>
          </div>
        </section>
      )}

      {/* PRIMARY CONTENT GRID: Plan & Review focused cleanly */}
      {run && (
        <div className="ai-focused-stack">
          {/* PROPOSED CHANGES & HUMAN REVIEW (Primary focus when proposals exist) */}
          {run.proposals.length > 0 && displayedProposal && (
            <section className="app-card form-stack" aria-label="Proposed code changes and human review">
              <div className="app-card-header">
                <div className="inline-actions" style={{ gap: ".55rem", flexWrap: "wrap" }}>
                  <h2 style={{ margin: 0 }}>Code Proposal v{displayedProposal.version}</h2>
                  <AgentProposalStatusBadge status={displayedProposal.status} />
                  <span className="badge">{displayedProposal.filesChangedCount} files</span>
                  <span className="badge badge-accent">+{displayedProposal.additionsCount}</span>
                  <span className="badge priority-urgent">-{displayedProposal.deletionsCount}</span>
                  <span className="badge">
                    Base <code>{displayedProposal.baseCommitSha.slice(0, 7)}</code>
                  </span>
                </div>

                {run.proposals.length > 1 && (
                  <div className="inline-actions" style={{ gap: ".35rem" }}>
                    {run.proposals.map((prop) => (
                      <button
                        key={prop.id}
                        type="button"
                        className={`badge ${prop.id === displayedProposal.id ? "badge-accent" : ""}`}
                        onClick={() => setSelectedProposalId(prop.id)}
                      >
                        v{prop.version}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <MarkdownRenderer content={displayedProposal.summary} />

              {/* VERIFICATION & SANDBOX STATUS */}
              {run.testRuns.length > 0 && (
                <div className="ai-test-card">
                  {run.testRuns.map((tr) => (
                    <div key={tr.id}>
                      <div className="inline-actions" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
                        <div className="inline-actions" style={{ gap: ".45rem" }}>
                          <FlaskConical size={14} aria-hidden="true" />
                          <strong>Verification:</strong>
                          <AgentTestStatusBadge status={tr.status} />
                          {tr.command && <code>{tr.command}</code>}
                        </div>
                        {tr.durationMs !== null && (
                          <small className="field-hint">
                            {tr.durationMs}ms · exit {tr.exitCode ?? "—"}
                          </small>
                        )}
                      </div>
                      <p className="field-hint" style={{ marginTop: ".35rem", marginBottom: 0 }}>
                        {tr.explanation}
                      </p>
                      {(tr.stdoutExcerpt || tr.stderrExcerpt) && (
                        <div style={{ marginTop: ".45rem" }}>
                          <button
                            type="button"
                            className="text-action-link inline-actions"
                            onClick={() => setTestLogsExpanded((v) => !v)}
                          >
                            {testLogsExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                            {testLogsExpanded ? "Hide execution output" : "Show execution output"}
                          </button>
                          {testLogsExpanded && (
                            <pre className="ai-log-pre">
                              {[tr.stdoutExcerpt, tr.stderrExcerpt].filter(Boolean).join("\n---\n")}
                            </pre>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* REVIEWER FINDINGS */}
              <div className="ai-review-card">
                <strong>Automated Reviewer Summary</strong>
                {displayedProposal.reviewSummary && <MarkdownRenderer content={displayedProposal.reviewSummary} />}
                {displayedProposal.reviewFindings.length > 0 && (
                  <ul className="ai-findings-list">
                    {displayedProposal.reviewFindings.map((finding, idx) => (
                      <li key={idx}>
                        <span
                          className={`badge ${
                            finding.severity === "CRITICAL"
                              ? "priority-urgent"
                              : finding.severity === "WARNING"
                                ? "badge-warm"
                                : ""
                          }`}
                        >
                          {finding.severity}
                        </span>
                        {finding.file && <code>{finding.file}</code>}
                        <span>{finding.message}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <CodeDiffViewer
                files={displayedProposal.changedFiles}
                truncatedResponse={false}
                comments={[]}
                canReview={false}
              />

              {run.status === "AWAITING_REVIEW" && displayedProposal.id === run.activeProposal?.id && (
                <div className="ai-gate-box">
                  <div className="inline-actions" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
                    <strong>Human Review Decision</strong>
                    <Button asChild variant="secondary" size="compact">
                      <Link
                        href={`/app/projects/${encodeURIComponent(projectId)}/ide?taskId=${encodeURIComponent(task.id)}&proposalId=${encodeURIComponent(displayedProposal.id)}`}
                      >
                        <FileCode2 size={13} /> Open &amp; Apply in Browser IDE
                      </Link>
                    </Button>
                  </div>
                  <p className="field-hint" style={{ margin: 0 }}>
                    Accepting approves this proposal inside DevCollab without pushing external Git commits or modifying task status.
                  </p>
                  {run.canControlRun && (
                    <>
                      <textarea
                        className="field-textarea"
                        placeholder="Review notes (required when requesting revisions)…"
                        value={proposalNote}
                        onChange={(e) => setProposalNote(e.target.value)}
                        maxLength={2000}
                      />
                      <div className="inline-actions" style={{ gap: ".5rem", flexWrap: "wrap" }}>
                        <Button
                          type="button"
                          size="compact"
                          disabled={proposalBusy}
                          onClick={() => void handleProposalDecision("ACCEPT")}
                        >
                          <CheckCircle2 size={14} /> Accept internally
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="compact"
                          disabled={proposalBusy}
                          onClick={() => void handleProposalDecision("REVISE")}
                        >
                          <RefreshCw size={13} /> Request revision
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="compact"
                          disabled={proposalBusy}
                          onClick={() => void handleProposalDecision("REJECT")}
                        >
                          <XCircle size={13} /> Reject proposal
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </section>
          )}

          {/* IMPLEMENTATION PLAN CARD */}
          {activePlan && (
            <section className="app-card" aria-labelledby="ai-plan-heading">
              <div className="app-card-header" style={{ marginBottom: planExpanded ? "1rem" : 0 }}>
                <button
                  type="button"
                  className="inline-actions text-action-link"
                  onClick={() => setPlanExpanded((v) => !v)}
                  aria-expanded={planExpanded}
                >
                  {planExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                  <Cpu size={16} />
                  <h2 id="ai-plan-heading" style={{ margin: 0 }}>
                    Implementation Plan v{activePlan.version}
                  </h2>
                </button>
                <AgentPlanStatusBadge status={activePlan.status} />
              </div>

              {planExpanded && (
                <div className="form-stack" style={{ gap: ".85rem" }}>
                  <MarkdownRenderer content={activePlan.summary} />

                  {activePlan.revisionFeedback && (
                    <StatusBanner
                      tone="info"
                      message={`Revision feedback addressed: ${activePlan.revisionFeedback}`}
                    />
                  )}

                  <ol className="ai-plan-steps">
                    {activePlan.steps.map((step) => (
                      <li key={`${step.order}-${step.title}`}>
                        <strong>
                          {step.order}. {step.title}
                        </strong>
                        {step.rationale && <p className="field-hint">{step.rationale}</p>}
                        {step.targetFiles.length > 0 && (
                          <div className="inline-actions" style={{ gap: ".35rem", marginTop: ".25rem", flexWrap: "wrap" }}>
                            {step.targetFiles.map((tf) => (
                              <code key={tf} className="label-chip">
                                {tf}
                              </code>
                            ))}
                          </div>
                        )}
                      </li>
                    ))}
                  </ol>

                  {activePlan.risks.length > 0 && (
                    <div>
                      <strong style={{ fontSize: ".84rem" }}>Risks &amp; Edge Cases</strong>
                      <ul className="ai-bullet-list">
                        {activePlan.risks.map((risk, idx) => (
                          <li key={idx}>{risk}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {activePlan.suggestedChecks.length > 0 && (
                    <div className="inline-actions" style={{ gap: ".4rem", flexWrap: "wrap" }}>
                      <span className="field-hint">Suggested checks:</span>
                      {activePlan.suggestedChecks.map((chk) => (
                        <code key={chk} className="label-chip">
                          {chk}
                        </code>
                      ))}
                    </div>
                  )}

                  {run.status === "AWAITING_APPROVAL" && run.canControlRun && (
                    <div className="ai-gate-box">
                      <strong>Human Approval Required Before Implementation</strong>
                      {run.isStaleContext && (
                        <label className="inline-actions" style={{ gap: ".45rem", fontSize: ".83rem" }}>
                          <input
                            type="checkbox"
                            checked={ackStale}
                            onChange={(e) => setAckStale(e.target.checked)}
                          />
                          Acknowledge updated task context and approve plan anyway
                        </label>
                      )}
                      <textarea
                        className="field-textarea"
                        placeholder="Optional decision note (required if requesting a revised plan)…"
                        value={planNote}
                        onChange={(e) => setPlanNote(e.target.value)}
                        maxLength={2000}
                      />
                      <div className="inline-actions" style={{ gap: ".5rem", flexWrap: "wrap" }}>
                        <Button
                          type="button"
                          size="compact"
                          disabled={planBusy || (run.isStaleContext && !ackStale)}
                          onClick={() => void handlePlanDecision("APPROVE")}
                        >
                          <CheckCircle2 size={14} /> Approve plan &amp; execute
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="compact"
                          disabled={planBusy}
                          onClick={() => void handlePlanDecision("REVISE")}
                        >
                          <RefreshCw size={13} /> Request revised plan
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="compact"
                          disabled={planBusy}
                          onClick={() => void handlePlanDecision("REJECT")}
                        >
                          <XCircle size={13} /> Reject plan
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* COLLAPSIBLE SECONDARY INFORMATION DRAWER / TABS */}
      <section className="app-card" aria-labelledby="ai-secondary-heading">
        <div className="app-card-header" style={{ marginBottom: secondaryOpen ? ".85rem" : 0 }}>
          <button
            type="button"
            className="inline-actions text-action-link"
            onClick={() => setSecondaryOpen((v) => !v)}
            aria-expanded={secondaryOpen}
          >
            {secondaryOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            <ShieldCheck size={16} />
            <span id="ai-secondary-heading" style={{ fontWeight: 600 }}>
              Execution Preflight, Context &amp; Technical Details
            </span>
          </button>

          <div className="inline-actions" style={{ gap: ".35rem", flexWrap: "wrap" }}>
            <button
              type="button"
              className={`badge ${secondaryTab === "preflight" && secondaryOpen ? "badge-accent" : ""}`}
              onClick={() => {
                setSecondaryTab("preflight");
                setSecondaryOpen(true);
              }}
            >
              Execution Preflight
            </button>
            <button
              type="button"
              className={`badge ${secondaryTab === "files" && secondaryOpen ? "badge-accent" : ""}`}
              onClick={() => {
                setSecondaryTab("files");
                setSecondaryOpen(true);
              }}
            >
              Inspected files ({activePlan?.contextSummary.selectedFiles.length ?? 0})
            </button>
            <button
              type="button"
              className={`badge ${secondaryTab === "usage" && secondaryOpen ? "badge-accent" : ""}`}
              onClick={() => {
                setSecondaryTab("usage");
                setSecondaryOpen(true);
              }}
            >
              Token usage ({run ? run.usageTotals.totalTokens.toLocaleString() : 0})
            </button>
            <button
              type="button"
              className={`badge ${secondaryTab === "events" && secondaryOpen ? "badge-accent" : ""}`}
              onClick={() => {
                setSecondaryTab("events");
                setSecondaryOpen(true);
              }}
            >
              Audit timeline ({run?.events.length ?? 0})
            </button>
            <button
              type="button"
              className={`badge ${secondaryTab === "history" && secondaryOpen ? "badge-accent" : ""}`}
              onClick={() => {
                setSecondaryTab("history");
                setSecondaryOpen(true);
              }}
            >
              Previous attempts ({runs.length})
            </button>
          </div>
        </div>

        {secondaryOpen && (
          <div>
            {secondaryTab === "preflight" && (
              <div className="form-stack" style={{ gap: ".75rem" }}>
                <div className="inline-actions" style={{ justifyContent: "space-between" }}>
                  <span className="field-hint">{capability.sandboxReason}</span>
                  <Button
                    type="button"
                    size="compact"
                    variant="secondary"
                    onClick={() => void refreshWorkspace(run?.id)}
                  >
                    <RefreshCw size={13} /> Refresh preflight
                  </Button>
                </div>
                <dl className="meta-kv">
                  <div>
                    <dt>Repository</dt>
                    <dd>{capability.repoFullName ?? "Not connected"}</dd>
                  </div>
                  <div>
                    <dt>Default base branch</dt>
                    <dd>{capability.defaultBranch ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>Configured AI Provider</dt>
                    <dd>
                      {capability.aiConfigured
                        ? `${activeProviderLabel} · ${capability.model}`
                        : "Not configured"}
                    </dd>
                  </div>
                  <div>
                    <dt>Isolated Container Checks</dt>
                    <dd>{capability.sandboxAvailable ? "Ready" : "Unavailable"}</dd>
                  </div>
                  <div>
                    <dt>Background Worker</dt>
                    <dd>{capability.workerStatus}</dd>
                  </div>
                </dl>
              </div>
            )}

            {secondaryTab === "files" && (
              <div>
                {!activePlan ? (
                  <p className="field-hint">No inspected repository files recorded yet for this run.</p>
                ) : (
                  <div className="form-stack" style={{ gap: ".6rem" }}>
                    <p className="field-hint" style={{ margin: 0 }}>
                      <GitBranch size={12} style={{ display: "inline", verticalAlign: "-2px" }} />{" "}
                      <code>{activePlan.contextSummary.baseBranch}</code> @{" "}
                      <code>{activePlan.contextSummary.baseCommitSha?.slice(0, 7) ?? "head"}</code> —{" "}
                      {activePlan.contextSummary.selectedFiles.length} of{" "}
                      {activePlan.contextSummary.indexedFileCount} indexed file(s)
                    </p>
                    <ul className="ai-context-file-list">
                      {activePlan.contextSummary.selectedFiles.map((f) => (
                        <li key={f.path}>
                          <span className="truncate-text mono-text">{f.path}</span>
                          <small>
                            {(f.bytes / 1024).toFixed(1)}KB{f.truncated ? " · clipped" : ""}
                          </small>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {secondaryTab === "usage" && (
              <div>
                {!run || run.usageRecords.length === 0 ? (
                  <p className="field-hint">No model calls recorded yet.</p>
                ) : (
                  <div className="form-stack" style={{ gap: ".65rem" }}>
                    <div className="inline-actions" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
                      <span className="field-hint inline-actions">
                        <Clock size={14} /> Totals preserve exact provider/model used per historical call.
                      </span>
                      <span className="badge">
                        {run.usageTotals.usageAvailable === false
                          ? `${run.usageTotals.callCount} call(s) (usage unavailable)`
                          : `${run.usageTotals.totalTokens.toLocaleString()} tokens`}{" "}
                        ·{" "}
                        {formatUsd(run.usageTotals.estimatedCostUsd, {
                          costAvailable: run.usageTotals.costAvailable,
                        })}
                      </span>
                    </div>
                    <div className="data-table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Stage</th>
                            <th>Provider</th>
                            <th>Model</th>
                            <th>Input / Output</th>
                            <th>Latency</th>
                            <th>Est. Cost</th>
                          </tr>
                        </thead>
                        <tbody>
                          {run.usageRecords.map((u) => (
                            <tr key={u.id}>
                              <td>
                                <span className="badge">{u.stageRole.toLowerCase()}</span>
                              </td>
                              <td>{formatAiProviderLabel(u.provider, u.model)}</td>
                              <td className="mono-text" style={{ fontSize: ".78rem" }}>
                                {u.model}
                              </td>
                              <td className="mono-text" style={{ fontSize: ".78rem" }}>
                                {u.usageAvailable === false
                                  ? "Unavailable"
                                  : `${u.inputTokens.toLocaleString()} / ${u.outputTokens.toLocaleString()}`}
                              </td>
                              <td className="mono-text" style={{ fontSize: ".78rem" }}>
                                {u.latencyMs}ms
                              </td>
                              <td className="mono-text" style={{ fontSize: ".78rem" }}>
                                {formatUsd(u.estimatedCostUsd, {
                                  costAvailable: u.costAvailable,
                                  currency: u.currency,
                                })}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}

            {secondaryTab === "events" && (
              <div>
                {!run || run.events.length === 0 ? (
                  <p className="field-hint">No execution events recorded yet.</p>
                ) : (
                  <ul className="activity-list">
                    {run.events.map((ev) => (
                      <li key={ev.id} className="activity-item">
                        <p>
                          <span className="badge" style={{ marginRight: ".4rem" }}>
                            <TerminalSquare size={10} /> {ev.eventType.replace(/_/g, " ").toLowerCase()}
                          </span>
                          {ev.message}
                        </p>
                        <small>
                          {ev.actor?.name || ev.actor?.email || "Worker"} ·{" "}
                          {formatDateTime(ev.createdAt)}
                        </small>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {secondaryTab === "history" && (
              <div>
                {runs.length === 0 ? (
                  <p className="field-hint">No previous AI runs recorded for this task.</p>
                ) : (
                  <div className="form-stack" style={{ gap: ".45rem" }}>
                    {runs.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className={`ai-run-list-item ${item.id === run?.id ? "ai-run-list-item-active" : ""}`}
                        onClick={() => {
                          setShowNewRunForm(false);
                          router.replace(
                            `/app/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(task.id)}/agent?runId=${encodeURIComponent(item.id)}`,
                          );
                          void refreshWorkspace(item.id);
                        }}
                      >
                        <div className="inline-actions" style={{ justifyContent: "space-between", width: "100%" }}>
                          <span className="inline-actions" style={{ gap: ".45rem" }}>
                            <AgentRunStatusBadge status={item.status} />
                            <span className="badge">
                              {formatAiProviderLabel(item.provider, item.model)} · {item.model}
                            </span>
                          </span>
                          <span className="field-hint mono-text" style={{ fontSize: ".75rem" }}>
                            <History size={11} style={{ display: "inline", verticalAlign: "-1px" }} />{" "}
                            {item.baseCommitSha ? item.baseCommitSha.slice(0, 7) : item.baseBranch}
                          </span>
                        </div>
                        <div className="inline-actions" style={{ justifyContent: "space-between", width: "100%" }}>
                          <small>{formatDateTime(item.createdAt)}</small>
                          <small>{item.usageTotals.totalTokens.toLocaleString()} tok</small>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
