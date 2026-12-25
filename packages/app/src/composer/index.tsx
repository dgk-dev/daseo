import { LoadingSpinner } from "@/components/ui/loading-spinner";
import {
  View,
  Pressable,
  Text,
  StyleSheet as RNStyleSheet,
  type AccessibilityActionEvent,
  type PressableStateCallbackType,
} from "react-native";
import type { TFunction } from "i18next";
import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useMemo,
  memo,
  type ReactElement,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useShallow } from "zustand/shallow";
import {
  ArrowUp,
  Pencil,
  CircleDot,
  FileText,
  GitPullRequest,
  Image as ImageIcon,
  ClipboardPaste,
  Paperclip,
  Trash2,
} from "lucide-react-native";
import * as Clipboard from "expo-clipboard";
import Animated from "react-native-reanimated";
import { FOOTER_HEIGHT } from "@/constants/layout";
import {
  AgentControls,
  DraftAgentControls,
  type DraftAgentControlsProps,
} from "@/composer/agent-controls";
import { ContextWindowMeter } from "@/components/context-window-meter";
import {
  HINT_LINE_HIT_SLOP,
  HINT_LINE_LABELS,
  HintKeycap,
  HintWord,
  hintLineStyles,
} from "@/composer/hint-line";
import { useImageAttachmentPicker } from "@/hooks/use-image-attachment-picker";
import { selectAgentTurnPresentation, useSessionStore } from "@/stores/session-store";
import { useFilePicker } from "@/hooks/use-file-picker";
import { useFileDrop } from "@/components/file-drop/use-file-drop";
import { useImageImports } from "@/composer/attachments/use-image-imports";
import type { DroppedImages, DroppedItem } from "@/components/file-drop/types";
import {
  MessageInput,
  type AttachmentMenuItem,
  type MessageInputRef,
  type QuickAskComposerRequest,
} from "./input/input";
import type { ImageAttachment, MessagePayload } from "./types";
import {
  IDLE_INTERRUPT_ARMING,
  INTERRUPT_ARM_WINDOW_MS,
  pressInterruptEscape,
  type InterruptArming,
} from "./interrupt-arming";
import type { AgentInterruptSource } from "@getpaseo/protocol/agent-interrupt";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import type { DraftCommandConfig } from "@/hooks/use-agent-commands-query";
import { encodeImages } from "@/utils/encode-images";
import { focusWithRetries } from "@/utils/web-focus";
import {
  cancelComposerAgent,
  dispatchComposerAgentMessage,
  discardQueuedComposerMessage,
  editQueuedComposerMessage,
  findGithubItemByOption,
  isAttachmentSelectedForGithubItem,
  openComposerAttachment,
  pickAndPersistImages,
  queueComposerMessage,
  removeComposerAttachmentAtIndex,
  sendQueuedComposerMessageNow,
  toggleGithubAttachmentFromPicker,
  uploadFileAttachments,
  type AttachmentPersister,
  type QueueWriter,
  type QueuedComposerMessage,
} from "@/composer/actions";
import { useVoiceOptional } from "@/contexts/voice-context";
import { useToast } from "@/contexts/toast-context";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { StatusBadge } from "@/components/ui/status-badge";
import { Shortcut } from "@/components/ui/shortcut";
import { useShortcutKeys } from "@/hooks/use-shortcut-keys";
import { AutocompletePopover } from "@/components/ui/autocomplete-popover";
import { useAgentAutocomplete } from "@/hooks/use-agent-autocomplete";
import {
  useHostRuntimeAgentDirectoryStatus,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import { generateMessageId } from "@/types/stream";
import {
  deleteAttachments,
  findAttachmentsSentAsStill,
  persistAttachmentFromBlob,
  persistAttachmentFromDataUrl,
  persistAttachmentFromFileUri,
} from "@/attachments/service";
import { resolveAgentControlsMode } from "@/composer/agent-controls/mode";
import { resolveComposerInputMode, type ComposerInputMode } from "@/composer/input-mode";
import { useKeyboardShiftStyle } from "@/hooks/use-keyboard-shift-style";
import { useKeyboardActionHandler } from "@/hooks/use-keyboard-action-handler";
import type { KeyboardActionDefinition } from "@/keyboard/keyboard-action-dispatcher";
import type { MessageInputKeyboardActionKind } from "@/keyboard/actions";
import { clearSubmittedFromDraft, submitAgentInput } from "@/composer/submit";
import { restoreFailedIntoDraft, type DraftSnapshot } from "@/composer/draft-snapshot";
import { resolveSendErrorAfterInputChange, type SendErrorAnchor } from "@/composer/send-error";
import { runImmediateClientSlashCommand } from "@/composer/client-slash-command";
import { retainComposerAttachmentFiles } from "@/composer/attachment-retention";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import { useAppSettings } from "@/hooks/use-settings";
import { isWeb, isNative } from "@/constants/platform";
import type { ForgeSearchItem } from "@getpaseo/protocol/messages";
import type {
  AttachmentMetadata,
  ComposerAttachment,
  UserComposerAttachment,
  WorkspaceFileComposerAttachment,
  WorkspaceComposerAttachment,
} from "@/attachments/types";
import type { PickedFile } from "@/attachments/picked-file";
import { moveImageAttachment } from "@/composer/attachments/image-order";
import { resolveComposerAttachmentSubmitFormat } from "@/composer/attachments/submit";
import { AttachmentTray } from "@/composer/attachments/tray";
import type { AttachmentTrayPill } from "@/composer/attachments/tray.types";
import { composerWorkspaceAttachment } from "@/composer/attachments/workspace";
import { useWorkspaceAttachmentsForScopes } from "@/attachments/workspace-attachments-store";
import { droppedItemsToPickedFiles } from "@/composer/attachments/drop";
import { getFileTypeLabel } from "@/attachments/file-types";
import { Combobox, ComboboxItem, type ComboboxOption } from "@/components/ui/combobox";
import { AttachmentLabel, AttachmentPill, AttachmentThumbnail } from "@/components/attachment-pill";
import { AttachmentLightbox, type ImageLightboxSource } from "@/components/attachment-lightbox";
import { openExternalUrl } from "@/utils/open-external-url";
import { useIsDictationReady } from "@/hooks/use-is-dictation-ready";
import { composerActivity } from "@/composer/draft-sync/composer-activity";
import { useForgeSearchQuery } from "@/git/use-forge-search-query";
import { useCheckoutStatusQuery } from "@/git/use-status-query";
import { useCheckoutPrStatusQuery } from "@/git/use-pr-status-query";
import { getForgePresentation } from "@/git/forge";
import { ForgeBrandIcon } from "@/git/forge-icon";
import { useComposerGithubAutoAttach } from "./github/auto-attach";
import { readClipboardImage } from "./clipboard-image";
import { normalizeNativePastedImages, type NativePastedFile } from "./native-pasted-image";
import { PluginResourceAttachmentPill, usePluginAttachmentPicker } from "@/plugins";
import { resolveClientSlashCommand, type ClientSlashCommand } from "@/client-slash-commands";
import { parseSideQuestionInput } from "@/side-question/parse";
import { confirmDialog } from "@/utils/confirm-dialog";
import {
  claimComposerOwnerLease,
  createComposerOwnerLeaseToken,
  ownsComposerOwnerLease,
  releaseComposerOwnerLease,
} from "@/composer/owner-lease";
import {
  appendWorkspaceFileAttachment,
  getWorkspaceFileAttachmentKey,
  getWorkspaceFileAttachmentSubtitle,
} from "@/attachments/workspace-file";
import {
  resolveWorkspaceFileDrop,
  type WorkspaceFileDragPayload,
} from "@/attachments/workspace-file-drag";

const composerImageAttachmentPersister: Pick<
  AttachmentPersister,
  "persistFromBlob" | "persistFromDataUrl" | "persistFromFileUri" | "deleteAttachments"
> = {
  persistFromBlob: persistAttachmentFromBlob,
  persistFromDataUrl: persistAttachmentFromDataUrl,
  persistFromFileUri: persistAttachmentFromFileUri,
  deleteAttachments,
};

type QueuedMessage = QueuedComposerMessage;

/** A send that failed while newer input was already in the composer (kept, not merged). */
interface FailedSubmission {
  id: string;
  text: string;
  attachments: UserComposerAttachment[];
  release: () => void;
}

type AttachmentListUpdater =
  | UserComposerAttachment[]
  | ((prev: UserComposerAttachment[]) => UserComposerAttachment[]);

const EMPTY_ATTACHMENT_SCOPE_KEYS: readonly string[] = [];

function noop() {}
const noopCallback = () => {};

function resolveComposerButtonIconSize(): number {
  return isWeb ? ICON_SIZE.md : ICON_SIZE.lg;
}

function resolveIsComposerLocked(
  submitBehavior: "clear" | "preserve-and-lock",
  isSubmitLoading: boolean,
): boolean {
  return submitBehavior === "preserve-and-lock" && isSubmitLoading;
}

function resolveIsVoiceModeForAgent(
  voice: ReturnType<typeof useVoiceOptional>,
  serverId: string,
  agentId: string,
): boolean {
  return voice?.isVoiceModeForAgent(serverId, agentId) ?? false;
}

function resolveKeyboardPriority(isMessageInputFocused: boolean): number {
  return isMessageInputFocused ? 200 : 100;
}

function resolveIsDesktopWebBreakpoint(isMobile: boolean): boolean {
  return isWeb && !isMobile;
}

function resolveCompactLayout(override: boolean | undefined, formFactor: boolean): boolean {
  return override ?? formFactor;
}

function resolveMessagePlaceholder(
  inputMode: ComposerInputMode,
  isDesktopWebBreakpoint: boolean,
  t: TFunction,
  override: string | undefined,
): string {
  // A terminal placeholder names what it launches ("Prompt Codex", "Run a
  // command"), which depends on the selected profile. Only the caller knows
  // that, so it wins when supplied.
  if (override !== undefined) {
    return override;
  }
  if (inputMode === "terminal") {
    return t("composer.placeholders.terminal");
  }
  return isDesktopWebBreakpoint
    ? t("composer.placeholders.desktop")
    : t("composer.placeholders.mobile");
}

function resolveGithubSearchEnabled(
  isGithubPickerOpen: boolean,
  isConnected: boolean,
  cwd: string,
): boolean {
  return isGithubPickerOpen && isConnected && cwd.trim().length > 0;
}

function resolveCheckoutRemoteUrl(
  checkoutStatus: ReturnType<typeof useCheckoutStatusQuery>["status"],
): string | null {
  return checkoutStatus?.remoteUrl ?? null;
}

// Daseo delta 89: interrupt and voice mode are words on the composer hint line.
function buildCancelButtonStyle(
  isConnected: boolean,
  isCancellingAgent: boolean,
): (object | undefined)[] {
  const disabled = !isConnected || isCancellingAgent;
  return [hintLineStyles.control, disabled ? hintLineStyles.controlDisabled : undefined];
}

function buildRealtimeVoiceButtonStyle(voiceButtonDisabled: boolean): (object | undefined)[] {
  return [hintLineStyles.control, voiceButtonDisabled ? hintLineStyles.controlDisabled : undefined];
}

function buildAgentStateSelector(serverId: string, agentId: string) {
  return (state: ReturnType<typeof useSessionStore.getState>) => {
    const agent = state.sessions[serverId]?.agents?.get(agentId) ?? null;
    return {
      status: agent?.status ?? null,
      contextWindowMaxTokens: agent?.lastUsage?.contextWindowMaxTokens ?? null,
      contextWindowUsedTokens: agent?.lastUsage?.contextWindowUsedTokens ?? null,
      totalCostUsd: agent?.lastUsage?.totalCostUsd ?? null,
      model: agent?.model ?? null,
      provider: agent?.provider ?? null,
      supportsSteering: agent?.capabilities.supportsSteering === true,
    };
  };
}

function renderContextWindowMeter(
  contextWindowMaxTokens: number | null,
  contextWindowUsedTokens: number | null,
  totalCostUsd: number | null,
  showPercentage: boolean,
  serverId: string,
  provider: string | null,
  pending: boolean,
  glyphSize: number,
): ReactElement | null {
  const hasData = contextWindowMaxTokens !== null && contextWindowUsedTokens !== null;
  if (!hasData && !pending) {
    return null;
  }
  return (
    <ContextWindowMeter
      maxTokens={contextWindowMaxTokens}
      usedTokens={contextWindowUsedTokens}
      totalCostUsd={totalCostUsd}
      showPercentage={showPercentage}
      serverId={serverId}
      provider={provider}
      pending={pending}
      glyphSize={glyphSize}
    />
  );
}

function resolveContextWindowPlacement(
  meter: ReactElement | null,
  reserveSlot: boolean,
): ReactNode {
  return reserveSlot ? <View style={styles.contextWindowMeterSlot}>{meter}</View> : null;
}

interface RenderLeftContentArgs {
  agentControls: DraftAgentControlsProps | undefined;
  agentId: string;
  serverId: string;
  focusInput: () => void;
  isCompactLayout: boolean;
  isPaneFocused: boolean;
  showAgentControls: boolean;
}

function renderLeftContent(args: RenderLeftContentArgs): ReactElement | null {
  const { agentControls, agentId, serverId, focusInput, isCompactLayout, isPaneFocused } = args;
  if (!args.showAgentControls) return null;
  if (resolveAgentControlsMode(agentControls) === "draft" && agentControls) {
    return <DraftAgentControls {...agentControls} isCompactLayout={isCompactLayout} />;
  }
  return (
    <AgentControls
      agentId={agentId}
      serverId={serverId}
      isPaneFocused={isPaneFocused}
      onDropdownClose={focusInput}
      isCompactLayout={isCompactLayout}
    />
  );
}

interface ComposerAttachmentLabels {
  openImage: string;
  removeImage: string;
  removeFile: string;
  numbered: (label: string, number: number) => string;
  openGithub: (kind: string, numberLabel: string) => string;
  removeGithub: (kind: string, numberLabel: string) => string;
}

interface RenderQueueTrackArgs {
  queuedMessages: readonly QueuedMessage[];
  handleEditQueuedMessage: (id: string) => void;
  handleSendQueuedNow: (id: string) => Promise<void>;
  handleDiscardQueuedMessage: (id: string) => Promise<void>;
  labels: {
    edit: string;
    sendNow: string;
    restore: string;
    retry: string;
    discard: string;
    deliveryUnknown: string;
    inFlight: string;
    rejected: string;
  };
}

function renderQueueTrack(args: RenderQueueTrackArgs): ReactElement | null {
  const {
    queuedMessages,
    handleEditQueuedMessage,
    handleSendQueuedNow,
    handleDiscardQueuedMessage,
    labels,
  } = args;
  if (queuedMessages.length === 0) return null;
  return (
    <View style={styles.queueTrack}>
      {queuedMessages.map((item) => (
        <QueuedMessageRow
          key={item.id}
          item={item}
          onEdit={handleEditQueuedMessage}
          onSendNow={handleSendQueuedNow}
          onDiscard={handleDiscardQueuedMessage}
          labels={labels}
        />
      ))}
    </View>
  );
}

interface RenderComposerAttachmentPillArgs extends AttachmentTrayPill {
  disabled: boolean;
  onOpen: (attachment: ComposerAttachment) => void;
  onRemove: (index: number) => void;
  labels: ComposerAttachmentLabels;
}

function renderComposerAttachmentPill(args: RenderComposerAttachmentPillArgs): ReactElement {
  const { attachment, index, imageNumber, disabled, onOpen, onRemove, labels } = args;
  if (attachment.kind === "image") {
    return (
      <ImageAttachmentPill
        key={attachment.metadata.id}
        attachment={attachment}
        index={index}
        disabled={disabled}
        onOpen={onOpen}
        onRemove={onRemove}
        imageNumber={imageNumber}
        isLifted={args.isLifted}
        onMoveEarlier={args.onMoveEarlier}
        onMoveLater={args.onMoveLater}
        openLabel={
          imageNumber === null ? labels.openImage : labels.numbered(labels.openImage, imageNumber)
        }
        removeLabel={labels.removeImage}
      />
    );
  }
  if (attachment.kind === "file") {
    return (
      <FileAttachmentPill
        key={attachment.attachment.id}
        attachment={attachment}
        index={index}
        disabled={disabled}
        onRemove={onRemove}
        removeLabel={labels.removeFile}
      />
    );
  }
  if (attachment.kind === "workspace_file") {
    return (
      <WorkspaceFileAttachmentPill
        key={`workspace-file:${getWorkspaceFileAttachmentKey(attachment)}`}
        attachment={attachment}
        index={index}
        disabled={disabled}
        onRemove={onRemove}
        removeLabel={labels.removeFile}
      />
    );
  }
  if (composerWorkspaceAttachment.is(attachment)) {
    return composerWorkspaceAttachment.renderPill({
      attachment,
      index,
      imageNumber,
      disabled,
      onOpen,
      onRemove,
    });
  }
  if (attachment.kind === "plugin_resource") {
    return (
      <PluginResourceAttachmentPill
        key={`${attachment.pluginId}:${attachment.sourceId}:${attachment.item.id}`}
        attachment={attachment}
        index={index}
        disabled={disabled}
        onOpen={onOpen}
        onRemove={onRemove}
        openLabel={labels.openGithub}
        removeLabel={labels.removeGithub}
      />
    );
  }
  return (
    <GithubAttachmentPill
      key={`${attachment.item.kind}:${attachment.item.number}`}
      attachment={attachment}
      index={index}
      disabled={disabled}
      onOpen={onOpen}
      onRemove={onRemove}
      openLabel={labels.openGithub}
      removeLabel={labels.removeGithub}
    />
  );
}

/** The reason an image could not be attached; a failed batch reports its first failure. */
function resolveImageAttachError(error: unknown, fallback: string): string {
  const cause =
    error instanceof AggregateError && error.errors[0] instanceof Error ? error.errors[0] : error;
  return cause instanceof Error && cause.message.trim() ? cause.message : fallback;
}

function resolveErrorMessage(error: unknown): string | null {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return null;
}

interface AttemptStartRealtimeVoiceArgs {
  voice: ReturnType<typeof useVoiceOptional>;
  isConnected: boolean;
  hasAgent: boolean;
  serverId: string;
  agentId: string;
  toastErrorRef: { current: (message: string) => void };
}

function attemptStartRealtimeVoice(args: AttemptStartRealtimeVoiceArgs): void {
  const { voice, isConnected, hasAgent, serverId, agentId, toastErrorRef } = args;
  if (!voice || !isConnected || !hasAgent) return;
  if (voice.isVoiceSwitching) return;
  if (voice.isVoiceModeForAgent(serverId, agentId)) return;
  void voice.startVoice(serverId, agentId).catch((error) => {
    console.error("[Composer] Failed to start voice mode", error);
    const message = resolveErrorMessage(error);
    if (message && message.trim().length > 0) {
      toastErrorRef.current(message);
    }
  });
}

function focusMessageInputWithPlatformStrategy(
  messageInputRef: { current: MessageInputRef | null },
  isActive: () => boolean,
): void {
  if (!isActive()) return;
  if (isNative) {
    messageInputRef.current?.focus();
    return;
  }
  focusWithRetries({
    focus: () => {
      if (isActive()) messageInputRef.current?.focus();
    },
    isFocused: () => {
      if (!isActive()) return true;
      const el = messageInputRef.current?.getNativeElement?.() ?? null;
      const active = typeof document !== "undefined" ? document.activeElement : null;
      return Boolean(el) && active === el;
    },
  });
}

interface DispatchComposerKeyboardActionArgs {
  action: KeyboardActionDefinition;
  isPaneFocused: boolean;
  messageInputRef: { current: MessageInputRef | null };
  isAgentRunning: boolean;
  isCancellingAgent: boolean;
  isConnected: boolean;
  /** Daseo delta 157: one Escape arms the interrupt, the second inside the window interrupts. */
  handleInterruptEscape: () => void;
  focusMessageInputForKeyboardAction: () => void;
}

function dispatchComposerKeyboardAction(args: DispatchComposerKeyboardActionArgs): boolean {
  const {
    action,
    isPaneFocused,
    messageInputRef,
    isAgentRunning,
    isCancellingAgent,
    isConnected,
    handleInterruptEscape,
    focusMessageInputForKeyboardAction,
  } = args;
  if (!isPaneFocused) return false;

  if (action.id === "agent.interrupt") {
    if (messageInputRef.current?.runKeyboardAction("dictation-cancel")) return true;
    if (!isAgentRunning || isCancellingAgent || !isConnected) return false;
    handleInterruptEscape();
    return true;
  }

  if (action.id === "message-input.focus") {
    focusMessageInputForKeyboardAction();
    return true;
  }

  const passthroughAction = resolveMessageInputPassthroughAction(action.id);
  if (!passthroughAction) return false;
  const result = messageInputRef.current?.runKeyboardAction(passthroughAction);
  if (passthroughAction === "send" || passthroughAction === "dictation-confirm") {
    return result ?? false;
  }
  return true;
}

function resolveMessageInputPassthroughAction(
  actionId: string,
): MessageInputKeyboardActionKind | null {
  switch (actionId) {
    case "message-input.send":
      return "send";
    case "message-input.dictation-confirm":
      return "dictation-confirm";
    case "message-input.dictation-toggle":
      return "dictation-toggle";
    case "message-input.attach-menu-open":
      return "attach-menu-open";
    case "message-input.dictation-cancel":
      return "dictation-cancel";
    case "message-input.voice-toggle":
      return "voice-toggle";
    case "message-input.voice-mute-toggle":
      return "voice-mute-toggle";
    default:
      return null;
  }
}

function resolveQueuedMessageStatusLabel(
  item: QueuedMessage,
  labels: RenderQueueTrackArgs["labels"],
): string | null {
  if (item.resolution?.status === "delivery_unknown") return labels.deliveryUnknown;
  if (item.resolution?.status === "in_flight") return labels.inFlight;
  if (item.resolution?.status === "rejected") return labels.rejected;
  return null;
}

interface FailedSubmissionRowProps {
  item: FailedSubmission;
  onPutBack: (id: string) => void;
  onDiscard: (id: string) => void;
  labels: { notSent: string; putBack: string; discard: string };
}

function FailedSubmissionRow({ item, onPutBack, onDiscard, labels }: FailedSubmissionRowProps) {
  const handlePutBack = useCallback(() => {
    onPutBack(item.id);
  }, [onPutBack, item.id]);
  const handleDiscard = useCallback(() => {
    onDiscard(item.id);
  }, [onDiscard, item.id]);
  return (
    <View style={styles.queueItem} testID="composer-failed-message">
      <View style={styles.queueContent}>
        <Text style={styles.queueText} numberOfLines={2} ellipsizeMode="tail">
          {item.text}
        </Text>
        <StatusBadge label={labels.notSent} variant="error" />
      </View>
      <View style={styles.queueActions}>
        <Pressable
          onPress={handlePutBack}
          style={styles.queueActionButton}
          accessibilityLabel={labels.putBack}
          accessibilityRole="button"
        >
          <ThemedPencil size={ICON_SIZE.sm} uniProps={iconForegroundMapping} />
        </Pressable>
        <Pressable
          onPress={handleDiscard}
          style={styles.queueActionButton}
          accessibilityLabel={labels.discard}
          accessibilityRole="button"
        >
          <ThemedTrash size={ICON_SIZE.sm} uniProps={iconForegroundMapping} />
        </Pressable>
      </View>
    </View>
  );
}

interface QueuedMessageRowProps {
  item: QueuedMessage;
  onEdit: (id: string) => void;
  onSendNow: (id: string) => void;
  onDiscard: (id: string) => void;
  labels: RenderQueueTrackArgs["labels"];
}

function QueuedMessageRow({ item, onEdit, onSendNow, onDiscard, labels }: QueuedMessageRowProps) {
  const handleEdit = useCallback(() => {
    onEdit(item.id);
  }, [onEdit, item.id]);
  const handleSendNow = useCallback(() => {
    onSendNow(item.id);
  }, [onSendNow, item.id]);
  const handleDiscard = useCallback(() => {
    onDiscard(item.id);
  }, [onDiscard, item.id]);
  const resolutionLabel = resolveQueuedMessageStatusLabel(item, labels);
  return (
    <View style={styles.queueItem} testID="composer-queued-message">
      <View style={styles.queueContent}>
        <Text style={styles.queueText} numberOfLines={2} ellipsizeMode="tail">
          {item.text}
        </Text>
        {resolutionLabel ? (
          <StatusBadge
            label={resolutionLabel}
            variant={item.resolution?.status === "in_flight" ? "muted" : "error"}
          />
        ) : null}
      </View>
      <View style={styles.queueActions}>
        <Pressable
          onPress={handleEdit}
          style={styles.queueActionButton}
          accessibilityLabel={item.resolution ? labels.restore : labels.edit}
          accessibilityRole="button"
        >
          <ThemedPencil size={ICON_SIZE.sm} uniProps={iconForegroundMapping} />
        </Pressable>
        <Pressable
          onPress={handleSendNow}
          style={[styles.queueActionButton, styles.queueSendButton]}
          accessibilityLabel={item.resolution ? labels.retry : labels.sendNow}
          accessibilityRole="button"
        >
          <ThemedArrowUp size={ICON_SIZE.sm} uniProps={iconAccentForegroundMapping} />
        </Pressable>
        {item.resolution ? (
          <Pressable
            onPress={handleDiscard}
            style={styles.queueActionButton}
            accessibilityLabel={labels.discard}
            accessibilityRole="button"
          >
            <ThemedTrash size={ICON_SIZE.sm} uniProps={iconForegroundMapping} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

interface ImageAttachmentPillProps extends Omit<AttachmentTrayPill, "attachment"> {
  attachment: Extract<ComposerAttachment, { kind: "image" }>;
  disabled: boolean;
  onOpen: (attachment: ComposerAttachment) => void;
  onRemove: (index: number) => void;
  openLabel: string;
  removeLabel: string;
}

function ImageAttachmentPill({
  attachment,
  index,
  imageNumber,
  isLifted,
  onMoveEarlier,
  onMoveLater,
  disabled,
  onOpen,
  onRemove,
  openLabel,
  removeLabel,
}: ImageAttachmentPillProps) {
  const { t } = useTranslation();
  const handleOpen = useCallback(() => {
    onOpen(attachment);
  }, [onOpen, attachment]);
  const handleRemove = useCallback(() => {
    onRemove(index);
  }, [onRemove, index]);
  const canMoveEarlier = onMoveEarlier !== null;
  const canMoveLater = onMoveLater !== null;
  // Screen readers on the phone cannot drag; the web tray takes Shift+Arrow instead.
  const accessibilityActions = useMemo(
    () => [
      ...(canMoveEarlier
        ? [{ name: "moveEarlier", label: t("composer.attachments.moveImageEarlier") }]
        : []),
      ...(canMoveLater
        ? [{ name: "moveLater", label: t("composer.attachments.moveImageLater") }]
        : []),
    ],
    [canMoveEarlier, canMoveLater, t],
  );
  const handleAccessibilityAction = useCallback(
    (event: AccessibilityActionEvent) => {
      if (event.nativeEvent.actionName === "moveEarlier") onMoveEarlier?.();
      if (event.nativeEvent.actionName === "moveLater") onMoveLater?.();
    },
    [onMoveEarlier, onMoveLater],
  );
  return (
    <AttachmentPill
      testID="composer-image-attachment-pill"
      onOpen={handleOpen}
      onRemove={handleRemove}
      openAccessibilityLabel={openLabel}
      removeAccessibilityLabel={removeLabel}
      disabled={disabled}
      imageNumber={imageNumber}
      isLifted={isLifted}
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={handleAccessibilityAction}
    >
      <AttachmentThumbnail metadata={attachment.metadata} />
    </AttachmentPill>
  );
}

interface GithubAttachmentPillProps {
  attachment: Extract<
    ComposerAttachment,
    { kind: "forge_change_request" | "forge_issue" | "github_pr" | "github_issue" }
  >;
  index: number;
  disabled: boolean;
  onOpen: (attachment: ComposerAttachment) => void;
  onRemove: (index: number) => void;
  openLabel: (kind: string, numberLabel: string) => string;
  removeLabel: (kind: string, numberLabel: string) => string;
}

function GithubAttachmentPill({
  attachment,
  index,
  disabled,
  onOpen,
  onRemove,
  openLabel,
  removeLabel,
}: GithubAttachmentPillProps) {
  const item = attachment.item;
  const presentation = getForgePresentation(item.forge ?? "github");
  const isChangeRequest = item.kind === "change_request";
  const kindLabel = isChangeRequest ? presentation.changeRequestAbbrev : "issue";
  const subtitleKind = isChangeRequest ? presentation.changeRequestAbbrev : "Issue";
  const numberPrefix = isChangeRequest ? presentation.numberPrefix : presentation.issueNumberPrefix;
  const handleOpen = useCallback(() => {
    onOpen(attachment);
  }, [onOpen, attachment]);
  const handleRemove = useCallback(() => {
    onRemove(index);
  }, [onRemove, index]);
  return (
    <AttachmentPill
      testID="composer-github-attachment-pill"
      onOpen={handleOpen}
      onRemove={handleRemove}
      openAccessibilityLabel={openLabel(kindLabel, `${numberPrefix}${item.number}`)}
      removeAccessibilityLabel={removeLabel(kindLabel, `${numberPrefix}${item.number}`)}
      disabled={disabled}
    >
      <AttachmentLabel
        icon={isChangeRequest ? githubPrPillIcon : githubIssuePillIcon}
        title={item.title}
        subtitle={`${subtitleKind} ${numberPrefix}${item.number}`}
      />
    </AttachmentPill>
  );
}

interface FileAttachmentPillProps {
  attachment: Extract<ComposerAttachment, { kind: "file" }>;
  index: number;
  disabled: boolean;
  onRemove: (index: number) => void;
  removeLabel: string;
}

function FileAttachmentPill({
  attachment,
  index,
  disabled,
  onRemove,
  removeLabel,
}: FileAttachmentPillProps) {
  const { t } = useTranslation();
  const handleRemove = useCallback(() => {
    onRemove(index);
  }, [onRemove, index]);
  const fileName = attachment.attachment.fileName;
  return (
    <AttachmentPill
      testID="composer-file-attachment-pill"
      onOpen={noopCallback}
      onRemove={handleRemove}
      openAccessibilityLabel={fileName}
      removeAccessibilityLabel={removeLabel}
      disabled={disabled}
    >
      <AttachmentLabel
        icon={filePillIcon}
        title={fileName}
        subtitle={getFileTypeLabel(fileName) ?? t("message.attachments.file")}
      />
    </AttachmentPill>
  );
}

interface WorkspaceFileAttachmentPillProps {
  attachment: WorkspaceFileComposerAttachment;
  index: number;
  disabled: boolean;
  onRemove: (index: number) => void;
  removeLabel: string;
}

function WorkspaceFileAttachmentPill({
  attachment,
  index,
  disabled,
  onRemove,
  removeLabel,
}: WorkspaceFileAttachmentPillProps) {
  const handleRemove = useCallback(() => {
    onRemove(index);
  }, [index, onRemove]);
  const fileName = attachment.path.split("/").pop() ?? attachment.path;
  return (
    <AttachmentPill
      testID="composer-workspace-file-attachment-pill"
      onOpen={noopCallback}
      onRemove={handleRemove}
      openAccessibilityLabel={fileName}
      removeAccessibilityLabel={removeLabel}
      disabled={disabled}
    >
      <AttachmentLabel
        icon={filePillIcon}
        title={fileName}
        subtitle={getWorkspaceFileAttachmentSubtitle(attachment)}
      />
    </AttachmentPill>
  );
}

interface GithubPickerOptionProps {
  label: string;
  testID: string;
  active: boolean;
  selected: boolean;
  item: ForgeSearchItem;
  onToggle: (item: ForgeSearchItem) => void;
}

function GithubPickerOption({
  label,
  testID,
  active,
  selected,
  item,
  onToggle,
}: GithubPickerOptionProps) {
  const handlePress = useCallback(() => {
    onToggle(item);
  }, [onToggle, item]);
  const leadingSlot = useMemo(
    () =>
      item.kind === "change_request" ? (
        <ThemedGitPullRequest size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
      ) : (
        <ThemedCircleDot size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
      ),
    [item.kind],
  );
  return (
    <ComboboxItem
      testID={testID}
      label={label}
      selected={selected}
      active={active}
      onPress={handlePress}
      leadingSlot={leadingSlot}
    />
  );
}

interface ComposerProps {
  agentId: string;
  serverId: string;
  workspaceId?: string | null;
  isPaneFocused: boolean;
  onSubmitMessage?: (payload: MessagePayload) => Promise<void>;
  onClientSlashCommand?: (command: ClientSlashCommand) => Promise<void>;
  /**
   * Local fork: receives `/btw` side questions instead of sending them to the agent.
   * Unset when the host cannot answer side questions, so `/btw` is sent as typed.
   */
  onSideQuestion?: (question: string) => void;
  /** When true, the submit button is enabled even without text or images (e.g. external attachment selected). */
  hasExternalContent?: boolean;
  /** When true, the composer can submit even with no text or attachments. */
  allowEmptySubmit?: boolean;
  /** Optional accessibility label for the primary submit button. */
  submitButtonAccessibilityLabel?: string;
  /** Optional testID for the primary submit button. */
  submitButtonTestID?: string;
  /** Externally controlled loading state. When true, disables the submit button. */
  isSubmitLoading?: boolean;
  /** When true, waits for pasted GitHub links to resolve before enabling submit. */
  waitForGithubAutoAttachOnSubmit?: boolean;
  submitBehavior?: "clear" | "preserve-and-lock";
  /** When true, blurs the input immediately when submitting. */
  blurOnSubmit?: boolean;
  value: string;
  onChangeText: (text: string) => void;
  /** Persists application-owned replacements and advances the native replacement revision. */
  onReplaceText?: (text: string) => void;
  textReplacementKey: string;
  /**
   * Daseo delta 139: the draft-store key this composer edits. Its focus and dictation are reported
   * so a draft synced from another device waits while the owner is writing here.
   */
  draftKey?: string;
  /** Prevents edits until the persisted draft has completed its global hydration merge. */
  isDraftHydrated?: boolean;
  attachments: UserComposerAttachment[];
  attachmentScopeKeys?: readonly string[];
  onOpenWorkspaceAttachment?: (attachment: WorkspaceComposerAttachment) => void;
  onChangeAttachments: (updater: AttachmentListUpdater) => void;
  onGithubPrDetected?: () => void;
  onGithubPrAutoAttach?: (item: ForgeSearchItem) => void;
  cwd: string;
  clearDraft: (lifecycle: "sent" | "abandoned") => void;
  /** When true, auto-focuses the text input on web. */
  autoFocus?: boolean;
  /** Changing this value requests focus again while autoFocus remains true. */
  autoFocusKey?: string;
  /** Callback to expose a focus function to parent components (desktop only). */
  onFocusInput?: (focus: () => void) => void;
  /** Optional draft context for listing commands before an agent exists. */
  commandDraftConfig?: DraftCommandConfig;
  /** Called when a message is about to be sent (any path: keyboard, dictation, queued). */
  onMessageSent?: () => void;
  onComposerHeightChange?: (height: number) => void;
  onAttentionInputFocus?: () => void;
  onAttentionPromptSend?: () => void;
  /** Controlled agent controls rendered in input area (draft flows). */
  agentControls?: DraftAgentControlsProps;
  /** Extra styles merged onto the message input wrapper (e.g. elevated background). */
  inputWrapperStyle?: import("react-native").ViewStyle;
  /** When true, a parent wrapper owns the keyboard shift, so the composer skips its own. */
  externalKeyboardShift?: boolean;
  /** Optional panel/container layout breakpoint. Defaults to the screen breakpoint. */
  isCompactLayout?: boolean;
  /**
   * What this composer is for. Terminal drops the chat-agent affordances and
   * uses the terminal font; see `@/composer/input-mode`. Callers set the mode
   * and nothing else — never branch on it at the call site.
   */
  inputMode?: ComposerInputMode;
  /** Renders `value` as static text on the same surface, for content there is nothing to type into. */
  readOnly?: boolean;
  /** Replaces the submit icon with this label, still inside the composer's own toolbar row. */
  submitLabel?: string;
  /** Overrides the mode's default placeholder, for text only the caller can build. */
  placeholder?: string;
  /** Daseo delta 64: this draft was opened by quick ask; dictate, then auto-send. */
  quickAsk?: QuickAskComposerRequest | null;
}

const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024;

const EMPTY_ARRAY: readonly QueuedMessage[] = [];
const StableMessageInput = memo(MessageInput);

function resolveContextWindowValues(
  rawMax: number | null,
  rawUsed: number | null,
): { contextWindowMaxTokens: number | null; contextWindowUsedTokens: number | null } {
  if (typeof rawMax === "number" && typeof rawUsed === "number") {
    return { contextWindowMaxTokens: rawMax, contextWindowUsedTokens: rawUsed };
  }
  return { contextWindowMaxTokens: null, contextWindowUsedTokens: null };
}

interface ComposerCancelButtonProps {
  cancelButtonStyle: (object | undefined)[];
  handleCancelAgent: () => void;
  isConnected: boolean;
  isCancellingAgent: boolean;
  /** Daseo delta 157: the first Escape armed the interrupt; the word asks for the second. */
  isInterruptArmed: boolean;
  agentInterruptKeys: ReturnType<typeof useShortcutKeys>;
  t: TFunction;
}

function ComposerCancelButton({
  cancelButtonStyle,
  handleCancelAgent,
  isConnected,
  isCancellingAgent,
  isInterruptArmed,
  agentInterruptKeys,
  t,
}: ComposerCancelButtonProps) {
  const accessibilityLabel = isCancellingAgent
    ? t("composer.cancel.cancelingAgent")
    : t("composer.cancel.stopAgent");
  const shortcutNode = agentInterruptKeys ? <Shortcut chord={agentInterruptKeys} /> : null;
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger
        onPress={handleCancelAgent}
        disabled={!isConnected || isCancellingAgent}
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="button"
        style={cancelButtonStyle}
        hitSlop={HINT_LINE_HIT_SLOP}
      >
        {({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => (
          <>
            {isCancellingAgent ? <ThemedStopSpinner size="small" /> : null}
            <HintKeycap chord={agentInterruptKeys} />
            {isInterruptArmed ? (
              <HintWord accent>{HINT_LINE_LABELS.interruptArmed}</HintWord>
            ) : (
              <HintWord active={Boolean(hovered) || pressed}>{HINT_LINE_LABELS.interrupt}</HintWord>
            )}
          </>
        )}
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <View style={styles.tooltipRow}>
          <Text style={styles.tooltipText}>{t("composer.cancel.interrupt")}</Text>
          {shortcutNode}
        </View>
      </TooltipContent>
    </Tooltip>
  );
}

interface ComposerVoiceModeButtonProps {
  handleToggleRealtimeVoice: () => void;
  isConnected: boolean;
  isVoiceSwitching: boolean;
  realtimeVoiceButtonStyle: (object | undefined)[];
  voiceToggleKeys: ReturnType<typeof useShortcutKeys>;
  t: TFunction;
}

interface ComposerRightControlsSlotProps extends ComposerVoiceModeButtonProps {
  isVoiceModeForAgent: boolean;
  hasAgent: boolean;
  isAgentRunning: boolean;
  hasSendableContent: boolean;
  isCompact: boolean;
  showVoice: boolean;
}

// Daseo delta 91 (2026-11-10, the owner: "dictate만 사용하고 보이스 기능은 사용 안 하잖아.
// dictate만 남겨주고"): the hint line drops the realtime `voice` word; `dictate` stays.
const SHOW_REALTIME_VOICE_WORD = false;

function ComposerRightControlsSlot({
  isVoiceModeForAgent,
  hasAgent,
  isAgentRunning,
  hasSendableContent,
  isCompact,
  showVoice,
  ...voiceProps
}: ComposerRightControlsSlotProps) {
  const hideVoiceForCompactInput = isCompact && hasSendableContent;
  const showVoiceModeButton =
    SHOW_REALTIME_VOICE_WORD &&
    showVoice &&
    !isVoiceModeForAgent &&
    hasAgent &&
    !isAgentRunning &&
    !hideVoiceForCompactInput;
  if (!showVoiceModeButton) return null;
  return (
    <View style={styles.rightControls}>
      <ComposerVoiceModeButton {...voiceProps} />
    </View>
  );
}

function ComposerVoiceModeButton({
  handleToggleRealtimeVoice,
  isConnected,
  isVoiceSwitching,
  realtimeVoiceButtonStyle,
  voiceToggleKeys,
  t,
}: ComposerVoiceModeButtonProps) {
  const shortcutNode = voiceToggleKeys ? <Shortcut chord={voiceToggleKeys} /> : null;
  const renderTriggerContent = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => (
      <>
        {isVoiceSwitching ? <ThemedStopSpinner size="small" /> : null}
        <HintKeycap chord={voiceToggleKeys} />
        <HintWord active={Boolean(hovered) || pressed}>{HINT_LINE_LABELS.voice}</HintWord>
      </>
    ),
    [isVoiceSwitching, voiceToggleKeys],
  );
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger
        onPress={handleToggleRealtimeVoice}
        disabled={!isConnected || isVoiceSwitching}
        accessibilityLabel={t("composer.voice.enableVoiceMode")}
        accessibilityRole="button"
        style={realtimeVoiceButtonStyle}
        hitSlop={HINT_LINE_HIT_SLOP}
      >
        {renderTriggerContent}
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <View style={styles.tooltipRow}>
          <Text style={styles.tooltipText}>{t("composer.voice.voiceMode")}</Text>
          {shortcutNode}
        </View>
      </TooltipContent>
    </Tooltip>
  );
}

// oxlint-disable-next-line complexity
export function Composer({
  agentId,
  serverId,
  workspaceId,
  isPaneFocused,
  onSubmitMessage,
  onClientSlashCommand,
  onSideQuestion,
  hasExternalContent = false,
  allowEmptySubmit = false,
  submitButtonAccessibilityLabel,
  submitButtonTestID,
  isSubmitLoading = false,
  waitForGithubAutoAttachOnSubmit = false,
  submitBehavior = "clear",
  blurOnSubmit = false,
  value,
  onChangeText,
  onReplaceText,
  textReplacementKey,
  draftKey,
  isDraftHydrated = true,
  attachments,
  attachmentScopeKeys = EMPTY_ATTACHMENT_SCOPE_KEYS,
  onOpenWorkspaceAttachment,
  onChangeAttachments,
  onGithubPrDetected,
  onGithubPrAutoAttach,
  cwd,
  clearDraft,
  autoFocus = false,
  autoFocusKey,
  onFocusInput,
  commandDraftConfig,
  onMessageSent,
  onComposerHeightChange,
  onAttentionInputFocus,
  onAttentionPromptSend,
  agentControls,
  inputWrapperStyle,
  externalKeyboardShift,
  isCompactLayout: isCompactLayoutOverride,
  inputMode = "chat",
  readOnly = false,
  submitLabel,
  placeholder,
  quickAsk,
}: ComposerProps) {
  const mode = resolveComposerInputMode(inputMode);
  const { t } = useTranslation();
  const buttonIconSize = resolveComposerButtonIconSize();
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const agentDirectoryStatus = useHostRuntimeAgentDirectoryStatus(serverId);
  const toast = useToast();
  const toastErrorRef = useRef(toast.error);
  toastErrorRef.current = toast.error;
  const toastShowRef = useRef(toast.show);
  toastShowRef.current = toast.show;
  const voice = useVoiceOptional();
  const voiceToggleKeys = useShortcutKeys("voice-toggle");
  const agentInterruptKeys = useShortcutKeys("agent-interrupt");
  const isDictationReady = useIsDictationReady({
    serverId,
    isConnected,
    agentDirectoryStatus,
  });

  const { settings: appSettings } = useAppSettings();

  const agentState = useSessionStore(useShallow(buildAgentStateSelector(serverId, agentId)));

  const queuedMessagesRaw = useSessionStore((state) =>
    state.sessions[serverId]?.queuedMessages?.get(agentId),
  );
  const queuedMessages = queuedMessagesRaw ?? EMPTY_ARRAY;

  const setQueuedMessages = useSessionStore((state) => state.setQueuedMessages);

  const isCompactFormFactor = useIsCompactFormFactor();
  const isCompactLayout = resolveCompactLayout(isCompactLayoutOverride, isCompactFormFactor);
  const isDesktopWebBreakpoint = resolveIsDesktopWebBreakpoint(isCompactFormFactor);
  const isDesktopLayout = resolveIsDesktopWebBreakpoint(isCompactLayout);
  const messagePlaceholder = resolveMessagePlaceholder(inputMode, isDesktopLayout, t, placeholder);
  const userInput = value;
  const setUserInput = onChangeText;
  const workspaceAttachments = useWorkspaceAttachmentsForScopes(attachmentScopeKeys);
  const {
    selectedAttachments,
    buildOutgoingAttachments,
    removeAttachment,
    openAttachment,
    beginSubmit,
    clearSentAttachments,
    completeSubmit,
    resetSuppression,
  } = composerWorkspaceAttachment.useBinding({
    normalAttachments: attachments,
    workspaceAttachments,
    onOpenWorkspaceAttachment,
  });
  const setSelectedAttachments = onChangeAttachments;
  const checkoutStatusQuery = useCheckoutStatusQuery({ serverId, cwd });
  const supportsForgeSearch = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.forgeSearch === true,
  );
  const githubAutoAttach = useComposerGithubAutoAttach({
    text: userInput,
    remoteUrl: resolveCheckoutRemoteUrl(checkoutStatusQuery.status),
    attachments,
    client,
    isConnected,
    serverId,
    cwd,
    supportsForgeSearch,
    setAttachments: setSelectedAttachments,
    onPullRequestDetected: onGithubPrDetected,
    onPullRequestAdded: onGithubPrAutoAttach,
  });
  const [cursorIndex, setCursorIndex] = useState(0);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isUploadingFile, setIsUploadingFile] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [failedSubmissions, setFailedSubmissions] = useState<FailedSubmission[]>([]);
  const [isMessageInputFocused, setIsMessageInputFocused] = useState(false);
  const [isGithubPickerOpen, setIsGithubPickerOpen] = useState(false);
  const [githubSearchQuery, setGithubSearchQuery] = useState("");
  const [lightboxMetadata, setLightboxMetadata] = useState<AttachmentMetadata | null>(null);
  const attachButtonRef = useRef<View | null>(null);
  const messageInputRef = useRef<MessageInputRef>(null);
  const userInputRef = useRef(userInput);
  userInputRef.current = userInput;
  const draftAttachmentsRef = useRef(attachments);
  draftAttachmentsRef.current = attachments;
  // The input stays editable while a send or queue write is in flight; read what is there now.
  const readCurrentDraft = useCallback(
    (): DraftSnapshot<UserComposerAttachment> => ({
      text: messageInputRef.current?.getText() ?? userInputRef.current,
      attachments: draftAttachmentsRef.current,
    }),
    [],
  );
  const agentIdRef = useRef(agentId);
  agentIdRef.current = agentId;
  const isPaneFocusedRef = useRef(isPaneFocused);
  isPaneFocusedRef.current = isPaneFocused;
  const ownerLeaseTokenRef = useRef(createComposerOwnerLeaseToken());
  const ownerLeaseScopeId = workspaceId
    ? `${serverId}:workspace:${workspaceId}`
    : `${serverId}:standalone:${agentId}`;
  const isComposerOwner = useCallback(
    () =>
      isPaneFocusedRef.current &&
      ownsComposerOwnerLease({
        scopeId: ownerLeaseScopeId,
        agentId: agentIdRef.current,
        token: ownerLeaseTokenRef.current,
      }),
    [ownerLeaseScopeId],
  );
  useLayoutEffect(() => {
    const token = ownerLeaseTokenRef.current;
    if (isPaneFocused) {
      claimComposerOwnerLease({ scopeId: ownerLeaseScopeId, agentId, token });
    } else {
      releaseComposerOwnerLease({ scopeId: ownerLeaseScopeId, token });
    }
    return () => releaseComposerOwnerLease({ scopeId: ownerLeaseScopeId, token });
  }, [agentId, isPaneFocused, ownerLeaseScopeId]);
  const pluginAttachments = usePluginAttachmentPicker({
    serverId,
    client,
    connected: isConnected,
    attachments,
    onChangeAttachments: setSelectedAttachments,
    anchorRef: attachButtonRef,
  });
  const isComposerLocked = resolveIsComposerLocked(submitBehavior, isSubmitLoading);
  const keyboardHandlerIdRef = useRef(
    `message-input:${serverId}:${agentId}:${Math.random().toString(36).slice(2)}`,
  );

  const replaceUserInput = useCallback(
    (text: string, selection?: { start: number; end: number }) => {
      if (messageInputRef.current) {
        messageInputRef.current.replaceText(text, selection);
        return;
      }
      (onReplaceText ?? onChangeText)(text);
    },
    [onChangeText, onReplaceText],
  );

  const runClientSlashCommand = useCallback(
    (command: ClientSlashCommand): boolean => {
      if (!isComposerOwner()) return false;
      if (command.execution !== "immediate" || !onClientSlashCommand) {
        return false;
      }

      if (blurOnSubmit) {
        messageInputRef.current?.blur();
      }
      void runImmediateClientSlashCommand({
        commandText: readCurrentDraft().text,
        execute: () => onClientSlashCommand(command),
        clearInput: () => {
          clearDraft("sent");
          replaceUserInput("");
          setSelectedAttachments([]);
          resetSuppression();
        },
        readCurrentDraft,
        restoreText: (text) => replaceUserInput(text),
        setSendError,
        setIsProcessing,
      });
      return true;
    },
    [
      blurOnSubmit,
      clearDraft,
      isComposerOwner,
      onClientSlashCommand,
      readCurrentDraft,
      resetSuppression,
      setSelectedAttachments,
      replaceUserInput,
    ],
  );

  // `/btw` never reaches the agent: the side question is answered beside it.
  const runSideQuestion = useCallback(
    (text: string, hasAttachments: boolean): boolean => {
      if (!onSideQuestion || hasAttachments || !isComposerOwner()) return false;
      const parsed = parseSideQuestionInput(text);
      if (!parsed) return false;
      clearDraft("sent");
      replaceUserInput("");
      resetSuppression();
      setSendError(null);
      onSideQuestion(parsed.question);
      return true;
    },
    [clearDraft, isComposerOwner, onSideQuestion, replaceUserInput, resetSuppression],
  );

  const autocomplete = useAgentAutocomplete({
    userInput,
    cursorIndex,
    setUserInput: replaceUserInput,
    serverId,
    agentId,
    draftConfig: commandDraftConfig,
    isComposerFocused: isMessageInputFocused,
    canExecuteClientSlashCommand: buildOutgoingAttachments(attachments).length === 0,
    onClientSlashCommand: runClientSlashCommand,
    onAutocompleteApplied: () => {
      if (isPaneFocusedRef.current) messageInputRef.current?.focus();
    },
  });
  const autocompleteOnKeyPressRef = useRef(autocomplete.onKeyPress);
  autocompleteOnKeyPressRef.current = autocomplete.onKeyPress;
  // The open autocomplete takes Escape (use-autocomplete closes it), so it never arms an interrupt.
  const autocompleteOwnsEscapeRef = useRef(false);
  autocompleteOwnsEscapeRef.current = autocomplete.isVisible && autocomplete.options.length > 0;

  // Clear the send error when the user edits the input, not when a failed message is restored.
  const sendErrorAnchorRef = useRef<SendErrorAnchor | null>(null);
  useEffect(() => {
    const next = resolveSendErrorAfterInputChange({
      error: sendError,
      userInput,
      anchor: sendErrorAnchorRef.current,
    });
    sendErrorAnchorRef.current = next.anchor;
    if (next.clear) setSendError(null);
  }, [userInput, sendError]);

  useEffect(() => {
    setCursorIndex((current) => Math.min(current, userInput.length));
  }, [userInput.length]);

  // Delta 45: photos over the image budget arrive here as files and upload like "Upload file".
  const uploadPickedFilesRef = useRef<((files: PickedFile[]) => Promise<void>) | null>(null);
  const {
    pickImages,
    isProcessingSelection: isProcessingImageSelection,
    withSelectionPending: withImageSelectionPending,
  } = useImageAttachmentPicker({
    onOversizedFiles: (files) => {
      void uploadPickedFilesRef.current?.(files);
    },
  });
  const { pickFiles } = useFilePicker();
  const sendAgentMessageRef = useRef<
    | ((
        agentId: string,
        text: string,
        attachments: ComposerAttachment[],
        clientMessageId?: string,
      ) => Promise<void>)
    | null
  >(null);
  const onSubmitMessageRef = useRef(onSubmitMessage);
  onSubmitMessageRef.current = onSubmitMessage;

  const addImages = useCallback(
    (images: ImageAttachment[]) => {
      setSelectedAttachments((prev) => [
        ...prev,
        ...images.map((metadata) => ({ kind: "image" as const, metadata })),
      ]);
    },
    [setSelectedAttachments],
  );
  const { isImporting: isImportingImages, importImages } = useImageImports(addImages);

  const addFiles = useCallback(
    (files: UserComposerAttachment[]) => {
      setSelectedAttachments((prev) => [...prev, ...files]);
    },
    [setSelectedAttachments],
  );

  const focusInput = useCallback(() => {
    if (isNative || !isPaneFocusedRef.current) return;
    focusWithRetries({
      focus: () => {
        if (isPaneFocusedRef.current) messageInputRef.current?.focus();
      },
      isFocused: () => {
        if (!isPaneFocusedRef.current) return true;
        const el = messageInputRef.current?.getNativeElement?.() ?? null;
        return el != null && document.activeElement === el;
      },
    });
  }, []);

  const handleWorkspaceFileDropped = useCallback(
    (payload: WorkspaceFileDragPayload) => {
      if (!workspaceId) {
        return;
      }
      const attachment = resolveWorkspaceFileDrop({ payload, serverId, workspaceId });
      if (!attachment) {
        return;
      }
      setSelectedAttachments((current) => appendWorkspaceFileAttachment(current, attachment));
      focusInput();
    },
    [focusInput, serverId, setSelectedAttachments, workspaceId],
  );

  useEffect(() => {
    onFocusInput?.(focusInput);
  }, [focusInput, onFocusInput]);

  const submitMessage = useCallback(
    async (text: string, submitAttachments: ComposerAttachment[], clientMessageId?: string) => {
      if (!isComposerOwner()) throw new Error("Composer is no longer active");
      onMessageSent?.();
      if (onSubmitMessageRef.current) {
        await onSubmitMessageRef.current({ text, attachments: submitAttachments, cwd });
        return;
      }
      if (!sendAgentMessageRef.current) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      await sendAgentMessageRef.current(
        agentIdRef.current,
        text,
        submitAttachments,
        clientMessageId,
      );
    },
    [cwd, isComposerOwner, onMessageSent, t],
  );

  useEffect(() => {
    sendAgentMessageRef.current = async (
      targetAgentId: string,
      text: string,
      sendAttachments: ComposerAttachment[],
      clientMessageId?: string,
    ) => {
      if (!client) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const targetAgent = useSessionStore.getState().sessions[serverId]?.agents.get(targetAgentId);
      const steering =
        targetAgent?.status === "running" && targetAgent.capabilities.supportsSteering === true;
      await dispatchComposerAgentMessage({
        client,
        serverId,
        agentId: targetAgentId,
        text,
        attachments: sendAttachments,
        attachmentSubmitFormat: resolveComposerAttachmentSubmitFormat({
          supportsForgeAttachments: supportsForgeSearch,
        }),
        encodeImages,
        submission: createMessageSubmissionWriter(serverId),
        steering,
        clientMessageId,
      });
      onAttentionPromptSend?.();
    };
  }, [client, onAttentionPromptSend, serverId, supportsForgeSearch, t]);

  const hasActiveTurn = useSessionStore(
    (state) => selectAgentTurnPresentation(state.sessions[serverId], agentId).isActive,
  );
  const isCancellingAgent = useSessionStore(
    (state) => selectAgentTurnPresentation(state.sessions[serverId], agentId).isCancelling,
  );
  const beginAgentCancellation = useSessionStore((state) => state.beginAgentCancellation);
  const settleAgentCancellation = useSessionStore((state) => state.settleAgentCancellation);
  const isAgentRunning = hasActiveTurn;
  const hasAgent = agentState.status !== null;
  const defaultSendBehavior =
    appSettings.sendBehavior === "steer" && !agentState.supportsSteering
      ? "queue"
      : appSettings.sendBehavior;

  const queueWriter = useMemo<QueueWriter>(
    () => ({
      read: (id) => useSessionStore.getState().sessions[serverId]?.queuedMessages?.get(id) ?? [],
      write: (updater) => setQueuedMessages(serverId, updater),
    }),
    [serverId, setQueuedMessages],
  );

  const queueMessage = useCallback(
    async (queuedMessage: string, queuedAttachments: ComposerAttachment[]) => {
      if (!isComposerOwner()) throw new Error("Composer is no longer active");
      // The draft is cleared by the caller once this durable write has succeeded.
      const result = await queueComposerMessage({
        serverId,
        agentId,
        text: queuedMessage,
        attachments: queuedAttachments,
        queue: queueWriter,
      });
      if (!result.queued) return;

      resetSuppression();
      clearSentAttachments(queuedAttachments);
    },
    [agentId, clearSentAttachments, isComposerOwner, queueWriter, resetSuppression, serverId],
  );

  const keepFailedSubmission = useCallback(
    (failed: { message: string; attachments: ComposerAttachment[] }) => {
      const userAttachments = composerWorkspaceAttachment.userAttachmentsOnly(failed.attachments);
      const entry: FailedSubmission = {
        id: generateMessageId(),
        text: failed.message,
        attachments: userAttachments,
        // Its image files are in no draft or outbox now; keep them until it is put back or
        // discarded.
        release: retainComposerAttachmentFiles(userAttachments),
      };
      setFailedSubmissions((current) => [...current, entry]);
    },
    [],
  );

  const putBackFailedSubmission = useCallback(
    (id: string) => {
      const failed = failedSubmissions.find((entry) => entry.id === id);
      if (!failed) return;
      const next = restoreFailedIntoDraft(readCurrentDraft(), failed);
      replaceUserInput(next.text);
      setSelectedAttachments([...next.attachments]);
      setFailedSubmissions((current) => current.filter((entry) => entry.id !== id));
      failed.release();
    },
    [failedSubmissions, readCurrentDraft, replaceUserInput, setSelectedAttachments],
  );

  const discardFailedSubmission = useCallback(
    (id: string) => {
      failedSubmissions.find((entry) => entry.id === id)?.release();
      setFailedSubmissions((current) => current.filter((entry) => entry.id !== id));
    },
    [failedSubmissions],
  );

  const failedSubmissionsRef = useRef(failedSubmissions);
  failedSubmissionsRef.current = failedSubmissions;
  useEffect(
    () => () => {
      for (const failed of failedSubmissionsRef.current) failed.release();
    },
    [],
  );

  // An animated GIF over the send limit goes out as its first frame; say so without blocking.
  const noticeImagesSentAsStill = useCallback(
    (outgoingAttachments: readonly ComposerAttachment[]) => {
      const images = outgoingAttachments.flatMap((attachment) =>
        attachment.kind === "image" ? [attachment.metadata] : [],
      );
      if (images.length === 0) return;
      void findAttachmentsSentAsStill(images)
        .then((stills) => {
          if (stills.length === 0) return undefined;
          const fileName = stills.map((image) => image.fileName?.trim() || image.id).join(", ");
          toastShowRef.current(
            t("attachments.notices.animatedGifSentAsStill", {
              fileName,
              defaultValue:
                "{{fileName}} is over 8 MB, so it is sent as a still image (first frame).",
            }),
          );
          return undefined;
        })
        .catch((error) => {
          console.warn("[Composer] Could not check images sent as stills:", error);
        });
    },
    [t],
  );

  const sendMessageWithContent = useCallback(
    async (
      outgoingMessage: string,
      outgoingAttachments: ComposerAttachment[],
      forceSend?: boolean,
    ) => {
      if (!isComposerOwner()) return;
      noticeImagesSentAsStill(outgoingAttachments);
      // The submitted files leave the draft at once; keep them until the send settles and
      // they are back in the draft or held as a failed message.
      const releaseOutgoing = retainComposerAttachmentFiles(outgoingAttachments);
      const result = await submitAgentInput({
        message: outgoingMessage,
        attachments: outgoingAttachments,
        hasExternalContent,
        allowEmptySubmit,
        forceSend,
        submitBehavior,
        isAgentRunning,
        // Parent-managed submits are still valid submit paths even when the
        // transport is disconnected, because the parent decides the failure mode.
        canSubmit: Boolean(sendAgentMessageRef.current || onSubmitMessageRef.current),
        queueMessage: ({ message: queuedText, attachments: queuedAttachments }) =>
          queueMessage(queuedText, queuedAttachments),
        submitMessage: async ({ message: submitText, attachments: submitAttachments }) => {
          if (submitBehavior !== "preserve-and-lock") {
            beginSubmit(submitAttachments);
          }
          await submitMessage(submitText, submitAttachments);
        },
        clearDraft,
        setUserInput: replaceUserInput,
        setAttachments: (nextAttachments) => {
          setSelectedAttachments(composerWorkspaceAttachment.userAttachmentsOnly(nextAttachments));
        },
        readCurrentDraft,
        keepFailedSubmission,
        setSendError,
        setIsProcessing,
        onSubmitError: (error) => {
          console.error("[AgentInput] Failed to send message:", error);
        },
        failedToSendMessage: t("composer.errors.failedToSend"),
      }).finally(releaseOutgoing);
      completeSubmit({
        result,
        outgoingAttachments,
      });
    },
    [
      allowEmptySubmit,
      beginSubmit,
      clearDraft,
      completeSubmit,
      hasExternalContent,
      isAgentRunning,
      isComposerOwner,
      keepFailedSubmission,
      noticeImagesSentAsStill,
      queueMessage,
      readCurrentDraft,
      setSelectedAttachments,
      replaceUserInput,
      submitBehavior,
      submitMessage,
      t,
    ],
  );

  const handleSubmit = useCallback(
    (payload: MessagePayload) => {
      if (!isComposerOwner()) return;
      const outgoingAttachments = buildOutgoingAttachments(attachments);
      if (runSideQuestion(payload.text, outgoingAttachments.length > 0)) {
        return;
      }
      const clientSlashCommand = resolveClientSlashCommand({
        text: payload.text,
        hasAttachments: outgoingAttachments.length > 0,
      });
      if (clientSlashCommand && runClientSlashCommand(clientSlashCommand)) {
        return;
      }

      if (blurOnSubmit) {
        messageInputRef.current?.blur();
      }
      void sendMessageWithContent(payload.text, outgoingAttachments, payload.forceSend);
    },
    [
      attachments,
      blurOnSubmit,
      buildOutgoingAttachments,
      isComposerOwner,
      runClientSlashCommand,
      runSideQuestion,
      sendMessageWithContent,
    ],
  );

  const handlePickImage = useCallback(async () => {
    try {
      // Send stays blocked until the picked photos are persisted and in the draft.
      await withImageSelectionPending(async () => {
        const picked = await pickImages();
        if (!picked?.length) return;
        await importImages(
          pickAndPersistImages({
            pickImages: async () => picked,
            persister: composerImageAttachmentPersister,
          }),
        );
      });
    } catch (error) {
      console.error("[Composer] Failed to attach picked image:", error);
      toastErrorRef.current(
        error instanceof Error ? error.message : t("imageAttachmentPicker.failedToSelect"),
      );
    }
  }, [importImages, pickImages, t, withImageSelectionPending]);

  const handlePasteImage = useCallback(async () => {
    try {
      const newImages = await importImages(
        pickAndPersistImages({
          pickImages: async () => {
            const image = await readClipboardImage(Clipboard);
            return image ? [image] : null;
          },
          persister: composerImageAttachmentPersister,
        }),
      );
      if (newImages.length === 0) toastErrorRef.current(t("composer.errors.noClipboardImage"));
    } catch (error) {
      console.error("[Composer] Failed to paste clipboard image:", error);
      toastErrorRef.current(resolveImageAttachError(error, t("composer.errors.pasteImageFailed")));
    }
  }, [importImages, t]);

  const handleNativePasteImages = useCallback(
    (files: readonly NativePastedFile[]) => {
      importImages(
        pickAndPersistImages({
          pickImages: async () => normalizeNativePastedImages(files),
          persister: composerImageAttachmentPersister,
        }),
      ).catch((error: unknown) => {
        console.error("[Composer] Failed to persist pasted image:", error);
        toastErrorRef.current(
          resolveImageAttachError(error, t("composer.errors.pasteImageFailed")),
        );
      });
    },
    [importImages, t],
  );

  const handleImagesDropped = useCallback(
    (batch: Promise<DroppedImages>) => {
      void importImages(batch.then(({ images }) => images));
      void batch.then(({ error }) => {
        if (!error) return undefined;
        return toastErrorRef.current(
          resolveImageAttachError(error, t("imageAttachmentPicker.failedToSelect")),
        );
      });
    },
    [importImages, t],
  );

  const uploadPickedFiles = useCallback(
    async (files: PickedFile[]) => {
      if (files.length === 0) return;
      if (!client) {
        toastErrorRef.current(t("composer.errors.daemonClientDisconnected"));
        return;
      }

      const oversized = files.find((f) => f.bytes.byteLength > MAX_FILE_SIZE_BYTES);
      if (oversized) {
        toastErrorRef.current(
          t("composer.errors.fileTooLarge", { size: "50MB", fileName: oversized.fileName }),
        );
        return;
      }

      setIsUploadingFile(true);
      try {
        const uploaded = await uploadFileAttachments({ client, files });
        addFiles(uploaded);
      } catch (error) {
        console.error("[Composer] Failed to upload file:", error);
        toastErrorRef.current(
          error instanceof Error ? error.message : t("composer.errors.uploadFailed"),
        );
      } finally {
        setIsUploadingFile(false);
      }
    },
    [addFiles, client, t],
  );

  uploadPickedFilesRef.current = uploadPickedFiles;

  const handlePickFile = useCallback(async () => {
    if (!client) {
      toastErrorRef.current(t("composer.errors.daemonClientDisconnected"));
      return;
    }
    try {
      const files = await pickFiles();
      if (!files) return;
      await uploadPickedFiles(files);
    } catch (error) {
      console.error("[Composer] Failed to upload file:", error);
      toastErrorRef.current(
        error instanceof Error ? error.message : t("composer.errors.uploadFailed"),
      );
    }
  }, [client, pickFiles, t, uploadPickedFiles]);

  const handleGenericFilesDropped = useCallback(
    async (items: DroppedItem[]) => {
      try {
        const files = await droppedItemsToPickedFiles(items);
        if (files.length === 0) return;
        if (!client || !isConnected) {
          toastErrorRef.current(t("composer.errors.daemonClientDisconnected"));
          return;
        }
        await uploadPickedFiles(files);
      } catch (error) {
        console.error("[Composer] Failed to upload dropped files:", error);
        toastErrorRef.current(
          error instanceof Error ? error.message : t("composer.errors.uploadFailed"),
        );
      }
    },
    [client, isConnected, t, uploadPickedFiles],
  );

  const handleRemoveAttachment = useCallback(
    (index: number) => {
      githubAutoAttach.markGithubAttachmentRemoved(selectedAttachments[index]);
      const didRemoveWorkspaceAttachment = removeAttachment({
        selectedAttachments,
        index,
      });
      if (didRemoveWorkspaceAttachment) {
        return;
      }
      setSelectedAttachments((prev) =>
        removeComposerAttachmentAtIndex({ attachments: prev, index, deleteAttachments }),
      );
    },
    [githubAutoAttach, removeAttachment, selectedAttachments, setSelectedAttachments],
  );

  // The move is applied to the draft as it is when it arrives, so an image that finished importing
  // or a draft synced from another device during the drag is kept.
  const handleMoveImage = useCallback(
    (key: string, position: number) => {
      setSelectedAttachments((prev) => moveImageAttachment(prev, key, position));
    },
    [setSelectedAttachments],
  );

  const handleOpenAttachment = useCallback(
    (attachment: ComposerAttachment) => {
      openComposerAttachment({
        attachment,
        setLightboxMetadata,
        openWorkspaceAttachment: openAttachment,
        openExternalUrl: (url) => {
          void openExternalUrl(url);
        },
      });
    },
    [openAttachment],
  );

  const cancelAgentFrom = useCallback(
    (source: AgentInterruptSource) => {
      if (!isComposerOwner()) return;
      const targetAgentId = agentIdRef.current;
      const cancellation = cancelComposerAgent({
        client,
        agentId: targetAgentId,
        isAgentRunning,
        isCancellingAgent,
        isConnected,
        source,
      });
      if (!cancellation) return;
      const requestId = beginAgentCancellation(serverId, targetAgentId);
      void cancellation
        .catch((error) => {
          const message = resolveErrorMessage(error);
          if (message && message.trim().length > 0) {
            toastErrorRef.current(message);
          }
        })
        .finally(() => {
          settleAgentCancellation(serverId, targetAgentId, requestId);
        });
      if (isPaneFocusedRef.current) messageInputRef.current?.focus();
    },
    [
      beginAgentCancellation,
      client,
      isAgentRunning,
      isCancellingAgent,
      isConnected,
      isComposerOwner,
      serverId,
      settleAgentCancellation,
    ],
  );
  const handleCancelAgent = useCallback(() => cancelAgentFrom("button"), [cancelAgentFrom]);

  // Daseo delta 157: Escape interrupts on the second press inside the window. The ref answers a
  // second press that lands before React re-renders; the state drives the hint line.
  const interruptArmingRef = useRef<InterruptArming>(IDLE_INTERRUPT_ARMING);
  const [isInterruptArmed, setIsInterruptArmed] = useState(false);
  const disarmInterrupt = useCallback(() => {
    interruptArmingRef.current = IDLE_INTERRUPT_ARMING;
    setIsInterruptArmed(false);
  }, []);
  const handleInterruptEscape = useCallback(() => {
    const result = pressInterruptEscape(interruptArmingRef.current, {
      now: Date.now(),
      agentId: agentIdRef.current,
      consumed: autocompleteOwnsEscapeRef.current,
    });
    interruptArmingRef.current = result.arming;
    setIsInterruptArmed(result.arming.status === "armed");
    if (result.interrupt) cancelAgentFrom("escape");
  }, [cancelAgentFrom]);
  useEffect(() => {
    if (!isInterruptArmed) return undefined;
    const timer = setTimeout(disarmInterrupt, INTERRUPT_ARM_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [disarmInterrupt, isInterruptArmed]);
  useEffect(() => {
    disarmInterrupt();
  }, [agentId, disarmInterrupt]);
  useEffect(() => {
    if (!isAgentRunning || !isPaneFocused) disarmInterrupt();
  }, [disarmInterrupt, isAgentRunning, isPaneFocused]);

  const focusMessageInputForKeyboardAction = useCallback(() => {
    focusMessageInputWithPlatformStrategy(messageInputRef, isComposerOwner);
  }, [isComposerOwner]);

  const handleKeyboardAction = useCallback(
    (action: KeyboardActionDefinition): boolean =>
      dispatchComposerKeyboardAction({
        action,
        isPaneFocused,
        messageInputRef,
        isAgentRunning,
        isCancellingAgent,
        isConnected,
        handleInterruptEscape,
        focusMessageInputForKeyboardAction,
      }),
    [
      focusMessageInputForKeyboardAction,
      handleInterruptEscape,
      isAgentRunning,
      isCancellingAgent,
      isConnected,
      isPaneFocused,
    ],
  );

  useKeyboardActionHandler({
    handlerId: keyboardHandlerIdRef.current,
    actions: [
      "agent.interrupt",
      "message-input.focus",
      "message-input.send",
      "message-input.dictation-toggle",
      "message-input.attach-menu-open",
      "message-input.dictation-cancel",
      "message-input.dictation-confirm",
      "message-input.voice-toggle",
      "message-input.voice-mute-toggle",
    ],
    enabled: isPaneFocused,
    priority: resolveKeyboardPriority(isMessageInputFocused),
    isActive: isComposerOwner,
    handle: handleKeyboardAction,
  });

  const { style: keyboardAnimatedStyle } = useKeyboardShiftStyle({
    mode: "translate",
    enabled: !externalKeyboardShift,
  });

  const isVoiceModeForAgent = resolveIsVoiceModeForAgent(voice, serverId, agentId);

  const handleToggleRealtimeVoice = useCallback(() => {
    if (!isComposerOwner()) return;
    attemptStartRealtimeVoice({
      voice,
      isConnected,
      hasAgent,
      serverId,
      agentId,
      toastErrorRef,
    });
  }, [agentId, hasAgent, isComposerOwner, isConnected, serverId, voice]);

  const handleEditQueuedMessage = useCallback(
    (id: string) => {
      if (!isComposerOwner()) return;
      void editQueuedComposerMessage({
        serverId,
        agentId,
        messageId: id,
        queue: queueWriter,
        ...(client ? { receiptResolver: client } : {}),
      })
        .then((result) => {
          if (!result) return undefined;
          replaceUserInput(result.text);
          setSelectedAttachments(result.attachments);
          return undefined;
        })
        .catch((error) => {
          setSendError(error instanceof Error ? error.message : t("composer.errors.failedToSend"));
        });
    },
    [
      agentId,
      client,
      isComposerOwner,
      queueWriter,
      replaceUserInput,
      serverId,
      setSelectedAttachments,
      t,
    ],
  );

  const handleSendQueuedNow = useCallback(
    async (id: string) => {
      if (!isComposerOwner()) return;
      if (!sendAgentMessageRef.current && !onSubmitMessageRef.current) return;
      // Reuse the regular send path; steer-capable providers accept this into
      // the active turn, while other providers preserve their legacy behavior.
      const result = await sendQueuedComposerMessageNow({
        serverId,
        agentId,
        messageId: id,
        queue: queueWriter,
        submitMessage: ({ text, attachments: queuedAttachments, clientMessageId }) =>
          submitMessage(text, queuedAttachments, clientMessageId),
        ...(client ? { receiptResolver: client } : {}),
        failedToSendMessage: t("composer.errors.failedToSend"),
      });
      if (result.status === "failed") {
        setSendError(result.errorMessage);
      }
    },
    [agentId, client, isComposerOwner, queueWriter, serverId, submitMessage, t],
  );

  const handleDiscardQueuedMessage = useCallback(
    async (id: string) => {
      if (!isComposerOwner()) return;
      const confirmed = await confirmDialog({
        title: t("composer.attachments.discardUncertainTitle"),
        message: t("composer.attachments.discardUncertainMessage"),
        confirmLabel: t("composer.attachments.discardUncertainMessageAction"),
        cancelLabel: t("common.cancel"),
        destructive: true,
      });
      if (!confirmed || !isComposerOwner()) return;
      try {
        await discardQueuedComposerMessage({
          serverId,
          agentId,
          messageId: id,
          queue: queueWriter,
          ...(client ? { receiptResolver: client } : {}),
        });
      } catch (error) {
        setSendError(error instanceof Error ? error.message : t("composer.errors.failedToSend"));
      }
    },
    [agentId, client, isComposerOwner, queueWriter, serverId, t],
  );

  const queueWriteInFlightRef = useRef(false);
  const handleQueue = useCallback(
    (payload: MessagePayload) => {
      if (!isComposerOwner()) return;
      const outgoingAttachments = buildOutgoingAttachments(attachments);
      if (runSideQuestion(payload.text, outgoingAttachments.length > 0)) {
        return;
      }
      const clientSlashCommand = resolveClientSlashCommand({
        text: payload.text,
        hasAttachments: outgoingAttachments.length > 0,
      });
      if (clientSlashCommand && runClientSlashCommand(clientSlashCommand)) {
        return;
      }
      // The text stays until the write is durable, so a second press in that window must not
      // queue it twice. Nothing is lost by ignoring it: the text is still in the composer.
      if (queueWriteInFlightRef.current) return;
      queueWriteInFlightRef.current = true;
      noticeImagesSentAsStill(outgoingAttachments);
      // Clear only after the queue write is durable, and only what was queued.
      void queueMessage(payload.text, outgoingAttachments)
        .then(() => {
          setSendError(null);
          clearSubmittedFromDraft(
            {
              readCurrentDraft,
              setUserInput: replaceUserInput,
              setAttachments: (nextAttachments) => setSelectedAttachments(nextAttachments),
            },
            { text: payload.text, attachments: attachments },
          );
          return undefined;
        })
        .catch((error) => {
          console.error("[Composer] Failed to queue message:", error);
          setSendError(error instanceof Error ? error.message : t("composer.errors.failedToSend"));
        })
        .finally(() => {
          queueWriteInFlightRef.current = false;
        });
    },
    [
      attachments,
      buildOutgoingAttachments,
      isComposerOwner,
      noticeImagesSentAsStill,
      queueMessage,
      readCurrentDraft,
      replaceUserInput,
      runClientSlashCommand,
      runSideQuestion,
      setSelectedAttachments,
      t,
    ],
  );

  const hasSendableContent = userInput.trim().length > 0 || selectedAttachments.length > 0;

  // Handle keyboard navigation for command autocomplete.
  const handleCommandKeyPress = useCallback(
    (event: { key: string; preventDefault: () => void }) => {
      if (!isComposerOwner()) return false;
      return autocompleteOnKeyPressRef.current(event);
    },
    [isComposerOwner],
  );

  const cancelButtonStyle = useMemo(
    () => buildCancelButtonStyle(isConnected, isCancellingAgent),
    [isConnected, isCancellingAgent],
  );

  const isVoiceSwitching = voice?.isVoiceSwitching ?? false;
  const voiceButtonDisabled = !isConnected || isVoiceSwitching;
  const realtimeVoiceButtonStyle = useMemo(
    () => buildRealtimeVoiceButtonStyle(voiceButtonDisabled),
    [voiceButtonDisabled],
  );

  const activeActionContent = useMemo(
    () => (
      <ComposerCancelButton
        cancelButtonStyle={cancelButtonStyle}
        handleCancelAgent={handleCancelAgent}
        isConnected={isConnected}
        isCancellingAgent={isCancellingAgent}
        isInterruptArmed={isInterruptArmed}
        agentInterruptKeys={agentInterruptKeys}
        t={t}
      />
    ),
    [
      agentInterruptKeys,
      cancelButtonStyle,
      handleCancelAgent,
      isCancellingAgent,
      isConnected,
      isInterruptArmed,
      t,
    ],
  );

  const rightContent = useMemo(
    () => (
      <ComposerRightControlsSlot
        isVoiceModeForAgent={isVoiceModeForAgent}
        hasAgent={hasAgent}
        isAgentRunning={isAgentRunning}
        hasSendableContent={hasSendableContent}
        isCompact={isCompactLayout}
        showVoice={mode.showVoice}
        handleToggleRealtimeVoice={handleToggleRealtimeVoice}
        isConnected={isConnected}
        isVoiceSwitching={isVoiceSwitching}
        realtimeVoiceButtonStyle={realtimeVoiceButtonStyle}
        voiceToggleKeys={voiceToggleKeys}
        t={t}
      />
    ),
    [
      handleToggleRealtimeVoice,
      hasAgent,
      hasSendableContent,
      isAgentRunning,
      isConnected,
      isCompactLayout,
      isVoiceModeForAgent,
      isVoiceSwitching,
      mode.showVoice,
      realtimeVoiceButtonStyle,
      t,
      voiceToggleKeys,
    ],
  );

  const { contextWindowMaxTokens, contextWindowUsedTokens } = resolveContextWindowValues(
    agentState.contextWindowMaxTokens,
    agentState.contextWindowUsedTokens,
  );

  const contextWindowPending = agentState.status === "initializing" || isAgentRunning;
  const contextWindowMeterGlyphSize = isCompactLayout ? ICON_SIZE.md : buttonIconSize;

  const contextWindowMeter = useMemo(
    () =>
      renderContextWindowMeter(
        contextWindowMaxTokens,
        contextWindowUsedTokens,
        agentState.totalCostUsd,
        false,
        serverId,
        agentState.provider,
        contextWindowPending,
        contextWindowMeterGlyphSize,
      ),
    [
      contextWindowMaxTokens,
      contextWindowUsedTokens,
      agentState.totalCostUsd,
      serverId,
      agentState.provider,
      contextWindowPending,
      contextWindowMeterGlyphSize,
    ],
  );
  const beforeVoiceContent = useMemo(
    () => resolveContextWindowPlacement(contextWindowMeter, hasAgent),
    [contextWindowMeter, hasAgent],
  );

  const hasGithubAttachment = useMemo(
    () =>
      selectedAttachments.some(
        (attachment) =>
          attachment.kind === "forge_change_request" ||
          attachment.kind === "forge_issue" ||
          attachment.kind === "github_pr" ||
          attachment.kind === "github_issue",
      ),
    [selectedAttachments],
  );
  // Composer stays mounted for each focused agent, so avoid a forge CLI call
  // until the forge-specific picker or attachment presentation is visible.
  const { forge } = useCheckoutPrStatusQuery({
    serverId,
    cwd,
    enabled: isConnected && cwd.trim().length > 0 && (isGithubPickerOpen || hasGithubAttachment),
  });
  const forgePresentation = useMemo(() => getForgePresentation(forge), [forge]);

  const githubSearchQueryTrimmed = githubSearchQuery.trim();
  const githubSearchResultsQuery = useForgeSearchQuery({
    client,
    serverId,
    cwd,
    query: githubSearchQueryTrimmed,
    supportsForgeSearch,
    enabled: resolveGithubSearchEnabled(isGithubPickerOpen, isConnected, cwd),
  });

  const githubSearchItemsRaw = githubSearchResultsQuery.data?.items;
  const githubSearchItems = useMemo(() => githubSearchItemsRaw ?? [], [githubSearchItemsRaw]);
  const githubSearchOptions: ComboboxOption[] = useMemo(
    () =>
      githubSearchItems.map((item) => {
        const presentation = getForgePresentation(item.forge ?? "github");
        const numberPrefix =
          item.kind === "change_request"
            ? presentation.numberPrefix
            : presentation.issueNumberPrefix;
        return {
          id: `${item.kind}:${item.number}`,
          label: `${numberPrefix}${item.number} ${item.title}`,
          description: githubSearchQueryTrimmed,
        };
      }),
    [githubSearchItems, githubSearchQueryTrimmed],
  );

  const attachmentMenuItems = useMemo<AttachmentMenuItem[]>(() => {
    const items: AttachmentMenuItem[] = [
      {
        id: "image",
        label: t("composer.attachments.addImage"),
        icon: <ThemedImageIcon size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
        onSelect: () => {
          void handlePickImage();
        },
      },
    ];
    if (isNative) {
      items.push({
        id: "paste-image",
        label: t("composer.attachments.pasteImage"),
        icon: <ThemedClipboardPaste size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
        onSelect: () => {
          void handlePasteImage();
        },
      });
    }
    items.push(
      {
        id: "github",
        label: t("composer.attachments.addIssueOrPr", {
          context: forgePresentation.changeRequestContext,
        }),
        icon: renderForgeAttachmentIcon(forgePresentation.icon),
        onSelect: () => {
          setIsGithubPickerOpen(true);
        },
      },
      ...pluginAttachments.menuItems,
      {
        id: "file",
        label: t("composer.attachments.addFile"),
        icon: <ThemedPaperclip size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
        onSelect: () => {
          void handlePickFile();
        },
      },
    );
    return items;
  }, [
    forgePresentation,
    handlePasteImage,
    handlePickFile,
    handlePickImage,
    pluginAttachments.menuItems,
    t,
  ]);

  const handleToggleGithubItem = useCallback(
    (item: ForgeSearchItem) => {
      const nextAttachments = toggleGithubAttachmentFromPicker({
        current: attachments,
        item,
        markGithubAttachmentRemoved: githubAutoAttach.markGithubAttachmentRemoved,
      });
      setSelectedAttachments(nextAttachments);
      setIsGithubPickerOpen(false);
      setGithubSearchQuery("");
    },
    [
      attachments,
      githubAutoAttach,
      setSelectedAttachments,
      setGithubSearchQuery,
      setIsGithubPickerOpen,
    ],
  );

  const leftContent = useMemo(
    () =>
      renderLeftContent({
        agentControls,
        agentId,
        serverId,
        focusInput,
        isCompactLayout,
        isPaneFocused,
        showAgentControls: mode.showAgentControls,
      }),
    [
      agentControls,
      agentId,
      focusInput,
      isCompactLayout,
      isPaneFocused,
      mode.showAgentControls,
      serverId,
    ],
  );

  const handleAttachButtonRef = useCallback((node: View | null) => {
    attachButtonRef.current = node;
  }, []);

  const handleSelectionChange = useCallback((selection: { start: number; end: number }) => {
    setCursorIndex(selection.start);
  }, []);

  const handleFocusChange = useCallback(
    (focused: boolean) => {
      setIsMessageInputFocused(focused);
      if (draftKey) composerActivity.setFocused(draftKey, focused);
      if (focused) {
        onAttentionInputFocus?.();
      }
    },
    [draftKey, onAttentionInputFocus],
  );
  const handleDictationActiveChange = useMemo(
    () =>
      draftKey ? (active: boolean) => composerActivity.setDictating(draftKey, active) : undefined,
    [draftKey],
  );
  useEffect(() => {
    if (!draftKey) return;
    return () => composerActivity.setFocused(draftKey, false);
  }, [draftKey]);

  const handleLightboxClose = useCallback(() => {
    setLightboxMetadata(null);
  }, []);
  const lightboxSource = useMemo<ImageLightboxSource | null>(
    () => (lightboxMetadata ? { type: "attachment", metadata: lightboxMetadata } : null),
    [lightboxMetadata],
  );

  const handleGithubPickerOpenChange = useCallback(
    (open: boolean) => {
      setIsGithubPickerOpen(open);
      if (!open) {
        setGithubSearchQuery("");
      }
    },
    [setGithubSearchQuery],
  );

  const renderGithubPickerOption = useCallback(
    ({ option, active }: { option: ComboboxOption; selected: boolean; active: boolean }) => {
      const item = findGithubItemByOption(githubSearchItems, option.id);
      if (!item) {
        return <View key={option.id} />;
      }
      const selected = isAttachmentSelectedForGithubItem(selectedAttachments, item);
      return (
        <GithubPickerOption
          key={option.id}
          testID={`composer-github-option-${option.id}`}
          label={option.label}
          selected={selected}
          active={active}
          item={item}
          onToggle={handleToggleGithubItem}
        />
      );
    },
    [githubSearchItems, selectedAttachments, handleToggleGithubItem],
  );

  const composerContainerStyle = useMemo(
    () => [animatedStaticStyles.container, keyboardAnimatedStyle],
    [keyboardAnimatedStyle],
  );
  const inputAreaContainerStyle = useMemo(
    () => [styles.inputAreaContainer, isComposerLocked && styles.inputAreaLocked],
    [isComposerLocked],
  );

  const attachmentLabels = useMemo<ComposerAttachmentLabels>(
    () => ({
      openImage: t("composer.attachments.openImage"),
      removeImage: t("composer.attachments.removeImage"),
      removeFile: t("composer.attachments.removeFile"),
      numbered: (label, number) => t("composer.attachments.numbered", { label, number }),
      openGithub: (kind, numberLabel) =>
        t("composer.attachments.openGithub", { kind, number: numberLabel }),
      removeGithub: (kind, numberLabel) =>
        t("composer.attachments.removeGithub", { kind, number: numberLabel }),
    }),
    [t],
  );
  const renderAttachmentPill = useCallback(
    (pill: AttachmentTrayPill) =>
      renderComposerAttachmentPill({
        ...pill,
        disabled: isComposerLocked,
        onOpen: handleOpenAttachment,
        onRemove: handleRemoveAttachment,
        labels: attachmentLabels,
      }),
    [attachmentLabels, handleOpenAttachment, handleRemoveAttachment, isComposerLocked],
  );
  const attachmentTray = useMemo(
    () =>
      selectedAttachments.length === 0 ? null : (
        <AttachmentTray
          attachments={selectedAttachments}
          disabled={isComposerLocked}
          onMoveImage={handleMoveImage}
          renderPill={renderAttachmentPill}
        />
      ),
    [handleMoveImage, isComposerLocked, renderAttachmentPill, selectedAttachments],
  );

  const queueList = useMemo(
    () =>
      renderQueueTrack({
        queuedMessages,
        handleEditQueuedMessage,
        handleSendQueuedNow,
        handleDiscardQueuedMessage,
        labels: {
          edit: t("composer.attachments.editQueuedMessage"),
          sendNow: t("composer.attachments.sendQueuedMessageNow"),
          restore: t("composer.attachments.restoreUncertainMessage"),
          retry: t("composer.attachments.retryUncertainMessage"),
          discard: t("composer.attachments.discardUncertainMessageAction"),
          deliveryUnknown: t("composer.attachments.deliveryUnknown"),
          inFlight: t("composer.attachments.deliveryInFlight"),
          rejected: t("composer.attachments.deliveryRejected"),
        },
      }),
    [handleDiscardQueuedMessage, handleEditQueuedMessage, handleSendQueuedNow, queuedMessages, t],
  );

  const messageInputContainerRef = useRef<View>(null);

  const isSubmitLoadingVisible =
    isProcessing ||
    isSubmitLoading ||
    isUploadingFile ||
    isImportingImages ||
    isProcessingImageSelection;
  const isSubmitDisabled =
    isSubmitLoadingVisible || (waitForGithubAutoAttachOnSubmit && githubAutoAttach.isResolving);

  // Disable drops while submitting/uploading: the submit path clears and restores attachments,
  // so a drop in that window would be lost or land on a locked draft. `disabled` hides the
  // backdrop and rejects the drop atomically, instead of accepting a drop with no feedback.
  // Images still importing hold Send but not the next drop, which lands after them.
  useFileDrop(
    {
      onImages: handleImagesDropped,
      onGenericFiles: handleGenericFilesDropped,
      onWorkspaceFile: handleWorkspaceFileDropped,
    },
    { disabled: isProcessing || isSubmitLoading || isUploadingFile || !isPaneFocused },
  );

  const messageInputAutoFocus = autoFocus && isDesktopWebBreakpoint;
  const submitLoadingPressHandler = isAgentRunning ? handleCancelAgent : undefined;
  const sendErrorNode = useMemo(
    () => (sendError ? <Text style={styles.sendErrorText}>{sendError}</Text> : null),
    [sendError],
  );
  const failedSubmissionLabels = useMemo(
    () => ({
      notSent: t("composer.failedSubmission.notSent", { defaultValue: "Not sent" }),
      putBack: t("composer.failedSubmission.putBack", { defaultValue: "Put back in the composer" }),
      discard: t("composer.failedSubmission.discard", { defaultValue: "Discard" }),
    }),
    [t],
  );
  const failedSubmissionNodes = useMemo(
    () =>
      failedSubmissions.length === 0 ? null : (
        <View style={styles.queueTrack}>
          {failedSubmissions.map((item) => (
            <FailedSubmissionRow
              key={item.id}
              item={item}
              onPutBack={putBackFailedSubmission}
              onDiscard={discardFailedSubmission}
              labels={failedSubmissionLabels}
            />
          ))}
        </View>
      ),
    [discardFailedSubmission, failedSubmissionLabels, failedSubmissions, putBackFailedSubmission],
  );
  const githubEmptyText = githubSearchResultsQuery.isFetching
    ? t("composer.github.searching")
    : t("composer.github.noResults");
  const autocompleteVisible = autocomplete.isVisible && isPaneFocused && mode.showAutocomplete;

  return (
    <ComposerKeyboardScopeProvider isActiveComposer={isPaneFocused}>
      <Animated.View style={composerContainerStyle}>
        <AttachmentLightbox source={lightboxSource} onClose={handleLightboxClose} />
        {/* Input area */}
        <View style={inputAreaContainerStyle}>
          <View style={styles.inputAreaContent}>
            {queueList}
            {failedSubmissionNodes}
            {sendErrorNode}

            <View ref={messageInputContainerRef} style={styles.messageInputContainer}>
              <AutocompletePopover
                visible={autocompleteVisible}
                anchorRef={messageInputContainerRef}
                options={autocomplete.options}
                selectedIndex={autocomplete.selectedIndex}
                onSelect={autocomplete.onSelectOption}
                isLoading={autocomplete.isLoading}
                errorMessage={autocomplete.errorMessage}
                loadingText={autocomplete.loadingText}
                emptyText={autocomplete.emptyText}
              />

              {/* MessageInput handles everything: text, dictation, attachments, all buttons */}
              <StableMessageInput
                key={`${serverId}:${agentId}`}
                ref={messageInputRef}
                value={userInput}
                onChangeText={setUserInput}
                onReplaceText={onReplaceText}
                onSubmit={handleSubmit}
                hasExternalContent={hasExternalContent}
                allowEmptySubmit={allowEmptySubmit}
                submitButtonAccessibilityLabel={submitButtonAccessibilityLabel}
                submitButtonTestID={submitButtonTestID}
                isSubmitDisabled={isSubmitDisabled}
                isSubmitLoading={isSubmitLoadingVisible}
                preserveHeightOnSubmit={submitBehavior === "preserve-and-lock"}
                attachments={selectedAttachments}
                cwd={cwd}
                attachmentMenuItems={attachmentMenuItems}
                onAttachButtonRef={handleAttachButtonRef}
                onImportImages={importImages}
                onPasteImages={handleNativePasteImages}
                client={client}
                isReadyForDictation={isDictationReady}
                placeholder={messagePlaceholder}
                autoFocus={messageInputAutoFocus}
                autoFocusKey={`${serverId}:${agentId}:${autoFocusKey ?? ""}`}
                disabled={isSubmitLoading || !isDraftHydrated}
                isPaneFocused={isPaneFocused}
                isSubmitOwner={isComposerOwner}
                leftContent={leftContent}
                beforeVoiceContent={beforeVoiceContent}
                rightContent={rightContent}
                activeActionContent={activeActionContent}
                voiceServerId={serverId}
                voiceAgentId={agentId}
                isAgentRunning={isAgentRunning}
                defaultSendBehavior={defaultSendBehavior}
                onQueue={handleQueue}
                onSubmitLoadingPress={submitLoadingPressHandler}
                onKeyPress={handleCommandKeyPress}
                onSelectionChange={handleSelectionChange}
                onFocusChange={handleFocusChange}
                onDictationActiveChange={handleDictationActiveChange}
                onHeightChange={onComposerHeightChange}
                inputWrapperStyle={inputWrapperStyle}
                attachmentSlot={attachmentTray}
                inputMode={inputMode}
                readOnly={readOnly}
                textReplacementKey={textReplacementKey}
                submitLabel={submitLabel}
                quickAsk={quickAsk}
              />
              <Combobox
                options={githubSearchOptions}
                value=""
                onSelect={noop}
                keepOpenOnSelect
                searchable
                searchPlaceholder={t("composer.github.searchPlaceholder", {
                  context: forgePresentation.changeRequestContext,
                })}
                title={t("composer.github.title", {
                  context: forgePresentation.changeRequestContext,
                })}
                open={isGithubPickerOpen}
                onOpenChange={handleGithubPickerOpenChange}
                onSearchQueryChange={setGithubSearchQuery}
                desktopPlacement="top-start"
                anchorRef={attachButtonRef}
                emptyText={githubEmptyText}
                renderOption={renderGithubPickerOption}
              />
              {pluginAttachments.picker}
            </View>
          </View>
        </View>
      </Animated.View>
    </ComposerKeyboardScopeProvider>
  );
}

const animatedStaticStyles = RNStyleSheet.create({
  container: {
    flexDirection: "column",
    position: "relative",
  },
});

const styles = StyleSheet.create((theme: Theme) => ({
  inputAreaContainer: {
    position: "relative",
    minHeight: FOOTER_HEIGHT,
    marginHorizontal: "auto",
    alignItems: "center",
    width: "100%",
    overflow: "visible",
    paddingHorizontal: theme.spacing[4],
    // Daseo delta 113: on wide layouts the prompt line's own vertical padding (delta 53) is the
    // composer's bottom inset, so its hint line ends one spacing step above the window edge with
    // the status line gone. A second step here, left from the boxed input, read as an empty band.
    // Phones keep theirs: their prompt line is tighter and the status line never showed there.
    paddingBottom: {
      xs: theme.spacing[4],
      md: 0,
    },
  },
  inputAreaLocked: {
    opacity: 0.6,
  },
  // Daseo delta 89: the prompt line spans the pane, on the transcript's left inset.
  inputAreaContent: {
    width: "100%",
    gap: theme.spacing[3],
  },
  messageInputContainer: {
    position: "relative",
    width: "100%",
    gap: theme.spacing[3],
  },
  rightControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  contextWindowMeterSlot: {
    width: 28,
    height: 28,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  realtimeVoiceButtonActive: {
    backgroundColor: theme.colors.palette.green[600],
    borderColor: theme.colors.palette.green[800],
  },
  tooltipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  tooltipText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.popoverForeground,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  queueTrack: {
    flexDirection: "column",
    gap: theme.spacing[2],
  },
  queueItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    gap: theme.spacing[2],
  },
  queueContent: {
    flex: 1,
    alignItems: "flex-start",
    gap: theme.spacing[1],
  },
  queueText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  queueActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  queueActionButton: {
    width: 32,
    height: 32,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
  },
  queueSendButton: {
    backgroundColor: theme.colors.accent,
  },
  sendErrorText: {
    color: theme.colors.palette.red[500],
    fontSize: theme.fontSize.sm,
  },
})) as unknown as Record<string, object>;

const ThemedStopSpinner = withUnistyles(LoadingSpinner, (theme) => ({
  color: theme.colors.foregroundMuted,
}));
const ThemedPencil = withUnistyles(Pencil);
const ThemedArrowUp = withUnistyles(ArrowUp);
const ThemedTrash = withUnistyles(Trash2);
const ThemedGitPullRequest = withUnistyles(GitPullRequest);
const ThemedCircleDot = withUnistyles(CircleDot);
const ThemedPaperclip = withUnistyles(Paperclip);
const ThemedImageIcon = withUnistyles(ImageIcon);
const ThemedClipboardPaste = withUnistyles(ClipboardPaste);
const ThemedFileText = withUnistyles(FileText);
const iconForegroundMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const iconForegroundMutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const iconAccentForegroundMapping = (theme: Theme) => ({ color: theme.colors.accentForeground });

function renderForgeAttachmentIcon(icon: string): ReactElement {
  return (
    <ForgeBrandIcon iconKind={icon} size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />
  );
}

const githubPrPillIcon = (
  <ThemedGitPullRequest size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
);
const githubIssuePillIcon = (
  <ThemedCircleDot size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
);
const filePillIcon = <ThemedFileText size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />;
