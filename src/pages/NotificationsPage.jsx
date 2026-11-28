import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import {
  getDivisions,
  getDivisionsByEvent,
  getEventsList,
  getEventsByIds,
} from "../services/leagueService";
import { getMatchesByEvent, getMatchesByIds } from "../services/matchService";
import { getPlayerDirectory, getPlayersByIds } from "../services/playerService";
import { getAllTeams, getTeamsByIds } from "../services/teamService";
import { getRecentLiveEvents } from "../services/liveEventService";
import { supabase } from "../services/supabaseClient";
import {
  deleteSubscriptionById,
  getSubscriptions,
  upsertSubscription,
} from "../services/subscriptionService";
import { Panel, SectionHeader, SectionShell, Chip, Field, Input, Select } from "../components/ui/primitives";
import { MATCH_STATUS } from "../constants/statusCodes";
import { isIOSDevice, isStandaloneApp } from "../utils/installEnvironment";
import {
  TARGET_TYPE_OPTIONS,
  getDefaultTopics,
  getTopicOptions,
  isTopicOptionSelected,
  resolveStoredTopics,
  toggleTopicOption,
  topicMatchesEventCode,
  topicsForTarget,
} from "../constants/notificationTopics";
import { matchPath } from "../utils/links";

// Topic vocabulary lives in ../constants/notificationTopics so the UI, the
// Edge Function and the fallback script agree on what a topic delivers.

// Only events and matches that can still send a notification are offered.
// `initialized` is a match set up in the console moments before kick-off;
// leaving it out would hide a match during exactly the minute people look for it.
const FOLLOWABLE_EVENT_STATUSES = [MATCH_STATUS.SCHEDULED, MATCH_STATUS.LIVE];

// The browser's permission state in words ("default" means not asked yet).
const PUSH_PERMISSION_WORDS = { granted: "Allowed", denied: "Blocked", default: "Off" };
const FOLLOWABLE_MATCH_STATUSES = [
  MATCH_STATUS.SCHEDULED,
  MATCH_STATUS.INITIALIZED,
  MATCH_STATUS.LIVE,
  MATCH_STATUS.HALFTIME,
];

// Status codes are compared lowercased: a legacy `Initialized` row still counts.
function filterFollowable(rows, statuses) {
  const allowed = new Set(statuses.map((status) => status.toLowerCase()));
  return (rows || []).filter((row) =>
    allowed.has(String(row?.status ?? "").trim().toLowerCase()),
  );
}

const supportsPush = () =>
  typeof window !== "undefined" &&
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

const loadPushClient = () => import("../pwa/pushClient");

function uniqueTopics(topics) {
  return Array.from(
    new Set(
      (topics || [])
        .filter((value) => typeof value === "string")
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean),
    ),
  );
}

function getEventDataValue(data, ...keys) {
  if (!data) return "";
  for (const key of keys) {
    if (key in data && data[key]) {
      return String(data[key]);
    }
  }
  return "";
}

function formatPlayerLabel(player) {
  if (!player) return "Unknown player";
  const name = player.name || player.full_name || player.short_name || "Unknown player";
  const jerseyNumber = player.jersey_number ?? player.jerseyNumber ?? null;
  if (typeof jerseyNumber === "number") {
    return `${name} #${jerseyNumber}`;
  }
  return name;
}

function topicMatchesEventType(topic, eventType) {
  return topicMatchesEventCode(topic, eventType);
}

// `scope` is the event's match ({ eventId, divisionId, teamIds }). A live_events
// row only names the acting team and carries no event/division ids, so team,
// event and division follows are resolved through the match - the same way
// the dispatcher resolves them.
function eventMatchesSubscription(event, subscription, scope) {
  if (!subscription?.target_type || !subscription?.target_id) return false;
  const type = String(subscription.target_type).toLowerCase();
  const targetId = String(subscription.target_id);
  const data = event?.data && typeof event.data === "object" ? event.data : {};

  const equalsTarget = (value) => {
    if (value == null) return false;
    return String(value) === targetId;
  };

  let matches = false;
  switch (type) {
    case "match":
      matches = equalsTarget(event.match_id);
      break;
    case "team":
      matches =
        equalsTarget(event.team_id) ||
        equalsTarget(getEventDataValue(data, "team_id", "teamId", "team")) ||
        Boolean(scope?.teamIds?.some(equalsTarget));
      break;
    case "player":
      matches =
        equalsTarget(event.player_id) ||
        equalsTarget(event.secondary_player_id) ||
        equalsTarget(getEventDataValue(data, "player_id", "playerId", "player")) ||
        equalsTarget(getEventDataValue(data, "secondary_player_id", "secondaryPlayerId", "secondaryPlayer"));
      break;
    case "event":
      matches =
        equalsTarget(getEventDataValue(data, "event_id", "eventId")) || equalsTarget(scope?.eventId);
      break;
    case "division":
      matches =
        equalsTarget(getEventDataValue(data, "division_id", "divisionId")) ||
        equalsTarget(scope?.divisionId);
      break;
    default:
      if (Array.isArray(data.targets)) {
        matches = data.targets.some((target) => {
          if (!target || typeof target !== "object") return false;
          const entry = target;
          return (
            String(entry.type || "").toLowerCase() === type &&
            equalsTarget(entry.id)
          );
        });
      }
      break;
  }

  if (!matches) return false;
  const topics = Array.isArray(subscription.topics) ? subscription.topics : [];
  if (!topics.length) return true;
  const eventType = String(event.event_type || "").toLowerCase();
  return topics.some((topic) => topicMatchesEventType(topic, eventType));
}

