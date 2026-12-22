import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { KeyboardShiftContext } from "@/hooks/keyboard-shift-context";
import { useKeyboardHeight } from "@/hooks/use-keyboard-height";
import { resolveMaxInputHeight } from "./input-height";
import {
  Keyboard,
  View,
  Text,
  useWindowDimensions,
  type LayoutChangeEvent,
  NativeSyntheticEvent,
  TextInputContentSizeChangeEventData,
  TextInputKeyPressEventData,
  TextInputSelectionChangeEventData,
} from "react-native";
import {
  useState,
  useRef,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  useMemo,
  forwardRef,
} from "react";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { Theme } from "@/styles/theme";
import { useDictation } from "@/hooks/use-dictation";
import { DictationOverlay } from "@/components/dictation-controls";
import { RealtimeVoiceOverlay } from "@/components/realtime-voice-overlay";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useSessionStore } from "@/stores/session-store";
import { useVoiceOptional } from "@/contexts/voice-context";
import { useToast } from "@/contexts/toast-context";
import { resolveVoiceUnavailableMessage } from "@/utils/server-info-capabilities";
import {
  clipboardDataMayContainImage,
  collectImageFilesFromClipboardData,
  persistClipboardImageCandidates,
  withImagePastePending,
} from "@/utils/image-attachments-from-files";
import { getDesktopHost } from "@/desktop/host";
import type { ComposerAttachment } from "@/attachments/types";
import type { ImageAttachment, MessagePayload } from "@/composer/types";
import { focusWithRetries } from "@/utils/web-focus";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Shortcut } from "@/components/ui/shortcut";
import { JumpToBottomHint } from "@/composer/jump-to-bottom";
import {
  HINT_LINE_HIT_SLOP,
  HINT_LINE_LABELS,
  HINT_LINE_RECORDING_MARK,
  HintKey,
  HintKeycap,
  HintLineWidthContext,
  HintWord,
  hintLineStyles,
} from "@/composer/hint-line";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useShortcutKeys } from "@/hooks/use-shortcut-keys";
import { useIosHardwareKeyboardSubmit } from "@/hooks/use-ios-hardware-keyboard-submit";
import { type ShortcutKey } from "@/utils/format-shortcut";
import type { MessageInputKeyboardActionKind } from "@/keyboard/actions";
import { isImeComposingKeyboardEvent } from "@/utils/keyboard-ime";
import { isNative, isWeb } from "@/constants/platform";
import { nativeRootFontFamily } from "@/screens/settings/appearance/native-root-font";
import { useComposerQuickAsk } from "@/composer/quick-ask/use-quick-ask-voice";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useHostRouteServerId } from "@/navigation/host-route-context";
import { ShellPromptSpans } from "./shell-prompt-view";
import { useShellPromptParts } from "./use-shell-prompt-parts";
import { useComposerHeightMirror } from "./height-mirror";
import { resolveComposerInputMode, type ComposerInputMode } from "@/composer/input-mode";
import { pasteLinkedClipboardText } from "@/composer/pasted-text";
import { hasFinePointer } from "@/hooks/use-fine-pointer";
import type { NativePastedFile } from "@/composer/native-pasted-image";
import {
  EditingTextInput,
  type EditingTextInputHandle as ComposerTextInputHandle,
  type EditingTextInputProps,
} from "@/components/ui/text-input";
import {
  createPendingNativeTextReplacement,
  resolveNativeTextChangeAfterReplacement,
  sharedPrefixLength,
  type PendingNativeTextReplacement,
} from "@/components/ui/text-input/native-replacement";

// Daseo delta 89: the placeholder is the prompt's dim hint, in the extra-muted text colour (the
// surface4 fill it used read at 1.5:1 on the aubergine background).
const ComposerTextInput = withUnistyles(EditingTextInput, (theme) => ({
  placeholderTextColor: theme.colors.foregroundExtraMuted,
}));
import {
  resolveSendTooltipLabel,
  resolveSubmitAccessibilityLabel,
  resolveVoiceAccessibilityLabel,
  resolveVoiceTooltipText,
} from "./labels";
import {
  applyDictationTranscript,
  computeCanStartDictation,
  resolveComposerSurfacePresentation,
  runAlternateSendAction,
  runDefaultSendAction,
  runMessageInputKeyboardAction,
  stopRealtimeVoice,
} from "./state";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";

const DEFAULT_SEND_KEYS: ShortcutKey[][] = [["Enter"]];
// Key hints the composer's own key handling honours (handleDesktopKeyPressImpl leaves Shift+Enter
// to the textarea; `/` and `@` open the command and file autocomplete).
const NEWLINE_KEYS: ShortcutKey[][] = [["shift", "Enter"]];
const COMMANDS_KEYS: ShortcutKey[][] = [["/"]];
const FILES_KEYS: ShortcutKey[][] = [["@"]];
const COMPOSER_INPUT_DATASET = { composerInput: "" } as const;

export interface AttachmentMenuItem {
  id: string;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  icon?: React.ReactElement | null;
}

export interface MessageInputProps {
  value: string;
  onChangeText: (text: string) => void;
  /** Persists application-owned replacements separately from ordinary native edits. */
  onReplaceText?: (text: string) => void;
  onSubmit: (payload: MessagePayload) => void;
  /** When true, the submit button is enabled even without text or images (e.g. external attachment selected). */
  hasExternalContent?: boolean;
  /** When true, the submit button stays visible and can submit even with no content. */
  allowEmptySubmit?: boolean;
  /** Optional accessibility label for the primary submit button. */
  submitButtonAccessibilityLabel?: string;
  /** Optional testID for the primary submit button. */
  submitButtonTestID?: string;
  isSubmitDisabled?: boolean;
  isSubmitLoading?: boolean;
  /** When true, keep the grown input height after submit (text is preserved, not cleared). */
  preserveHeightOnSubmit?: boolean;
  attachments: ComposerAttachment[];
  cwd: string;
  attachmentMenuItems: AttachmentMenuItem[];
  onAttachButtonRef?: (node: View | null) => void;
  onAddImages?: (images: ImageAttachment[]) => void;
  onPasteImages?: (files: readonly NativePastedFile[]) => void;
  onImagePastePendingChange?: (delta: 1 | -1) => void;
  client: DaemonClient | null;
  /** Dictation start gate from host runtime (socket connected + directory ready). */
  isReadyForDictation?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  autoFocusKey?: string;
  disabled?: boolean;
  /** True when this composer's pane is focused. Used to gate global hotkeys and stop dictation when hidden. */
  isPaneFocused?: boolean;
  /** Submit-time ownership check for retained panes and delayed native events. */
  isSubmitOwner?: () => boolean;
  /** Content to render on the left side of the composer toolbar (e.g., AgentControls) */
  leftContent?: React.ReactNode;
  /** Content to render on the right side before the voice button (e.g., context window meter) */
  beforeVoiceContent?: React.ReactNode;
  /** Auxiliary content to render on the right side after the voice button. */
  rightContent?: React.ReactNode;
  /** Primary action to render when the agent is active and the composer has no sendable content. */
  activeActionContent?: React.ReactNode;
  voiceServerId?: string;
  voiceAgentId?: string;
  /** When true and there's sendable content, calls onQueue instead of onSubmit */
  isAgentRunning?: boolean;
  /** Controls what the default send action (Enter, send button, dictation) does
   *  when the agent is running. "steer" submits into supported active turns;
   *  "queue" waits until the current turn settles. */
  defaultSendBehavior?: "steer" | "queue";
  /** Callback for queue button when agent is running */
  onQueue?: (payload: MessagePayload) => void;
  /** Optional handler used when submit button is in loading state. */
  onSubmitLoadingPress?: () => void;
  /** Intercept key press events before default handling. Return true to prevent default. */
  onKeyPress?: (event: { key: string; preventDefault: () => void }) => boolean;
  /** Reports cursor selection updates from the underlying input. */
  onSelectionChange?: (selection: { start: number; end: number }) => void;
  onFocusChange?: (focused: boolean) => void;
  /** Daseo delta 139: true while dictation records or transcribes into this input. */
  onDictationActiveChange?: (active: boolean) => void;
  onHeightChange?: (height: number) => void;
  /** Extra styles merged onto the input wrapper (e.g. elevated background). */
  inputWrapperStyle?: import("react-native").ViewStyle;
  /** Content rendered inside the bordered input surface, above the text input (e.g. attachment pills). */
  attachmentSlot?: React.ReactNode;
  /** What this composer is for. See `@/composer/input-mode` for what each mode implies. */
  inputMode?: ComposerInputMode;
  /** Renders `value` as static text on the same surface, for content there is nothing to type into. */
  readOnly?: boolean;
  /** Changes only when application state must replace native-owned text. */
  textReplacementKey: string;
  /** Replaces the submit icon with this label, still inside the composer's own toolbar row. */
  submitLabel?: string;
  /** Daseo delta 64: a quick-ask draft dictates, then sends after a cancellable countdown. */
  quickAsk?: QuickAskComposerRequest | null;
}

export interface QuickAskComposerRequest {
  onFinished: () => void;
}

export interface MessageInputRef {
  focus: () => void;
  blur: () => void;
  getText: () => string;
  replaceText: (text: string, selection?: { start: number; end: number }) => void;
  runKeyboardAction: (action: MessageInputKeyboardActionKind) => boolean;
  /**
   * Web-only: return the underlying DOM element for focus assertions/retries.
   * May return null if not mounted or on native.
   */
  getNativeElement?: () => HTMLElement | null;
}

const MIN_INPUT_HEIGHT_MOBILE = 30;
const MIN_INPUT_HEIGHT_DESKTOP = 46;
const MIN_INPUT_HEIGHT = isWeb ? MIN_INPUT_HEIGHT_DESKTOP : MIN_INPUT_HEIGHT_MOBILE;
/** How long after a native clear the `[composer-clear]` phone log reads the result. */
const COMPOSER_CLEAR_LOG_DELAY_MS = 500;
/** A text change this soon after a native clear is logged: it may be the sent text coming back. */
const COMPOSER_CLEAR_LATE_TEXT_MS = 2000;

/** Fabric calls `measure` back synchronously. */
function describeHeight(view: View | null): string {
  let described = "none";
  view?.measure((_x, _y, _width, height) => {
    described = height.toFixed(1);
  });
  return described;
}

