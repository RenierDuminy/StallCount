import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import PageLoading from "../../components/PageLoading";
import { describeCaptainError } from "../../services/captainService";
import {
  getPlayerDirectory,
  getPlayerIdsWithBirthday,
  upsertPlayer,
  getRosterEntries,
  addPlayerToRoster,
  removePlayerFromRoster,
  updateRosterCaptainRole,
} from "../../services/playerService";
import { SectionHeader, Field, Input, Select, Textarea } from "../../components/ui/primitives";
import usePersistentState from "../../hooks/usePersistentState";
import { formatPlayerLabel } from "../../utils/playerList";
import BulkRosterResults from "../../components/bulkRoster/BulkRosterResults";
import { parsePastedNames } from "../../components/bulkRoster/bulkRosterMatch";

/**
 * Roster management for the captain portal. Moved out of CaptainPage when the
 * page became a portal; behaviour is unchanged. Event and team selection now
 * live in the portal shell and arrive as props.
 */

const EMPTY_PLAYER_FORM = {
  id: "",
  name: "",
  gender_code: "",
  jersey_number: "",
  // What the captain typed. The stored date is never sent to the browser
  // (POPIA): it is only compared on the server, via getPlayerIdsWithBirthday.
  birthday: "",
  // Whether the loaded player already has a date on file.
  has_birthday: false,
  description: "",
};

// A complete <input type="date"> value; partial input is not checked.
const FULL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const CAPTAIN_PLAYER_FORM_KEY = "stallcount:captain:player-form:v1";
const CAPTAIN_ASSIGN_PLAYER_KEY = "stallcount:captain:assign-player:v1";
const CAPTAIN_ASSIGN_FILTER_KEY = "stallcount:captain:assign-filter:v1";
const PLAYER_RESULT_LIMIT = 8;

function normalizeName(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function tokenizeName(value) {
  const normalized = normalizeName(value);
  if (!normalized) return [];
  return normalized.split(" ").filter(Boolean);
}

function levenshteinDistance(left, right) {
  const source = String(left || "");
  const target = String(right || "");
  if (!source) return target.length;
  if (!target) return source.length;

  const previous = Array.from({ length: target.length + 1 }, (_, index) => index);
  const current = new Array(target.length + 1);

  for (let i = 1; i <= source.length; i += 1) {
    current[0] = i;
    for (let j = 1; j <= target.length; j += 1) {
      const substitutionCost = source[i - 1] === target[j - 1] ? 0 : 1;
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + substitutionCost
      );
    }
    for (let j = 0; j <= target.length; j += 1) {
      previous[j] = current[j];
    }
  }

  return previous[target.length];
}

function nameSimilarity(left, right) {
  const source = String(left || "");
  const target = String(right || "");
  if (!source || !target) return 0;
  if (source === target) return 1;

  const maxLength = Math.max(source.length, target.length);
  if (maxLength === 0) return 0;

  const distance = levenshteinDistance(source, target);
  return Math.max(0, 1 - distance / maxLength);
}

// How well a directory player matches the roster search, or 0 for no match.
// Accents and case are ignored ("jose" finds "José"), every typed word must
// match, and a word may be a near miss ("jonh" finds "John"), so a typo does
// not hide the player. 3 = every word found as typed, 1 = near misses.
function rosterSearchScore(player, term) {
  const termTokens = tokenizeName(term);
  if (!termTokens.length) return 0;
  const haystack = normalizeName(
    [player?.name, player?.gender_code, player?.jersey_number].filter(Boolean).join(" "),
  );
  if (termTokens.every((token) => haystack.includes(token))) return 3;
  const nameTokens = tokenizeName(player?.name);
  const fuzzy = termTokens.every((token) =>
    nameTokens.some(
      (nameToken) =>
        nameToken.startsWith(token) || (token.length >= 3 && nameSimilarity(token, nameToken) >= 0.75),
    ),
  );
  return fuzzy ? 1 : 0;
}

function getRosterRolePriority(entry) {
  if (entry?.is_captain) return 0;
  if (entry?.is_spirit_captain) return 1;
  return 2;
}

function compareRosterEntries(left, right) {
  const roleDelta = getRosterRolePriority(left) - getRosterRolePriority(right);
  if (roleDelta !== 0) {
    return roleDelta;
  }

  const leftName = String(left?.player?.name || "").trim();
  const rightName = String(right?.player?.name || "").trim();
  const nameDelta = leftName.localeCompare(rightName, undefined, {
    sensitivity: "base",
  });
  if (nameDelta !== 0) {
    return nameDelta;
  }

  const leftJersey = Number.isFinite(Number(left?.player?.jersey_number))
    ? Number(left.player.jersey_number)
    : Number.POSITIVE_INFINITY;
  const rightJersey = Number.isFinite(Number(right?.player?.jersey_number))
    ? Number(right.player.jersey_number)
    : Number.POSITIVE_INFINITY;
  if (leftJersey !== rightJersey) {
    return leftJersey - rightJersey;
  }

  return String(left?.id || "").localeCompare(String(right?.id || ""));
}

function getRosterRoleTags(entry) {
  const tags = [];
  if (entry?.is_captain) {
    tags.push({ label: "C", title: "Captain" });
  }
  if (entry?.is_spirit_captain) {
    tags.push({ label: "SC", title: "Spirit captain" });
  }
  return tags;
}