export default function NotificationsPage() {
  const [searchParams] = useSearchParams();
  const { session, loading: authLoading } = useAuth();
  const profileId = session?.user?.id ?? null;

  const [subscriptions, setSubscriptions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);

  const [targetType, setTargetType] = useState(TARGET_TYPE_OPTIONS[0].value);
  const [targetId, setTargetId] = useState("");
  const [matchEventId, setMatchEventId] = useState("");
  const [matchDivisionId, setMatchDivisionId] = useState("");
  const [matchEvents, setMatchEvents] = useState([]);
  const [matchDivisions, setMatchDivisions] = useState([]);
  // Optional narrowing of an event follow; when set, the follow is saved as a
  // division follow instead.
  const [eventDivisionId, setEventDivisionId] = useState("");
  const [eventDivisions, setEventDivisions] = useState([]);
  const [selectedTopics, setSelectedTopics] = useState(() =>
    getDefaultTopics(TARGET_TYPE_OPTIONS[0].value),
  );
  const [topicEdits, setTopicEdits] = useState({});
  const [choices, setChoices] = useState([]);
  const [choiceLoading, setChoiceLoading] = useState(false);
  const [choiceSearch, setChoiceSearch] = useState("");
  const [targetLabels, setTargetLabels] = useState({});
  const [recentNotifications, setRecentNotifications] = useState([]);
  const [recentLoading, setRecentLoading] = useState(false);
  const [recentError, setRecentError] = useState(null);
  const [pushState, setPushState] = useState(() => ({
    supported: supportsPush(),
    permission:
      typeof window !== "undefined" && "Notification" in window ? Notification.permission : "default",
    enabled: false,
    needsRelink: false,
    busy: false,
    error: null,
  }));
  const topicOptions = useMemo(() => getTopicOptions(targetType), [targetType]);
  // matchEvents stays unfiltered: it also names the events of existing follows.
  const followableEvents = useMemo(
    () => filterFollowable(matchEvents, FOLLOWABLE_EVENT_STATUSES),
    [matchEvents],
  );
  const liveEventsChannelRef = useRef(null);
  const prefillAppliedRef = useRef(false);
  // match id -> { eventId, divisionId, teamIds }, or null when the match is gone.
  const matchScopesRef = useRef(new Map());

  const loadMatchScopes = useCallback(async (matchIds) => {
    const scopes = matchScopesRef.current;
    const missing = Array.from(new Set((matchIds || []).filter((id) => id && !scopes.has(id))));
    if (missing.length) {
      try {
        const rows = await getMatchesByIds(missing);
        (rows || []).forEach((row) => {
          scopes.set(row.id, {
            eventId: row.event_id ?? null,
            divisionId: row.division_id ?? null,
            teamIds: [row.team_a?.id, row.team_b?.id].filter(Boolean),
          });
        });
        missing.forEach((id) => {
          if (!scopes.has(id)) scopes.set(id, null);
        });
      } catch (err) {
        // Without scopes, team/event/division follows fall back to the ids on
        // the row itself; the list is still usable.
        console.error("[Notifications] Failed to load match scopes", err);
      }
    }
    return scopes;
  }, []);

  useEffect(() => {
    if (prefillAppliedRef.current) return;
    const typeParam = searchParams.get("targetType");
    const idParam = searchParams.get("targetId");
    if (!typeParam || !idParam) return;
    const normalizedType = String(typeParam).toLowerCase();
    const validType = TARGET_TYPE_OPTIONS.some((option) => option.value === normalizedType);
    if (!validType) return;
    setTargetType(normalizedType);
    setSelectedTopics(getDefaultTopics(normalizedType));
    setTargetId(idParam);
    setChoiceSearch(idParam);
    prefillAppliedRef.current = true;
  }, [searchParams]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getEventsList(200), getDivisions(200)])
      .then(([events, divisions]) => {
        if (cancelled) return;
        setMatchEvents(events || []);
        setMatchDivisions(divisions || []);
      })
      .catch((err) => {
        console.error("[Notifications] Failed to load match filters", err);
        if (cancelled) return;
        setMatchEvents([]);
        setMatchDivisions([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!profileId) {
      setSubscriptions([]);
      setLoading(false);
      return;
    }

    let ignore = false;
    setLoading(true);
    setError(null);
    getSubscriptions(profileId)
      .then((rows) => {
        if (!ignore) setSubscriptions(rows);
      })
      .catch((err) => {
        if (!ignore) setError(err.message || "Unable to load subscriptions.");
      })
      .finally(() => {
        if (!ignore) setLoading(false);
      });

    return () => {
      ignore = true;
    };
  }, [profileId]);

  const eventIdForDivisions = targetType === "event" ? targetId : "";
  useEffect(() => {
    setEventDivisionId("");
    if (!eventIdForDivisions) {
      setEventDivisions([]);
      return undefined;
    }
    let cancelled = false;
    getDivisionsByEvent(eventIdForDivisions)
      .then((rows) => {
        if (!cancelled) setEventDivisions(rows || []);
      })
      .catch((err) => {
        console.error("[Notifications] Failed to load event divisions", err);
        if (!cancelled) setEventDivisions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [eventIdForDivisions]);

  const formatMatchChoiceLabel = useCallback((match) => {
    if (!match) return "";
    const teamA = match.team_a?.name || match.team_a?.short_name || "TBC";
    const teamB = match.team_b?.name || match.team_b?.short_name || "TBC";
    return `${teamA} vs ${teamB}`;
  }, []);

  const choiceDisplayLabel = useCallback(
    (item) => {
      if (!item) return "";
      if (targetType === "match") {
        return formatMatchChoiceLabel(item);
      }
      if (targetType === "player") {
        return formatPlayerLabel(item);
      }
      return item.name || item.full_name || item.short_name || "";
    },
    [formatMatchChoiceLabel, targetType],
  );

  useEffect(() => {
    let cancelled = false;
    const loadChoices = async () => {
      setChoiceLoading(true);
      try {
        let rows = [];
        if (targetType === "event") {
          rows = filterFollowable(await getEventsList(200), FOLLOWABLE_EVENT_STATUSES);
        } else if (targetType === "match") {
          rows = matchEventId
            ? filterFollowable(
                await getMatchesByEvent(matchEventId, null, { includeFinished: false }),
                FOLLOWABLE_MATCH_STATUSES,
              )
            : [];
        } else if (targetType === "team") {
          rows = await getAllTeams(200);
        } else if (targetType === "player") {
          rows = await getPlayerDirectory();
        }
        if (!cancelled) {
          const nextRows = rows || [];
          setChoices(nextRows);
          if (nextRows.length) {
            setTargetLabels((prev) => {
              const next = { ...prev };
              nextRows.forEach((row) => {
                const label = choiceDisplayLabel(row) || `Unknown ${targetType}`;
                next[`${targetType}:${row.id}`] = label;
              });
              return next;
            });
          }
        }
      } catch (err) {
        console.error("[Notifications] Failed to load selectable targets", err);
        if (!cancelled) {
          setChoices([]);
        }
      } finally {
        if (!cancelled) {
          setChoiceLoading(false);
        }
      }
    };
    loadChoices();
    return () => {
      cancelled = true;
    };
  }, [choiceDisplayLabel, matchEventId, targetType]);

  useEffect(() => {
    const missingEventIds = subscriptions
      .filter((sub) => sub.target_type === "event")
      .map((sub) => sub.target_id)
      .filter((id) => id && !targetLabels[`event:${id}`]);
    if (!missingEventIds.length) return undefined;
    let ignore = false;
    getEventsByIds(missingEventIds)
      .then((rows) => {
        if (ignore || !rows?.length) return;
        setTargetLabels((prev) => {
          const next = { ...prev };
          rows.forEach((row) => {
            next[`event:${row.id}`] = row.name || "Unknown event";
          });
          return next;
        });
      })
      .catch((err) => {
        console.error("[Notifications] Failed to load event labels", err);
      });
    return () => {
      ignore = true;
    };
  }, [subscriptions, targetLabels]);

  useEffect(() => {
    const missingPlayerIds = subscriptions
      .filter((sub) => sub.target_type === "player")
      .map((sub) => sub.target_id)
      .filter((id) => id && !targetLabels[`player:${id}`]);
    if (!missingPlayerIds.length) return undefined;
    let ignore = false;
    getPlayersByIds(missingPlayerIds)
      .then((rows) => {
        if (ignore || !rows?.length) return;
        setTargetLabels((prev) => {
          const next = { ...prev };
          rows.forEach((row) => {
            next[`player:${row.id}`] = formatPlayerLabel(row);
          });
          return next;
        });
      })
      .catch((err) => {
        console.error("[Notifications] Failed to load player labels", err);
      });
    return () => {
      ignore = true;
    };
  }, [subscriptions, targetLabels]);

  useEffect(() => {
    const missingTeamIds = subscriptions
      .filter((sub) => sub.target_type === "team")
      .map((sub) => sub.target_id)
      .filter((id) => id && !targetLabels[`team:${id}`]);
    if (!missingTeamIds.length) return undefined;
    let ignore = false;
    getTeamsByIds(missingTeamIds)
      .then((rows) => {
        if (ignore || !rows?.length) return;
        setTargetLabels((prev) => {
          const next = { ...prev };
          rows.forEach((row) => {
            next[`team:${row.id}`] = row.name || row.short_name || "Unknown team";
          });
          return next;
        });
      })
      .catch((err) => {
        console.error("[Notifications] Failed to load team labels", err);
      });
    return () => {
      ignore = true;
    };
  }, [subscriptions, targetLabels]);

  useEffect(() => {
    const missingMatchIds = subscriptions
      .filter((sub) => sub.target_type === "match")
      .map((sub) => sub.target_id)
      .filter((id) => id && !targetLabels[`match:${id}`]);
    if (!missingMatchIds.length) return undefined;
    let ignore = false;
    getMatchesByIds(missingMatchIds)
      .then((rows) => {
        if (ignore || !rows?.length) return;
        setTargetLabels((prev) => {
          const next = { ...prev };
          rows.forEach((row) => {
            next[`match:${row.id}`] = formatMatchChoiceLabel(row) || "Unknown match";
          });
          return next;
        });
      })
      .catch((err) => {
        console.error("[Notifications] Failed to load match labels", err);
      });
    return () => {
      ignore = true;
    };
  }, [formatMatchChoiceLabel, subscriptions, targetLabels]);

  useEffect(() => {
    const missingDivisionIds = subscriptions
      .filter((sub) => sub.target_type === "division")
      .map((sub) => sub.target_id)
      .filter((id) => id && !targetLabels[`division:${id}`]);
    if (!missingDivisionIds.length || !matchDivisions.length) return;
    setTargetLabels((prev) => {
      const next = { ...prev };
      missingDivisionIds.forEach((id) => {
        const division = matchDivisions.find((item) => String(item.id) === String(id));
        if (division) {
          // A division follow is shown as part of its event.
          const eventItem = matchEvents.find((item) => String(item.id) === String(division.event_id));
          const divisionName = division.name || "Unknown division";
          next[`division:${id}`] = eventItem?.name ? `${eventItem.name} · ${divisionName}` : divisionName;
        }
      });
      return next;
    });
  }, [matchDivisions, matchEvents, subscriptions, targetLabels]);

  useEffect(() => {
    if (!pushState.supported) return undefined;
    let ignore = false;
    const syncSubscription = async () => {
      try {
        const { getPushStatus } = await loadPushClient();
        const status = await getPushStatus(profileId);
        if (ignore) return;
        setPushState((prev) => ({
          ...prev,
          enabled: status.enabled,
          // A browser subscription that is bound to an old key or has no server
          // row looks "on" to the browser but can never receive a push.
          needsRelink: status.browserSubscribed && !status.enabled && status.permission === "granted",
          permission: status.permission,
        }));
      } catch {
        if (ignore) return;
        setPushState((prev) => ({ ...prev, enabled: false }));
      }
    };
    void syncSubscription();
    const handleMessage = (event) => {
      if (event.data?.type === "PUSH_SUBSCRIPTION_CHANGED") {
        void syncSubscription();
      }
    };
    navigator.serviceWorker?.addEventListener("message", handleMessage);
    return () => {
      ignore = true;
      navigator.serviceWorker?.removeEventListener("message", handleMessage);
    };
  }, [pushState.supported, profileId]);

  useEffect(() => {
    if (!profileId) {
      setRecentNotifications([]);
      setRecentLoading(false);
      setRecentError(null);
      return;
    }
    if (!subscriptions.length) {
      setRecentNotifications([]);
      setRecentLoading(false);
      setRecentError(null);
      return;
    }
    let cancelled = false;
    setRecentLoading(true);
    setRecentError(null);
    getRecentLiveEvents(50)
      .then(async (events) => {
        const rows = events || [];
        const scopes = await loadMatchScopes(rows.map((event) => event.match_id));
        if (cancelled) return;
        const filtered = rows.filter((event) =>
          subscriptions.some((sub) => eventMatchesSubscription(event, sub, scopes.get(event.match_id))),
        );
        setRecentNotifications(filtered.slice(0, 5));
      })
      .catch((err) => {
        if (cancelled) return;
        setRecentError(err.message || "Unable to load recent notifications.");
      })
      .finally(() => {
        if (!cancelled) setRecentLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadMatchScopes, profileId, subscriptions]);

  const isLoggedOut = !authLoading && !profileId;

  function toggleTopic(option) {
    setSelectedTopics((prev) => toggleTopicOption(option, prev));
  }

  // An empty topic list means "everything" to the dispatcher, so unticking
  // every box must not be allowed to save as a follow-all.
  function topicsOrThrow(type, topics) {
    const resolved = uniqueTopics(topicsForTarget(type, topics));
    if (!resolved.length) {
      throw new Error("Pick at least one notification type.");
    }
    return resolved;
  }

  const filteredChoices = useMemo(() => {
    const scopedChoices =
      targetType === "match" && matchDivisionId
        ? choices.filter((item) => String(item.division_id || "") === String(matchDivisionId))
        : choices;

    if (!choiceSearch.trim()) return scopedChoices;
    const text = choiceSearch.toLowerCase();
    return scopedChoices.filter((item) => {
      const haystack = [
        item.name,
        item.full_name,
        item.short_name,
        item.location,
        item.level,
        item.type,
        item.start_time,
        item.id,
        item.event?.name,
        formatMatchChoiceLabel(item),
      ]
        .filter(Boolean)
        .map((value) => String(value).toLowerCase());
      return haystack.some((entry) => entry.includes(text));
    });
  }, [choiceSearch, choices, formatMatchChoiceLabel, matchDivisionId, targetType]);

  const matchDivisionOptions = useMemo(() => {
    const divisionIds = new Set(
      choices
        .map((match) => match?.division_id)
        .filter((id) => id !== null && id !== undefined)
        .map(String),
    );
    if (divisionIds.size === 0) return [];
    return matchDivisions.filter((division) => divisionIds.has(String(division.id)));
  }, [choices, matchDivisions]);

  useEffect(() => {
    if (targetType !== "match" || !matchDivisionId) return;
    const stillAvailable = matchDivisionOptions.some((division) => String(division.id) === String(matchDivisionId));
    if (!stillAvailable) {
      setMatchDivisionId("");
    }
  }, [matchDivisionId, matchDivisionOptions, targetType]);

  async function handleCreateSubscription(event) {
    event.preventDefault();
    if (!profileId) {
      setError("You must be signed in to manage notifications.");
      return;
    }
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const trimmedId = targetId.trim();
      if (!trimmedId) {
        throw new Error("Target ID is required.");
      }
      const narrowedToDivision = targetType === "event" && Boolean(eventDivisionId);
      const saveType = narrowedToDivision ? "division" : targetType;
      const topics = topicsOrThrow(saveType, selectedTopics);
      await upsertSubscription({
        profileId,
        targetType: saveType,
        targetId: narrowedToDivision ? eventDivisionId : trimmedId,
        topics,
      });
      setSuccess("Follow preferences saved.");
      setTargetId("");
      setSelectedTopics(getDefaultTopics(targetType));
      const rows = await getSubscriptions(profileId);
      setSubscriptions(rows);
    } catch (err) {
      setError(err.message || "Unable to save subscription.");
    } finally {
      setSaving(false);
    }
  }

  async function handleUpdateTopics(sub) {
    if (!profileId) return;
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const edited = topicEdits[sub.id] ?? resolveStoredTopics(sub.target_type, sub.topics);
      const topics = topicsOrThrow(sub.target_type, edited);
      await upsertSubscription({
        profileId,
        targetType: sub.target_type,
        targetId: sub.target_id,
        topics,
      });
      setTopicEdits((prev) => {
        const next = { ...prev };
        delete next[sub.id];
        return next;
      });
      setSuccess("Topics updated.");
      const rows = await getSubscriptions(profileId);
      setSubscriptions(rows);
    } catch (err) {
      setError(err.message || "Unable to update topics.");
    } finally {
      setSaving(false);
    }
  }

  const getSubscriptionLabel = useCallback(
    (type, id) => {
      const label = targetLabels[`${type}:${id}`];
      if (label) return label;
      const shortId = typeof id === "string" && id.length > 8 ? `${id.slice(0, 8)}...` : id;
      return shortId ? `${type} ${shortId}` : `Unknown ${type}`;
    },
    [targetLabels],
  );

  const handleRealtimeLiveEvent = useCallback(
    async (rawEvent) => {
      if (!rawEvent || !subscriptions.length) return;
      const event = normalizeLiveEventRow(rawEvent);
      if (!event) return;
      const scopes = await loadMatchScopes([event.match_id]);
      const matches = subscriptions.some((sub) =>
        eventMatchesSubscription(event, sub, scopes.get(event.match_id)),
      );
      if (!matches) return;
      setRecentNotifications((prev) => {
        const filtered = prev.filter((existing) => existing.id !== event.id);
        return [event, ...filtered].slice(0, 5);
      });
    },
    [loadMatchScopes, subscriptions],
  );

  useEffect(() => {
    if (!profileId || !subscriptions.length) {
      if (liveEventsChannelRef.current) {
        supabase.removeChannel(liveEventsChannelRef.current);
        liveEventsChannelRef.current = null;
      }
      return undefined;
    }
    const channel = supabase.channel(`live_events_notifications:${profileId}`);
    liveEventsChannelRef.current = channel;
    channel
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "live_events" },
        (payload) => {
          if (payload?.new) {
            handleRealtimeLiveEvent(payload.new);
          }
        },
      )
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR") {
          console.error("[Notifications] Realtime channel error for live_events");
        }
      });
    return () => {
      if (liveEventsChannelRef.current) {
        supabase.removeChannel(liveEventsChannelRef.current);
        liveEventsChannelRef.current = null;
      }
    };
  }, [handleRealtimeLiveEvent, profileId, subscriptions.length]);

  async function handleDelete(sub) {
    if (!sub?.id || !profileId) return;
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      await deleteSubscriptionById(sub.id);
      const rows = await getSubscriptions(profileId);
      setSubscriptions(rows);
      setSuccess("Unfollowed.");
    } catch (err) {
      setError(err.message || "Unable to remove subscription.");
    } finally {
      setSaving(false);
    }
  }

  async function handleEnablePush() {
    if (pushState.busy) return;
    setPushState((prev) => ({ ...prev, busy: true, error: null }));
    try {
      if (!profileId) {
        throw new Error("Sign in to enable push notifications.");
      }
      const { ensurePushSubscription } = await loadPushClient();
      await ensurePushSubscription(profileId);
      setPushState((prev) => ({
        ...prev,
        enabled: true,
        needsRelink: false,
        busy: false,
        permission:
          typeof Notification !== "undefined" ? Notification.permission : prev.permission,
      }));
    } catch (err) {
      setPushState((prev) => ({
        ...prev,
        busy: false,
        error: err instanceof Error ? err.message : "Failed to enable push notifications.",
        permission:
          typeof Notification !== "undefined" ? Notification.permission : prev.permission,
      }));
    }
  }

  async function handleDisablePush() {
    if (pushState.busy) return;
    setPushState((prev) => ({ ...prev, busy: true, error: null }));
    try {
      const { disablePushSubscription } = await loadPushClient();
      await disablePushSubscription(profileId || undefined);
      setPushState((prev) => ({
        ...prev,
        enabled: false,
        needsRelink: false,
        busy: false,
      }));
    } catch (err) {
      setPushState((prev) => ({
        ...prev,
        busy: false,
        error: err instanceof Error ? err.message : "Failed to disable push notifications.",
      }));
    }
  }

  return (
    <div className="sc-page">
      <div className="relative z-10">
        <SectionShell as="header" className="pt-4 sm:pt-5">
          <section className="space-y-3 border-b border-border pb-4 sm:pb-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <h1 className="text-2xl font-semibold text-ink sm:text-3xl">Notifications</h1>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <div className="border-l-4 border-l-accent bg-surface-muted/50 px-3 py-2 text-right">
                  <p className="font-semibold uppercase tracking-wide text-ink-muted">Follows</p>
                  <p className="text-xl font-bold text-accent">{loading ? "..." : subscriptions.length}</p>
                </div>
                <div className="border-l-4 border-l-border-strong bg-surface-muted/50 px-3 py-2 text-right">
                  <p className="font-semibold uppercase tracking-wide text-ink-muted">Push</p>
                  <p className="font-semibold text-ink">
                    {pushState.enabled ? "On" : PUSH_PERMISSION_WORDS[pushState.permission] || "Off"}
                  </p>
                </div>
              </div>
            </div>

            <section className="space-y-2">

              {!pushState.supported && isIOSDevice() && !isStandaloneApp() ? (
                // iPhone and iPad give alerts only to the installed app (iOS 16.4+),
                // so a Safari tab is told how to install, not that it is unsupported.
                <div className="space-y-2 border border-border bg-surface-muted/50 px-3 py-2 text-sm text-ink">
                  <p className="font-semibold">Add StallCount to your Home Screen to get alerts</p>
                  <p className="text-ink-muted">
                    On iPhone and iPad, alerts work in the installed app. Tap Share, then Add to Home Screen, then
                    open StallCount from your Home Screen and turn alerts on here.
                  </p>
                </div>
              ) : !pushState.supported ? (
                <div className="border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
                  This browser cannot show alerts. Try Chrome, Edge, Firefox or Safari on a recent version.
                </div>
              ) : pushState.permission === "denied" ? (
                <div className="border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
                  Notifications are blocked in your browser. Update the permission settings and retry.
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleEnablePush}
                    disabled={pushState.busy || pushState.enabled}
                    className="sc-button w-full justify-center text-xs sm:w-auto"
                  >
                    {pushState.busy ? "Working..." : pushState.enabled ? "Enabled" : "Enable push"}
                  </button>
                  {pushState.enabled && (
                    <button
                      type="button"
                      onClick={handleDisablePush}
                      disabled={pushState.busy}
                      className="sc-button is-ghost w-full justify-center text-xs sm:w-auto"
                    >
                      Disable push
                    </button>
                  )}
                </div>
              )}
              {pushState.needsRelink && !pushState.busy && (
                <div className="border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">
                  This device has a notification subscription that is no longer linked to your
                  account. Tap &quot;Enable push&quot; to relink it.
                </div>
              )}
              {pushState.error && (
                <div className="border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
                  {pushState.error}
                </div>
              )}
            </section>
          </section>
        </SectionShell>

        <SectionShell as="main" className="space-y-6 pb-16 pt-4">
        {isLoggedOut && (
          <div className="border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
            Sign in to create or manage your notification subscriptions.
          </div>
        )}

        {error && (
          <div className="border border-rose-400/45 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
            {error}
          </div>
        )}
        {success && (
          <div className="border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-sm text-ink">
            {success}
          </div>
        )}

        <section className="space-y-5 border-b border-border pb-5 sm:pb-7">
          <SectionHeader title="Follow something new" />
          <form className="grid gap-4 lg:grid-cols-[1fr,1fr]" onSubmit={handleCreateSubscription}>
            <div className="space-y-3">
              <Field label="Target type" htmlFor="notifications-target-type">
                <Select
                  id="notifications-target-type"
                  value={targetType}
                  onChange={(e) => {
                    setTargetType(e.target.value);
                    setSelectedTopics(getDefaultTopics(e.target.value));
                    setTargetId("");
                    setChoiceSearch("");
                    if (e.target.value !== "match") {
                      setMatchEventId("");
                      setMatchDivisionId("");
                    }
                  }}
                  disabled={saving || isLoggedOut}
                >
                  {TARGET_TYPE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </Field>

              <div className="space-y-2">
                {targetType === "match" ? (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Event" htmlFor="notifications-match-event">
                      <Select
                        id="notifications-match-event"
                        value={matchEventId}
                        onChange={(e) => {
                          setMatchEventId(e.target.value);
                          setMatchDivisionId("");
                          setTargetId("");
                          setChoiceSearch("");
                        }}
                        disabled={saving || isLoggedOut}
                      >
                        <option value="">Choose an event</option>
                        {followableEvents.map((eventItem) => (
                          <option key={eventItem.id} value={eventItem.id}>
                            {eventItem.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Division" htmlFor="notifications-match-division">
                      <Select
                        id="notifications-match-division"
                        value={matchDivisionId}
                        onChange={(e) => {
                          setMatchDivisionId(e.target.value);
                          setTargetId("");
                          setChoiceSearch("");
                        }}
                        disabled={saving || isLoggedOut || !matchEventId || matchDivisionOptions.length === 0}
                      >
                        <option value="">All divisions</option>
                        {matchDivisionOptions.map((division) => (
                          <option key={division.id} value={division.id}>
                            {division.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>
                ) : null}

                <label className="block text-sm font-semibold text-ink">
                  Pick a {targetType}
                </label>
                <Input
                  type="text"
                  placeholder={targetType === "match" ? "Search listed matches" : "Search by name or location"}
                  value={choiceSearch}
                  onChange={(e) => setChoiceSearch(e.target.value)}
                  disabled={saving || isLoggedOut || (targetType === "match" && !matchEventId)}
                />
                <div className="max-h-56 overflow-auto rounded-2xl border border-border/80 bg-surface-muted">
                  {choiceLoading ? (
                    <p className="px-3 py-2 text-xs text-ink-muted">Loading {targetType}s...</p>
                  ) : targetType === "match" && !matchEventId ? (
                    <p className="px-3 py-2 text-xs text-ink-muted">Choose an event to list matches.</p>
                  ) : filteredChoices.length === 0 ? (
                    <p className="px-3 py-2 text-xs text-ink-muted">
                      {choiceSearch.trim()
                        ? "No results."
                        : targetType === "event"
                          ? "No scheduled or live events right now."
                          : targetType === "match"
                            ? "No scheduled or live matches in this event."
                            : "No results."}
                    </p>
                  ) : (
                    <ul className="divide-y divide-border/60 text-sm">
                      {filteredChoices.map((item) => (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => {
                              setTargetId(item.id);
                              setChoiceSearch(choiceDisplayLabel(item));
                            }}
                              className={`flex w-full items-start justify-between gap-3 px-3 py-2 text-left transition ${
                              targetId === item.id
                                ? "bg-[var(--sc-accent)]/10 text-accent"
                                : "hover:bg-[var(--sc-surface)]/80"
                            }`}
                            disabled={saving || isLoggedOut}
                          >
                            <div>
                              <p className="font-semibold text-ink">
                                {choiceDisplayLabel(item) || `Unknown ${targetType}`}
                              </p>
                              <p className="text-xs text-ink-muted">
                                {item.location ||
                                  item.level ||
                                  item.start_time ||
                                  item.type ||
                                  item.short_name ||
                                  "Details unavailable"}
                              </p>
                            </div>
                              <span className="rounded-full bg-[var(--sc-accent)]/90 px-2 py-0.5 text-xs font-semibold text-accent-ink">
                              Select
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <input type="hidden" value={targetId} required readOnly />
              </div>

              {targetType === "event" && targetId ? (
                <Field label="Division" htmlFor="notifications-event-division">
                  <Select
                    id="notifications-event-division"
                    value={eventDivisionId}
                    onChange={(e) => setEventDivisionId(e.target.value)}
                    disabled={saving || isLoggedOut || eventDivisions.length === 0}
                  >
                    <option value="">Whole event</option>
                    {eventDivisions.map((division) => (
                      <option key={division.id} value={division.id}>
                        {division.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}

            </div>

            <div className="space-y-3">
              <div>
                <p className="text-sm font-semibold text-ink">Topics</p>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {topicOptions.map((topic) => {
                    const checked = isTopicOptionSelected(topic, selectedTopics);
                    return (
                      <label
                        key={topic.key}
                        title={topic.description}
                        className={`flex cursor-pointer items-start gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                          checked
                            ? "border-[var(--sc-accent)]/70 bg-[var(--sc-accent)]/10 text-accent"
                            : "border-border-strong text-ink hover:border-[var(--sc-accent)]/40"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleTopic(topic)}
                          className="mt-0.5 h-4 w-4 shrink-0 rounded border-border-strong bg-surface text-accent focus:ring-0"
                          disabled={saving || isLoggedOut}
                        />
                        <span className="flex flex-col gap-0.5">
                          <span>{topic.label}</span>
                          {topic.description ? (
                            <span className="text-xs font-normal text-ink-muted">
                              {topic.description}
                            </span>
                          ) : null}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <button
                type="submit"
                className="sc-button w-full justify-center disabled:cursor-not-allowed disabled:opacity-60"
                disabled={saving || isLoggedOut}
              >
                {saving ? "Saving..." : "Save subscription"}
              </button>
            </div>
          </form>
        </section>

        <section className="space-y-5 border-b border-border pb-5 sm:pb-7">
          <SectionHeader
            title="Your subscriptions"
            action={<Chip variant="ghost">{loading ? "Loading..." : `${subscriptions.length} tracked`}</Chip>}
          />

          {loading ? (
            <div className="border border-dashed border-border py-6 text-center text-sm text-ink-muted">
              Loading subscriptions...
            </div>
          ) : subscriptions.length === 0 ? (
            <div className="border border-dashed border-border py-6 text-center text-sm text-ink-muted">
              No subscriptions yet. Add one above to start receiving notifications.
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {subscriptions.map((sub) => (
                <Panel key={sub.id} as="article" variant="tinted" className="flex flex-col gap-3 p-4 text-sm">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wide text-accent">
                        {sub.target_type === "division" ? "event · division" : sub.target_type}
                      </p>
                      <p className="break-all font-semibold text-ink">
                        {getSubscriptionLabel(sub.target_type, sub.target_id)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDelete(sub)}
                      disabled={saving}
                      className="sc-button is-ghost whitespace-nowrap border border-rose-400/40 text-xs text-rose-200 hover:border-rose-300 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Unfollow
                    </button>
                  </div>

                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-ink-muted">Topics</p>
                    <div className="flex flex-wrap gap-1.5">
                      {getTopicOptions(sub.target_type).map((option) => {
                        const current =
                          topicEdits[sub.id] ?? resolveStoredTopics(sub.target_type, sub.topics);
                        const checked = isTopicOptionSelected(option, current);
                        return (
                          <label
                            key={option.key}
                            title={option.description}
                            className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition ${
                              checked
                                ? "border-[var(--sc-accent)]/70 bg-[var(--sc-accent)]/10 text-accent"
                                : "border-border-strong text-ink-muted hover:border-[var(--sc-accent)]/40"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setTopicEdits((prev) => ({
                                  ...prev,
                                  [sub.id]: toggleTopicOption(option, current),
                                }))
                              }
                              className="h-3.5 w-3.5 shrink-0 rounded border-border-strong bg-surface text-accent focus:ring-0"
                              disabled={saving}
                            />
                            {option.label}
                          </label>
                        );
                      })}
                    </div>
                    {topicEdits[sub.id] ? (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => handleUpdateTopics(sub)}
                          disabled={saving}
                          className="sc-button text-xs disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          Save topics
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setTopicEdits((prev) => {
                              const next = { ...prev };
                              delete next[sub.id];
                              return next;
                            })
                          }
                          disabled={saving}
                          className="sc-button is-ghost text-xs disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          Reset
                        </button>
                      </div>
                    ) : null}
                  </div>

                  <p className="text-xs text-ink-muted">
                    Created {sub.created_at ? new Date(sub.created_at).toLocaleString() : "recently"}
                  </p>
                </Panel>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-5">
          <SectionHeader
            title="Recent notifications"
            action={<Chip variant="ghost">{recentNotifications.length} shown</Chip>}
          />

          {isLoggedOut ? (
            <div className="text-sm text-ink-muted">
              Sign in and follow something to see recent notifications here.
            </div>
          ) : recentError ? (
            <div className="border border-rose-400/40 bg-rose-500/15 px-3 py-2 text-sm text-rose-200">
              {recentError}
            </div>
          ) : recentLoading ? (
            <div className="border border-dashed border-border py-4 text-center text-sm text-ink-muted">
              Loading recent notifications...
            </div>
          ) : recentNotifications.length === 0 ? (
            <div className="border border-dashed border-border py-4 text-center text-sm text-ink-muted">
              No recent notifications match your current follows.
            </div>
          ) : (
            <div className="grid gap-1 md:grid-cols-2 xl:grid-cols-3">
              {recentNotifications.map((event) => {
                const data = (event.data && typeof event.data === "object" ? event.data : {}) ?? {};
                const matchLabel =
                  (typeof data.target_name === "string" && data.target_name.trim()) ||
                  (typeof data.match_name === "string" && data.match_name.trim()) ||
                  getSubscriptionLabel("match", event.match_id);
                const title =
                  (typeof data.title === "string" && data.title.trim()) ||
                  (matchLabel ? `Update for ${matchLabel}` : event.event_type.replace(/_/g, " ")) ||
                  "Match update";
                const body =
                  (typeof data.body === "string" && data.body.trim()) ||
                  (typeof data.description === "string" && data.description.trim()) ||
                  (matchLabel ? `New activity for ${matchLabel}` : "");
                const createdAt = event.created_at ? new Date(event.created_at).toLocaleString() : "";
                return (
                  <Panel key={event.id} variant="tinted" className="flex h-full items-start gap-2 p-2">
                    <Chip variant="tag" className="mt-0.5 px-2 py-0 text-xs">
                      {event.event_type.replace(/_/g, " ")}
                    </Chip>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-semibold text-ink line-clamp-1">{title}</p>
                        <p className="whitespace-nowrap text-xs text-ink-muted">{createdAt}</p>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs text-ink-muted line-clamp-1">
                          {body || matchLabel || "Update"}
                        </p>
                        {event.match_id && (
                          <Link
                            to={matchPath(event.match_id)}
                            className="sc-button is-ghost text-xs"
                          >
                            Open
                          </Link>
                        )}
                      </div>
                    </div>
                  </Panel>
                );
              })}
            </div>
          )}
        </section>

      </SectionShell>
    </div>
  </div>
);
}

function normalizeLiveEventRow(event) {
  if (!event) return null;
  let data = event.data;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch {
      // leave data as string if parsing fails
    }
  }
  return { ...event, data };
}
