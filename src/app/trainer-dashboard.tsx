"use client";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { ActivityView } from "./dashboard/activity-view";
import { MobileNavigationSheet } from "./mobile-navigation-sheet";
import { ChatView } from "./dashboard/chat-view";
import {
  type Status,
  type TranscriptScrollSnapshot,
} from "./dashboard/contracts";
import { HealthView } from "./dashboard/health-view";
import { MemoryContent } from "./dashboard/memory-content";
import { SettingsView } from "./dashboard/settings-view";
import { useModelSettings } from "./dashboard/use-model-settings";
import { SyncView } from "./dashboard/sync-view";
import { autoSyncStoppedNotice } from "./dashboard/sync-state";
import { useDataUpgradeNotice } from "./dashboard/use-data-upgrade";
import { WeeklyPlanView } from "./dashboard/weekly-plan-view";
import { useWeeklyFeature } from "./dashboard/use-weekly";
import { TrainingPlanView } from "./dashboard/training-plan-view";
import { useActivityFeature } from "./dashboard/use-activity";
import { useChatFeature } from "./dashboard/use-chat";
import { useDataControlsFeature } from "./dashboard/use-data-controls";
import { useHealthFeature } from "./dashboard/use-health";
import { useMemoryFeature } from "./dashboard/use-memory";
import { memoryUpdateNotice } from "./dashboard/memory-presentation";
import { useProfileFeature } from "./dashboard/use-profile";
import { useSyncFeature } from "./dashboard/use-sync";
import { useTrainingPlanFeature } from "./dashboard/use-training-plan";

type DashboardView =
  "plan" | "activities" | "health" | "sync" | "memory" | "settings";

type ViewNavigation = {
  buttonRef: RefObject<HTMLButtonElement | null>;
  shellClass?: string;
  onOpen?: () => void;
  onEntered?: () => void;
  immediateReturnFocus?: boolean;
};