type WebTextInputKeyPressEvent = NativeSyntheticEvent<
  TextInputKeyPressEventData & {
    metaKey?: boolean;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    // Web-only: present on DOM KeyboardEvent during IME composition (CJK input).
    isComposing?: boolean;
    keyCode?: number;
  }
>;

interface TextAreaHandle {
  scrollHeight?: number;
  clientHeight?: number;
  offsetHeight?: number;
  scrollTop?: number;
  selectionStart?: number | null;
  selectionEnd?: number | null;
  style?: {
    height?: string;
    overflowY?: string;
  } & Record<string, unknown>;
}

function AttachButtonLabel({
  hovered,
  onAttachButtonRef,
  shortcut,
}: {
  hovered: boolean;
  onAttachButtonRef: ((node: View | null) => void) | undefined;
  shortcut: ShortcutChord | null | undefined;
}) {
  return (
    <>
      <HintKeycap chord={shortcut} />
      <View ref={onAttachButtonRef} collapsable={false} style={styles.attachButtonAnchor}>
        <HintWord active={hovered}>{HINT_LINE_LABELS.upload}</HintWord>
      </View>
    </>
  );
}

function AttachmentMenuList({ items }: { items: AttachmentMenuItem[] }) {
  return (
    <>
      {items.map((item) => (
        <DropdownMenuItem
          key={item.id}
          testID={`message-input-attachment-menu-item-${item.id}`}
          disabled={item.disabled}
          onSelect={item.onSelect}
          leading={item.icon ?? null}
        >
          {item.label}
        </DropdownMenuItem>
      ))}
    </>
  );
}

