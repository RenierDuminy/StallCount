// Player de-duplication console.
//
// Search -> select the variants -> compare them side by side -> pick the one to
// keep -> preview exactly how many rows will be rewritten -> merge.
//
// The merge itself lives in playerMergeService.js, which documents why the five
// referencing tables need three different strategies. This file is the workflow
// and the confirmation gate around it.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Card, Panel, SectionHeader, Chip } from "../../components/ui/primitives";
import { describeError } from "../../utils/errorMessages";
import {
  buildMergePlan,
  getPlayerComparisonProfile,
  mergePlayers,
  preflightMergePermissions,
  findDuplicateNames,
  searchPlayersByName,
} from "../../services/playerMergeService";
import { getAdminPlayerBirthdays, getPlayerBirthdayGroups } from "../../services/playerService";

function birthdayGroupLabel(profile, ctx) {
  if (!profile.player.has_birthday) return "—";
  const group = ctx?.birthdayGroups?.get(profile.player.id);
  const date = ctx?.birthdays?.get(profile.player.id);
  if (group == null) return date || (ctx?.birthdayGroupsFailed ? "On file" : "…");
  const label = `Date ${String.fromCharCode(64 + group)}`;
  return date ? `${date} (${label})` : label;
}

const INPUT_CLASS =
  "rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink shadow-sm focus:border-border-strong focus:outline-none";

// Rows of the comparison table. Each pulls one field off a profile so the table
// can be rendered as "metric down the side, player across the top".
const COMPARISON_ROWS = [
  { key: "name", label: "Name", get: (p) => p.player.name },
  { key: "id", label: "Player ID", get: (p) => p.player.id, mono: true },
  { key: "gender", label: "Gender", get: (p) => p.player.gender_code || "—" },
  { key: "jersey", label: "Jersey", get: (p) => p.player.jersey_number ?? "—" },
  // Dates of birth are never shown (POPIA). The server says which selected
  // players share one: "Date A" twice means the same birthday.
  { key: "birthday", label: "Birthday", get: (p, ctx) => birthdayGroupLabel(p, ctx) },
  { key: "created", label: "Date created", get: (p) => formatDate(p.player.created_at) },
  { key: "updated", label: "Last updated", get: (p) => formatDate(p.player.updated_at) },
  { key: "events", label: "Events participated", get: (p) => p.eventCount, numeric: true },
  { key: "rosters", label: "Roster features", get: (p) => p.rosterCount, numeric: true },
  {
    key: "rosterHistory",
    label: "Events and teams",
    get: (p) => (p.rosterHistory?.length ? p.rosterHistory.join("\n") : "—"),
    list: true,
  },
  { key: "statMatches", label: "Matches with stats", get: (p) => p.matchesWithStats, numeric: true },
  { key: "goals", label: "Scores (goals)", get: (p) => p.goals, numeric: true },
  { key: "assists", label: "Assists", get: (p) => p.assists, numeric: true },
  { key: "blocks", label: "Blocks", get: (p) => p.blocks, numeric: true },
  { key: "turnovers", label: "Turns", get: (p) => p.turnovers, numeric: true },
  {
    key: "logs",
    label: "Match log mentions",
    get: (p) => p.matchLogActorCount + p.matchLogAssistCount,
    numeric: true,
  },
  { key: "description", label: "Description", get: (p) => p.player.description || "—" },
];