export function TrainerDashboard() {
  const [status, setStatus] = useState<Status>({
    kind: "idle",
    message:
      "Ready. Local trainer is available; verify the connector when needed.",
  });
  const [conversationSelectorExpanded, setConversationSelectorExpanded] =
    useState(false);
  const [openConversationMenuId, setOpenConversationMenuId] = useState<
    string | null
  >(null);
  const [conversationMenuPosition, setConversationMenuPosition] = useState<{
    top: number;
    left: number;
  } | null>(null);
  const [isMainMenuOpen, setIsMainMenuOpen] = useState(false);
  const [activeView, setActiveView] = useState<DashboardView | "chat">("chat");
  const modelSettings = useModelSettings(activeView === "chat");
  const transcriptRef = useRef<HTMLDivElement>(null);
  const shouldAutoScrollRef = useRef(true);
  const forceNextScrollRef = useRef(false);
  const transcriptScrollSnapshotRef = useRef<TranscriptScrollSnapshot | null>(
    null,
  );
  const previousViewRef = useRef<DashboardView | "chat">("chat");
  const viewCloseRef = useRef<HTMLButtonElement>(null);
  const conversationSelectorToggleRef = useRef<HTMLButtonElement>(null);
  const syncLogRef = useRef<HTMLPreElement>(null);
  const messageInputRef = useRef<HTMLTextAreaElement>(null);
  const conversationMenuRef = useRef<HTMLDivElement>(null);
  const mainMenuToggleRef = useRef<HTMLButtonElement>(null);
  const {
    healthDashboardData,
    healthDashboardState,
    loadHealthDashboard,
    healthDashboardError,
    healthRangeEnd,
    healthRangeNotice,
    setHealthRangeEnd,
  } = useHealthFeature();
  const {
    loadProfile,
    isProfileDirty,
    profileSaveState,
    profileSummary,
    profileMessage,
    profileFields,
    updateProfileField,
    profileControlsDisabled,
    saveProfile,
  } = useProfileFeature({ setStatus });
  const {
    loadTrainingPlan,
    trainingPlan,
    trainingPlanMessage,
    trainingPlanStale,
    trainingPlanStaleAfterDays,
    trainingPlanState,
    trainingPlanSaving,
    trainingPlanEditing,
    startTrainingPlanEdit,
    saveTrainingPlan,
    trainingPlanTitleDraft,
    setTrainingPlanTitleDraft,
    trainingPlanMarkdownDraft,
    setTrainingPlanMarkdownDraft,
    cancelTrainingPlanEdit,
  } = useTrainingPlanFeature({ setStatus });
  const weekly = useWeeklyFeature();
  const memoryFeature = useMemoryFeature({
    setStatus,
    onChangeCommitted: (id) => (id ? loadChatHistory(id) : Promise.resolve()),
  });
  const { loadMemories } = memoryFeature;
  const {
    loadActivities,
    activitySearchQuery,
    activitySelectorCollapsed,
    setActivitySelectorCollapsed,
    setActivitySearchQuery,
    activityListMessage,
    handleActivityListScroll,
    activityListState,
    activities,
    selectedActivityId,
    selectActivityDashboard,
    isActivityListLoadingMore,
    activityListNextOffset,
    activityListTotalApprox,
    activityDashboardState,
    activityDashboard,
    terrain,
  } = useActivityFeature({ runInBackground, setStatus });
  const { runAction, deleteData, diagnosticsOpen, setDiagnosticsOpen } =
    useDataControlsFeature({ setStatus });
  const {
    loadImportSummary,
    syncRun,
    isSyncing,
    syncNow,
    summaryKnown,
    technicalOpen,
    setTechnicalOpen,
    cancelSync,
    importSummary,
    refreshSummary,
    athleteBaselineMessage,
    athleteBaseline,
    bodyMetricsMessage,
    bodyMetrics,
    detailGarminId,
    setDetailGarminId,
    backfillDetail,
    refreshDetailCoverage,
    verifyConnection,
  } = useSyncFeature({ setStatus, refreshHealthAfterSync, runAction });
  const {
    loadConversations,
    resolveConversationSelection,
    retryConversationSelection,
    selectionError,
    loadChatHistory,
    cancelConversationRename,
    conversationId,
    chatMessages,
    isChatLoading,
    chatPendingStatus,
    chatNotice,
    chatNoticeCancelled,
    answerMarkers,
    renameTarget,
    renameInputRef,
    conversationRows,
    startNewChat,
    selectConversation,
    startConversationRename,
    deleteConversationById,
    generateConversationTitle,
    titleGeneration,
    saveConversationRename,
    renameTitle,
    renameError,
    setRenameTitle,
    isRenamingConversation,
    historyCursor,
    loadOlderMessages,
    isHistoryLoading,
    message,
    setMessage,
    sendChat,
    canSendChat,
    lastFailedMessage,
    submitChat,
    cancelChat,
    debugTraceMessages,
  } = useChatFeature({
    setStatus,
    rememberTranscriptFollowIntent,
    forceNextScrollRef,
    transcriptRef,
    closeConversationMenu,
    runInBackground,
    loadMemories,
    loadTrainingPlan,
    loadWeekly: () => weekly.refresh(),
    messageInputRef,
  });

  function runInBackground(work: Promise<unknown>): void {
    work.catch(() => {
      setStatus({
        kind: "error",
        message: "Unexpected background action failure. Please retry.",
      });
    });
  }

  const initializeLocalSession = useEffectEvent(() => {
    runInBackground(resolveConversationSelection());
    runInBackground(loadConversations(false));
    runInBackground(loadMemories(false));
    runInBackground(loadProfile("startup"));
    runInBackground(loadTrainingPlan("startup", false));
    runInBackground(loadImportSummary("startup", false));
  });
  const loadConversationHistory = useEffectEvent((id: string | null) => {
    if (id) runInBackground(loadChatHistory(id));
    runInBackground(loadMemories(false, id));
  });
  const views: Record<DashboardView, ViewNavigation> = {
    plan: {
      buttonRef: useRef<HTMLButtonElement>(null),
      shellClass: "training-plan-active",
      onEntered: () => {
        runInBackground(weekly.load("current"));
        runInBackground(loadTrainingPlan("manual", false));
      },
    },
    activities: {
      buttonRef: useRef<HTMLButtonElement>(null),
      shellClass: "activity-dashboard-active",
    },
    health: {
      buttonRef: useRef<HTMLButtonElement>(null),
      shellClass: "health-dashboard-active",
      onOpen: () => {
        if (healthDashboardData === null && healthDashboardState === "idle") {
          runInBackground(loadHealthDashboard());
        }
      },
    },
    sync: {
      buttonRef: useRef<HTMLButtonElement>(null),
      shellClass: "sync-view-active",
    },
    memory: {
      buttonRef: useRef<HTMLButtonElement>(null),
    },
    settings: {
      buttonRef: useRef<HTMLButtonElement>(null),
      immediateReturnFocus: true,
    },
  };
  const shellClass =
    activeView === "chat" ? undefined : views[activeView].shellClass;
  const fullScreenView = Boolean(shellClass);
  const syncVisible = activeView === "sync";
  const activitiesVisible = activeView === "activities";

  const restoreSectionTranscript = useEffectEvent(() => {
    const previousView = previousViewRef.current;
    if (activeView !== "chat" || previousView === "chat") return;
    if (views[previousView].shellClass) {
      restoreTranscriptScrollSnapshot();
    }
  });
  const focusAfterNavigation = useEffectEvent(() => {
    const previousView = previousViewRef.current;
    previousViewRef.current = activeView;
    if (activeView !== "chat") {
      viewCloseRef.current?.focus();
      views[activeView].onEntered?.();
    } else if (
      previousView !== "chat" &&
      !views[previousView].immediateReturnFocus
    ) {
      focusMainNavigationControl(views[previousView].buttonRef);
    }
  });
  const handleDashboardEscape = useEffectEvent(() => {
    if (renameTarget) {
      cancelConversationRename();
      return;
    }
    if (openConversationMenuId) {
      closeConversationMenu();
      return;
    }
    if (isMainMenuOpen) return;
    if (activeView === "memory" && memoryFeature.pendingMemoryDiscard) {
      memoryFeature.resolveMemoryDiscard(false);
      return;
    }
    closeView();
  });
  const reloadActivitySearch = useEffectEvent((query: string) => {
    runInBackground(loadActivities(query));
  });
  useEffect(() => {
    initializeLocalSession();
    const shell = document.querySelector('[aria-label="AI trainer dashboard"]');
    shell?.setAttribute("data-renderer-ready", "true");
    return () => shell?.removeAttribute("data-renderer-ready");
  }, []);
  useEffect(() => {
    loadConversationHistory(conversationId ?? null);
  }, [conversationId]);
  useLayoutEffect(() => {
    if (!forceNextScrollRef.current && !shouldAutoScrollRef.current) return;
    scrollTranscriptToBottom();
    forceNextScrollRef.current = false;
  }, [chatMessages, isChatLoading, chatPendingStatus]);
  useLayoutEffect(() => {
    restoreSectionTranscript();
  }, [activeView]);
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") handleDashboardEscape();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
  useEffect(() => {
    focusAfterNavigation();
  }, [activeView]);
  useLayoutEffect(() => {
    const syncLog = syncLogRef.current;
    if (!syncLog || !syncVisible) return;
    syncLog.scrollTop = syncLog.scrollHeight;
  }, [syncVisible, syncRun.lines]);
  useEffect(() => {
    if (!activitiesVisible) return;
    reloadActivitySearch(activitySearchQuery);
  }, [activitiesVisible, activitySearchQuery]);
  useEffect(() => {
    if (renameTarget) renameInputRef.current?.focus();
  }, [renameTarget, renameInputRef]);

  useEffect(() => {
    if (!openConversationMenuId) return;
    function closeOnViewportChange() {
      closeConversationMenu();
    }
    window.addEventListener("resize", closeOnViewportChange);
    return () => {
      window.removeEventListener("resize", closeOnViewportChange);
    };
  }, [openConversationMenuId]);

  useEffect(() => {
    if (!openConversationMenuId) return;
    function closeOnOutsidePointerDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (conversationMenuRef.current?.contains(target)) return;
      if (target instanceof Element) {
        const trigger = target.closest(".conversation-menu-trigger");
        if (
          trigger instanceof HTMLElement &&
          trigger.dataset.conversationMenuId === openConversationMenuId
        ) {
          return;
        }
      }
      closeConversationMenu();
    }
    document.addEventListener("pointerdown", closeOnOutsidePointerDown);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointerDown);
    };
  }, [openConversationMenuId]);

  function closeConversationMenu() {
    setOpenConversationMenuId(null);
    setConversationMenuPosition(null);
  }

  function focusMainNavigationControl(
    ref: RefObject<HTMLButtonElement | null>,
  ) {
    const isNarrowViewport =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 640px)").matches;
    if (isNarrowViewport) {
      mainMenuToggleRef.current?.focus();
      return;
    }
    ref.current?.focus();
  }

  function toggleConversationSelector() {
    closeConversationMenu();
    setConversationSelectorExpanded((expanded) => !expanded);
    conversationSelectorToggleRef.current?.focus();
  }

  const memoryNotice = memoryUpdateNotice(memoryFeature.memory);
  const memoryNoticeKey = memoryNotice
    ? `${memoryFeature.memory?.publishedAt ?? ""}:${memoryNotice.cause}`
    : null;
  const [dismissedMemoryNotice, setDismissedMemoryNotice] = useState<
    string | null
  >(null);
  const memoryAttention = memoryNotice
    ? { "aria-describedby": "memory-attention-description" }
    : {};
  const dataUpgradeNotice = useDataUpgradeNotice();
  const stoppedAutoSync = autoSyncStoppedNotice(importSummary, isSyncing);
  const [autoSyncNoticeDismissed, setAutoSyncNoticeDismissed] = useState(false);
  if (!stoppedAutoSync && autoSyncNoticeDismissed)
    setAutoSyncNoticeDismissed(false);

  function openView(view: DashboardView) {
    const target = views[view];
    setIsMainMenuOpen(false);
    if (target.shellClass) rememberTranscriptFollowIntent();
    setActiveView(view);
    target.onOpen?.();
  }

  function closeView() {
    if (activeView === "chat") return;
    if (activeView === "memory") {
      memoryFeature.requestMemoryDiscard(() => {
        memoryFeature.cancelMemoryEdit();
        setActiveView("chat");
      });
      return;
    }
    const target = views[activeView];
    setActiveView("chat");
    if (target.immediateReturnFocus) {
      focusMainNavigationControl(target.buttonRef);
    }
  }

  function toggleConversationMenu(itemId: string, trigger: HTMLButtonElement) {
    if (openConversationMenuId === itemId) {
      closeConversationMenu();
      return;
    }

    const rect = trigger.getBoundingClientRect();
    const menuWidth = 184;
    const menuHeight = 104;
    const viewportWidth = window.innerWidth || 1024;
    const viewportHeight = window.innerHeight || 768;
    const left = Math.min(
      viewportWidth - menuWidth - 8,
      Math.max(8, rect.right - menuWidth),
    );
    const belowTop = rect.bottom + 6;
    const top =
      belowTop + menuHeight > viewportHeight - 8
        ? Math.max(8, rect.top - menuHeight - 6)
        : belowTop;

    setOpenConversationMenuId(itemId);
    setConversationMenuPosition({ top, left });
  }

  function transcriptIsNearBottom(): boolean {
    const transcript = transcriptRef.current;
    if (!transcript) return true;
    const remaining =
      transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight;
    return remaining <= 96;
  }

  function rememberTranscriptFollowIntent() {
    const wasNearBottom = transcriptIsNearBottom();
    shouldAutoScrollRef.current = wasNearBottom;
    const transcript = transcriptRef.current;
    if (!transcript) return;
    transcriptScrollSnapshotRef.current = {
      scrollTop: transcript.scrollTop,
      wasNearBottom,
    };
  }

  function handleTranscriptScroll() {
    rememberTranscriptFollowIntent();
  }

  function restoreTranscriptScrollSnapshot(retryIfLayoutMissing = true) {
    const transcript = transcriptRef.current;
    const snapshot = transcriptScrollSnapshotRef.current;
    if (!transcript || !snapshot) return;
    if (snapshot.wasNearBottom) {
      if (transcript.scrollHeight === 0 && retryIfLayoutMissing) {
        scheduleTranscriptScrollRestoreRetry();
        return;
      }
      scrollTranscriptToBottom();
      return;
    }

    const maxScrollTop = Math.max(
      0,
      transcript.scrollHeight - transcript.clientHeight,
    );
    if (maxScrollTop === 0 && snapshot.scrollTop > 0 && retryIfLayoutMissing) {
      scheduleTranscriptScrollRestoreRetry();
      return;
    }

    transcript.scrollTop = Math.min(
      Math.max(snapshot.scrollTop, 0),
      maxScrollTop,
    );
    shouldAutoScrollRef.current = transcriptIsNearBottom();
    transcriptScrollSnapshotRef.current = {
      scrollTop: transcript.scrollTop,
      wasNearBottom: shouldAutoScrollRef.current,
    };
  }

  function scheduleTranscriptScrollRestoreRetry() {
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(() =>
        restoreTranscriptScrollSnapshot(false),
      );
      return;
    }
    restoreTranscriptScrollSnapshot(false);
  }

  function scrollTranscriptToBottom() {
    const transcript = transcriptRef.current;
    if (!transcript) return;
    transcript.scrollTop = transcript.scrollHeight;
    shouldAutoScrollRef.current = true;
  }

  async function refreshHealthAfterSync() {
    if (activeView === "health" || healthDashboardData) {
      await loadHealthDashboard();
    }
  }

  const openConversationMenuItem = conversationRows.find(
    (item) => item.id === openConversationMenuId,
  );

  const memoryManagementContent = (
    <MemoryContent {...memoryFeature} runInBackground={runInBackground} />
  );

  return (
    <section
      className={
        shellClass ? `dashboard-shell ${shellClass}` : "dashboard-shell"
      }
      aria-label="AI trainer dashboard"
    >
      {!fullScreenView ? (
        <header className="app-topbar">
          {memoryNotice ? (
            <span id="memory-attention-description" hidden>
              {memoryNotice.message}
            </span>
          ) : null}
          <div className="app-brand">
            <h1 className="app-title" title="Outbeat">
              Out<span className="app-title-beat">beat</span>
            </h1>
          </div>
          <nav className="app-nav" aria-label="Main navigation">
            <button
              type="button"
              className="chrome-button"
              onClick={() => openView("plan")}
              ref={views.plan.buttonRef}
              aria-label="Plan"
              aria-expanded={activeView === "plan"}
            >
              Plan
            </button>
            <button
              type="button"
              className="chrome-button"
              onClick={() => openView("activities")}
              ref={views.activities.buttonRef}
              aria-label="Activities"
              aria-expanded={activeView === "activities"}
            >
              Activities
            </button>
            <button
              type="button"
              className="chrome-button"
              onClick={() => openView("health")}
              ref={views.health.buttonRef}
              aria-label="Health"
              aria-expanded={activeView === "health"}
            >
              Health
            </button>
            <button
              type="button"
              className="chrome-button sync-now-button"
              onClick={() => openView("sync")}
              ref={views.sync.buttonRef}
              aria-label="Sync"
              aria-expanded={syncVisible}
            >
              {isSyncing ? "Sync · syncing" : "Sync"}
            </button>
            <button
              type="button"
              className="chrome-button"
              onClick={() => openView("memory")}
              ref={views.memory.buttonRef}
              aria-label="Memory"
              {...memoryAttention}
              aria-expanded={activeView === "memory"}
            >
              Memory
              {memoryNotice ? (
                <span className="attention-dot" aria-hidden="true" />
              ) : null}
            </button>
            <button
              type="button"
              className="chrome-button"
              onClick={() => openView("settings")}
              ref={views.settings.buttonRef}
              aria-label="Profile & data"
            >
              Profile &amp; data
            </button>
          </nav>
          <div className="app-mobile-menu">
            <button
              type="button"
              className="chrome-button app-menu-toggle"
              onClick={() => setIsMainMenuOpen((open) => !open)}
              ref={mainMenuToggleRef}
              aria-haspopup="dialog"
              aria-expanded={isMainMenuOpen}
              aria-controls="app-main-menu"
              {...memoryAttention}
            >
              Menu
              {memoryNotice ? (
                <span className="attention-dot" aria-hidden="true" />
              ) : null}
            </button>
            <MobileNavigationSheet
              open={isMainMenuOpen}
              onDismiss={() => {
                setIsMainMenuOpen(false);
                mainMenuToggleRef.current?.focus();
              }}
            >
              <button
                type="button"
                className="app-menu-item"
                onClick={() => openView("plan")}
                aria-label="Plan"
              >
                Plan
              </button>
              <button
                type="button"
                className="app-menu-item"
                onClick={() => openView("activities")}
                aria-label="Activities"
              >
                Activities
              </button>
              <button
                type="button"
                className="app-menu-item"
                onClick={() => openView("health")}
                aria-label="Health"
              >
                Health
              </button>
              <button
                type="button"
                className="app-menu-item"
                onClick={() => openView("sync")}
                aria-label="Sync"
              >
                {isSyncing ? "Sync · syncing" : "Sync"}
              </button>
              <button
                type="button"
                className="app-menu-item"
                onClick={() => openView("memory")}
                aria-label="Memory"
                {...memoryAttention}
              >
                Memory
                {memoryNotice ? (
                  <span className="attention-dot" aria-hidden="true" />
                ) : null}
              </button>
              <button
                type="button"
                className="app-menu-item"
                onClick={() => openView("settings")}
                aria-label="Profile & data"
              >
                Profile &amp; data
              </button>
            </MobileNavigationSheet>
          </div>
        </header>
      ) : null}

      {syncVisible ? (
        <SyncView
          closeSyncView={closeView}
          syncCloseRef={viewCloseRef}
          runInBackground={runInBackground}
          syncNow={syncNow}
          summaryKnown={summaryKnown}
          technicalOpen={technicalOpen}
          setTechnicalOpen={setTechnicalOpen}
          cancelSync={cancelSync}
          isSyncing={isSyncing}
          syncRun={syncRun}
          syncLogRef={syncLogRef}
          importSummary={importSummary}
          verifyConnection={verifyConnection}
          refreshSummary={refreshSummary}
          detailGarminId={detailGarminId}
          setDetailGarminId={setDetailGarminId}
          backfillDetail={backfillDetail}
          refreshDetailCoverage={refreshDetailCoverage}
          status={status}
        />
      ) : null}

      {activitiesVisible ? (
        <ActivityView
          activitySelectorCollapsed={activitySelectorCollapsed}
          closeActivityDashboard={closeView}
          activityDashboardCloseRef={viewCloseRef}
          setActivitySelectorCollapsed={setActivitySelectorCollapsed}
          activitySearchQuery={activitySearchQuery}
          setActivitySearchQuery={setActivitySearchQuery}
          activityListMessage={activityListMessage}
          handleActivityListScroll={handleActivityListScroll}
          activityListState={activityListState}
          activities={activities}
          selectedActivityId={selectedActivityId}
          runInBackground={runInBackground}
          selectActivityDashboard={selectActivityDashboard}
          isActivityListLoadingMore={isActivityListLoadingMore}
          activityListNextOffset={activityListNextOffset}
          activityListTotalApprox={activityListTotalApprox}
          activityDashboardState={activityDashboardState}
          activityDashboard={activityDashboard}
          terrain={terrain}
        />
      ) : null}

      {activeView === "plan" ? (
        <WeeklyPlanView
          weekly={weekly}
          openGeneral={() => loadTrainingPlan("manual", false)}
          close={closeView}
          closeRef={viewCloseRef}
          run={runInBackground}
        >
          <TrainingPlanView
            trainingPlan={trainingPlan}
            closeTrainingPlan={closeView}
            trainingPlanCloseRef={viewCloseRef}
            trainingPlanMessage={trainingPlanMessage}
            trainingPlanStale={trainingPlanStale}
            trainingPlanStaleAfterDays={trainingPlanStaleAfterDays}
            runInBackground={runInBackground}
            loadTrainingPlan={loadTrainingPlan}
            trainingPlanState={trainingPlanState}
            trainingPlanSaving={trainingPlanSaving}
            trainingPlanEditing={trainingPlanEditing}
            startTrainingPlanEdit={startTrainingPlanEdit}
            saveTrainingPlan={saveTrainingPlan}
            trainingPlanTitleDraft={trainingPlanTitleDraft}
            setTrainingPlanTitleDraft={setTrainingPlanTitleDraft}
            trainingPlanMarkdownDraft={trainingPlanMarkdownDraft}
            setTrainingPlanMarkdownDraft={setTrainingPlanMarkdownDraft}
            cancelTrainingPlanEdit={cancelTrainingPlanEdit}
          />
        </WeeklyPlanView>
      ) : null}

      {activeView === "health" ? (
        <HealthView
          closeHealthDashboard={closeView}
          healthDashboardCloseRef={viewCloseRef}
          healthDashboardState={healthDashboardState}
          healthDashboardError={healthDashboardError}
          healthDashboardData={healthDashboardData}
          healthRangeEnd={healthRangeEnd}
          healthRangeNotice={healthRangeNotice}
          setHealthRangeEnd={setHealthRangeEnd}
        />
      ) : null}

      {activeView === "memory" ? (
        <div className="modal-layer memory-sheet-layer" role="presentation">
          <button
            type="button"
            className="settings-backdrop"
            aria-label="Close memory"
            onClick={closeView}
          />
          <aside
            className={`settings-sheet memory-sheet${memoryFeature.editingMemoryId === "summary" ? " memory-summary-sheet" : ""}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="memory-sheet-heading"
            onKeyDown={(event) => {
              if (event.key !== "Tab") return;
              const controls = [
                ...event.currentTarget.querySelectorAll<HTMLElement>(
                  "button, textarea, input, summary, [tabindex='0']",
                ),
              ].filter(
                (node) =>
                  !node.matches(":disabled") &&
                  !node.closest("[inert]") &&
                  (!node.closest("details:not([open])") ||
                    node.tagName === "SUMMARY"),
              );
              const first = controls[0],
                last = controls.at(-1);
              if (
                event.shiftKey &&
                (document.activeElement === first ||
                  !controls.includes(document.activeElement as HTMLElement))
              ) {
                event.preventDefault();
                last?.focus();
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
              }
            }}
          >
            <header className="sheet-header">
              <div>
                <h2 id="memory-sheet-heading">
                  {memoryFeature.editingMemoryId === "summary"
                    ? "Edit generated summary"
                    : "Memory"}
                </h2>
              </div>
              <button
                type="button"
                className="chrome-button"
                onClick={closeView}
                ref={viewCloseRef}
              >
                Close
              </button>
            </header>
            <div className="settings-groups memory-sheet-groups">
              {memoryManagementContent}
            </div>
          </aside>
        </div>
      ) : null}

      {!fullScreenView ? (
        <ChatView
          modelSettings={modelSettings}
          conversationSelectorExpanded={conversationSelectorExpanded}
          toggleConversationSelector={toggleConversationSelector}
          conversationSelectorToggleRef={conversationSelectorToggleRef}
          runInBackground={runInBackground}
          startNewChat={startNewChat}
          conversationRows={conversationRows}
          conversationId={conversationId}
          selectionError={selectionError}
          retryConversationSelection={retryConversationSelection}
          closeConversationMenu={closeConversationMenu}
          selectConversation={selectConversation}
          openConversationMenuId={openConversationMenuId}
          toggleConversationMenu={toggleConversationMenu}
          openConversationMenuItem={openConversationMenuItem}
          conversationMenuPosition={conversationMenuPosition}
          conversationMenuRef={conversationMenuRef}
          isChatLoading={isChatLoading}
          startConversationRename={startConversationRename}
          deleteConversationById={deleteConversationById}
          renameTarget={renameTarget}
          cancelConversationRename={cancelConversationRename}
          saveConversationRename={saveConversationRename}
          renameInputRef={renameInputRef}
          renameTitle={renameTitle}
          renameError={renameError}
          setRenameTitle={setRenameTitle}
          isRenamingConversation={isRenamingConversation}
          transcriptRef={transcriptRef}
          handleTranscriptScroll={handleTranscriptScroll}
          historyCursor={historyCursor}
          loadOlderMessages={loadOlderMessages}
          isHistoryLoading={isHistoryLoading}
          chatMessages={chatMessages}
          trainingPlanState={trainingPlanState}
          trainingPlan={trainingPlan}
          trainingPlanStale={trainingPlanStale}
          chatPendingStatus={chatPendingStatus}
          chatNotice={chatNotice}
          chatNoticeCancelled={chatNoticeCancelled}
          answerMarkers={answerMarkers}
          messageInputRef={messageInputRef}
          message={message}
          setMessage={setMessage}
          sendChat={sendChat}
          canSendChat={canSendChat}
          lastFailedMessage={lastFailedMessage}
          submitChat={submitChat}
          cancelChat={cancelChat}
          generateConversationTitle={generateConversationTitle}
          titleGeneration={titleGeneration}
          dataUpgradeNotice={dataUpgradeNotice}
          autoSyncNotice={
            stoppedAutoSync && !autoSyncNoticeDismissed
              ? {
                  ...stoppedAutoSync,
                  openSync: () => openView("sync"),
                  dismiss: () => setAutoSyncNoticeDismissed(true),
                }
              : null
          }
          memoryNotice={
            memoryNotice && memoryNoticeKey !== dismissedMemoryNotice
              ? {
                  message: memoryNotice.message,
                  retry: () => {
                    setDismissedMemoryNotice(null);
                    runInBackground(
                      memoryFeature.changeMemory({ action: "retry" }),
                    );
                  },
                  openMemory: () => openView("memory"),
                  dismiss: () => setDismissedMemoryNotice(memoryNoticeKey),
                  disabled:
                    memoryFeature.isMemoryLoading ||
                    memoryFeature.isMemoryReadUnavailable ||
                    memoryFeature.memory?.processing?.state === "running",
                }
              : null
          }
        />
      ) : null}

      {activeView === "settings" ? (
        <SettingsView
          closeSettingsSheet={closeView}
          settingsCloseRef={viewCloseRef}
          isProfileDirty={isProfileDirty}
          profileSaveState={profileSaveState}
          profileSummary={profileSummary}
          profileMessage={profileMessage}
          profileFields={profileFields}
          updateProfileField={updateProfileField}
          profileControlsDisabled={profileControlsDisabled}
          runInBackground={runInBackground}
          saveProfile={saveProfile}
          loadProfile={loadProfile}
          deleteData={deleteData}
          athleteBaselineMessage={athleteBaselineMessage}
          athleteBaseline={athleteBaseline}
          bodyMetricsMessage={bodyMetricsMessage}
          bodyMetrics={bodyMetrics}
          debugTraceMessages={debugTraceMessages}
          diagnosticsOpen={diagnosticsOpen}
          setDiagnosticsOpen={setDiagnosticsOpen}
          status={status}
        />
      ) : null}
    </section>
  );
}
