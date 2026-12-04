import crypto from "node:crypto";
import { parsePrChangelogMetadata, type ParsedPrChangelogMetadata } from "./pr-metadata";
import { buildCanonicalChangeId, type CompletionCriteria } from "./schema";

export interface RawCommitRecord {
  sha: string;
  parentShas: string[];
  subject: string;
  body: string;
  authoredAt: string;
  committedAt: string;
  authorName?: string;
}

export interface RawPullRequestRecord {
  number: number;
  title: string;
  body: string;
  mergedAt: string | null;
  mergeCommitSha: string | null;
  commitShas: string[];
  closingIssueNumbers: number[];
  labels: string[];
}

export interface RawIssueRecord {
  number: number;
  title: string;
  state: "open" | "closed";
  stateReason: "completed" | "not_planned" | "reopened" | null;
  closedAt: string | null;
  labels: string[];
}

export interface EditorialAggregationHint {
  productChangeKey: string;
  requiredPRs?: number[];
  completionSummary?: string;
  aliases?: string[];
}

export interface CorrelatedChangeGroup {
  id: string;
  aliases: string[];
  productChangeKey?: string;
  completion?: CompletionCriteria;
  pullRequests: number[];
  issues: number[];
  commits: string[];
  revertedCommits: string[];
  isFullRevert: boolean;
  primaryTitle: string;
  prMetadata: ParsedPrChangelogMetadata | null;
  commitRecords: RawCommitRecord[];
  prRecords: RawPullRequestRecord[];
  issueRecords: RawIssueRecord[];
  mergedAt: string | null;
  sourceHash: string;
}

export interface CorrelationInput {
  commits: RawCommitRecord[];
  prs: RawPullRequestRecord[];
  issues: RawIssueRecord[];
  aggregationHints?: EditorialAggregationHint[];
}

