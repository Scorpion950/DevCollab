"use client";

import { useEffect, useState } from "react";
import type { GitHubAvailableRepoDto } from "@devcollab/shared";
import { Button } from "@/components/ui/button";
import { StatusBanner } from "../ui/status-banner";

export function GitHubRepositoryPicker({ projectId, installationId, onSelect }: {
  projectId: string;
  installationId: string;
  onSelect: (repo: GitHubAvailableRepoDto | null, branch: string) => void;
}) {
  const [repos, setRepos] = useState<GitHubAvailableRepoDto[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => { setPage(1); setSearch(query); }, 300);
    return () => clearTimeout(timer);
  }, [query]);
  const [selected, setSelected] = useState<GitHubAvailableRepoDto | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [branch, setBranch] = useState("");
  const [branchPage, setBranchPage] = useState(1);
  const [moreBranches, setMoreBranches] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const root = `/api/workspace/projects/${encodeURIComponent(projectId)}/github/installations/${encodeURIComponent(installationId)}/repositories`;

  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setError(null);
    fetch(`${root}?page=${page}&search=${encodeURIComponent(search)}`, { cache: "no-store", signal: abort.signal })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.message || "Could not load repositories. Authorize GitHub and retry.");
        if (!abort.signal.aborted) {
          setRepos((previous) => page === 1 ? json : [...new Map([...previous, ...json].map((repo: GitHubAvailableRepoDto) => [repo.githubRepoId, repo])).values()]);
          setHasMore(json.length === 100);
        }
      }).catch((err) => { if (!abort.signal.aborted) setError(err.message); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [root, page, retry, search]);

  useEffect(() => {
    if (!selected) return;
    const abort = new AbortController();
    setLoading(true);
    setError(null);
    fetch(`${root}/${encodeURIComponent(selected.githubRepoId)}/branches?page=${branchPage}`, { cache: "no-store", signal: abort.signal })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.message || "Could not load branches.");
        if (!abort.signal.aborted) {
          const names = (json as Array<{ name: string }>).map((b) => b.name);
          setBranches((previous) => branchPage === 1 ? names : [...new Set([...previous, ...names])]);
          setMoreBranches(names.length === 100);
        }
      }).catch((err) => { if (!abort.signal.aborted) setError(err.message); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [selected, root, branchPage, retry]);

  const visible = repos;
  return <div className="form-stack" aria-busy={loading}>
    <label className="field-group">Search repositories
      <input className="field-input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Owner or repository name" />
    </label>
    <label className="field-group">Authorized repository
      <select className="field-select" value={selected?.githubRepoId ?? ""} onChange={(e) => {
        const repo = repos.find((r) => r.githubRepoId === e.target.value) ?? null;
        setSelected(repo); setBranches([]); setBranch(""); setBranchPage(1); onSelect(repo, "");
      }}>
        <option value="">{loading ? "Loading repositories…" : "Select a repository"}</option>
        {visible.map((repo) => <option key={repo.githubRepoId} value={repo.githubRepoId}>{repo.fullName} · {repo.isPrivate ? "Private" : "Public"} · {repo.defaultBranch}</option>)}
      </select>
    </label>
    {!loading && !visible.length && <p className="field-hint">No eligible repositories found. Authorize the correct account or grant the App repository access.</p>}
    {hasMore && <Button type="button" variant="secondary" disabled={loading} onClick={() => setPage(page + 1)}>Load more repositories</Button>}
    {selected && <>
      <p className="field-hint">{selected.fullName} · {selected.isPrivate ? "Private" : "Public"} · Default branch: {selected.defaultBranch}</p>
      <label className="field-group">Project base branch
        <select className="field-select" value={branch} onChange={(e) => { setBranch(e.target.value); onSelect(selected, e.target.value); }}>
          <option value="">Select an existing branch</option>
          {branches.map((name) => <option key={name} value={name}>{name}{name === selected.defaultBranch ? " (default)" : ""}</option>)}
        </select>
      </label>
      {moreBranches && <Button type="button" variant="secondary" disabled={loading} onClick={() => setBranchPage(branchPage + 1)}>Load more branches</Button>}
    </>}
    {error && (
      <StatusBanner
        variant="error"
        message={error}
        action={
          <Button type="button" variant="secondary" size="compact" onClick={() => setRetry(retry + 1)}>
            Retry
          </Button>
        }
      />
    )}
  </div>;
}