function EditIcon() {
  return (
    <svg
      aria-hidden="true"
      className="h-4 w-4"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="2"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      aria-hidden="true"
      className="h-3.5 w-3.5"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="3"
    >
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

/**
 * @param {{
 *   selectedEventId: string,
 *   selectedTeamId: string,
 *   canManageTeam: () => boolean, // client-side guard; RLS on team_roster enforces
 * }} props
 */
export default function CaptainRosterPanel({ selectedEventId, selectedTeamId, canManageTeam }) {
  const [playerDirectory, setPlayerDirectory] = useState([]);
  // The search bar doubles as a list box: the list it held when "Search
  // list" was pressed (results show only while the text is unchanged).
  const [searchedListText, setSearchedListText] = useState("");
  // The form survives a reload, except the date of birth: it stays in memory
  // only, so it is never written to the browser's storage (POPIA).
  const [storedPlayerForm, setStoredPlayerForm] = usePersistentState(CAPTAIN_PLAYER_FORM_KEY, EMPTY_PLAYER_FORM);
  const [playerBirthday, setPlayerBirthday] = useState("");
  const playerForm = useMemo(
    () => ({ ...EMPTY_PLAYER_FORM, ...storedPlayerForm, birthday: playerBirthday }),
    [storedPlayerForm, playerBirthday],
  );
  const setPlayerForm = useCallback(
    (next) => {
      const resolved = (typeof next === "function" ? next(playerForm) : next) || EMPTY_PLAYER_FORM;
      setStoredPlayerForm({ ...resolved, birthday: "" });
      setPlayerBirthday(resolved.birthday || "");
    },
    [playerForm, setStoredPlayerForm],
  );
  // Clear a date saved by an earlier version of this page.
  useEffect(() => {
    if (storedPlayerForm?.birthday) {
      setStoredPlayerForm({ ...storedPlayerForm, birthday: "" });
    }
  }, [storedPlayerForm, setStoredPlayerForm]);
  const [playerSaving, setPlayerSaving] = useState(false);
  const [playerAlert, setPlayerAlert] = useState(null);

  const [rosterEntries, setRosterEntries] = useState([]);
  const [rosterLoading, setRosterLoading] = useState(false);
  const [rosterAlert, setRosterAlert] = useState(null);
  const [assignPlayerIds, setAssignPlayerIds] = usePersistentState(CAPTAIN_ASSIGN_PLAYER_KEY, []);
  const [assignPlayerFilter, setAssignPlayerFilter] = usePersistentState(CAPTAIN_ASSIGN_FILTER_KEY, "");
  const [assigning, setAssigning] = useState(false);
  const [editingRosterEntryId, setEditingRosterEntryId] = useState("");
  const [playerEditorOpen, setPlayerEditorOpen] = useState(false);
  // Players whose stored date of birth equals the date in the form. Replaces
  // the old client-side comparison, which needed every player's birthday.
  const [birthdayMatchIds, setBirthdayMatchIds] = useState(() => new Set());
  const [birthdayCheckFailed, setBirthdayCheckFailed] = useState(false);
  const previousSelectionRef = useRef(`${selectedEventId}:${selectedTeamId}`);

  useEffect(() => {
    loadDirectory();
  }, []);

  // A different event or team invalidates the pending assignment picks. Skipped
  // on mount so the persisted selection from the last visit survives a reload.
  useEffect(() => {
    const selectionKey = `${selectedEventId}:${selectedTeamId}`;
    if (previousSelectionRef.current === selectionKey) return;
    previousSelectionRef.current = selectionKey;
    setRosterEntries([]);
    setAssignPlayerIds([]);
    setAssignPlayerFilter("");
    setEditingRosterEntryId("");
  }, [selectedEventId, selectedTeamId, setAssignPlayerFilter, setAssignPlayerIds]);

  useEffect(() => {
    if (!selectedEventId || !selectedTeamId) {
      setRosterEntries([]);
      return;
    }
    loadRoster(selectedTeamId, selectedEventId);
  }, [selectedTeamId, selectedEventId]);

  useEffect(() => {
    const value = String(playerForm.birthday || "").trim();
    if (!FULL_DATE_PATTERN.test(value)) {
      setBirthdayMatchIds(new Set());
      setBirthdayCheckFailed(false);
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const ids = await getPlayerIdsWithBirthday(value);
        if (!cancelled) {
          setBirthdayMatchIds(ids);
          setBirthdayCheckFailed(false);
        }
      } catch {
        // Without the check the duplicate search still works on names alone.
        if (!cancelled) {
          setBirthdayMatchIds(new Set());
          setBirthdayCheckFailed(true);
        }
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [playerForm.birthday]);

  const possibleDuplicates = useMemo(() => {
    if (!playerForm.name.trim()) return [];

    const formName = normalizeName(playerForm.name);
    const formBirthday = playerForm.birthday || "";
    const formGender = playerForm.gender_code || "";
    const formTokens = new Set(tokenizeName(playerForm.name));
    const jerseyValue =
      playerForm.jersey_number !== "" && Number.isFinite(Number(playerForm.jersey_number))
        ? Number(playerForm.jersey_number)
        : null;

    const candidates = playerDirectory
      .filter((player) => player.id !== playerForm.id)
      .map((player) => {
        const playerName = normalizeName(player.name);
        const playerTokens = tokenizeName(player.name);
        const similarity = nameSimilarity(formName, playerName);
        const sharedTokens = playerTokens.filter((token) => formTokens.has(token)).length;
        const birthdaysMatch = Boolean(formBirthday) && birthdayMatchIds.has(player.id);
        const namesEqual = Boolean(formName) && Boolean(playerName) && formName === playerName;
        const jerseyMatches = jerseyValue !== null && player.jersey_number === jerseyValue;
        const genderMatches = formGender && player.gender_code && player.gender_code === formGender;

        let score = 0;
        if (namesEqual) score += 12;
        if (birthdaysMatch) score += 8;
        if (sharedTokens > 0) score += Math.min(sharedTokens * 2, 6);
        if (similarity >= 0.85) score += 6;
        else if (similarity >= 0.7) score += 4;
        else if (similarity >= 0.55) score += 2;
        else if (similarity >= 0.4) score += 1;
        if (jerseyMatches) score += 2;
        if (genderMatches) score += 1;

        // Only true or close duplicates: the same name, a name nearly the
        // same (a typo or a missing letter), the same first name and surname
        // in any order, or the same date of birth with a similar name. One
        // shared word ("Jane Doe" / "Jane Smith") or a date alone is not one.
        const includeBySignal =
          namesEqual ||
          similarity >= 0.8 ||
          (sharedTokens >= 2 && sharedTokens >= Math.min(formTokens.size, playerTokens.length)) ||
          (sharedTokens > 0 && similarity >= 0.7) ||
          (birthdaysMatch && (sharedTokens > 0 || similarity >= 0.6));

        let matchLabel = "Closest option";
        if (namesEqual && birthdaysMatch) {
          matchLabel = "Exact name + DOB";
        } else if (namesEqual) {
          matchLabel = "Exact name";
        } else if (birthdaysMatch && (sharedTokens > 0 || similarity >= 0.45)) {
          matchLabel = "DOB + similar name";
        } else if (birthdaysMatch) {
          matchLabel = "Same DOB";
        } else if (sharedTokens >= 2 || similarity >= 0.7) {
          matchLabel = "Likely duplicate";
        } else if (sharedTokens > 0 || similarity >= 0.45) {
          matchLabel = "Similar name";
        }

        return {
          player,
          score,
          similarity,
          includeBySignal,
          matchLabel,
        };
      })
      .sort((left, right) => {
        if (right.score !== left.score) return right.score - left.score;
        if (right.similarity !== left.similarity) return right.similarity - left.similarity;
        return `${left.player.name || ""}`.localeCompare(`${right.player.name || ""}`);
      });

    // A unique name lists nothing: no padding with the closest names.
    return candidates.filter((entry) => entry.includeBySignal).slice(0, PLAYER_RESULT_LIMIT);
  }, [
    birthdayMatchIds,
    playerDirectory,
    playerForm.birthday,
    playerForm.gender_code,
    playerForm.id,
    playerForm.jersey_number,
    playerForm.name,
  ]);

  const duplicateBanner = useMemo(() => {
    const formName = normalizeName(playerForm.name);
    if (!formName) return null;

    const hasExactNameMatch = playerDirectory.some((player) => {
      if (!player || player.id === playerForm.id) return false;
      return normalizeName(player.name) === formName;
    });

    if (!hasExactNameMatch) return null;

    const hasPossibleDuplication = playerDirectory.some((player) => {
      if (!player || player.id === playerForm.id) return false;
      const sameBirthday = playerForm.birthday
        ? birthdayMatchIds.has(player.id)
        : !player.has_birthday;
      return (
        normalizeName(player.name) === formName &&
        String(player.gender_code || "") === String(playerForm.gender_code || "") &&
        sameBirthday
      );
    });

    if (hasPossibleDuplication) {
      return {
        tone: "danger",
        message: "Warning: Possible duplication",
      };
    }

    return {
      tone: "caution",
      message: "Caution: Existing name found",
    };
  }, [birthdayMatchIds, playerDirectory, playerForm.birthday, playerForm.gender_code, playerForm.id, playerForm.name]);

  // Dates of birth are never shown. When editing a player with one on file,
  // the field is a check: type the date and it says whether it matches.
  const birthdayFieldHint = useMemo(() => {
    const typed = String(playerForm.birthday || "").trim();
    if (!playerForm.id || !playerForm.has_birthday) {
      return typed && birthdayCheckFailed ? "Could not check this date against existing players." : null;
    }
    if (!FULL_DATE_PATTERN.test(typed)) {
      return "A date is on file. Leave blank to keep it, or enter it to confirm this is the right player.";
    }
    if (birthdayCheckFailed) return "Could not check this date against the one on file.";
    return birthdayMatchIds.has(playerForm.id)
      ? "Matches the date on file."
      : "Does not match the date on file. Saving will replace it.";
  }, [birthdayCheckFailed, birthdayMatchIds, playerForm.birthday, playerForm.has_birthday, playerForm.id]);

  const hasExistingPlayerLookupInput = Boolean(playerForm.name.trim());

  const rosterPlayerIds = useMemo(() => {
    const ids = new Set();
    for (const entry of rosterEntries) {
      const playerId = entry?.player?.id;
      if (playerId) {
        ids.add(playerId);
      }
    }
    return ids;
  }, [rosterEntries]);
  // For the shared list matcher: every player here is on this one team.
  const rosteredTeamOf = useCallback((playerId) => (rosterPlayerIds.has(playerId) ? selectedTeamId : null), [rosterPlayerIds, selectedTeamId]);

  const playerOptions = useMemo(() => {
    if (!hasExistingPlayerLookupInput) return [];

    const entries = [];
    const seen = new Set();

    for (const entry of possibleDuplicates) {
      if (!entry?.player?.id) continue;
      if (entry.player.id === playerForm.id) continue;
      if (seen.has(entry.player.id)) continue;
      seen.add(entry.player.id);
      entries.push(entry);
    }


    return entries
      .sort((left, right) => {
        const leftAssigned = rosterPlayerIds.has(left.player.id);
        const rightAssigned = rosterPlayerIds.has(right.player.id);
        const assignedDelta = Number(rightAssigned) - Number(leftAssigned);
        if (assignedDelta !== 0) return assignedDelta;

        const scoreDelta = (right.score || 0) - (left.score || 0);
        if (scoreDelta !== 0) return scoreDelta;

        return `${left.player.name || ""}`.localeCompare(`${right.player.name || ""}`);
      })
      .slice(0, PLAYER_RESULT_LIMIT);
  }, [
    hasExistingPlayerLookupInput,
    playerForm.id,
    possibleDuplicates,
    rosterPlayerIds,
  ]);

  const sortedRosterEntries = useMemo(
    () => [...rosterEntries].sort(compareRosterEntries),
    [rosterEntries],
  );

  const pastedNames = useMemo(() => parsePastedNames(assignPlayerFilter), [assignPlayerFilter]);
  const isPastedList = pastedNames.length > 1;
  const listSearched = isPastedList && searchedListText === assignPlayerFilter;

  const assignPlayerOptions = useMemo(() => {
    if (!selectedEventId || !selectedTeamId) {
      return [];
    }

    const term = assignPlayerFilter.trim();
    if (!term || parsePastedNames(term).length > 1) {
      return [];
    }

    const options = playerDirectory
      .filter((player) => player?.id)
      .map((player) => ({ player, score: rosterSearchScore(player, term) }))
      .filter((entry) => entry.score > 0)
      .sort((left, right) => {
        const assignedDelta =
          Number(rosterPlayerIds.has(right.player.id)) - Number(rosterPlayerIds.has(left.player.id));
        if (assignedDelta !== 0) return assignedDelta;
        if (right.score !== left.score) return right.score - left.score;
        return `${left.player.name || ""}`.localeCompare(`${right.player.name || ""}`);
      })
      .map((entry) => entry.player);

    return options.slice(0, PLAYER_RESULT_LIMIT);
  }, [assignPlayerFilter, playerDirectory, rosterPlayerIds, selectedEventId, selectedTeamId]);

  const selectedAssignPlayerIds = useMemo(() => {
    if (Array.isArray(assignPlayerIds)) {
      return assignPlayerIds.filter(Boolean);
    }
    return assignPlayerIds ? [assignPlayerIds] : [];
  }, [assignPlayerIds]);

  const selectedAssignPlayers = useMemo(() => {
    const selectedIds = new Set(selectedAssignPlayerIds);
    return playerDirectory.filter((player) => selectedIds.has(player.id));
  }, [playerDirectory, selectedAssignPlayerIds]);

  const assignableSelectedPlayerIds = useMemo(
    () => selectedAssignPlayerIds.filter((playerId) => !rosterPlayerIds.has(playerId)),
    [rosterPlayerIds, selectedAssignPlayerIds],
  );

  function toggleAssignPlayer(playerId) {
    if (!playerId || rosterPlayerIds.has(playerId)) return;

    setAssignPlayerIds((previous) => {
      const current = Array.isArray(previous)
        ? previous.filter(Boolean)
        : previous
          ? [previous]
          : [];
      if (current.includes(playerId)) {
        return current.filter((id) => id !== playerId);
      }
      return [...current, playerId];
    });
  }

  // For the pasted list's results: select several at once.
  function selectAssignPlayers(playerIds) {
    const addable = playerIds.filter((id) => id && !rosterPlayerIds.has(id));
    if (!addable.length) return;
    setAssignPlayerIds((previous) => {
      const current = Array.isArray(previous) ? previous.filter(Boolean) : previous ? [previous] : [];
      return [...current, ...addable.filter((id) => !current.includes(id))];
    });
  }

  async function loadDirectory() {
    try {
      const data = await getPlayerDirectory();
      setPlayerDirectory(data ?? []);
    } catch (err) {
      setPlayerAlert({ tone: "error", message: describeCaptainError(err, "Loading the player list") });
    }
  }

  async function loadRoster(teamId, eventId) {
    setRosterLoading(true);
    setRosterAlert(null);
    try {
      const data = await getRosterEntries(teamId, eventId);
      setRosterEntries(data ?? []);
    } catch (err) {
      setRosterAlert({ tone: "error", message: describeCaptainError(err, "Loading the roster") });
    } finally {
      setRosterLoading(false);
    }
  }

  function handlePlayerFieldChange(field, value) {
    setPlayerForm((prev) => ({
      ...prev,
      [field]: value,
    }));
  }

  function handleSelectPlayer(player) {
    setPlayerForm({
      id: player.id,
      name: player.name || "",
      gender_code: player.gender_code || "",
      jersey_number: player.jersey_number ?? "",
      birthday: "",
      has_birthday: Boolean(player.has_birthday),
      description: player.description ?? "",
    });
    setPlayerAlert(null);
  }

  function resetPlayerForm() {
    setPlayerForm(EMPTY_PLAYER_FORM);
    setPlayerAlert(null);
  }

  // The player form is persisted, so a stale id from a previous visit would
  // silently reopen the editor in update mode. Always start from a blank form.
  // Opened beside the search: what was typed there carries over, so a player
  // the search did not find is created without typing them again ("John Doe
  // #7" fills the name and the jersey). An empty search opens a blank form.
  function openPlayerEditor() {
    const typed = assignPlayerFilter.trim();
    if (!typed) {
      resetPlayerForm();
      setPlayerEditorOpen(true);
      return;
    }
    const jerseyMatch = typed.match(/\s*#\s*(\d+)\s*$/);
    setPlayerForm({
      ...EMPTY_PLAYER_FORM,
      name: jerseyMatch ? typed.slice(0, jerseyMatch.index).trim() : typed,
      jersey_number: jerseyMatch ? jerseyMatch[1] : EMPTY_PLAYER_FORM.jersey_number,
    });
    setPlayerAlert(null);
    setPlayerEditorOpen(true);
  }

  // Opened from the bulk list's "Create player": a blank form with the name filled in.
  function openPlayerEditorWithName(name) {
    setPlayerForm({ ...EMPTY_PLAYER_FORM, name });
    setPlayerAlert(null);
    setPlayerEditorOpen(true);
  }

  function closePlayerEditor() {
    setPlayerEditorOpen(false);
    resetPlayerForm();
  }

  async function handlePlayerSubmit(event) {
    event.preventDefault();
    const normalizedName = playerForm.name.trim();
    const normalizedGender = String(playerForm.gender_code || "").trim();
    const normalizedBirthday = String(playerForm.birthday || "").trim();

    if (!normalizedName) {
      setPlayerAlert({ tone: "error", message: "Player name is required." });
      return;
    }
    if (!normalizedGender) {
      setPlayerAlert({ tone: "error", message: "Gender is required." });
      return;
    }
    // A date is needed unless the loaded player already has one on file, in
    // which case a blank field keeps it.
    const keepsStoredBirthday = Boolean(playerForm.id && playerForm.has_birthday);
    if (!normalizedBirthday && !keepsStoredBirthday) {
      setPlayerAlert({ tone: "error", message: "Birthday is required." });
      return;
    }

    if (normalizedBirthday && keepsStoredBirthday) {
      // A failed check counts as "does not match", so the captain is asked.
      const matchesStored = await getPlayerIdsWithBirthday(normalizedBirthday)
        .then((ids) => ids.has(playerForm.id))
        .catch(() => false);
      if (
        !matchesStored &&
        !window.confirm(
          "This date of birth does not match the one on file for this player. Check that you have the right player. Replace the date on file?"
        )
      ) {
        setPlayerAlert({
          tone: "error",
          message: "Player was not saved. The date of birth differs from the one on file.",
        });
        return;
      }
    }

    if (!playerForm.id && duplicateBanner?.tone === "danger") {
      const confirmed = window.confirm(
        "Warning: Possible duplication. Add this player anyway?"
      );
      if (!confirmed) {
        setPlayerAlert({
          tone: "error",
          message: "Player was not added. Review the possible duplicate before continuing.",
        });
        return;
      }
    }

    setPlayerSaving(true);
    setPlayerAlert(null);

    try {
      const jerseyNumber =
        playerForm.jersey_number !== "" ? Number(playerForm.jersey_number) : null;

      const savedPlayerId = await upsertPlayer({
        id: playerForm.id || undefined,
        name: normalizedName,
        gender_code: normalizedGender,
        // Blank keeps the stored date; upsertPlayer only writes a given date.
        birthday: normalizedBirthday || undefined,
        description: playerForm.description || null,
        jersey_number: jerseyNumber ?? null,
      });

      let message = playerForm.id
        ? `${normalizedName} has been updated.`
        : `${normalizedName} has been added.`;
      await loadDirectory();

      // A player created for this team usually belongs on its roster: offer
      // to add them now rather than making the captain search for them again.
      if (
        !playerForm.id &&
        savedPlayerId &&
        selectedEventId &&
        selectedTeamId &&
        canManageTeam() &&
        window.confirm(`Add ${normalizedName} to this team's roster now?`)
      ) {
        try {
          await addPlayerToRoster({
            playerId: savedPlayerId,
            teamId: selectedTeamId,
            eventId: selectedEventId,
            captainRole: null,
          });
          message = `${normalizedName} has been added and put on the roster.`;
          await loadRoster(selectedTeamId, selectedEventId);
        } catch (rosterErr) {
          message = `${normalizedName} has been added, but not to the roster: ${describeCaptainError(rosterErr, "Adding to the roster")}`;
        }
      }

      setPlayerAlert({ tone: "success", message });
      if (!playerForm.id) {
        setPlayerForm(EMPTY_PLAYER_FORM);
      }
    } catch (err) {
      setPlayerAlert({
        tone: "error",
        message: describeCaptainError(err, "Saving the player"),
      });
    } finally {
      setPlayerSaving(false);
    }
  }

  /**
   * Client-side guard for roster mutations. This is a UX affordance only —
   * the roster services key on row ids with no team validation, so real
   * enforcement has to live in RLS on team_roster.
   */
  function assertTeamAccess() {
    if (canManageTeam()) return true;
    setRosterAlert({
      tone: "error",
      message: "You do not have access to manage this team.",
    });
    return false;
  }

  async function handleAddToRoster(event) {
    event.preventDefault();
    if (!selectedTeamId || !selectedEventId || assignableSelectedPlayerIds.length === 0) {
      setRosterAlert({
        tone: "error",
        message: "Select a team, event, and at least one player before adding.",
      });
      return;
    }
    if (!assertTeamAccess()) return;

    // Jersey numbers belong to the player, not the team, so two players on one
    // roster can share one. Warn before adding a clash.
    const rosterByJersey = new Map();
    rosterEntries.forEach((entry) => {
      const number = entry?.player?.jersey_number;
      if (number !== null && number !== undefined && number !== "") {
        rosterByJersey.set(String(number), entry.player.name || "another player");
      }
    });
    const clashes = [];
    assignableSelectedPlayerIds.forEach((playerId) => {
      const player = playerDirectory.find((entry) => entry.id === playerId);
      const number = player?.jersey_number;
      if (number === null || number === undefined || number === "") return;
      const key = String(number);
      if (rosterByJersey.has(key)) {
        clashes.push(`${player.name} and ${rosterByJersey.get(key)} both wear #${key}`);
      } else {
        rosterByJersey.set(key, player.name || "another player");
      }
    });
    if (
      clashes.length &&
      !window.confirm(`Jersey numbers clash on this roster:\n\n${clashes.join("\n")}\n\nAdd anyway?`)
    ) {
      return;
    }

    setAssigning(true);
    setRosterAlert(null);

    // Each player is added on its own, so one refusal no longer hides which of
    // the others went in; the roster is reloaded whatever happened.
    const results = await Promise.allSettled(
      assignableSelectedPlayerIds.map((playerId) =>
        addPlayerToRoster({
          playerId,
          teamId: selectedTeamId,
          eventId: selectedEventId,
          captainRole: null,
        }),
      ),
    );
    const added = results.filter((result) => result.status === "fulfilled").length;
    const failed = results.filter((result) => result.status === "rejected");
    try {
      if (!failed.length) {
        setRosterAlert({
          tone: "success",
          message: added === 1 ? "Player added to roster." : `${added} players added to roster.`,
        });
        setAssignPlayerIds([]);
        setAssignPlayerFilter("");
      } else {
        const reason = describeCaptainError(failed[0].reason, "Adding to the roster");
        setRosterAlert({
          tone: "error",
          message: added
            ? `${added} added, ${failed.length} not added. ${reason}`
            : `No players were added. ${reason}`,
        });
        // Keep the ones that did not go in selected, so the captain can retry.
        const failedIds = new Set(
          assignableSelectedPlayerIds.filter((_, index) => results[index].status === "rejected"),
        );
        setAssignPlayerIds((previous) => (Array.isArray(previous) ? previous.filter((id) => failedIds.has(id)) : []));
      }
      await loadRoster(selectedTeamId, selectedEventId);
    } finally {
      setAssigning(false);
    }
  }

  async function handleRemoveRosterEntry(entryId) {
    if (!assertTeamAccess()) return;
    const confirmed = window.confirm(
      "Remove this player from the roster? This action cannot be undone."
    );
    if (!confirmed) return;

    setRosterAlert(null);
    try {
      await removePlayerFromRoster(entryId);
      setRosterAlert({ tone: "success", message: "Roster entry removed." });
      setEditingRosterEntryId("");
      await loadRoster(selectedTeamId, selectedEventId);
    } catch (err) {
      setRosterAlert({
        tone: "error",
        message: describeCaptainError(err, "Removing the player"),
      });
    }
  }

  async function handleUpdateCaptain(entryId, roleValue) {
    if (!assertTeamAccess()) return;
    setRosterAlert(null);
    try {
      await updateRosterCaptainRole(entryId, roleValue || null);
      setRosterAlert({ tone: "success", message: "Captain assignment updated." });
      setEditingRosterEntryId("");
      await loadRoster(selectedTeamId, selectedEventId);
    } catch (err) {
      setRosterAlert({
        tone: "error",
        message: describeCaptainError(err, "Updating the captain assignment"),
      });
    }
  }

  return (
    <>
        <section className="space-y-6">
          {!selectedEventId || !selectedTeamId ? (
            <PageLoading prompt="Choose an event and team above to manage the roster." />
          ) : null}

          {/* Feedback from adding, removing or changing a role sits above both
              columns, where it is seen whichever one was used. */}
          {rosterAlert && (
            <div className={`sc-alert ${rosterAlert.tone === "error" ? "is-error" : "is-success"}`}>
              {rosterAlert.message}
            </div>
          )}

          {/* Stacked on a phone; from 1024px adding players and the roster sit
              side by side, so the roster stays in view while players are added. */}
          <div className="grid items-start gap-8 lg:grid-cols-2">
          <section className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-base font-semibold text-ink">Add players</h3>
              {assignPlayerFilter.trim() ? (
                <span className="text-xs text-ink-muted">{assignPlayerOptions.length} shown</span>
              ) : null}
            </div>

            {/* Appears once a player is picked, with the add button beside the
                count. */}
            {selectedAssignPlayers.length > 0 ? (
            <form
              className="space-y-2.5 border-l-2 border-accent pl-3 text-sm sm:space-y-3 sm:pl-4"
              onSubmit={handleAddToRoster}
            >
              <div className="space-y-1">
                <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                  Selected players
                </p>
                {selectedAssignPlayers.length > 0 ? (
                  <ul className="list-disc space-y-3 pl-5 text-sm text-ink marker:text-ink-muted sm:space-y-1.5">
                    {selectedAssignPlayers.map((player) => (
                      <li key={`selected-${player.id}`}>
                        <span className="flex items-center justify-between gap-2">
                          <span className="min-w-0 truncate font-semibold">
                            {formatPlayerLabel(player, { fallback: "Unnamed player" })}
                          </span>
                          <button
                            type="button"
                            onClick={() => toggleAssignPlayer(player.id)}
                            aria-label={`Remove ${formatPlayerLabel(player, { fallback: "Unnamed player" })} from the selection`}
                            title="Remove"
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--sc-button-danger-bg)] text-white transition hover:opacity-85"
                          >
                            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                              <path d="M3 3l6 6M9 3l-6 6" />
                            </svg>
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>

              <div className="flex flex-wrap items-end gap-2 sm:gap-3">
                <button
                  type="submit"
                  disabled={
                    assigning ||
                    !selectedTeamId ||
                    !selectedEventId ||
                    assignableSelectedPlayerIds.length === 0
                  }
                  className="sc-button disabled:cursor-not-allowed"
                >
                  {assigning
                    ? "Adding..."
                    : assignableSelectedPlayerIds.length > 1
                      ? `Add ${assignableSelectedPlayerIds.length} to roster`
                      : "Add to roster"}
                </button>
              </div>
            </form>
            ) : null}

            {/* The search and the way to create a missing player, on one row. */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              {/* One box for both: type a name to search, or paste a list of
                  names (one per line, or separated by commas) to match them all. */}
              <Field
                className="min-w-0 flex-1"
                label="Search players"
                htmlFor="assign-player-search"
                hint="Type a name, jersey or gender, or paste a list of names."
              >
                <Textarea
                  id="assign-player-search"
                  rows={3}
                  placeholder="Search, or paste a list of names"
                  value={assignPlayerFilter}
                  onChange={(event) => setAssignPlayerFilter(event.target.value)}
                  className="resize-none"
                  disabled={!selectedEventId || !selectedTeamId}
                />
              </Field>
              <button
                type="button"
                onClick={openPlayerEditor}
                className="sc-button is-ghost shrink-0"
              >
                Create/Update player
              </button>
            </div>

            {isPastedList ? (
              listSearched ? (
                <BulkRosterResults
                  entries={pastedNames}
                  playerDirectory={playerDirectory}
                  rosteredTeamOf={rosteredTeamOf}
                  selectedIds={selectedAssignPlayerIds}
                  onToggle={toggleAssignPlayer}
                  onSelectMany={(picks) => selectAssignPlayers(picks.map((pick) => pick.playerId))}
                  onCreatePlayer={openPlayerEditorWithName}
                />
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="sc-button"
                    onClick={() => setSearchedListText(assignPlayerFilter)}
                    disabled={!selectedEventId || !selectedTeamId || rosterLoading}
                  >
                    {`Search list (${pastedNames.length} names)`}
                  </button>
                  <button type="button" className="sc-button is-ghost" onClick={() => setAssignPlayerFilter("")}>
                    Clear
                  </button>
                </div>
              )
            ) : (
            <div className="space-y-1">
              {!selectedEventId || !selectedTeamId ? (
                <p className="text-xs text-ink-muted">Select an event and team first.</p>
              ) : rosterLoading ? (
                <p className="text-xs text-ink-muted">Loading roster players...</p>
              ) : playerDirectory.length === 0 ? (
                <p className="text-xs text-ink-muted">No players in directory yet.</p>
              ) : !assignPlayerFilter.trim() ? (
                <p className="text-xs text-ink-muted">Start typing to search available players.</p>
              ) : assignPlayerOptions.length === 0 ? (
                <p className="text-xs text-ink-muted">
                  No players match your search.
                </p>
              ) : (
                <ul className="divide-y divide-border">
                  {assignPlayerOptions.map((player) => {
                    const isAssigned = rosterPlayerIds.has(player.id);
                    const isSelected = selectedAssignPlayerIds.includes(player.id);

                    return (
                      <li
                        key={`assign-${player.id}`}
                        className={`flex items-center justify-between gap-2 py-2 ${
                          isAssigned ? "bg-surface-muted/50 text-ink-muted" : ""
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2 text-sm">
                          {isAssigned ? (
                            <span
                              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-accent/70 bg-accent/15 text-accent"
                              title="Already assigned"
                            >
                              <CheckIcon />
                            </span>
                          ) : (
                            <span className="h-5 w-5 shrink-0" aria-hidden="true" />
                          )}
                          <div className="min-w-0">
                            <p className={`truncate font-semibold ${isAssigned ? "text-ink-muted" : "text-ink"}`}>
                              {formatPlayerLabel(player)}
                            </p>
                            <p className="truncate text-xs text-ink-muted">
                              {player.has_birthday ? "DOB on file" : "DOB unknown"} - {player.gender_code || "-"}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => toggleAssignPlayer(player.id)}
                          className={`sc-button text-xs ${isSelected ? "" : "is-ghost"} ${
                            isAssigned ? "cursor-not-allowed opacity-45 hover:text-ink-muted" : ""
                          }`}
                          aria-pressed={isSelected}
                          disabled={isAssigned}
                        >
                          {isSelected ? "Selected" : "Select"}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            )}
          </section>

          <section className="space-y-3 border-t border-border-strong pt-5 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto lg:border-t-0 lg:pt-0">
            <h3 className="text-base font-semibold text-ink">
              Roster{sortedRosterEntries.length ? ` (${sortedRosterEntries.length})` : ""}
            </h3>
            {rosterLoading ? (
              <p className="text-sm text-ink-muted">Loading roster...</p>
            ) : sortedRosterEntries.length === 0 ? (
              <p className="text-sm text-ink-muted">
                {selectedTeamId
                  ? "No roster entries for this filter yet."
                  : "Select an event and team to view its roster."}
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {sortedRosterEntries.map((entry, index) => {
                  const isEditing = editingRosterEntryId === entry.id;
                  const playerName = entry.player?.name || "Unnamed player";

                  return (
                    <li key={entry.id} className="py-1.5 text-sm">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="w-5 shrink-0 text-right text-xs font-semibold tabular-nums text-ink-muted">
                            {index + 1}
                          </span>
                          <p className="flex min-w-0 flex-nowrap items-center gap-1.5 font-semibold text-ink">
                            {getRosterRoleTags(entry).length > 0 ? (
                              <span className="flex flex-nowrap gap-1">
                                {getRosterRoleTags(entry).map((tag) => (
                                  <span
                                    key={`${entry.id}-${tag.label}`}
                                    title={tag.title}
                                    className="inline-flex items-center rounded-full border px-1.5 text-xs font-semibold uppercase leading-[1.35] tracking-wide"
                                    style={{
                                      background: "var(--sc-accent)",
                                      color: "var(--sc-button-ink)",
                                      borderColor: "var(--sc-accent-strong)",
                                    }}
                                  >
                                    {tag.label}
                                  </span>
                                ))}
                              </span>
                            ) : null}
                            <span className="min-w-0 truncate">{playerName}</span>
                            {entry.player?.jersey_number != null ? (
                              <span className="text-xs font-medium text-ink-muted">
                                #{entry.player.jersey_number}
                              </span>
                            ) : null}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setEditingRosterEntryId(isEditing ? "" : entry.id)}
                          className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border transition ${
                            isEditing
                              ? "border-accent bg-accent text-[var(--sc-button-ink)]"
                              : "border-border bg-surface text-ink-muted hover:border-accent hover:text-ink"
                          }`}
                          aria-expanded={isEditing}
                          aria-label={`Edit roster controls for ${playerName}`}
                          title="Edit roster entry"
                        >
                          <EditIcon />
                        </button>
                      </div>

                      {isEditing ? (
                        <div className="mb-1.5 mt-1.5 flex flex-col gap-2 pl-7 text-xs sm:flex-row sm:items-center sm:justify-end">
                          <Select
                            className="is-compact sm:w-48"
                            value={entry.is_captain ? "captain" : entry.is_spirit_captain ? "spirit" : ""}
                            onChange={(event) => handleUpdateCaptain(entry.id, event.target.value || null)}
                            aria-label={`Captain role for ${playerName}`}
                          >
                            <option value="">None</option>
                            <option value="captain">Captain</option>
                            <option value="spirit">Spirit captain</option>
                          </Select>
                          <button
                            type="button"
                            onClick={() => handleRemoveRosterEntry(entry.id)}
                            className="sc-button is-danger text-xs"
                          >
                            Remove
                          </button>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          </div>
        </section>

      {playerEditorOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/55 px-3 py-4 backdrop-blur-[2px] sm:py-6"
          role="dialog"
          aria-modal="true"
          aria-label="Create/Update players"
          onClick={closePlayerEditor}
        >
          <section
            className="w-full max-w-5xl rounded-xl border border-border/80 border-l-4 border-l-accent bg-surface-muted p-3 text-ink shadow-strong sm:p-4"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mb-4 flex items-start justify-between gap-3 border-b border-border-strong pb-3">
              <SectionHeader
                title="Create/Update players"
                description="Create new players or Edit rostered players"
              />
              <button
                type="button"
                onClick={closePlayerEditor}
                className="sc-button is-ghost shrink-0 text-xs"
              >
                Close
              </button>
            </div>

            <div className="space-y-5 sm:space-y-6">
              <section className="space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold uppercase tracking-wide text-ink-muted">Existing players</h3>
                  <span className="text-xs text-ink-muted">{playerDirectory.length} total</span>
                </div>

                <div className="space-y-1">
                  <p className="text-sm font-semibold text-ink">Possible duplicates</p>
                  {playerDirectory.length === 0 ? (
                    <p className="text-xs text-ink-muted">
                      No players yet. Use the form to add your first athlete.
                    </p>
                  ) : !hasExistingPlayerLookupInput ? (
                    <p className="text-xs text-ink-muted">
                      Start typing in Player name to find existing players.
                    </p>
                  ) : playerOptions.length === 0 ? (
                    <p className="text-xs text-ink-muted">
                      No players match the current player name.
                    </p>
                  ) : (
                    <ul className="divide-y divide-border">
                      {playerOptions.map((entry) => {
                        const isAssigned = rosterPlayerIds.has(entry.player.id);

                        return (
                          <li
                            key={`dup-${entry.player.id}`}
                            className={`flex items-center justify-between gap-2 py-1.5 ${
                              isAssigned ? "bg-surface-muted/50 text-ink-muted" : ""
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2 text-xs">
                              {isAssigned ? (
                                <span
                                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-accent/70 bg-accent/15 text-accent"
                                  title="Already assigned"
                                >
                                  <CheckIcon />
                                </span>
                              ) : (
                                <span className="h-5 w-5 shrink-0" aria-hidden="true" />
                              )}
                              <div className="min-w-0">
                                <p className={`truncate font-semibold ${isAssigned ? "text-ink-muted" : "text-ink"}`}>
                                  {formatPlayerLabel(entry.player)}
                                </p>
                                <p className="truncate text-ink-muted">
                                  {entry.player.has_birthday ? "DOB on file" : "DOB unknown"} -{" "}
                                  {entry.player.gender_code || "-"}
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleSelectPlayer(entry.player)}
                              className="sc-button is-ghost text-xs"
                            >
                              Load
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </section>

              <form className="space-y-3 border-t border-border-strong pt-4 sm:space-y-4 sm:pt-5" onSubmit={handlePlayerSubmit}>
                {playerForm.id ? (
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  {playerForm.id ? (
                    <span className="min-w-0 text-ink">
                      Editing{" "}
                      <span className="font-semibold">
                        {playerForm.name.trim() || "existing player"}
                      </span>
                      . Saving will update this player&apos;s details.
                    </span>
                  ) : null}
                </div>
                ) : null}

                <div className="grid gap-3 sm:gap-4 md:grid-cols-2">
                  <Field label="Player name" htmlFor="player-name">
                    <Input
                      id="player-name"
                      type="text"
                      value={playerForm.name}
                      onChange={(event) => handlePlayerFieldChange("name", event.target.value)}
                      required
                    />
                  </Field>
                  <Field label="Birthday" htmlFor="player-birthday" hint={birthdayFieldHint}>
                    <Input
                      id="player-birthday"
                      type="date"
                      value={playerForm.birthday}
                      onChange={(event) => handlePlayerFieldChange("birthday", event.target.value)}
                      required={!(playerForm.id && playerForm.has_birthday)}
                    />
                  </Field>
                  <div className="grid grid-cols-2 gap-3 md:col-span-2 md:gap-4">
                    <Field label="Gender code" htmlFor="player-gender">
                      <Select
                        id="player-gender"
                        value={playerForm.gender_code}
                        onChange={(event) => handlePlayerFieldChange("gender_code", event.target.value)}
                        required
                      >
                        <option value="">Select</option>
                        <option value="M">M</option>
                        <option value="F">F</option>
                      </Select>
                    </Field>
                    <Field label="Jersey # (optional)" htmlFor="player-jersey">
                      <Input
                        id="player-jersey"
                        type="number"
                        value={playerForm.jersey_number}
                        onChange={(event) => handlePlayerFieldChange("jersey_number", event.target.value)}
                        min="0"
                      />
                    </Field>
                  </div>
                </div>

                {playerAlert && (
                  <div className={`sc-alert ${playerAlert.tone === "error" ? "is-error" : "is-success"}`}>
                    {playerAlert.message}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                  <button type="submit" disabled={playerSaving} className="sc-button disabled:cursor-not-allowed">
                    {playerSaving ? "Saving..." : playerForm.id ? "Update player" : "Add player"}
                  </button>
                  <button type="button" onClick={resetPlayerForm} className="sc-button is-ghost">
                    Clear form
                  </button>
                </div>

                {duplicateBanner && (
                  <div
                    className={[
                      "rounded-xl border px-3 py-2 text-sm font-medium",
                      duplicateBanner.tone === "danger"
                        ? "border-red-500/50 bg-red-500/10 text-red-200"
                        : "border-yellow-400/50 bg-yellow-400/10 text-yellow-100",
                    ].join(" ")}
                  >
                    {duplicateBanner.message}
                  </div>
                )}
              </form>
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}