const SQUASH_PR_RE = /\(#(\d+)\)\s*$/;
const MERGE_PR_RE = /^Merge pull request #(\d+)\b/i;
const RELEASE_PLEASE_COMMIT_RE = /^chore(?:\([^)]+\))?:\s*release\b/i;
const REVERT_COMMIT_SUBJECT_RE = /^(?:revert:|Revert\s+")/i;
const REVERT_SHA_RE = /This reverts commit ([0-9a-f]{7,40})\b/i;
const REVERT_PR_RE = /Reverts\s+[^#\n]*#(\d+)/i;
const CLOSES_ISSUE_RE = /(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi;

function extractPrNumberFromCommit(commit: RawCommitRecord): number | null {
  const mergeMatch = MERGE_PR_RE.exec(commit.subject);
  if (mergeMatch?.[1]) {
    return Number.parseInt(mergeMatch[1], 10);
  }
  const squashMatch = SQUASH_PR_RE.exec(commit.subject);
  if (squashMatch?.[1]) {
    return Number.parseInt(squashMatch[1], 10);
  }
  return null;
}

function extractClosingIssues(text: string): number[] {
  const result: number[] = [];
  for (const match of text.matchAll(CLOSES_ISSUE_RE)) {
    const num = Number.parseInt(match[1] ?? "", 10);
    if (Number.isInteger(num) && num > 0) {
      result.push(num);
    }
  }
  return result;
}

function computeSourceHash(group: {
  id: string;
  pullRequests: number[];
  issues: number[];
  commits: string[];
  revertedCommits: string[];
  primaryTitle: string;
  prBodies: string[];
  commitSubjects: string[];
}): string {
  const canonical = JSON.stringify({
    id: group.id,
    pullRequests: group.pullRequests.toSorted((a, b) => a - b),
    issues: group.issues.toSorted((a, b) => a - b),
    commits: group.commits.toSorted(),
    revertedCommits: group.revertedCommits.toSorted(),
    primaryTitle: group.primaryTitle,
    prBodies: group.prBodies,
    commitSubjects: group.commitSubjects,
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function buildCompletion(
  hint: EditorialAggregationHint | undefined,
  mergedPrNumbers: number[],
): CompletionCriteria | undefined {
  if (!hint?.requiredPRs || hint.requiredPRs.length === 0) {
    return undefined;
  }
  const mergedSet = new Set(mergedPrNumbers);
  const completedPRs = hint.requiredPRs.filter((pr) => mergedSet.has(pr));
  return {
    requiredPRs: [...hint.requiredPRs],
    completedPRs,
    isComplete: completedPRs.length === hint.requiredPRs.length,
    ...(hint.completionSummary ? { summary: hint.completionSummary } : {}),
  };
}

/**
 * Correlates raw commits, PRs, and issues into deduplicated Canonical Product Change groups.
 */
export function correlateChanges(input: CorrelationInput): CorrelatedChangeGroup[] {
  const commitBySha = new Map<string, RawCommitRecord>();
  for (const commit of input.commits) {
    commitBySha.set(commit.sha, commit);
  }

  const issueByNum = new Map<number, RawIssueRecord>();
  for (const issue of input.issues) {
    issueByNum.set(issue.number, issue);
  }

  const hintByKey = new Map<string, EditorialAggregationHint>();
  for (const hint of input.aggregationHints ?? []) {
    hintByKey.set(hint.productChangeKey, hint);
  }

  // Track revert targets before building final groups
  const revertedShas = new Set<string>();
  const revertedPrs = new Set<number>();
  const revertCommitShas = new Set<string>();

  for (const commit of input.commits) {
    if (!REVERT_COMMIT_SUBJECT_RE.test(commit.subject)) continue;
    revertCommitShas.add(commit.sha);
    const shaMatch = REVERT_SHA_RE.exec(commit.body);
    if (shaMatch?.[1]) {
      const prefix = shaMatch[1].toLowerCase();
      for (const candidate of input.commits) {
        if (candidate.sha.startsWith(prefix)) {
          revertedShas.add(candidate.sha);
        }
      }
      if (prefix.length === 40) {
        revertedShas.add(prefix);
      }
    }
    const prMatch = REVERT_PR_RE.exec(commit.body) ?? REVERT_PR_RE.exec(commit.subject);
    if (prMatch?.[1]) {
      revertedPrs.add(Number.parseInt(prMatch[1], 10));
    }
  }

  // 1. Claim commits under merged PRs
  const claimedShas = new Set<string>(revertCommitShas);
  const prGroupsByKey = new Map<string, RawPullRequestRecord[]>();
  const standalonePrs: RawPullRequestRecord[] = [];
  const prMetadataByNum = new Map<number, ParsedPrChangelogMetadata>();

  for (const pr of input.prs) {
    if (pr.mergedAt === null) continue;
    const meta = parsePrChangelogMetadata(pr.body);
    prMetadataByNum.set(pr.number, meta);

    if (pr.mergeCommitSha) claimedShas.add(pr.mergeCommitSha);
    for (const sha of pr.commitShas) {
      claimedShas.add(sha);
    }

    if (meta.productChangeKey) {
      const existing = prGroupsByKey.get(meta.productChangeKey) ?? [];
      existing.push(pr);
      prGroupsByKey.set(meta.productChangeKey, existing);
    } else {
      standalonePrs.push(pr);
    }
  }

  // Also claim any local commits whose subject references an already-known PR
  const knownPrNums = new Set(input.prs.map((p) => p.number));
  for (const commit of input.commits) {
    const inferredPr = extractPrNumberFromCommit(commit);
    if (inferredPr !== null && knownPrNums.has(inferredPr)) {
      claimedShas.add(commit.sha);
    }
  }

  const results: CorrelatedChangeGroup[] = [];

  const buildFromPrList = (
    prs: RawPullRequestRecord[],
    productChangeKey?: string,
  ): CorrelatedChangeGroup => {
    const sortedPrs = prs.toSorted((a, b) => a.number - b.number);
    const prNumbers = sortedPrs.map((p) => p.number);
    const commitSet = new Set<string>();
    const issueSet = new Set<number>();
    const aliases = new Set<string>();

    for (const pr of sortedPrs) {
      if (pr.mergeCommitSha) commitSet.add(pr.mergeCommitSha);
      for (const sha of pr.commitShas) commitSet.add(sha);
      for (const commit of input.commits) {
        if (extractPrNumberFromCommit(commit) === pr.number) {
          commitSet.add(commit.sha);
        }
      }
      for (const num of [...pr.closingIssueNumbers, ...extractClosingIssues(pr.body)]) {
        const issueRec = issueByNum.get(num);
        if (!issueRec || (issueRec.state === "closed" && issueRec.stateReason !== "not_planned")) {
          issueSet.add(num);
        }
      }
      if (productChangeKey) {
        aliases.add(buildCanonicalChangeId({ prNumber: pr.number, index: 1 }));
      }
    }

    const hint = productChangeKey ? hintByKey.get(productChangeKey) : undefined;
    for (const extraAlias of hint?.aliases ?? []) {
      aliases.add(extraAlias);
    }

    const commits = [...commitSet].toSorted();
    const commitRecords = commits
      .map((sha) => commitBySha.get(sha))
      .filter((c): c is RawCommitRecord => c !== undefined);

    const revertedCommits = commits.filter((sha) => revertedShas.has(sha));
    const isFullRevert =
      prNumbers.some((num) => revertedPrs.has(num)) ||
      (commits.length > 0 && revertedCommits.length === commits.length);

    const latestMergedAt = sortedPrs
      .map((p) => p.mergedAt)
      .filter((d): d is string => d !== null)
      .toSorted()
      .at(-1) ?? null;

    const firstPr = sortedPrs[0];
    const id = productChangeKey
      ? buildCanonicalChangeId({ productChangeKey })
      : buildCanonicalChangeId({ prNumber: firstPr?.number ?? 1, index: 1 });

    const primaryTitle =
      sortedPrs[sortedPrs.length - 1]?.title ?? productChangeKey ?? id;
    const issues = [...issueSet].toSorted((a, b) => a - b);
    const issueRecords = issues
      .map((num) => issueByNum.get(num))
      .filter((i): i is RawIssueRecord => i !== undefined);

    const firstMeta = firstPr ? (prMetadataByNum.get(firstPr.number) ?? null) : null;

    return {
      id,
      aliases: [...aliases].toSorted(),
      ...(productChangeKey ? { productChangeKey } : {}),
      ...(productChangeKey ? { completion: buildCompletion(hint, prNumbers) } : {}),
      pullRequests: prNumbers,
      issues,
      commits,
      revertedCommits,
      isFullRevert,
      primaryTitle,
      prMetadata: firstMeta,
      commitRecords,
      prRecords: sortedPrs,
      issueRecords,
      mergedAt: latestMergedAt,
      sourceHash: computeSourceHash({
        id,
        pullRequests: prNumbers,
        issues,
        commits,
        revertedCommits,
        primaryTitle,
        prBodies: sortedPrs.map((p) => p.body),
        commitSubjects: commitRecords.map((c) => c.subject),
      }),
    };
  };

  for (const [key, prs] of prGroupsByKey.entries()) {
    results.push(buildFromPrList(prs, key));
  }
  for (const pr of standalonePrs) {
    results.push(buildFromPrList([pr]));
  }

  // 2. Remaining unclaimed commits on main (excluding release-please chores)
  for (const commit of input.commits) {
    if (claimedShas.has(commit.sha)) continue;
    if (RELEASE_PLEASE_COMMIT_RE.test(commit.subject)) continue;

    const id = buildCanonicalChangeId({ commitSha: commit.sha });
    const issueNums = extractClosingIssues(commit.body).filter((num) => {
      const issueRec = issueByNum.get(num);
      return !issueRec || (issueRec.state === "closed" && issueRec.stateReason !== "not_planned");
    });
    const revertedCommits = revertedShas.has(commit.sha) ? [commit.sha] : [];

    results.push({
      id,
      aliases: [],
      pullRequests: [],
      issues: issueNums,
      commits: [commit.sha],
      revertedCommits,
      isFullRevert: revertedCommits.length > 0,
      primaryTitle: commit.subject,
      prMetadata: null,
      commitRecords: [commit],
      prRecords: [],
      issueRecords: issueNums
        .map((num) => issueByNum.get(num))
        .filter((i): i is RawIssueRecord => i !== undefined),
      mergedAt: commit.committedAt,
      sourceHash: computeSourceHash({
        id,
        pullRequests: [],
        issues: issueNums,
        commits: [commit.sha],
        revertedCommits,
        primaryTitle: commit.subject,
        prBodies: [],
        commitSubjects: [commit.subject],
      }),
    });
  }

  return results.toSorted((a, b) => {
    const timeA = a.mergedAt ?? "";
    const timeB = b.mergedAt ?? "";
    if (timeA !== timeB) return timeB.localeCompare(timeA);
    return a.id.localeCompare(b.id);
  });
}