function formatDate(iso) {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return String(iso);
  return parsed.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export default function PlayerMergePanel() {
  const [searchTerm, setSearchTerm] = useState("");
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [searched, setSearched] = useState(false);

  // Selected players, keyed by id, holding the loaded comparison profile.
  const [profiles, setProfiles] = useState({});
  const [selectedIds, setSelectedIds] = useState([]);
  const [profileError, setProfileError] = useState("");
  const [loadingIds, setLoadingIds] = useState([]);

  const [keeperId, setKeeperId] = useState("");
  const [reason, setReason] = useState("");

  const [plan, setPlan] = useState(null);
  const [planLoading, setPlanLoading] = useState(false);
  // The plan is kept after a selection change but flagged stale, so the confirm
  // controls stay on screen with a visible reason instead of disappearing.
  const [preflight, setPreflight] = useState(null);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [planError, setPlanError] = useState("");

  const [merging, setMerging] = useState(false);
  const [mergeError, setMergeError] = useState("");
  const [mergeResult, setMergeResult] = useState(null);
  const resultRef = useRef(null);

  // The outcome panel sits at the top of the page; after a merge the operator is
  // at the bottom next to the button. Bring the result to them.
  useEffect(() => {
    if (mergeResult || mergeError) {
      resultRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [mergeError, mergeResult]);

  const selectedProfiles = useMemo(
    () => selectedIds.map((id) => profiles[id]).filter(Boolean),
    [profiles, selectedIds],
  );
  const keeperProfile = keeperId ? profiles[keeperId] : null;

  const [birthdayGroups, setBirthdayGroups] = useState(() => new Map());
  const [birthdayGroupsFailed, setBirthdayGroupsFailed] = useState(false);
  // Full dates (admin only); a refusal leaves the "Date A / Date B" groups.
  const [birthdays, setBirthdays] = useState(() => new Map());
  useEffect(() => {
    let cancelled = false;
    if (selectedIds.length === 0) {
      setBirthdayGroups(new Map());
      setBirthdays(new Map());
      return undefined;
    }
    getAdminPlayerBirthdays(selectedIds)
      .then((dates) => {
        if (!cancelled) setBirthdays(dates);
      })
      .catch(() => {
        if (!cancelled) setBirthdays(new Map());
      });
    getPlayerBirthdayGroups(selectedIds)
      .then((groups) => {
        if (!cancelled) {
          setBirthdayGroups(groups);
          setBirthdayGroupsFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) setBirthdayGroupsFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedIds]);
  const comparisonContext = useMemo(
    () => ({ birthdayGroups, birthdayGroupsFailed, birthdays }),
    [birthdayGroups, birthdayGroupsFailed, birthdays],
  );
  const duplicateIds = useMemo(
    () => selectedIds.filter((id) => id !== keeperId),
    [keeperId, selectedIds],
  );

  // Any change to the selection invalidates the plan; the effect below builds
  // the new one by itself, so there is no stale state to explain.
  const resetPlan = useCallback(() => {
    setPlan(null);
    setPlanError("");
    setMergeError("");
  }, []);

  const [duplicates, setDuplicates] = useState(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState("");

  const handleCheckDuplicates = useCallback(async () => {
    setChecking(true);
    setCheckError("");
    try {
      setDuplicates(await findDuplicateNames());
    } catch (err) {
      setCheckError(describeError(err, { action: "Check for duplicates", technical: true }));
    } finally {
      setChecking(false);
    }
  }, []);

  const runSearch = useCallback(async (rawTerm) => {
    const term = String(rawTerm || "").trim();
    if (!term) return;
      setSearching(true);
      setSearchError("");
      try {
        setResults(await searchPlayersByName(term));
        setSearched(true);
      } catch (err) {
        setSearchError(describeError(err, { action: "Search players", technical: true }));
        setResults([]);
      } finally {
        setSearching(false);
      }
  }, []);

  const handleSearch = useCallback(
    (event) => {
      event?.preventDefault();
      runSearch(searchTerm);
    },
    [runSearch, searchTerm],
  );

  // From the duplicate check: search that name in step 1.
  const searchDuplicateGroup = useCallback(
    (name) => {
      setSearchTerm(name);
      runSearch(name);
    },
    [runSearch],
  );

  const handleToggle = useCallback(
    async (playerId) => {
      resetPlan();
      setMergeResult(null);

      if (selectedIds.includes(playerId)) {
        setSelectedIds((prev) => prev.filter((id) => id !== playerId));
        if (keeperId === playerId) setKeeperId("");
        return;
      }

      setSelectedIds((prev) => [...prev, playerId]);

      // Profiles are fetched once and kept; re-ticking a player is instant.
      if (profiles[playerId]) return;

      setLoadingIds((prev) => [...prev, playerId]);
      setProfileError("");
      try {
        const profile = await getPlayerComparisonProfile(playerId);
        setProfiles((prev) => ({ ...prev, [playerId]: profile }));
      } catch (err) {
        setProfileError(describeError(err, { action: "Load player details", technical: true }));
        setSelectedIds((prev) => prev.filter((id) => id !== playerId));
      } finally {
        setLoadingIds((prev) => prev.filter((id) => id !== playerId));
      }
    },
    [keeperId, profiles, resetPlan, selectedIds],
  );

  // Preview and permission probe run by themselves once a primary and at least
  // one duplicate are chosen, and again on every change. Neither writes
  // anything (the probe's writes change nothing), so there is no reason to make
  // the operator press for them.
  const selectionKey = keeperId && duplicateIds.length ? `${keeperId}|${duplicateIds.join(",")}` : "";
  useEffect(() => {
    if (!selectionKey) return undefined;
    let cancelled = false;
    setPlanLoading(true);
    setPreflightLoading(true);
    setPlanError("");
    setPreflight(null);
    const [keeper, losers] = selectionKey.split("|");
    const loserIds = losers.split(",");
    buildMergePlan({ keeperId: keeper, duplicateIds: loserIds })
      .then((next) => {
        if (!cancelled) setPlan(next);
      })
      .catch((err) => {
        if (!cancelled) {
          setPlan(null);
          setPlanError(describeError(err, { action: "Build merge preview", technical: true }));
        }
      })
      .finally(() => {
        if (!cancelled) setPlanLoading(false);
      });
    preflightMergePermissions({ keeperId: keeper, duplicateIds: loserIds })
      .then((next) => {
        if (!cancelled) setPreflight(next);
      })
      .catch((err) => {
        if (!cancelled) {
          setPreflight({
            ok: false,
            checks: [],
            failures: [{ table: "—", operation: "preflight", message: String(err?.message || err) }],
          });
        }
      })
      .finally(() => {
        if (!cancelled) setPreflightLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectionKey]);

  const handleMerge = useCallback(async () => {
    // Unconditional, before any guard: if this line is absent from the console
    // the click never reached the handler, which means the button was disabled
    // rather than the merge failing. That distinction is the whole diagnosis.
    console.info("[player-merge] merge clicked", { keeperId, duplicateIds });
    const keptName = keeperProfile?.player?.name || "the primary player";
    const confirmed = window.confirm(
      `Merge ${duplicateIds.length} duplicate${duplicateIds.length === 1 ? "" : "s"} into ${keptName}?\n\n` +
        `${plan?.totalRows ?? 0} row${plan?.totalRows === 1 ? "" : "s"} will point at ${keptName}, and ` +
        `${duplicateIds.length} player record${duplicateIds.length === 1 ? "" : "s"} will be deleted. ` +
        "This cannot be undone.",
    );
    if (!confirmed) return;
    setMerging(true);
    setMergeError("");
    try {
      const result = await mergePlayers({
        keeperId,
        duplicateIds,
        reason,
        snapshots: {
          keeper: keeperProfile?.player ?? null,
          losers: duplicateIds.map((id) => profiles[id]?.player).filter(Boolean),
        },
      });
      setMergeResult({
        ...result,
        keptName: keeperProfile?.player?.name ?? "",
        mergedCount: duplicateIds.length,
      });
      // The merged-away players no longer exist; clear them out of the workspace
      // so the page cannot be used to merge a deleted id a second time.
      setProfiles((prev) => {
        const next = { ...prev };
        duplicateIds.forEach((id) => delete next[id]);
        return next;
      });
      setResults((prev) => prev.filter((row) => !duplicateIds.includes(row.id)));
      setSelectedIds([]);
      setKeeperId("");
      setPlan(null);
      setPreflight(null);
      setReason("");
    } catch (err) {
      // Show the raw message, not describeError's rewrite. These errors are
      // written for the operator and name the exact table, column and PostgREST
      // code — and describeError only passes an authored message through when it
      // is under 200 chars, which these deliberately are not.
      console.error("[player-merge] failed", err);
      setMergeError(
        String(err?.message || describeError(err, { action: "Merge players", technical: true })),
      );
    } finally {
      setMerging(false);
    }
  }, [duplicateIds, keeperId, keeperProfile, plan, profiles, reason]);

  const planHasBlockers = Boolean(plan?.blocked?.length);
  const permissionsFailed = Boolean(preflight && !preflight.ok);
  const canMerge =
    Boolean(plan) &&
    !planLoading &&
    !preflightLoading &&
    !planHasBlockers &&
    !permissionsFailed &&
    Boolean(keeperId) &&
    duplicateIds.length > 0 &&
    !merging;

  return (
    <div className="space-y-6">
      <p className="max-w-3xl text-sm text-ink-muted">
        Find the variants of one person, compare them, then fold them into a single player record. Every
        reference is repointed before the duplicates are removed.
      </p>
        {mergeResult && (
          <div ref={resultRef} className="sc-alert is-success space-y-2">
            <p>
              Merged {mergeResult.mergedCount} duplicate
              {mergeResult.mergedCount === 1 ? "" : "s"} into {mergeResult.keptName}.
            </p>
            <ul className="space-y-0.5 text-xs font-normal text-ink-muted">
              {mergeResult.steps.map((step, index) => (
                <li key={`${step.table}-${step.action}-${index}`}>
                  <code className="font-mono text-ink">{step.table}</code> — {step.action}
                  {typeof step.repointed === "number" ? ` · ${step.repointed} repointed` : ""}
                  {typeof step.collapsed === "number" ? ` · ${step.collapsed} collapsed` : ""}
                  {typeof step.updated === "number" ? ` · ${step.updated} totalled` : ""}
                  {typeof step.inserted === "number" ? ` · ${step.inserted} moved` : ""}
                  {typeof step.deleted === "number" ? ` · ${step.deleted} removed` : ""}
                  {typeof step.count === "number" ? ` · ${step.count} rows` : ""}
                </li>
              ))}
            </ul>
            {mergeResult.auditError && (
              <p className="text-xs font-normal text-warning-ink">
                The merge succeeded but the audit entry failed: {mergeResult.auditError}
              </p>
            )}
          </div>
        )}

        {/* Check: candidates found by name across the whole directory */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-ink">Check for duplicates</h2>
            <button type="button" className="sc-button" onClick={handleCheckDuplicates} disabled={checking}>
              {checking ? "Checking..." : duplicates ? "Check again" : "Check players and teams"}
            </button>
          </div>
          <p className="text-sm text-ink-muted">
            Exact: the same name once accents, case and word order are ignored. Possible: names a letter or two
            apart. Two people can share a name, so compare each group before merging.
          </p>
          {checkError ? <div className="sc-alert is-error">{checkError}</div> : null}
          {duplicates ? (
            <div className="grid gap-6 md:grid-cols-2">
              <DuplicateColumn
                title="Players"
                conflicts={duplicates.players}
                onCompare={searchDuplicateGroup}
              />
              <DuplicateColumn
                title="Teams"
                conflicts={duplicates.teams}
                note="There is no team merge tool: fix teams in the Data tab."
              />
            </div>
          ) : null}
        </section>

        {/* 1 — Search */}
        <Card className="space-y-4 p-4 sm:p-6 shadow-md shadow-[rgba(8,25,21,0.06)]">
          <SectionHeader
            eyebrow="Step 1"
            eyebrowVariant="tag"
            title="Find the player"
            description="Search the whole directory by name. Duplicates usually come from different events, so the search is not event-scoped."
          />
          <form onSubmit={handleSearch} className="flex flex-wrap items-end gap-3">
            <div className="min-w-[240px] flex-1">
              <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Name contains</p>
              <input
                type="search"
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                placeholder="e.g. Jansen"
                className={`${INPUT_CLASS} mt-1 w-full`}
              />
            </div>
            <button type="submit" className="sc-button" disabled={searching || !searchTerm.trim()}>
              {searching ? "Searching..." : "Search"}
            </button>
          </form>

          {searchError && (
            <div className="sc-alert is-error">
              {searchError}
            </div>
          )}
          {profileError && (
            <div className="sc-alert is-error">
              {profileError}
            </div>
          )}

          {searched && results.length === 0 && !searching && (
            <p className="text-sm text-ink-muted">No players match that name.</p>
          )}

          {results.length > 0 && (
            <div className="max-h-[45vh] space-y-1 overflow-y-auto rounded-lg border border-border p-2">
              {results.map((row) => {
                const checked = selectedIds.includes(row.id);
                const loading = loadingIds.includes(row.id);
                return (
                  <label
                    key={row.id}
                    className={`flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm transition hover:bg-surface-muted ${
                      checked ? "bg-surface-muted" : ""
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={loading}
                      onChange={() => handleToggle(row.id)}
                    />
                    <span className="font-semibold">{row.name}</span>
                    <span className="text-xs text-ink-muted">
                      {row.gender_code || "—"} ·{" "}
                      {row.jersey_number != null && row.jersey_number !== "" ? `#${row.jersey_number} · ` : ""}
                      {row.has_birthday ? "DOB on file" : "no birthday"}
                    </span>
                    <span className="ml-auto font-mono text-xs text-ink-muted">{row.id}</span>
                    {loading && <span className="text-xs text-ink-muted">Loading...</span>}
                  </label>
                );
              })}
            </div>
          )}
        </Card>

        {/* 2 — Compare */}
        {selectedProfiles.length > 0 && (
          <Card className="space-y-4 p-4 sm:p-6 shadow-md shadow-[rgba(8,25,21,0.06)]">
            <SectionHeader
              eyebrow="Step 2"
              eyebrowVariant="tag"
              title="Compare the variants"
              description="One column per player. Pick the row that should survive — the others are folded into it."
            />
            <div className="overflow-x-auto">
              <table className="min-w-full border-collapse text-sm">
                <thead>
                  <tr>
                    <th className="sticky left-0 z-10 bg-surface px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-ink-muted">
                      Field
                    </th>
                    {selectedProfiles.map((profile) => {
                      const isKeeper = profile.player.id === keeperId;
                      return (
                        <th
                          key={profile.player.id}
                          className={`min-w-[200px] px-3 py-2 text-left align-top ${
                            isKeeper
                              ? "bg-[var(--sc-alert-success-bg)] border-x border-[var(--sc-alert-success-border)]"
                              : ""
                          }`}
                        >
                          <div className="space-y-2">
                            <p className="text-sm font-semibold text-ink">{profile.player.name}</p>
                            <label className="flex items-center gap-2 text-xs font-semibold text-ink-muted">
                              <input
                                type="radio"
                                name="keeper"
                                checked={isKeeper}
                                onChange={() => {
                                  setKeeperId(profile.player.id);
                                  resetPlan();
                                }}
                              />
                              Keep this one
                            </label>
                            {isKeeper && <Chip variant="tag">Primary</Chip>}
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {COMPARISON_ROWS.map((rowDef) => {
                    // Highlight rows where the variants disagree — those are the
                    // fields worth reading before choosing.
                    const values = selectedProfiles.map((profile) => rowDef.get(profile, comparisonContext));
                    const differs = new Set(values.map((value) => String(value))).size > 1;
                    return (
                      <tr key={rowDef.key} className={differs ? "bg-warning-bg" : ""}>
                        <td
                          className={`sticky left-0 z-10 px-3 py-2 text-xs font-semibold uppercase tracking-wide ${
                            differs ? "bg-surface text-warning-ink" : "bg-surface text-ink-muted"
                          }`}
                        >
                          {rowDef.label}
                        </td>
                        {selectedProfiles.map((profile, index) => (
                          <td
                            key={profile.player.id}
                            className={`px-3 py-2 align-top text-ink ${
                              profile.player.id === keeperId
                                ? "bg-[var(--sc-alert-success-bg)] border-x border-[var(--sc-alert-success-border)]"
                                : ""
                            } ${rowDef.mono ? "font-mono text-xs" : ""} ${
                              rowDef.numeric ? "tabular-nums" : ""
                            } ${rowDef.list ? "whitespace-pre-line" : ""}`}
                          >
                            {String(values[index])}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-ink-muted">
              Highlighted rows differ between the selected players. Counters are summed on merge, so
              differing stat rows are combined rather than overwritten.
            </p>
          </Card>
        )}

        {/* 3 — Preview and merge */}
        {keeperId && duplicateIds.length > 0 && (
          <Card className="space-y-4 p-4 sm:p-6 shadow-md shadow-[rgba(8,25,21,0.06)]">
            <SectionHeader
              eyebrow="Step 3"
              eyebrowVariant="tag"
              title="Preview and merge"
              description={`Fold ${duplicateIds.length} duplicate${
                duplicateIds.length === 1 ? "" : "s"
              } into ${keeperProfile?.player?.name ?? "the primary player"}. The preview and an access check run by themselves.`}
            />
            {planLoading || preflightLoading ? (
              <p className="text-sm text-ink-muted">Counting rows and checking access...</p>
            ) : null}


            {permissionsFailed && (
              <Panel className="space-y-2 border border-live-border bg-live-bg p-3 text-xs">
                <p className="font-semibold text-ink">
                  {`${preflight.failures.length} access check(s) failed, so the merge is blocked: it would stop part-way.`}
                </p>
                {preflight.userId && (
                  <p className="font-mono text-xs text-ink-muted">user {preflight.userId}</p>
                )}
                {preflight.failures.length > 0 && (
                  <ul className="space-y-1">
                    {preflight.failures.map((check, index) => (
                      <li key={`${check.table}-${check.operation}-${index}`} className="text-live-ink">
                        <code className="font-mono">{check.table}</code> · {check.operation}
                        {check.code ? ` · ${check.code}` : ""} — {check.message}
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            )}


            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                Reason (optional, recorded in the audit log)
              </p>
              <input
                type="text"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="e.g. Same player registered twice at Nationals"
                className={`${INPUT_CLASS} mt-1 w-full`}
              />
            </div>

            {planError && (
              <div className="sc-alert is-error">
                {planError}
              </div>
            )}

            {plan && (
              <Panel className="space-y-3 border border-border/70 bg-surface p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                    Rows that will be rewritten
                  </p>
                  <Chip variant="ghost" className="text-xs">
                    {plan.totalRows} total
                  </Chip>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {plan.entries.map((entry) => (
                    <div
                      key={`${entry.table}.${entry.column}`}
                      className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-muted px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-mono text-xs text-ink">
                          {entry.table}.{entry.column}
                        </p>
                        <p className="text-ink-muted">
                          {entry.label}
                          {entry.kind === "derived" ? " · rebuilt by trigger, then swept" : ""}
                          {entry.kind === "roster" ? " · duplicates collapsed" : ""}
                        </p>
                      </div>
                      {entry.error ? (
                        <span className="shrink-0 font-semibold text-live">Unreadable</span>
                      ) : (
                        <span className="shrink-0 font-semibold tabular-nums">{entry.count}</span>
                      )}
                    </div>
                  ))}
                </div>
                {planHasBlockers && (
                  <p className="text-xs font-semibold text-live">
                    Some tables could not be counted, so the merge is blocked — it would rewrite rows
                    nobody has seen. Resolve the read error first:{" "}
                    {plan.blocked.map((entry) => entry.error).join(" ")}
                  </p>
                )}
                <p className="text-xs text-ink-muted">
                  The {duplicateIds.length} duplicate player row
                  {duplicateIds.length === 1 ? "" : "s"} will be deleted once every reference above
                  points at {keeperProfile?.player?.name ?? "the primary player"}.
                </p>
              </Panel>
            )}

            {mergeError && (
              <div className="sc-alert is-error">
                {mergeError}
              </div>
            )}


            {plan && !planHasBlockers && (
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={handleMerge}
                  disabled={!canMerge}
                  className="sc-button is-danger disabled:cursor-not-allowed"
                >
                  {merging
                    ? "Merging..."
                    : `Merge ${duplicateIds.length} into ${keeperProfile?.player?.name ?? "the primary player"}`}
                </button>
                {/* The outcome has to appear where the operator is looking: the
                    success panel at the top is off-screen on a long comparison. */}
                {merging ? (
                  <p className="text-xs font-semibold text-ink">Merging — do not close this tab.</p>
                ) : permissionsFailed ? (
                  <p className="text-xs font-semibold text-live">Fix the access checks above to enable the merge.</p>
                ) : null}
              </div>
            )}
          </Card>
        )}
    </div>
  );
}

// Step 1's search is "name contains", so a possible pair ("Olivia Bamford" /
// "Olivia Bamfrod") is searched by the longest word every name shares; an
// exact group by its first name as written.
function compareSearchTerm(group) {
  const names = group.map((row) => String(row.name || "").trim());
  if (names.every((name) => name.toLowerCase() === names[0].toLowerCase())) return names[0];
  const words = names[0].split(/\s+/).sort((a, b) => b.length - a.length);
  const shared = words.find((word) => names.every((name) => name.toLowerCase().includes(word.toLowerCase())));
  return shared || names[0];
}

function DuplicateColumn({ title, conflicts, onCompare, note }) {
  const total = conflicts.exact.length + conflicts.possible.length;
  return (
    <div className="space-y-3">
      <h3 className="text-base font-semibold text-ink">
        {title} ({total})
      </h3>
      <DuplicateList label="Exact" groups={conflicts.exact} onCompare={onCompare} />
      <DuplicateList label="Possible" groups={conflicts.possible} onCompare={onCompare} />
      {note && total ? <p className="text-xs text-ink-muted">{note}</p> : null}
    </div>
  );
}

function DuplicateList({ label, groups, onCompare }) {
  return (
    <div className="space-y-1">
      <p className="text-sm font-semibold text-ink">
        {label} <span className="font-normal text-ink-muted">({groups.length})</span>
      </p>
      {groups.length ? (
        <ul className="divide-y divide-border text-sm">
          {groups.map((group) => (
            <li key={group.map((row) => row.id).join("-")} className="flex items-center justify-between gap-3 py-1.5">
              <span className="min-w-0">
                {group.map((row) => row.name).join(" / ")}
                <span className="text-ink-muted"> · {group.length} records</span>
              </span>
              {onCompare ? (
                <button
                  type="button"
                  className="sc-button is-ghost shrink-0 text-xs"
                  onClick={() => onCompare(compareSearchTerm(group))}
                >
                  Compare
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-ink-muted">None.</p>
      )}
    </div>
  );
}
