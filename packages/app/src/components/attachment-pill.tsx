import { type ReactNode, useCallback, useMemo, useState } from "react";
import {
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  Image,
  Pressable,
  StyleSheet as RNStyleSheet,
  Text,
  View,
} from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { X } from "lucide-react-native";
import { isNative } from "@/constants/platform";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { AttachmentMetadata } from "@/attachments/types";
import { useAttachmentPreviewUrl } from "@/attachments/use-attachment-preview-url";
import type { Theme } from "@/styles/theme";

// Every attachment pill body — image thumbnail or labelled — renders at this
// height so mixed attachment trays line up.
const ATTACHMENT_CONTENT_HEIGHT = 48;

/** The web tray leaves presses on this button to it (`tray-sensors.web.ts`). */
export const ATTACHMENT_REMOVE_TEST_ID = "attachment-remove";

interface AttachmentPillProps {
  onOpen: () => void;
  onRemove: () => void;
  openAccessibilityLabel: string;
  removeAccessibilityLabel: string;
  disabled?: boolean;
  testID?: string;
  /** Position in the sent images (Daseo delta 181); null or undefined shows no number. */
  imageNumber?: number | null;
  /** The pill is being dragged to another place. */
  isLifted?: boolean;
  accessibilityActions?: AccessibilityActionInfo[];
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
  children: ReactNode;
}

export function AttachmentPill({
  onOpen,
  onRemove,
  openAccessibilityLabel,
  removeAccessibilityLabel,
  disabled = false,
  testID,
  imageNumber,
  isLifted = false,
  accessibilityActions,
  onAccessibilityAction,
  children,
}: AttachmentPillProps) {
  const isCompact = useIsCompactFormFactor();
  const [isBodyHovered, setIsBodyHovered] = useState(false);
  const [isCloseHovered, setIsCloseHovered] = useState(false);
  const alwaysShow = isNative || isCompact;
  const showRemove = alwaysShow || isBodyHovered || isCloseHovered;
  const closeButtonStyle = useMemo(
    () => [styles.closeButton, !showRemove && styles.closeButtonHidden],
    [showRemove],
  );
  const frameStyle = useMemo(() => [styles.frame, isLifted && styles.frameLifted], [isLifted]);
  const handleBodyHoverIn = useCallback(() => setIsBodyHovered(true), []);
  const handleBodyHoverOut = useCallback(() => setIsBodyHovered(false), []);
  const handleCloseHoverIn = useCallback(() => setIsCloseHovered(true), []);
  const handleCloseHoverOut = useCallback(() => setIsCloseHovered(false), []);
  return (
    <View style={styles.wrapper}>
      <Pressable
        testID={testID}
        onPress={onOpen}
        disabled={disabled}
        onHoverIn={handleBodyHoverIn}
        onHoverOut={handleBodyHoverOut}
        accessibilityRole="button"
        accessibilityLabel={openAccessibilityLabel}
        accessibilityActions={accessibilityActions}
        onAccessibilityAction={onAccessibilityAction}
        style={frameStyle}
      >
        {children}
        <AttachmentNumber value={imageNumber} />
      </Pressable>
      <Pressable
        testID={ATTACHMENT_REMOVE_TEST_ID}
        onPress={onRemove}
        disabled={disabled}
        onHoverIn={handleCloseHoverIn}
        onHoverOut={handleCloseHoverOut}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={removeAccessibilityLabel}
        style={closeButtonStyle}
      >
        <ThemedX size={12} uniProps={iconForegroundMutedMapping} />
      </Pressable>
    </View>
  );
}

interface AttachmentFrameProps {
  onPress?: () => void;
  accessibilityLabel?: string;
  testID?: string;
  /** Position in the sent images (Daseo delta 181); null or undefined shows no number. */
  imageNumber?: number | null;
  children: ReactNode;
}

/** Bare attachment frame for read-only surfaces (sent messages) — no remove button. */
export function AttachmentFrame({
  onPress,
  accessibilityLabel,
  testID,
  imageNumber,
  children,
}: AttachmentFrameProps) {
  if (!onPress) {
    return (
      <View testID={testID} style={styles.frame}>
        {children}
        <AttachmentNumber value={imageNumber} />
      </View>
    );
  }
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={styles.frame}
    >
      {children}
      <AttachmentNumber value={imageNumber} />
    </Pressable>
  );
}

