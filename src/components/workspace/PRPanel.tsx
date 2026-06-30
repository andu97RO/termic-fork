// GitHub pull request panel (right panel "Pull request" tab).
// Uses the gh CLI for status, CI checks, and merge. No OAuth.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2, XCircle, Clock, MinusCircle, ExternalLink, GitPullRequest,
  ChevronDown, Loader2, AlertCircle,
} from "lucide-react";
import type { Workspace, GitStatus, GitRepo, PullRequestStatus, PRCheck, PRChecksSummary, GhAvailability, PRMergeStrategy } from "@/lib/types";
import { ghAvailable, workspacePRStatus, workspacePRChecks, workspacePRMerge, openPath } from "@/lib/ipc";
import { useUI } from "@/store/ui";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { Tip } from "@/components/ui/Tooltip";
import { DropdownRoot, DropdownTrigger, DropdownMenu, DropdownItem } from "@/components/ui/Dropdown";

const LS_DELETE_BRANCH = "prMergeDeleteBranch";
const POLL_MS = 20_000;

function readDeleteBranchDefault(): boolean {
  try { return localStorage.getItem(LS_DELETE_BRANCH) === "1"; } catch { return false; }
}

function mergeStateLabel(status?: string): string {
  switch (status) {
    case "BEHIND": return "Branch is behind base";
    case "BLOCKED": return "Merge blocked";
    case "CLEAN": return "Ready to merge";
    case "DIRTY": return "Merge conflicts";
    case "DRAFT": return "Draft pull request";
    case "HAS_HOOKS": return "Waiting for merge hooks";
    case "UNKNOWN": return "Merge status unknown";
    case "UNSTABLE": return "Checks failing";
    default: return status ? status.replace(/_/g, " ").toLowerCase() : "";
  }
}

function reviewLabel(decision?: string): string {
  switch (decision) {
    case "APPROVED": return "Approved";
    case "CHANGES_REQUESTED": return "Changes requested";
    case "REVIEW_REQUIRED": return "Review required";
    default: return "";
  }
}

function strategyLabel(s: PRMergeStrategy): string {
  switch (s) {
    case "squash": return "Squash and merge";
    case "rebase": return "Rebase and merge";
    case "merge": return "Create merge commit";
  }
}

function CheckIcon({ bucket }: { bucket: PRCheck["bucket"] }) {
  switch (bucket) {
    case "pass":
      return <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--color-ok)]" />;
    case "fail":
      return <XCircle className="h-4 w-4 shrink-0 text-[var(--color-err)]" />;
    case "pending":
      return <Clock className="h-4 w-4 shrink-0 text-[var(--color-warn)]" />;
    case "cancel":
      return <MinusCircle className="h-4 w-4 shrink-0 text-[var(--color-fg-faint)]" />;
    default:
      return <MinusCircle className="h-4 w-4 shrink-0 text-[var(--color-fg-faint)]" />;
  }
}

function checksSummaryFromList(checks: PRCheck[]): PRChecksSummary {
  const summary = { pass: 0, fail: 0, pending: 0 };
  for (const c of checks) {
    if (c.bucket === "pass") summary.pass += 1;
    else if (c.bucket === "fail") summary.fail += 1;
    else if (c.bucket === "pending") summary.pending += 1;
  }
  return summary;
}

function canMerge(pr: PullRequestStatus): boolean {
  if (!pr.found || pr.isDraft || pr.state !== "OPEN") return false;
  if (pr.mergeable === "CONFLICTING") return false;
  if (pr.mergeStateStatus === "BLOCKED" || pr.mergeStateStatus === "DIRTY") return false;
  return true;
}