function AttachmentDropdown({
  visible,
  isConnected,
  disabled,
  attachButtonStyle,
  renderAttachButtonIcon,
  attachmentMenuItems,
  addAttachmentLabel,
  open,
  onOpenChange,
}: {
  visible: boolean;
  isConnected: boolean;
  disabled: boolean;
  attachButtonStyle: React.ComponentProps<typeof DropdownMenuTrigger>["style"];
  renderAttachButtonIcon: (input: { hovered?: boolean }) => React.ReactElement;
  attachmentMenuItems: AttachmentMenuItem[];
  addAttachmentLabel: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const isButtonDisabled = !isConnected || disabled;
  if (!visible) return null;
  return (
    <DropdownMenu compactMode="sheet" open={open} onOpenChange={onOpenChange}>
      <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger
            disabled={isButtonDisabled}
            accessibilityLabel={addAttachmentLabel}
            accessibilityRole="button"
            testID="message-input-attach-button"
            style={attachButtonStyle}
            hitSlop={HINT_LINE_HIT_SLOP}
          >
            {renderAttachButtonIcon}
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" align="center" offset={8}>
          <Text style={styles.tooltipText}>{addAttachmentLabel}</Text>
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        side="top"
        align="start"
        offset={8}
        minWidth={220}
        testID="message-input-attachment-menu"
        sheetTitle={addAttachmentLabel}
      >
        <AttachmentMenuList items={attachmentMenuItems} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Daseo delta 89: the mic button is a word on the hint line. Dictation reads `dictate` and, while
// it records, `dictate ●` in the destructive colour (press stops it); during realtime voice the
// same control mutes and unmutes.
function VoiceButtonLabel({
  hovered,
  isDictating,
  isRealtime,
  isMutedRealtime,
  shortcut,
}: {
  hovered: boolean;
  isDictating: boolean;
  isRealtime: boolean;
  isMutedRealtime: boolean;
  shortcut: ShortcutChord | null | undefined;
}) {
  if (isDictating) {
    return (
      <>
        <HintKeycap chord={shortcut} />
        <Text style={hintLineStyles.wordRecording} selectable={false}>
          {`${HINT_LINE_LABELS.dictate} ${HINT_LINE_RECORDING_MARK}`}
        </Text>
      </>
    );
  }
  let word: string = HINT_LINE_LABELS.dictate;
  if (isRealtime) word = isMutedRealtime ? HINT_LINE_LABELS.unmute : HINT_LINE_LABELS.mute;
  return (
    <>
      <HintKeycap chord={shortcut} />
      <HintWord active={hovered}>{word}</HintWord>
    </>
  );
}

type ShortcutChord = NonNullable<React.ComponentProps<typeof Shortcut>["chord"]>;

function VoiceTooltipBody({
  voiceTooltipText,
  shortcut,
}: {
  voiceTooltipText: string;
  shortcut: ShortcutChord | null | undefined;
}) {
  return (
    <View style={styles.tooltipRow}>
      <Text style={styles.tooltipText}>{voiceTooltipText}</Text>
      {shortcut ? <Shortcut chord={shortcut} /> : null}
    </View>
  );
}

function SendTooltipBody({
  label,
  sendKeys,
}: {
  label: string;
  sendKeys: ShortcutChord | null | undefined;
}) {
  return (
    <View style={styles.tooltipRow}>
      <Text style={styles.tooltipText}>{label}</Text>
      {sendKeys ? <Shortcut chord={sendKeys} /> : null}
    </View>
  );
}

// The word `send` is four cells wide; this wider slop keeps its touch target at least 44 by 44
// on phones (24 high plus 10 above and below; the word plus 10 on each side).
const SEND_HIT_SLOP = { top: 10, bottom: 10, left: 10, right: 10 } as const;

// Daseo delta 89: send is `⏎ send` on the hint line (the keycap only where Enter submits); a
// caller's own submit label (`⏎ rename`) replaces the word, and a loading submit shows a spinner.
function SendButtonContent({
  isSubmitLoading,
  submitLabel,
  sendKeys,
  hovered,
  sendable,
}: {
  isSubmitLoading: boolean;
  submitLabel: string | undefined;
  sendKeys: ShortcutChord | null | undefined;
  hovered: boolean;
  sendable: boolean;
}) {
  if (isSubmitLoading) {
    return <ThemedLoadingSpinner size="small" uniProps={iconForegroundMutedMapping} />;
  }
  return (
    <>
      <HintKeycap chord={sendKeys} />
      <HintWord active={hovered} accent={sendable}>
        {submitLabel ?? HINT_LINE_LABELS.send}
      </HintWord>
    </>
  );
}

interface DesktopKeyPressContext {
  onKeyPressCallback: ((event: { key: string; preventDefault: () => void }) => boolean) | undefined;
  submitOnEnter: boolean;
  isAgentRunning: boolean;
  onQueue: ((payload: MessagePayload) => void) | undefined;
  isSubmitDisabled: boolean;
  isSubmitLoading: boolean;
  disabled: boolean;
  handleAlternateSendAction: () => void;
  handleDefaultSendAction: () => void;
}

function handleDesktopKeyPressImpl(
  event: WebTextInputKeyPressEvent,
  ctx: DesktopKeyPressContext,
): void {
  if (isImeComposingKeyboardEvent(event.nativeEvent)) return;

  if (ctx.onKeyPressCallback) {
    const handled = ctx.onKeyPressCallback({
      key: event.nativeEvent.key,
      preventDefault: () => event.preventDefault(),
    });
    if (handled) return;
  }

  const { shiftKey, metaKey, ctrlKey } = event.nativeEvent;

  if (event.nativeEvent.key !== "Enter") return;
  if (!ctx.submitOnEnter) return;
  if (shiftKey) return;

  if ((metaKey || ctrlKey) && ctx.isAgentRunning && ctx.onQueue) {
    if (ctx.isSubmitDisabled || ctx.isSubmitLoading || ctx.disabled) return;
    event.preventDefault();
    ctx.handleAlternateSendAction();
    return;
  }

  if (ctx.isSubmitDisabled || ctx.isSubmitLoading || ctx.disabled) return;
  event.preventDefault();
  ctx.handleDefaultSendAction();
}

function getTextInputNativeElement(current: ComposerTextInputHandle | null): HTMLElement | null {
  if (!current) return null;
  const native = typeof current.getNativeRef === "function" ? current.getNativeRef() : current;
  return native instanceof HTMLElement ? native : null;
}

interface PasteEffectArgs {
  getWebTextArea: () => TextAreaHandle | null;
  isConnected: boolean;
  disabled: boolean;
  isDictating: boolean;
  isRealtimeVoiceForCurrentAgent: boolean;
  onAddImages: ((images: ImageAttachment[]) => void) | undefined;
  onPendingChange: ((delta: 1 | -1) => void) | undefined;
  onPasteError: (message: string) => void;
}

function usePasteEffect(args: PasteEffectArgs): void {
  const {
    getWebTextArea,
    isConnected,
    disabled,
    isDictating,
    isRealtimeVoiceForCurrentAgent,
    onAddImages,
    onPendingChange,
    onPasteError,
  } = args;

  useEffect(() => {
    if (!isWeb) return;

    const textarea = getWebTextArea() as
      | (TextAreaHandle & {
          addEventListener?: (type: string, listener: (e: ClipboardEvent) => void) => void;
          removeEventListener?: (type: string, listener: (e: ClipboardEvent) => void) => void;
        })
      | null;
    if (
      !textarea ||
      typeof textarea.addEventListener !== "function" ||
      typeof textarea.removeEventListener !== "function"
    ) {
      return;
    }

    let disposed = false;
    const handlePaste = (event: ClipboardEvent) => {
      if (disabled || isDictating || isRealtimeVoiceForCurrentAgent) return;

      const imageFiles = collectImageFilesFromClipboardData(event.clipboardData);
      if (!clipboardDataMayContainImage(event.clipboardData) && imageFiles.length === 0) {
        // Rich text whose links live only in its HTML is pasted as Markdown so the
        // destinations survive; everything else keeps the browser's native paste.
        if (
          textarea instanceof HTMLElement &&
          pasteLinkedClipboardText(textarea, event.clipboardData)
        ) {
          event.preventDefault();
        }
        return;
      }
      if (!isConnected || !onAddImages) return;

      event.preventDefault();

      const readCanonicalImage = getDesktopHost()?.clipboard?.readImage;
      void withImagePastePending({
        onPendingChange,
        operation: () =>
          persistClipboardImageCandidates({
            files: imageFiles,
            ...(typeof readCanonicalImage === "function" ? { readCanonicalImage } : {}),
          }),
      })
        .then((pastedAttachments) => {
          if (disposed || pastedAttachments.length === 0) return;
          onAddImages(pastedAttachments);
          return;
        })
        .catch((error) => {
          console.error("[MessageInput] Failed to process pasted images:", error);
          onPasteError(error instanceof Error ? error.message : String(error));
        });
    };

    textarea.addEventListener("paste", handlePaste);
    return () => {
      disposed = true;
      textarea.removeEventListener?.("paste", handlePaste);
    };
  }, [
    disabled,
    getWebTextArea,
    isConnected,
    isDictating,
    isRealtimeVoiceForCurrentAgent,
    onAddImages,
    onPasteError,
    onPendingChange,
  ]);
}

function useAutoFocusOnWebEffect(
  textInputRef: React.MutableRefObject<ComposerTextInputHandle | null>,
  autoFocus: boolean,
  autoFocusKey: string | undefined,
): void {
  useEffect(() => {
    if (!isWeb || !autoFocus) return;
    return focusWithRetries({
      focus: () => textInputRef.current?.focus(),
      isFocused: () => {
        const element = getTextInputNativeElement(textInputRef.current);
        const active = typeof document !== "undefined" ? document.activeElement : null;
        return Boolean(element) && active === element;
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFocus, autoFocusKey]);
}

function MessageInputOverlay({
  showDictationOverlay,
  showRealtimeOverlay,
  voice,
  dictationVolume,
  dictationDuration,
  isDictating,
  isDictationProcessing,
  dictationStatus,
  dictationError,
  onCancelRecording,
  onAcceptRecording,
  onRetryFailedRecording,
  onDiscardFailedRecording,
  onRealtimeVoiceStop,
}: {
  showDictationOverlay: boolean;
  showRealtimeOverlay: boolean;
  voice:
    | {
        isMuted: boolean;
        isVoiceSwitching: boolean;
        toggleMute: () => void;
      }
    | null
    | undefined;
  dictationVolume: number;
  dictationDuration: number;
  isDictating: boolean;
  isDictationProcessing: boolean;
  dictationStatus: React.ComponentProps<typeof DictationOverlay>["status"];
  dictationError: string | null;
  onCancelRecording: () => Promise<void>;
  onAcceptRecording: () => Promise<void>;
  onRetryFailedRecording: () => void;
  onDiscardFailedRecording: () => void;
  onRealtimeVoiceStop: () => void;
}) {
  if (showDictationOverlay) {
    return (
      <DictationOverlay
        volume={dictationVolume}
        duration={dictationDuration}
        isRecording={isDictating}
        isProcessing={isDictationProcessing}
        status={dictationStatus}
        errorText={dictationStatus === "failed" ? (dictationError ?? undefined) : undefined}
        onCancel={onCancelRecording}
        onAccept={onAcceptRecording}
        onRetry={dictationStatus === "failed" ? onRetryFailedRecording : undefined}
        onDiscard={dictationStatus === "failed" ? onDiscardFailedRecording : undefined}
      />
    );
  }
  if (showRealtimeOverlay && voice) {
    return (
      <RealtimeVoiceOverlay
        isMuted={voice.isMuted}
        isSwitching={voice.isVoiceSwitching}
        onToggleMute={voice.toggleMute}
        onStop={onRealtimeVoiceStop}
      />
    );
  }
  return null;
}

/**
 * Daseo delta 89: the key hints on the composer hint line, each only where its key works — Enter
 * submits on desktop web, `/` and `@` open autocomplete in chat mode. Shortcut renders nothing on
 * phones, so there the line keeps only its controls.
 */
function ComposerKeyHints({
  shouldSubmitOnEnter,
  showAutocomplete,
  focusInputKeys,
}: {
  shouldSubmitOnEnter: boolean;
  showAutocomplete: boolean;
  focusInputKeys: ShortcutChord | null | undefined;
}) {
  return (
    <>
      {shouldSubmitOnEnter ? (
        <HintKey chord={NEWLINE_KEYS} label={HINT_LINE_LABELS.newline} />
      ) : null}
      <HintKey chord={focusInputKeys} label={HINT_LINE_LABELS.focus} />
      {showAutocomplete ? (
        <>
          <HintKey chord={COMMANDS_KEYS} label={HINT_LINE_LABELS.commands} />
          <HintKey chord={FILES_KEYS} label={HINT_LINE_LABELS.files} />
        </>
      ) : null}
    </>
  );
}

interface ComposerTextSurfaceProps {
  readOnly: boolean;
  value: string;
  /** Daseo: a new value remounts the native input with `value` as its initial text. */
  inputGeneration: number;
  textInputRef: React.Ref<ComposerTextInputHandle>;
  textInputStyle: EditingTextInputProps["style"];
  /** Native only: the text style the drawn placeholder copies (font, size, line height). */
  nativePlaceholderStyle: React.ComponentProps<typeof Text>["style"];
  readOnlyTextStyle: React.ComponentProps<typeof Text>["style"];
  placeholder: string;
  accessibilityLabel: string;
  onChangeText: (text: string) => void;
  onFocus: () => void;
  onBlur: () => void;
  editable: boolean;
  scrollEnabled: boolean;
  autoFocus: boolean;
  onContentSizeChange: (event: NativeSyntheticEvent<TextInputContentSizeChangeEventData>) => void;
  onKeyPress: ((event: WebTextInputKeyPressEvent) => void) | undefined;
  onSelectionChange: (event: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => void;
  onPasteImages: ((files: readonly NativePastedFile[]) => void) | undefined;
  onPasteError: (message: string) => void;
}

/**
 * The composer's content: an editable input, or static text when there is
 * nothing to type. Both sit in the same bordered surface, so read-only is a
 * state of this composer rather than a second one.
 */
function ComposerTextSurface(props: ComposerTextSurfaceProps): React.ReactElement {
  // Daseo delta 156: on Android the native hint is drawn in the EditText's base typeface, which
  // stayed the system face although the input names D2Coding (typed text is styled per span and
  // is not affected). The placeholder is drawn here as a Text in the input's own style instead.
  // It shows only while both the composer's value and the native text are empty, so a late or
  // ignored change event can never leave it over typed text.
  const { onChangeText, inputGeneration, value } = props;
  const [nativeEmpty, setNativeEmpty] = useState(value.length === 0);
  useEffect(() => {
    setNativeEmpty(value.length === 0);
  }, [inputGeneration, value]);
  const handleChangeText = useCallback(
    (text: string) => {
      setNativeEmpty(text.length === 0);
      onChangeText(text);
    },
    [onChangeText],
  );
  const showNativePlaceholder = isNative && nativeEmpty && value.length === 0;
  if (props.readOnly) {
    return (
      <View style={styles.textInputScrollWrapper}>
        <Text style={props.readOnlyTextStyle} testID="composer-readonly-content">
          {props.value}
        </Text>
      </View>
    );
  }
  return (
    <View style={styles.textInputScrollWrapper}>
      <ComposerTextInput
        key={props.inputGeneration}
        ref={props.textInputRef}
        dataSet={COMPOSER_INPUT_DATASET}
        initialValue={props.value}
        onChangeText={handleChangeText}
        placeholder={isNative ? undefined : props.placeholder}
        accessibilityLabel={props.accessibilityLabel}
        onFocus={props.onFocus}
        onBlur={props.onBlur}
        style={props.textInputStyle}
        multiline
        scrollEnabled={props.scrollEnabled}
        onContentSizeChange={props.onContentSizeChange}
        editable={props.editable}
        onKeyPress={props.onKeyPress}
        onSelectionChange={props.onSelectionChange}
        onPasteImages={props.onPasteImages}
        onPasteError={props.onPasteError}
        autoFocus={props.autoFocus}
      />
      {showNativePlaceholder ? (
        <Text
          style={[props.nativePlaceholderStyle, styles.nativePlaceholder]}
          pointerEvents="none"
          aria-hidden
          testID="composer-native-placeholder"
        >
          {props.placeholder}
        </Text>
      ) : null}
    </View>
  );
}

function VoiceButtonTooltip({
  visible,
  onVoicePress,
  isDictationStartEnabled,
  voiceButtonAccessibilityLabel,
  voiceButtonStyle,
  renderVoiceButtonIcon,
  voiceTooltipText,
  isRealtimeVoiceForCurrentAgent,
  voiceMuteToggleKeys,
  dictationToggleKeys,
}: {
  visible: boolean;
  onVoicePress: () => void;
  isDictationStartEnabled: boolean;
  voiceButtonAccessibilityLabel: string;
  voiceButtonStyle: React.ComponentProps<typeof TooltipTrigger>["style"];
  renderVoiceButtonIcon: (input: { hovered?: boolean }) => React.ReactElement;
  voiceTooltipText: string;
  isRealtimeVoiceForCurrentAgent: boolean;
  voiceMuteToggleKeys: ShortcutChord | null | undefined;
  dictationToggleKeys: ShortcutChord | null | undefined;
}) {
  const shortcut = isRealtimeVoiceForCurrentAgent ? voiceMuteToggleKeys : dictationToggleKeys;
  if (!visible) return null;
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger
        onPress={onVoicePress}
        disabled={!isDictationStartEnabled}
        accessibilityRole="button"
        accessibilityLabel={voiceButtonAccessibilityLabel}
        style={voiceButtonStyle}
        hitSlop={HINT_LINE_HIT_SLOP}
      >
        {renderVoiceButtonIcon}
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <VoiceTooltipBody voiceTooltipText={voiceTooltipText} shortcut={shortcut} />
      </TooltipContent>
    </Tooltip>
  );
}

function SendButtonTooltip({
  shouldShow,
  canPressLoadingButton,
  onSubmitLoadingPress,
  onDefaultSendAction,
  isSendButtonDisabled,
  submitAccessibilityLabel,
  sendButtonCombinedStyle,
  isSubmitLoading,
  submitLabel,
  submitButtonTestID,
  sendKeys,
  sendTooltipLabel,
}: {
  shouldShow: boolean;
  canPressLoadingButton: boolean;
  onSubmitLoadingPress: (() => void) | undefined;
  onDefaultSendAction: () => void;
  isSendButtonDisabled: boolean;
  submitAccessibilityLabel: string;
  sendButtonCombinedStyle: React.ComponentProps<typeof TooltipTrigger>["style"];
  isSubmitLoading: boolean;
  submitLabel: string | undefined;
  submitButtonTestID: string | undefined;
  sendKeys: ShortcutChord | null | undefined;
  sendTooltipLabel: string;
}) {
  if (!shouldShow) return null;
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger
        onPress={canPressLoadingButton ? onSubmitLoadingPress : onDefaultSendAction}
        disabled={isSendButtonDisabled}
        accessibilityLabel={submitAccessibilityLabel}
        accessibilityRole="button"
        testID={submitButtonTestID}
        style={sendButtonCombinedStyle}
        hitSlop={SEND_HIT_SLOP}
      >
        {({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => (
          <SendButtonContent
            isSubmitLoading={isSubmitLoading}
            submitLabel={submitLabel}
            sendKeys={sendKeys}
            hovered={Boolean(hovered) || pressed}
            sendable={!isSendButtonDisabled}
          />
        )}
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <SendTooltipBody label={sendTooltipLabel} sendKeys={sendKeys} />
      </TooltipContent>
    </Tooltip>
  );
}

type PrimaryActionKind = "send" | "active" | "none";

function hasSendableComposerContent(input: {
  value: string;
  attachments: readonly ComposerAttachment[];
  hasExternalContent: boolean;
}): boolean {
  return input.value.trim().length > 0 || input.attachments.length > 0 || input.hasExternalContent;
}

function resolvePrimaryActionKind(input: {
  hasSendableContent: boolean;
  allowEmptySubmit: boolean;
  isAgentRunning: boolean;
  isSubmitLoading: boolean;
}): PrimaryActionKind {
  if (input.hasSendableContent || input.allowEmptySubmit) return "send";
  if (input.isAgentRunning) return "active";
  if (input.isSubmitLoading) return "send";
  return "none";
}

function PrimaryAction({
  kind,
  activeActionContent,
  ...sendButtonProps
}: {
  kind: PrimaryActionKind;
  activeActionContent: React.ReactNode;
} & React.ComponentProps<typeof SendButtonTooltip>) {
  if (kind === "active") return activeActionContent;
  if (kind === "send") return <SendButtonTooltip {...sendButtonProps} />;
  return null;
}
interface ToggleRealtimeVoiceContext {
  voice:
    | {
        isVoiceSwitching: boolean;
        isVoiceModeForAgent: (serverId: string, agentId: string) => boolean;
        startVoice: (serverId: string, agentId: string) => Promise<unknown>;
      }
    | null
    | undefined;
  voiceServerId: string | undefined;
  voiceAgentId: string | undefined;
  isConnected: boolean;
  disabled: boolean;
  isAgentRunning: boolean;
  handleStopRealtimeVoice: () => Promise<unknown> | void;
  toast: { error: (msg: string) => void };
  interruptBeforeVoiceMessage: string;
}

function toggleRealtimeVoiceImpl(ctx: ToggleRealtimeVoiceContext): void {
  if (!ctx.voice || !ctx.voiceServerId || !ctx.voiceAgentId || !ctx.isConnected || ctx.disabled) {
    return;
  }
  if (ctx.voice.isVoiceSwitching) return;
  if (ctx.voice.isVoiceModeForAgent(ctx.voiceServerId, ctx.voiceAgentId)) {
    void ctx.handleStopRealtimeVoice();
    return;
  }
  if (ctx.isAgentRunning) {
    ctx.toast.error(ctx.interruptBeforeVoiceMessage);
    return;
  }
  void ctx.voice.startVoice(ctx.voiceServerId, ctx.voiceAgentId).catch((error) => {
    console.error("[MessageInput] Failed to start realtime voice", error);
    const message = extractErrorMessage(error);
    if (message && message.trim().length > 0) {
      ctx.toast.error(message);
    }
  });
}

interface StartDictationContext {
  dictationUnavailableMessage: string | null | undefined;
  canStartDictation: () => boolean;
  toast: { error: (msg: string) => void };
  startDictation: () => Promise<void>;
}

async function startDictationIfAvailableImpl(ctx: StartDictationContext): Promise<void> {
  if (ctx.dictationUnavailableMessage) {
    ctx.toast.error(ctx.dictationUnavailableMessage);
    return;
  }
  if (!ctx.canStartDictation()) {
    return;
  }
  await ctx.startDictation();
}

interface VoicePressContext {
  isRealtimeVoiceForCurrentAgent: boolean;
  voice: { toggleMute: () => void } | null | undefined;
  isDictating: boolean;
  cancelDictation: () => Promise<void> | void;
  startDictationIfAvailable: () => Promise<void>;
}

async function handleVoicePressImpl(ctx: VoicePressContext): Promise<void> {
  if (ctx.isRealtimeVoiceForCurrentAgent && ctx.voice) {
    ctx.voice.toggleMute();
    return;
  }
  if (ctx.isDictating) {
    await ctx.cancelDictation();
    return;
  }
  await ctx.startDictationIfAvailable();
}

interface SendMessageContext {
  value: string;
  attachments: ComposerAttachment[];
  hasExternalContent: boolean;
  allowEmptySubmit: boolean;
  cwd: string;
  isAgentRunning: boolean;
  onSubmit: (payload: MessagePayload) => void;
  onMinimizeHeight: () => void;
  preserveHeightOnSubmit: boolean;
}

function sendMessageImpl(ctx: SendMessageContext): void {
  const trimmed = ctx.value.trim();
  if (
    !trimmed &&
    ctx.attachments.length === 0 &&
    !ctx.hasExternalContent &&
    !ctx.allowEmptySubmit
  ) {
    return;
  }
  ctx.onSubmit({
    text: trimmed,
    attachments: ctx.attachments,
    cwd: ctx.cwd,
    forceSend: ctx.isAgentRunning || undefined,
  });
  // When the host preserves and locks the composer (e.g. new-workspace creation),
  // the text stays put — collapsing the height would clip it. Keep it grown.
  if (!ctx.preserveHeightOnSubmit) {
    ctx.onMinimizeHeight();
  }
}

interface QueueMessageContext {
  value: string;
  attachments: ComposerAttachment[];
  cwd: string;
  onQueue: ((payload: MessagePayload) => void) | undefined;
  onMinimizeHeight: () => void;
}

function queueMessageImpl(ctx: QueueMessageContext): void {
  if (!ctx.onQueue) return;
  const trimmed = ctx.value.trim();
  if (!trimmed && ctx.attachments.length === 0) return;
  // The composer clears the text once the queue write is durable, keeping anything typed since.
  ctx.onQueue({ text: trimmed, attachments: ctx.attachments, cwd: ctx.cwd });
  ctx.onMinimizeHeight();
}

function computeIsRealtimeVoiceForAgent(
  voice: { isVoiceModeForAgent: (serverId: string, agentId: string) => boolean } | null | undefined,
  voiceServerId: string | undefined,
  voiceAgentId: string | undefined,
): boolean {
  if (!voice || !voiceServerId || !voiceAgentId) return false;
  return voice.isVoiceModeForAgent(voiceServerId, voiceAgentId);
}

function computeShouldShowDictationOverlay(
  isDictating: boolean,
  isDictationProcessing: boolean,
  dictationStatus: string,
): boolean {
  return isDictating || isDictationProcessing || dictationStatus === "failed";
}

function computeIsDictationStartEnabled(
  isReadyForDictation: boolean | undefined,
  isConnected: boolean,
  disabled: boolean,
): boolean {
  return (isReadyForDictation ?? isConnected) && !disabled;
}

function computeTextInputHeightStyle(inputHeight: number, maxInputHeight: number) {
  if (isWeb) {
    return {
      height: inputHeight,
      minHeight: MIN_INPUT_HEIGHT,
      maxHeight: maxInputHeight,
    };
  }
  return {
    minHeight: MIN_INPUT_HEIGHT,
    maxHeight: maxInputHeight,
  };
}

function isTextAreaLike(v: unknown): v is TextAreaHandle {
  return typeof v === "object" && v !== null && "scrollHeight" in v;
}

function getWebTextAreaImpl(current: ComposerTextInputHandle | null): TextAreaHandle | null {
  if (!current) return null;
  const candidate = current as { getNativeRef?: () => unknown };
  if (typeof candidate.getNativeRef === "function") {
    const native = candidate.getNativeRef();
    if (isTextAreaLike(native)) return native;
  }
  if (isTextAreaLike(current)) return current;
  return null;
}

interface SendButtonStateInput {
  disabled: boolean;
  isSubmitDisabled: boolean;
  isSubmitLoading: boolean;
  onSubmitLoadingPress: (() => void) | undefined;
  defaultSendBehavior: "steer" | "queue";
  isAgentRunning: boolean;
}

interface SendButtonStateOutput {
  canPressLoadingButton: boolean;
  isSendButtonDisabled: boolean;
  defaultActionQueues: boolean;
}

function computeSendButtonState(input: SendButtonStateInput): SendButtonStateOutput {
  const canPressLoadingButton =
    input.isSubmitLoading && typeof input.onSubmitLoadingPress === "function";
  const isSendButtonDisabled =
    input.disabled || (!canPressLoadingButton && (input.isSubmitDisabled || input.isSubmitLoading));
  const defaultActionQueues = input.defaultSendBehavior === "queue" && input.isAgentRunning;
  return { canPressLoadingButton, isSendButtonDisabled, defaultActionQueues };
}

interface ResolvedMessageInputProps {
  value: string;
  onChangeText: (text: string) => void;
  onReplaceText: ((text: string) => void) | undefined;
  onSubmit: (payload: MessagePayload) => void;
  hasExternalContent: boolean;
  allowEmptySubmit: boolean;
  submitButtonAccessibilityLabel: string | undefined;
  submitButtonTestID: string | undefined;
  isSubmitDisabled: boolean;
  isSubmitLoading: boolean;
  preserveHeightOnSubmit: boolean;
  attachments: ComposerAttachment[];
  cwd: string;
  attachmentMenuItems: AttachmentMenuItem[];
  onAttachButtonRef: ((node: View | null) => void) | undefined;
  onAddImages: ((images: ImageAttachment[]) => void) | undefined;
  onPasteImages: ((files: readonly NativePastedFile[]) => void) | undefined;
  onImagePastePendingChange: ((delta: 1 | -1) => void) | undefined;
  client: DaemonClient | null;
  isReadyForDictation: boolean | undefined;
  placeholder: string | undefined;
  autoFocus: boolean;
  autoFocusKey: string | undefined;
  disabled: boolean;
  isPaneFocused: boolean;
  isSubmitOwner: () => boolean;
  leftContent: React.ReactNode;
  beforeVoiceContent: React.ReactNode;
  rightContent: React.ReactNode;
  activeActionContent: React.ReactNode;
  voiceServerId: string | undefined;
  voiceAgentId: string | undefined;
  isAgentRunning: boolean;
  defaultSendBehavior: "steer" | "queue";
  onQueue: ((payload: MessagePayload) => void) | undefined;
  onSubmitLoadingPress: (() => void) | undefined;
  onKeyPressCallback: ((event: { key: string; preventDefault: () => void }) => boolean) | undefined;
  onSelectionChangeCallback: ((selection: { start: number; end: number }) => void) | undefined;
  onFocusChange: ((focused: boolean) => void) | undefined;
  onHeightChange: ((height: number) => void) | undefined;
  inputWrapperStyle: import("react-native").ViewStyle | undefined;
  attachmentSlot: React.ReactNode;
  inputMode: ComposerInputMode;
  readOnly: boolean;
  textReplacementKey: string;
  submitLabel: string | undefined;
}

function resolveMessageInputProps(props: MessageInputProps): ResolvedMessageInputProps {
  return {
    value: props.value,
    onChangeText: props.onChangeText,
    onReplaceText: props.onReplaceText,
    onSubmit: props.onSubmit,
    hasExternalContent: props.hasExternalContent ?? false,
    allowEmptySubmit: props.allowEmptySubmit ?? false,
    submitButtonAccessibilityLabel: props.submitButtonAccessibilityLabel,
    submitButtonTestID: props.submitButtonTestID,
    isSubmitDisabled: props.isSubmitDisabled ?? false,
    isSubmitLoading: props.isSubmitLoading ?? false,
    preserveHeightOnSubmit: props.preserveHeightOnSubmit ?? false,
    attachments: props.attachments,
    cwd: props.cwd,
    attachmentMenuItems: props.attachmentMenuItems,
    onAttachButtonRef: props.onAttachButtonRef,
    onAddImages: props.onAddImages,
    onPasteImages: props.onPasteImages,
    onImagePastePendingChange: props.onImagePastePendingChange,
    client: props.client,
    isReadyForDictation: props.isReadyForDictation,
    placeholder: props.placeholder,
    autoFocus: props.autoFocus ?? false,
    autoFocusKey: props.autoFocusKey,
    disabled: props.disabled ?? false,
    isPaneFocused: props.isPaneFocused ?? true,
    isSubmitOwner: props.isSubmitOwner ?? (() => props.isPaneFocused ?? true),
    leftContent: props.leftContent,
    beforeVoiceContent: props.beforeVoiceContent,
    rightContent: props.rightContent,
    activeActionContent: props.activeActionContent,
    voiceServerId: props.voiceServerId,
    voiceAgentId: props.voiceAgentId,
    isAgentRunning: props.isAgentRunning ?? false,
    defaultSendBehavior: props.defaultSendBehavior ?? "steer",
    onQueue: props.onQueue,
    onSubmitLoadingPress: props.onSubmitLoadingPress,
    onKeyPressCallback: props.onKeyPress,
    onSelectionChangeCallback: props.onSelectionChange,
    onFocusChange: props.onFocusChange,
    onHeightChange: props.onHeightChange,
    inputWrapperStyle: props.inputWrapperStyle,
    attachmentSlot: props.attachmentSlot,
    inputMode: props.inputMode ?? "chat",
    readOnly: props.readOnly ?? false,
    textReplacementKey: props.textReplacementKey,
    submitLabel: props.submitLabel,
  };
}

function extractErrorMessage(error: unknown): string | null {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return null;
}

export const MessageInput = forwardRef<MessageInputRef, MessageInputProps>(
  function MessageInput(props, ref) {
    const {
      value,
      onChangeText,
      onReplaceText,
      onSubmit,
      hasExternalContent,
      allowEmptySubmit,
      submitButtonAccessibilityLabel,
      submitButtonTestID,
      isSubmitDisabled,
      isSubmitLoading,
      preserveHeightOnSubmit,
      attachments,
      cwd,
      attachmentMenuItems,
      onAttachButtonRef,
      onAddImages,
      onPasteImages,
      onImagePastePendingChange,
      client,
      isReadyForDictation,
      placeholder,
      autoFocus,
      autoFocusKey,
      disabled,
      isPaneFocused,
      isSubmitOwner,
      leftContent,
      beforeVoiceContent,
      rightContent,
      activeActionContent,
      voiceServerId,
      voiceAgentId,
      isAgentRunning,
      defaultSendBehavior,
      onQueue,
      onSubmitLoadingPress,
      onKeyPressCallback,
      onSelectionChangeCallback,
      onFocusChange,
      onHeightChange,
      inputWrapperStyle,
      attachmentSlot,
      inputMode,
      readOnly,
      textReplacementKey,
      submitLabel,
    } = resolveMessageInputProps(props);
    const mode = resolveComposerInputMode(inputMode);
    const { t } = useTranslation();
    const isCompact = useIsCompactFormFactor();
    const hostRouteServerId = useHostRouteServerId();
    const shellPromptParts = useShellPromptParts(voiceServerId ?? hostRouteServerId, cwd);
    const { height: windowHeight } = useWindowDimensions();
    const keyboardHeight = useKeyboardHeight();
    const maxInputHeight = resolveMaxInputHeight(windowHeight, keyboardHeight);
    const toast = useToast();
    const voice = useVoiceOptional();
    const voiceMuteToggleKeys = useShortcutKeys("voice-mute-toggle");
    const dictationToggleKeys = useShortcutKeys("dictation-toggle");
    const attachMenuKeys = useShortcutKeys("attach-menu-open");
    // Controlled so the keyboard shortcut (delta 121) opens the same menu a press on the word does.
    const [isAttachMenuOpen, setIsAttachMenuOpen] = useState(false);
    const focusInputKeys = useShortcutKeys("focus-message-input");
    const [inputHeight, setInputHeight] = useState(MIN_INPUT_HEIGHT);
    const [isInputFocused, setIsInputFocused] = useState(false);
    const rootRef = useRef<View | null>(null);
    const inputWrapperRef = useRef<View | null>(null);
    const textInputRef = useRef<ComposerTextInputHandle | null>(null);
    const isInputFocusedRef = useRef(false);
    const isPaneFocusedRef = useRef(isPaneFocused);
    const wasPaneFocusedRef = useRef(isPaneFocused);
    const valueRef = useRef(value);
    const pendingNativeReplacementRef = useRef<PendingNativeTextReplacement | null>(null);
    const nativeReassertTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const appliedTextReplacementKeyRef = useRef(textReplacementKey);
    const lastContentHeightRef = useRef<number | null>(null);
    const composerClearLogTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastNativeClearRef = useRef<{ text: string; at: number } | null>(null);
    const keyboardShift = useContext(KeyboardShiftContext)?.shift ?? null;
    isPaneFocusedRef.current = isPaneFocused;

    const replaceNativeText = useCallback(
      (nextText: string, selection?: { start: number; end: number }) => {
        if (nativeReassertTimerRef.current) {
          clearTimeout(nativeReassertTimerRef.current);
          nativeReassertTimerRef.current = null;
        }
        const previousText = valueRef.current;
        // Only a native input can drop a replacement as stale (Fabric event counts); the web
        // input writes the DOM value at once, so a guard there would only reject a paste of the
        // text just sent.
        pendingNativeReplacementRef.current = isNative
          ? createPendingNativeTextReplacement(
              valueRef.current,
              nextText,
              pendingNativeReplacementRef.current,
            )
          : null;
        valueRef.current = nextText;
        const input = textInputRef.current;
        // Daseo delta 159: emptying a composer that holds text (a send, a queued send, a slash
        // command) swaps the native input for a new, empty one. A clear command can be dropped
        // as stale, and an accepted one does not make Fabric measure the input again, so the
        // emptied field kept the sent prompt's height. The guard above still covers a late IME
        // event for the sent text.
        const isNativeClear =
          isNative && nextText === "" && (previousText !== "" || (input?.getText() ?? "") !== "");
        if (!isNativeClear) {
          input?.replaceText(nextText, selection);
          return;
        }
        lastNativeClearRef.current = {
          text: previousText || (input?.getText() ?? ""),
          at: Date.now(),
        };
        const nativeRefBefore = input?.getNativeRef();
        const didReset = Boolean(input?.reset);
        if (input?.reset) {
          input.reset();
          // No guard after a reset: the input that held the sent text is gone and the leaf drops
          // its late changes, and the new input never reports the empty text that would settle a
          // guard. One left pending would throw away a paste or dictation of the text just sent.
          pendingNativeReplacementRef.current = null;
        } else {
          input?.replaceText(nextText, selection);
        }
        if (composerClearLogTimerRef.current) clearTimeout(composerClearLogTimerRef.current);
        composerClearLogTimerRef.current = setTimeout(() => {
          composerClearLogTimerRef.current = null;
          const current = textInputRef.current;
          const height = lastContentHeightRef.current;
          const remounted = current ? current.getNativeRef() !== nativeRefBefore : false;
          // Kept on purpose: `phone_logs` shows what each clear left in the native field and
          // whether the composer is still lifted without a keyboard.
          console.info(
            `[composer-clear] after 500 ms: native text length ${current?.getText().length ?? "none"}, content height ${height === null ? "none" : height.toFixed(1)}, reset ${didReset ? "ran" : "not available"}, input ${remounted ? "remounted" : "not remounted"}, composer height ${describeHeight(rootRef.current)}, keyboard offset ${keyboardShift ? keyboardShift.value.toFixed(1) : "none"}, system keyboard ${Keyboard.isVisible() ? "open" : "closed"}`,
          );
        }, COMPOSER_CLEAR_LOG_DELAY_MS);
      },
      [keyboardShift],
    );

    const replaceText = useCallback(
      (nextText: string, selection?: { start: number; end: number }) => {
        replaceNativeText(nextText, selection);
        (onReplaceText ?? onChangeText)(nextText);
      },
      [onChangeText, onReplaceText, replaceNativeText],
    );

    // The shortcut opens the menu only where the word itself is shown and pressable.
    const openAttachMenuFromShortcut = () => {
      if (!mode.showAttachments || disabled || !(client?.isConnected ?? false)) return;
      setIsAttachMenuOpen(true);
    };

    useImperativeHandle(ref, () => ({
      focus: () => {
        textInputRef.current?.focus();
      },
      blur: () => {
        textInputRef.current?.blur();
      },
      getText: () => textInputRef.current?.getText() ?? valueRef.current,
      replaceText,
      runKeyboardAction: (action) =>
        isSubmitOwner()
          ? runMessageInputKeyboardAction(action, {
              focusInput: () => textInputRef.current?.focus(),
              isDictationRecording: isDictationActive,
              confirmDictation,
              cancelDictation,
              startDictation: startDictationIfAvailable,
              toggleRealtimeVoice: handleToggleRealtimeVoiceShortcut,
              isRealtimeVoiceActive: isRealtimeVoiceForCurrentAgent,
              toggleRealtimeVoiceMute: () => voice?.toggleMute(),
              openAttachMenu: openAttachMenuFromShortcut,
            })
          : false,
      getNativeElement: () => (isWeb ? getTextInputNativeElement(textInputRef.current) : null),
    }));
    const inputHeightRef = useRef(MIN_INPUT_HEIGHT);
    const quickAskTranscriptRef = useRef<((text: string) => void) | null>(null);
    const serverInfo = useSessionStore(
      useCallback(
        (state) => {
          if (!voiceServerId) {
            return null;
          }
          return state.sessions[voiceServerId]?.serverInfo ?? null;
        },
        [voiceServerId],
      ),
    );

    useEffect(() => {
      if (appliedTextReplacementKeyRef.current === textReplacementKey) return;
      appliedTextReplacementKeyRef.current = textReplacementKey;
      replaceNativeText(value);
    }, [replaceNativeText, textReplacementKey, value]);

    useLayoutEffect(() => {
      const wasPaneFocused = wasPaneFocusedRef.current;
      wasPaneFocusedRef.current = isPaneFocused;

      if (!isPaneFocused) {
        textInputRef.current?.blur();
        return;
      }
      if (!wasPaneFocused) {
        // A retained input can receive an already-queued browser/IME event after its tab loses
        // ownership. Restore the newly active surface from its agent-scoped draft before paint.
        replaceNativeText(value);
      }
    }, [isPaneFocused, replaceNativeText, value]);

    useEffect(() => {
      return () => {
        if (nativeReassertTimerRef.current) {
          clearTimeout(nativeReassertTimerRef.current);
          nativeReassertTimerRef.current = null;
        }
        if (composerClearLogTimerRef.current) {
          clearTimeout(composerClearLogTimerRef.current);
          composerClearLogTimerRef.current = null;
        }
      };
    }, []);

    useEffect(() => {
      return () => {
        onFocusChange?.(false);
      };
    }, [onFocusChange]);

    useAutoFocusOnWebEffect(textInputRef, autoFocus, autoFocusKey);

    // Daseo: on Android the transcript reached the draft but not the native field, which kept
    // showing the old text until the composer remounted (leaving and reopening the session). The
    // native field ignores a JS replacement whose event count it considers stale, and dictation
    // runs while the field is disabled. A transcript therefore remounts the native field, which
    // reads the draft as its initial text; the cursor then goes to the end.
    const [nativeInputGeneration, setNativeInputGeneration] = useState(0);
    const refocusAfterRemountRef = useRef(false);
    useEffect(() => {
      if (nativeInputGeneration === 0) return;
      pendingNativeReplacementRef.current = null;
      const length = valueRef.current.length;
      textInputRef.current?.replaceText(valueRef.current, { start: length, end: length });
      if (refocusAfterRemountRef.current) {
        refocusAfterRemountRef.current = false;
        textInputRef.current?.focus();
      }
    }, [nativeInputGeneration]);

    const handleDictationTranscript = useCallback(
      (text: string, _meta: { requestId: string }) => {
        applyDictationTranscript(text, { value: valueRef.current, replaceText });
        if (!isWeb && text) {
          refocusAfterRemountRef.current = isPaneFocusedRef.current;
          setNativeInputGeneration((generation) => generation + 1);
        }
        quickAskTranscriptRef.current?.(text);
      },
      [replaceText],
    );

    const handleDictationError = useCallback(
      (error: Error) => {
        console.error("[MessageInput] Dictation error:", error);
        toast.error(error.message);
      },
      [toast],
    );

    const dictationUnavailableMessage = resolveVoiceUnavailableMessage({
      serverInfo,
      mode: "dictation",
    });

    const canStartDictation = useCallback(
      () =>
        computeCanStartDictation({
          client,
          isReadyForDictation,
          disabled,
          dictationUnavailableMessage,
        }),
      [client, disabled, dictationUnavailableMessage, isReadyForDictation],
    );

    const canConfirmDictation = useCallback(() => client?.isConnected ?? false, [client]);
    const isConnected = client?.isConnected ?? false;
    const isDictationStartEnabled = computeIsDictationStartEnabled(
      isReadyForDictation,
      isConnected,
      disabled,
    );

    const {
      isRecording: isDictating,
      isRecordingActive: isDictationActive,
      isProcessing: isDictationProcessing,
      partialTranscript: _dictationPartialTranscript,
      volume: dictationVolume,
      duration: dictationDuration,
      error: dictationError,
      status: dictationStatus,
      startDictation,
      cancelDictation,
      confirmDictation,
      retryFailedDictation,
      discardFailedDictation,
    } = useDictation({
      client,
      onTranscript: handleDictationTranscript,
      onError: handleDictationError,
      canStart: canStartDictation,
      canConfirm: canConfirmDictation,
      enableDuration: true,
    });

    const onDictationActiveChange = props.onDictationActiveChange;
    const isDictationActiveForDraft = isDictating || isDictationProcessing;
    useEffect(() => {
      onDictationActiveChange?.(isDictationActiveForDraft);
    }, [isDictationActiveForDraft, onDictationActiveChange]);
    useEffect(() => () => onDictationActiveChange?.(false), [onDictationActiveChange]);

    const isRealtimeVoiceForCurrentAgent = computeIsRealtimeVoiceForAgent(
      voice,
      voiceServerId,
      voiceAgentId,
    );
    const showDictationOverlay = computeShouldShowDictationOverlay(
      isDictating,
      isDictationProcessing,
      dictationStatus,
    );
    const showRealtimeOverlay = isRealtimeVoiceForCurrentAgent;
    const showOverlay = showDictationOverlay || showRealtimeOverlay;
    const surfacePresentation = resolveComposerSurfacePresentation(showOverlay);

    const startDictationIfAvailable = useCallback(
      () =>
        startDictationIfAvailableImpl({
          dictationUnavailableMessage,
          canStartDictation,
          toast,
          startDictation,
        }),
      [canStartDictation, dictationUnavailableMessage, startDictation, toast],
    );

    const handleVoicePress = useCallback(
      () =>
        handleVoicePressImpl({
          isRealtimeVoiceForCurrentAgent,
          voice,
          isDictating,
          cancelDictation,
          startDictationIfAvailable,
        }),
      [
        cancelDictation,
        isDictating,
        isRealtimeVoiceForCurrentAgent,
        startDictationIfAvailable,
        voice,
      ],
    );

    const handleCancelRecording = useCallback(async () => {
      await cancelDictation();
    }, [cancelDictation]);

    const handleAcceptRecording = useCallback(async () => {
      await confirmDictation();
    }, [confirmDictation]);

    const handleRetryFailedRecording = useCallback(() => {
      void retryFailedDictation();
    }, [retryFailedDictation]);

    const handleDiscardFailedRecording = useCallback(() => {
      discardFailedDictation();
    }, [discardFailedDictation]);

    const handleStopRealtimeVoice = useCallback(async () => {
      try {
        await stopRealtimeVoice({
          voice,
          isRealtimeVoiceForCurrentAgent,
          isAgentRunning,
          client,
          voiceAgentId,
        });
      } catch (error) {
        console.error("[MessageInput] Failed to stop realtime voice", error);
        const message = extractErrorMessage(error);
        if (message && message.trim().length > 0) {
          toast.error(message);
        }
      }
    }, [client, isAgentRunning, isRealtimeVoiceForCurrentAgent, toast, voice, voiceAgentId]);

    const handleToggleRealtimeVoiceShortcut = useCallback(() => {
      toggleRealtimeVoiceImpl({
        voice,
        voiceServerId,
        voiceAgentId,
        isConnected,
        disabled,
        isAgentRunning,
        handleStopRealtimeVoice,
        toast,
        interruptBeforeVoiceMessage: t("composer.voice.interruptBeforeVoice"),
      });
    }, [
      disabled,
      handleStopRealtimeVoice,
      isAgentRunning,
      isConnected,
      t,
      toast,
      voice,
      voiceAgentId,
      voiceServerId,
    ]);

    const minimizeInputHeight = useCallback(() => {
      inputHeightRef.current = MIN_INPUT_HEIGHT;
      setInputHeight(MIN_INPUT_HEIGHT);
      onHeightChange?.(MIN_INPUT_HEIGHT);
    }, [onHeightChange]);

    const handleSendMessage = useCallback(
      () =>
        isSubmitOwner()
          ? sendMessageImpl({
              value: textInputRef.current?.getText() ?? valueRef.current,
              attachments,
              hasExternalContent,
              allowEmptySubmit,
              cwd,
              isAgentRunning,
              onSubmit,
              onMinimizeHeight: minimizeInputHeight,
              preserveHeightOnSubmit,
            })
          : undefined,
      [
        allowEmptySubmit,
        attachments,
        cwd,
        onSubmit,
        isAgentRunning,
        hasExternalContent,
        isSubmitOwner,
        minimizeInputHeight,
        preserveHeightOnSubmit,
      ],
    );

    const handleQueueMessage = useCallback(
      () =>
        isSubmitOwner()
          ? queueMessageImpl({
              value: textInputRef.current?.getText() ?? valueRef.current,
              attachments,
              cwd,
              onQueue,
              onMinimizeHeight: minimizeInputHeight,
            })
          : undefined,
      [attachments, cwd, onQueue, minimizeInputHeight, isSubmitOwner],
    );

    const handleDefaultSendAction = useCallback(() => {
      if (!isSubmitOwner()) return;
      runDefaultSendAction({
        defaultSendBehavior,
        isAgentRunning,
        onQueue,
        handleSendMessage,
        handleQueueMessage,
      });
      // A mouse click on Send moves focus off the editor; give it back so the next
      // message can be typed at once. Touch layouts keep the keyboard dismissed.
      if (hasFinePointer()) {
        textInputRef.current?.focus();
      }
    }, [
      defaultSendBehavior,
      isAgentRunning,
      isSubmitOwner,
      onQueue,
      handleQueueMessage,
      handleSendMessage,
    ]);

    useComposerQuickAsk({
      request: props.quickAsk,
      isPaneFocused,
      disabled,
      readOnly,
      isConnected,
      dictationUnavailableMessage,
      canStartDictation,
      isRecording: isDictating,
      isProcessing: isDictationProcessing,
      volume: dictationVolume,
      startDictation: startDictationIfAvailable,
      confirmDictation: handleAcceptRecording,
      cancelDictation,
      textInputRef,
      transcriptRef: quickAskTranscriptRef,
    });

    const handleAlternateSendAction = useCallback(() => {
      if (!isSubmitOwner()) return;
      runAlternateSendAction({
        defaultSendBehavior,
        isAgentRunning,
        onQueue,
        handleSendMessage,
        handleQueueMessage,
      });
    }, [
      defaultSendBehavior,
      isAgentRunning,
      isSubmitOwner,
      handleSendMessage,
      handleQueueMessage,
      onQueue,
    ]);

    const getWebTextArea = useCallback(
      (): TextAreaHandle | null => getWebTextAreaImpl(textInputRef.current),
      [],
    );

    const webTextareaRef = useRef<HTMLElement | null>(null);

    const handlePasteError = useCallback(
      (message: string) => {
        console.error("[MessageInput] Image paste failed:", message);
        toast.error(t("composer.errors.pasteImageFailed"));
      },
      [t, toast],
    );

    useLayoutEffect(() => {
      if (isWeb) {
        webTextareaRef.current = getWebTextArea() as HTMLElement | null;
      }
    }, [getWebTextArea]);

    usePasteEffect({
      getWebTextArea,
      isConnected,
      disabled,
      isDictating,
      isRealtimeVoiceForCurrentAgent,
      onAddImages,
      onPendingChange: onImagePastePendingChange,
      onPasteError: handlePasteError,
    });

    const setBoundedInputHeight = useCallback(
      (nextHeight: number) => {
        const bounded = Math.max(MIN_INPUT_HEIGHT, Math.min(maxInputHeight, nextHeight));
        if (Math.abs(inputHeightRef.current - bounded) < 1) return;
        inputHeightRef.current = bounded;
        setInputHeight(bounded);
        onHeightChange?.(bounded);
      },
      [maxInputHeight, onHeightChange],
    );

    useEffect(() => {
      setBoundedInputHeight(inputHeightRef.current);
    }, [setBoundedInputHeight]);

    useComposerHeightMirror({
      value,
      textareaRef: webTextareaRef,
      minHeight: MIN_INPUT_HEIGHT,
      maxHeight: maxInputHeight,
      onHeight: setBoundedInputHeight,
    });

    const handleContentSizeChange = useCallback(
      (event: NativeSyntheticEvent<TextInputContentSizeChangeEventData>) => {
        if (isWeb) return;
        lastContentHeightRef.current = event.nativeEvent.contentSize.height;
        setBoundedInputHeight(event.nativeEvent.contentSize.height);
      },
      [setBoundedInputHeight],
    );

    const handleSelectionChange = useCallback(
      (event: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => {
        const start = event.nativeEvent.selection?.start ?? 0;
        const end = event.nativeEvent.selection?.end ?? start;
        onSelectionChangeCallback?.({ start, end });
      },
      [onSelectionChangeCallback],
    );

    const shouldHandleWebKeyPress = isWeb;
    const shouldSubmitOnEnter = isWeb && !isCompact;

    function handleDesktopKeyPress(event: WebTextInputKeyPressEvent) {
      if (!shouldHandleWebKeyPress) return;
      handleDesktopKeyPressImpl(event, {
        onKeyPressCallback,
        submitOnEnter: shouldSubmitOnEnter,
        isAgentRunning,
        onQueue,
        isSubmitDisabled,
        isSubmitLoading,
        disabled,
        handleAlternateSendAction,
        handleDefaultSendAction,
      });
    }

    const primaryActionKind = resolvePrimaryActionKind({
      hasSendableContent: hasSendableComposerContent({
        value,
        attachments,
        hasExternalContent,
      }),
      allowEmptySubmit,
      isAgentRunning,
      isSubmitLoading,
    });
    const { canPressLoadingButton, isSendButtonDisabled, defaultActionQueues } =
      computeSendButtonState({
        disabled,
        isSubmitDisabled,
        isSubmitLoading,
        onSubmitLoadingPress,
        defaultSendBehavior,
        isAgentRunning,
      });
    useIosHardwareKeyboardSubmit({
      isEnabled: isInputFocused && !isSendButtonDisabled,
      onSubmit: handleDefaultSendAction,
    });
    const submitAccessibilityLabel = resolveSubmitAccessibilityLabel({
      submitButtonAccessibilityLabel,
      canPressLoadingButton,
      defaultActionQueues,
      isAgentRunning,
      t,
    });

    const voiceButtonAccessibilityLabel = resolveVoiceAccessibilityLabel({
      isRealtimeVoiceForCurrentAgent,
      isMuted: Boolean(voice?.isMuted),
      isDictating,
      t,
    });

    const voiceTooltipText = resolveVoiceTooltipText({
      isRealtimeVoiceForCurrentAgent,
      isMuted: Boolean(voice?.isMuted),
      t,
    });

    const sendTooltipLabel = resolveSendTooltipLabel({
      submitButtonAccessibilityLabel,
      defaultActionQueues,
      t,
    });

    const handleInputChange = useCallback(
      (nextValue: string) => {
        // Retained panes stay mounted. Ignore late native/IME events from a composer that no
        // longer owns logical input, otherwise its text can overwrite another session's draft.
        if (!isPaneFocusedRef.current || !isSubmitOwner()) return;

        const resolution = resolveNativeTextChangeAfterReplacement(
          pendingNativeReplacementRef.current,
          nextValue,
        );
        pendingNativeReplacementRef.current = resolution.pending;
        const lastClear = lastNativeClearRef.current;
        lastNativeClearRef.current = null;
        if (lastClear && Date.now() - lastClear.at < COMPOSER_CLEAR_LATE_TEXT_MS) {
          // Lengths only, never the text.
          console.info(
            `[composer-clear] text change ${Date.now() - lastClear.at} ms after: length ${nextValue.length}, shares ${sharedPrefixLength(nextValue, lastClear.text)} of the ${lastClear.text.length} cleared, ${resolution.action}`,
          );
        }
        if (resolution.action === "ignore") {
          return;
        }
        if (resolution.action === "reassert") {
          const pending = resolution.pending;
          if (nativeReassertTimerRef.current) {
            clearTimeout(nativeReassertTimerRef.current);
          }
          // Let the Fabric input commit the newer native eventCount before
          // retrying the command. New user input clears `pending` and wins.
          nativeReassertTimerRef.current = setTimeout(() => {
            nativeReassertTimerRef.current = null;
            if (pendingNativeReplacementRef.current !== pending) {
              return;
            }
            valueRef.current = pending.expectedText;
            textInputRef.current?.replaceText(pending.expectedText);
          }, 0);
          return;
        }

        valueRef.current = nextValue;
        onChangeText(nextValue);
      },
      [isSubmitOwner, onChangeText],
    );

    const handleInputFocus = useCallback(() => {
      if (!isSubmitOwner()) {
        textInputRef.current?.blur();
        return;
      }
      isInputFocusedRef.current = true;
      setIsInputFocused(true);
      onFocusChange?.(true);
    }, [isSubmitOwner, onFocusChange]);

    const handleInputBlur = useCallback(() => {
      isInputFocusedRef.current = false;
      setIsInputFocused(false);
      onFocusChange?.(false);
    }, [onFocusChange]);

    const attachButtonStyle = useMemo(
      () => [hintLineStyles.control, (!isConnected || disabled) && hintLineStyles.controlDisabled],
      [isConnected, disabled],
    );

    const voiceButtonStyle = useMemo(
      () => [hintLineStyles.control, !isDictationStartEnabled && hintLineStyles.controlDisabled],
      [isDictationStartEnabled],
    );

    const handleRealtimeVoiceStop = useCallback(() => {
      void handleStopRealtimeVoice();
    }, [handleStopRealtimeVoice]);

    const inputWrapperCombinedStyle = useMemo(
      () => [
        styles.inputWrapper,
        inputWrapperStyle,
        { opacity: surfacePresentation.input.opacity },
      ],
      [inputWrapperStyle, surfacePresentation.input.opacity],
    );
    // `withUnistyles` maps this component's `style` into a `.hash > *` child
    // rule, which ties on specificity with react-native-web's own
    // `.css-textinput-*` class and loses on source order — so a themed
    // `fontFamily` here is silently dropped while every other property lands.
    // An inline style outranks both classes. See docs/unistyles.md.
    const textInputStyle = useMemo(
      () => [
        styles.textInput,
        mode.isMonospace && styles.textInputMonospace,
        computeTextInputHeightStyle(inputHeight, maxInputHeight),
      ],
      [inputHeight, maxInputHeight, mode.isMonospace],
    );
    // Static content has no textarea to mirror, so it grows with its own text
    // instead of the measured input height.
    const nativePlaceholderStyle = useMemo(
      () => [styles.textInput, mode.isMonospace && styles.textInputMonospace],
      [mode.isMonospace],
    );
    const readOnlyTextStyle = useMemo(
      () => [styles.textInput, mode.isMonospace && styles.textInputMonospace, styles.readOnlyText],
      [mode.isMonospace],
    );
    const sendButtonCombinedStyle = useMemo(
      () => [hintLineStyles.control, isSendButtonDisabled && hintLineStyles.controlDisabled],
      [isSendButtonDisabled],
    );
    const overlayContainerStyle = useMemo(
      () => [styles.overlayContainer, { opacity: surfacePresentation.overlay.opacity }],
      [surfacePresentation.overlay.opacity],
    );

    const renderAttachButtonIcon = useCallback(
      ({ hovered, pressed }: { hovered?: boolean; pressed?: boolean }) => (
        <AttachButtonLabel
          hovered={Boolean(hovered) || Boolean(pressed)}
          onAttachButtonRef={onAttachButtonRef}
          shortcut={attachMenuKeys}
        />
      ),
      [attachMenuKeys, onAttachButtonRef],
    );

    const renderVoiceButtonIcon = useCallback(
      ({ hovered, pressed }: { hovered?: boolean; pressed?: boolean }) => (
        <VoiceButtonLabel
          hovered={Boolean(hovered) || Boolean(pressed)}
          isDictating={isDictating}
          isRealtime={isRealtimeVoiceForCurrentAgent}
          isMutedRealtime={Boolean(isRealtimeVoiceForCurrentAgent && voice?.isMuted)}
          shortcut={isRealtimeVoiceForCurrentAgent ? voiceMuteToggleKeys : dictationToggleKeys}
        />
      ),
      [
        isDictating,
        isRealtimeVoiceForCurrentAgent,
        voice?.isMuted,
        voiceMuteToggleKeys,
        dictationToggleKeys,
      ],
    );

    const [hintLineWidth, setHintLineWidth] = useState<number | null>(null);
    const handleHintLineLayout = useCallback((event: LayoutChangeEvent) => {
      setHintLineWidth(Math.round(event.nativeEvent.layout.width));
    }, []);
    const sendKeys = shouldSubmitOnEnter ? DEFAULT_SEND_KEYS : null;
    const primaryAction = useMemo(
      () => (
        <PrimaryAction
          kind={primaryActionKind}
          activeActionContent={activeActionContent}
          shouldShow
          canPressLoadingButton={canPressLoadingButton}
          onSubmitLoadingPress={onSubmitLoadingPress}
          onDefaultSendAction={handleDefaultSendAction}
          isSendButtonDisabled={isSendButtonDisabled}
          submitAccessibilityLabel={submitAccessibilityLabel}
          sendButtonCombinedStyle={sendButtonCombinedStyle}
          isSubmitLoading={isSubmitLoading}
          submitLabel={submitLabel}
          submitButtonTestID={submitButtonTestID}
          sendKeys={sendKeys}
          sendTooltipLabel={sendTooltipLabel}
        />
      ),
      [
        primaryActionKind,
        activeActionContent,
        canPressLoadingButton,
        onSubmitLoadingPress,
        handleDefaultSendAction,
        isSendButtonDisabled,
        submitAccessibilityLabel,
        sendButtonCombinedStyle,
        isSubmitLoading,
        submitLabel,
        submitButtonTestID,
        sendKeys,
        sendTooltipLabel,
      ],
    );

    return (
      <View ref={rootRef} style={styles.container} testID="message-input-root">
        {/* Regular input */}
        <View
          ref={inputWrapperRef}
          style={inputWrapperCombinedStyle}
          pointerEvents={surfacePresentation.input.pointerEvents}
        >
          {attachmentSlot}
          {/* Daseo delta 115: the prompt line — Ubuntu's bash prompt and the text input. */}
          <View style={styles.promptLine}>
            <Text
              style={styles.promptMarker}
              numberOfLines={1}
              testID="composer-shell-prompt"
              dataSet={CODE_SURFACE_DATASET}
            >
              <ShellPromptSpans parts={shellPromptParts} compact />
            </Text>
            <View style={styles.promptInput}>
              <ComposerTextSurface
                readOnly={readOnly}
                value={value}
                inputGeneration={nativeInputGeneration}
                textInputRef={textInputRef}
                textInputStyle={textInputStyle}
                readOnlyTextStyle={readOnlyTextStyle}
                nativePlaceholderStyle={nativePlaceholderStyle}
                placeholder={placeholder ?? t("composer.placeholders.fallback")}
                accessibilityLabel={t(mode.accessibilityLabelKey)}
                onChangeText={handleInputChange}
                onFocus={handleInputFocus}
                onBlur={handleInputBlur}
                editable={!isDictating && !isRealtimeVoiceForCurrentAgent && !disabled}
                scrollEnabled={isWeb ? inputHeight >= maxInputHeight : true}
                autoFocus={isWeb && autoFocus}
                onContentSizeChange={handleContentSizeChange}
                onKeyPress={shouldHandleWebKeyPress ? handleDesktopKeyPress : undefined}
                onSelectionChange={handleSelectionChange}
                onPasteImages={onPasteImages}
                onPasteError={handlePasteError}
              />
            </View>
          </View>

          {/* Daseo delta 89: the hint line — every control as a word. Desktop reads `model …
              effort … ⇧⏎ newline ⌘L focus / commands @ files attach dictate … ⏎ send`.
              Delta 91: send is the last word of the trailing group on every platform, so it holds
              the right edge however the other words wrap (on desktop it sat after `mode`, mid-line). */}
          <View style={styles.hintLineRow}>
            <View style={styles.hintLine} onLayout={handleHintLineLayout}>
              <HintLineWidthContext.Provider value={hintLineWidth}>
                {leftContent}
              </HintLineWidthContext.Provider>
              <ComposerKeyHints
                shouldSubmitOnEnter={shouldSubmitOnEnter}
                showAutocomplete={mode.showAutocomplete}
                focusInputKeys={focusInputKeys}
              />
              <AttachmentDropdown
                visible={mode.showAttachments}
                isConnected={isConnected}
                disabled={disabled}
                attachButtonStyle={attachButtonStyle}
                renderAttachButtonIcon={renderAttachButtonIcon}
                attachmentMenuItems={attachmentMenuItems}
                addAttachmentLabel={t("composer.input.addAttachment")}
                open={isAttachMenuOpen}
                onOpenChange={setIsAttachMenuOpen}
              />
              <VoiceButtonTooltip
                visible={mode.showVoice}
                onVoicePress={handleVoicePress}
                isDictationStartEnabled={isDictationStartEnabled}
                voiceButtonAccessibilityLabel={voiceButtonAccessibilityLabel}
                voiceButtonStyle={voiceButtonStyle}
                renderVoiceButtonIcon={renderVoiceButtonIcon}
                voiceTooltipText={voiceTooltipText}
                isRealtimeVoiceForCurrentAgent={isRealtimeVoiceForCurrentAgent}
                voiceMuteToggleKeys={voiceMuteToggleKeys}
                dictationToggleKeys={dictationToggleKeys}
              />
              {rightContent}
            </View>
            <View style={styles.hintLineEnd}>
              {beforeVoiceContent}
              <JumpToBottomHint />
              {primaryAction}
            </View>
          </View>
        </View>

        <View
          style={overlayContainerStyle}
          pointerEvents={surfacePresentation.overlay.pointerEvents}
        >
          <MessageInputOverlay
            showDictationOverlay={showDictationOverlay}
            showRealtimeOverlay={showRealtimeOverlay}
            voice={voice}
            dictationVolume={dictationVolume}
            dictationDuration={dictationDuration}
            isDictating={isDictating}
            isDictationProcessing={isDictationProcessing}
            dictationStatus={dictationStatus}
            dictationError={dictationError}
            onCancelRecording={handleCancelRecording}
            onAcceptRecording={handleAcceptRecording}
            onRetryFailedRecording={handleRetryFailedRecording}
            onDiscardFailedRecording={handleDiscardFailedRecording}
            onRealtimeVoiceStop={handleRealtimeVoiceStop}
          />
        </View>
      </View>
    );
  },
);

const styles = StyleSheet.create((theme: Theme) => ({
  container: {
    position: "relative",
  },
  inputWrapper: {
    flexDirection: "column",
    gap: theme.spacing[3],
    // Daseo delta 53 (2026-10-23): a terminal prompt line, not a box. Delta 115: no rule above
    // it either; spacing separates it from the transcript and the bash prompt marks the input.
    // The field sits on the page background so no filled rectangle remains.
    backgroundColor: "transparent",
    borderWidth: 0,
    borderRadius: theme.borderRadius.none,
    paddingVertical: {
      xs: theme.spacing[2],
      md: theme.spacing[4],
    },
    // Daseo delta 89: on desktop the prompt's `>` lands on the transcript's left inset.
    paddingHorizontal: {
      xs: theme.spacing[3],
      md: theme.spacing[2],
    },
  },
  // Dotted says "this surface is the same box, but there is nothing to type
  // into it" without swapping the border colour, which reads as an error state.
  textInputScrollWrapper: {
    position: "relative",
  },
  promptLine: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
  },
  // Same font, size and line height as the input, both top-aligned, so the prompt sits on the
  // input's first line whatever the input's height. A deep working directory gives way to the
  // input rather than pushing it off the line.
  promptMarker: {
    flexShrink: 1,
    maxWidth: "60%",
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontWeight: theme.fontWeight.normal,
    fontSize: theme.fontSize.base * theme.chatTextScale,
    lineHeight: Math.round(theme.fontSize.base * 1.4 * theme.chatTextScale),
    // Daseo delta 155: no longer centred in MIN_INPUT_HEIGHT. Android measures an empty input by
    // its placeholder, so its height (and a centred line) moved and the hint sat a line below `$`.
    // The input now draws its first line at the top too; both drop Android's font padding.
    ...(isNative ? { includeFontPadding: false } : {}),
  },
  promptInput: {
    flex: 1,
    minWidth: 0,
  },
  textInput: {
    width: "100%",
    color: theme.colors.foreground,
    // Daseo delta 71: the composer grows with the conversation text.
    fontSize: theme.fontSize.base * theme.chatTextScale,
    fontWeight: theme.fontWeight.normal,
    lineHeight: Math.round(theme.fontSize.base * 1.4 * theme.chatTextScale),
    ...(isWeb
      ? ({
          outlineStyle: "none",
          outlineWidth: 0,
          outlineColor: "transparent",
        } as object)
      : {
          // Daseo delta 155: Android centres a multiline input's text by default; the first line
          // (typed text and placeholder alike) goes to the top, where the `$` prompt is. The paste
          // input is not React Native's TextInput, so the patched default font (delta 53) never
          // reached it and the text and placeholder were drawn in the system face; name it here.
          textAlignVertical: "top" as const,
          includeFontPadding: false,
          paddingTop: 0,
          paddingBottom: 0,
          paddingHorizontal: 0,
          fontFamily: nativeRootFontFamily(theme.fontFamily.ui),
        }),
  },
  textInputMonospace: {
    fontFamily: theme.fontFamily.mono,
  },
  // Daseo delta 156: over the input's first line (the input is top-aligned with no padding on
  // native), in the hint colour; touches go through to the input.
  nativePlaceholder: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    color: theme.colors.foregroundExtraMuted,
  },
  readOnlyText: {
    minHeight: MIN_INPUT_HEIGHT,
    color: theme.colors.foregroundMuted,
  },
  // The words wrap among themselves; the trailing group (context meter, send on phones,
  // `↓ bottom` on desktop) never wraps and holds the right edge of the first line.
  hintLineRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    columnGap: theme.spacing[3],
  },
  hintLine: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.spacing[3],
    rowGap: theme.spacing[1],
  },
  hintLineEnd: {
    flexShrink: 0,
    minHeight: 24,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  attachButtonAnchor: {
    flexDirection: "row",
    alignItems: "center",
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
  overlayContainer: {
    position: "absolute",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    top: 0,
    left: 0,
    width: "100%",
    height: "100%",
    right: 0,
    bottom: 0,
  },
})) as unknown as Record<string, object>;

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);

const iconForegroundMutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