/** The image's number in the frame's bottom-right corner; the frame's label already says it. */
function AttachmentNumber({ value }: { value: number | null | undefined }) {
  if (value == null) return null;
  return (
    <View
      style={styles.number}
      pointerEvents="none"
      aria-hidden
      importantForAccessibility="no-hide-descendants"
    >
      <Text style={styles.numberText} allowFontScaling={false} testID="attachment-image-number">
        {value}
      </Text>
    </View>
  );
}

/** The image under the finger while it is dragged; drawn above the tray, takes no input. */
export function AttachmentDragPreview({
  metadata,
  imageNumber,
}: {
  metadata: AttachmentMetadata;
  imageNumber: number | null;
}) {
  return (
    <View style={[styles.frame, styles.frameLifted]}>
      <AttachmentThumbnail metadata={metadata} />
      <AttachmentNumber value={imageNumber} />
    </View>
  );
}

/** Where a dragged image will land. The caller gives it the slot's box. */
export function AttachmentDropSlot() {
  return <View style={styles.dropSlot} pointerEvents="none" testID="attachment-drop-slot" />;
}

interface AttachmentLabelProps {
  icon?: ReactNode;
  title: string;
  subtitle: string;
  /** Keeps the text clear of the number in the corner. */
  hasImageNumber?: boolean;
}

/** Two-line labelled pill body: attachment name over its type. */
export function AttachmentLabel({
  icon,
  title,
  subtitle,
  hasImageNumber = false,
}: AttachmentLabelProps) {
  return (
    <View style={[styles.labelBody, hasImageNumber && styles.labelBodyNumbered]}>
      {icon ? <View style={styles.labelIcon}>{icon}</View> : null}
      <View style={styles.labelTextColumn}>
        <Text style={styles.labelTitle} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.labelSubtitle} numberOfLines={1}>
          {subtitle}
        </Text>
      </View>
    </View>
  );
}

/** Square image preview pill body. */
export function AttachmentThumbnail({ metadata }: { metadata: AttachmentMetadata }) {
  const uri = useAttachmentPreviewUrl(metadata);
  const source = useMemo(() => ({ uri: uri ?? "" }), [uri]);
  if (!uri) {
    return <View style={styles.thumbnailPlaceholder} />;
  }
  return <Image source={source} style={styles.thumbnail} />;
}

const ThemedX = withUnistyles(X);
const iconForegroundMutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const styles = StyleSheet.create((theme) => ({
  wrapper: {
    position: "relative",
  },
  frame: {
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    overflow: "hidden",
  },
  frameLifted: {
    borderColor: theme.colors.accent,
    ...theme.shadow.md,
  },
  number: {
    position: "absolute",
    right: 0,
    bottom: 0,
    minWidth: 18,
    height: 16,
    paddingHorizontal: theme.spacing[1],
    alignItems: "center",
    justifyContent: "center",
    borderTopLeftRadius: theme.borderRadius.base,
    backgroundColor: theme.colors.surface0,
  },
  numberText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.xs,
    lineHeight: 16,
    fontWeight: theme.fontWeight.medium,
  },
  dropSlot: {
    ...RNStyleSheet.absoluteFillObject,
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderStyle: "dashed",
    borderColor: theme.colors.accent,
  },
  labelBody: {
    height: ATTACHMENT_CONTENT_HEIGHT,
    maxWidth: 260,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    backgroundColor: theme.colors.surface1,
  },
  labelBodyNumbered: {
    paddingRight: theme.spacing[6],
  },
  labelIcon: {
    width: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  labelTextColumn: {
    minWidth: 0,
    flexShrink: 1,
  },
  labelTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  labelSubtitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.xs,
  },
  thumbnail: {
    width: ATTACHMENT_CONTENT_HEIGHT,
    height: ATTACHMENT_CONTENT_HEIGHT,
  },
  thumbnailPlaceholder: {
    width: ATTACHMENT_CONTENT_HEIGHT,
    height: ATTACHMENT_CONTENT_HEIGHT,
    backgroundColor: theme.colors.surface1,
  },
  closeButton: {
    position: "absolute",
    top: -8,
    left: -8,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: theme.colors.surface2,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 1,
  },
  closeButtonHidden: {
    opacity: 0,
    pointerEvents: "none",
  },
}));