export function PRPanel({
  ws,
  gitStatus,
  refreshGit,
  onChecksSummary,
  onFocusTerminal,
}: {
  ws: Workspace;
  gitStatus: GitStatus | null;
  refreshGit: () => void;
  onChecksSummary?: (summary: PRChecksSummary | null) => void;
  onFocusTerminal?: () => void;
}) {
  const pushToast = useUI(s => s.pushToast);
  const repos = gitStatus?.repos ?? [];
  const [activeRepoDir, setActiveRepoDir] = useState("");
  const [ghState, setGhState] = useState<GhAvailability | null>(null);
  const [status, setStatus] = useState<PullRequestStatus | null>(null);
  const [checks, setChecks] = useState<PRCheck[]>([]);
  const [loading, setLoading] = useState(true);
  const [merging, setMerging] = useState(false);
  const [strategy, setStrategy] = useState<PRMergeStrategy>("squash");

  useEffect(() => {
    if (repos.length === 0) return;
    const cur = repos.find(r => r.dir_name === activeRepoDir);
    if (!cur) setActiveRepoDir(repos[0]?.dir_name ?? "");
  }, [repos, activeRepoDir]);

  useEffect(() => {
    setActiveRepoDir("");
    setStatus(null);
    setChecks([]);
  }, [ws.id]);

  useEffect(() => {
    ghAvailable().then(setGhState).catch(() => {
      setGhState({ installed: false, authenticated: false, message: "Could not probe gh CLI." });
    });
  }, []);

  const repo: GitRepo | undefined = repos.find(r => r.dir_name === activeRepoDir) ?? repos[0];
  const dir = repo?.dir_name ?? "";

  const refresh = useCallback(async () => {
    if (!ghState?.installed || !ghState.authenticated) {
      setLoading(false);
      onChecksSummary?.(null);
      return;
    }
    setLoading(true);
    try {
      const [st, ch] = await Promise.all([
        workspacePRStatus(ws.id, dir),
        workspacePRChecks(ws.id, dir),
      ]);
      setStatus(st);
      setChecks(ch);
      const summary = st.found
        ? (st.checksSummary ?? checksSummaryFromList(ch))
        : null;
      onChecksSummary?.(summary && (summary.pass + summary.fail + summary.pending > 0) ? summary : null);
    } catch (e) {
      const msg = String(e);
      setStatus(null);
      setChecks([]);
      onChecksSummary?.(null);
      if (!msg.includes("no_pr")) pushToast(msg.replace(/^[^:]+:\s*/, ""), "error");
    } finally {
      setLoading(false);
    }
  }, [ws.id, dir, ghState, onChecksSummary, pushToast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!ghState?.installed || !ghState.authenticated) return;
    const t = setInterval(() => { void refresh(); }, POLL_MS);
    return () => clearInterval(t);
  }, [refresh, ghState]);

  const summary = useMemo(() => {
    if (checks.length === 0 && status?.checksSummary) return status.checksSummary;
    return checksSummaryFromList(checks);
  }, [checks, status?.checksSummary]);

  const summaryLine = useMemo(() => {
    const parts: string[] = [];
    if (summary.pass > 0) parts.push(`${summary.pass} passing`);
    if (summary.fail > 0) parts.push(`${summary.fail} failing`);
    if (summary.pending > 0) parts.push(`${summary.pending} pending`);
    return parts.join(", ");
  }, [summary]);

  const groupedChecks = useMemo(() => {
    const groups = new Map<string, PRCheck[]>();
    for (const c of checks) {
      const key = c.workflow?.trim() || "Checks";
      const list = groups.get(key) ?? [];
      list.push(c);
      groups.set(key, list);
    }
    return [...groups.entries()];
  }, [checks]);

  const doMerge = () => {
    if (!status?.found || merging) return;
    const head = status.headRefName ?? repo?.branch ?? "branch";
    const base = status.baseRefName ?? "main";
    useUI.getState().askConfirm({
      title: "Merge pull request",
      message: `${strategyLabel(strategy)} for PR #${status.number}? This merges ${head} into ${base} on GitHub.`,
      confirmLabel: "Merge",
      checkbox: {
        label: "Delete branch after merge",
        defaultValue: readDeleteBranchDefault(),
        branchName: head,
      },
    }).then(res => {
      const ok = typeof res === "boolean" ? res : res.confirmed;
      const deleteBranch = typeof res === "boolean" ? readDeleteBranchDefault() : res.checked;
      if (!ok) return;
      try { localStorage.setItem(LS_DELETE_BRANCH, deleteBranch ? "1" : "0"); } catch {}
      setMerging(true);
      workspacePRMerge(ws.id, dir, strategy, deleteBranch)
        .then(() => {
          pushToast(`Merged PR #${status.number}`, "success");
          void refresh();
          refreshGit();
        })
        .catch(err => pushToast(String(err).replace(/^[^:]+:\s*/, ""), "error"))
        .finally(() => setMerging(false));
    });
  };

  if (!ghState) {
    return (
      <div className="flex h-full items-center justify-center text-[13px] text-[var(--color-fg-faint)]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Checking GitHub CLI…
      </div>
    );
  }

  if (!ghState.installed) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <GitPullRequest className="h-10 w-10 text-[var(--color-fg-faint)] opacity-30" />
        <p className="text-[13.5px] text-[var(--color-fg-dim)]">GitHub CLI (gh) is not installed.</p>
        <Button variant="secondary" size="sm" onClick={() => openPath("https://cli.github.com")}>
          Install gh <ExternalLink className="h-3.5 w-3.5" />
        </Button>
      </div>
    );
  }

  if (!ghState.authenticated) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <AlertCircle className="h-10 w-10 text-[var(--color-warn)] opacity-60" />
        <p className="text-[13.5px] text-[var(--color-fg-dim)]">{ghState.message}</p>
        {onFocusTerminal && (
          <Button variant="secondary" size="sm" onClick={onFocusTerminal}>
            Open terminal
          </Button>
        )}
      </div>
    );
  }

  if (repos.length === 0) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-center text-[13px] text-[var(--color-fg-faint)]">
        Loading repository info…
      </div>
    );
  }

  const mergeReady = status ? canMerge(status) : false;
  const statePill = status?.isDraft ? "Draft" : status?.state === "MERGED" ? "Merged" : status?.state === "CLOSED" ? "Closed" : "Open";

  return (
    <div className="flex h-full min-h-0 flex-col">
      {repos.length > 1 && (
        <div className="flex shrink-0 flex-wrap gap-1 border-b border-[var(--color-border-soft)] px-2 py-1.5">
          {repos.map(r => (
            <button
              key={r.dir_name || "host"}
              type="button"
              onClick={() => setActiveRepoDir(r.dir_name)}
              className={cn(
                "rounded-full px-2.5 py-0.5 text-[12px] font-medium transition-colors",
                r.dir_name === (repo?.dir_name ?? "")
                  ? "bg-[var(--color-accent-deep)] text-white"
                  : "bg-[var(--color-bg-2)] text-[var(--color-fg-dim)] hover:text-[var(--color-fg)]",
              )}
            >
              {r.name}
            </button>
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto px-3 py-2">
        {loading && !status ? (
          <div className="flex items-center gap-2 py-6 text-[13px] text-[var(--color-fg-faint)]">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading pull request…
          </div>
        ) : !status?.found ? (
          <div className="flex flex-col items-center gap-2 py-8 text-center">
            <GitPullRequest className="h-8 w-8 text-[var(--color-fg-faint)] opacity-40" />
            <p className="text-[13.5px] text-[var(--color-fg-dim)]">
              No open pull request for <code className="font-mono text-[12.5px]">{status?.branch || repo?.branch}</code>
            </p>
          </div>
        ) : (
          <>
            <div className="mb-3 flex items-start gap-2">
              <GitPullRequest className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-accent)]" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[13.5px] font-medium text-[var(--color-fg)]">{status.title}</span>
                  <span className="shrink-0 text-[12px] text-[var(--color-fg-faint)]">#{status.number}</span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-[var(--color-fg-dim)]">
                  <span className={cn(
                    "rounded px-1.5 py-0.5 font-medium",
                    status.isDraft ? "bg-[var(--color-bg-2)]" : "bg-[var(--color-ok)]/15 text-[var(--color-ok)]",
                  )}>
                    {statePill}
                  </span>
                  <span>{status.headRefName} → {status.baseRefName}</span>
                </div>
              </div>
              {status.url && (
                <Tip content="Open on GitHub" side="left">
                  <button
                    type="button"
                    onClick={() => openPath(status.url!)}
                    className="shrink-0 rounded p-1 text-[var(--color-fg-dim)] hover:bg-[var(--color-hover)] hover:text-[var(--color-fg)]"
                  >
                    <ExternalLink className="h-4 w-4" />
                  </button>
                </Tip>
              )}
            </div>

            <div className="mb-3 rounded-md border border-[var(--color-border-soft)] bg-[var(--color-bg-2)] px-2.5 py-2 text-[12.5px] text-[var(--color-fg-dim)]">
              {mergeStateLabel(status.mergeStateStatus) && (
                <div>{mergeStateLabel(status.mergeStateStatus)}</div>
              )}
              {reviewLabel(status.reviewDecision) && (
                <div>{reviewLabel(status.reviewDecision)}</div>
              )}
              {!mergeStateLabel(status.mergeStateStatus) && !reviewLabel(status.reviewDecision) && (
                <div>Pull request status loaded.</div>
              )}
            </div>

            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-[12px] font-semibold uppercase tracking-wide text-[var(--color-fg-faint)]">
                Checks
              </h3>
              {summaryLine && (
                <span className="text-[11.5px] text-[var(--color-fg-faint)]">{summaryLine}</span>
              )}
            </div>

            {checks.length === 0 ? (
              <p className="py-4 text-center text-[12.5px] text-[var(--color-fg-faint)]">No checks reported.</p>
            ) : (
              <div className="flex flex-col gap-3">
                {groupedChecks.map(([workflow, items]) => (
                  <div key={workflow}>
                    {groupedChecks.length > 1 && (
                      <div className="mb-1 text-[11.5px] font-medium text-[var(--color-fg-faint)]">{workflow}</div>
                    )}
                    <ul className="flex flex-col gap-0.5">
                      {items.map(c => (
                        <li key={`${workflow}-${c.name}-${c.link}`}>
                          <button
                            type="button"
                            onClick={() => c.link && openPath(c.link)}
                            disabled={!c.link}
                            className={cn(
                              "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors",
                              c.link ? "hover:bg-[var(--color-hover)] cursor-pointer" : "cursor-default opacity-70",
                            )}
                          >
                            <CheckIcon bucket={c.bucket} />
                            <span className="min-w-0 flex-1 truncate text-[var(--color-fg)]">{c.name}</span>
                            {c.link && <ExternalLink className="h-3 w-3 shrink-0 text-[var(--color-fg-faint)]" />}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {status?.found && status.state === "OPEN" && (
        <div className="shrink-0 border-t border-[var(--color-border-soft)] px-3 py-2">
          <div className="flex gap-1.5">
            <DropdownRoot>
              <DropdownTrigger asChild>
                <Button variant="secondary" size="sm" className="min-w-0 flex-1 justify-between" disabled={merging}>
                  <span className="truncate">{strategyLabel(strategy)}</span>
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60" />
                </Button>
              </DropdownTrigger>
              <DropdownMenu align="start" className="min-w-[200px]">
                {(["squash", "rebase", "merge"] as const).map(s => (
                  <DropdownItem key={s} onSelect={() => setStrategy(s)}>
                    {strategyLabel(s)}
                  </DropdownItem>
                ))}
              </DropdownMenu>
            </DropdownRoot>
            <Tip content={mergeReady ? "Merge on GitHub" : "Merge is blocked"} side="top">
              <Button
                variant="primary"
                size="sm"
                disabled={!mergeReady || merging}
                onClick={doMerge}
                className="shrink-0"
              >
                {merging ? <Loader2 className="h-4 w-4 animate-spin" /> : "Merge"}
              </Button>
            </Tip>
          </div>
        </div>
      )}
    </div>
  );
}
