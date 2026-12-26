import React, {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useReducer,
  useRef,
  useState,
} from "react";
import { TextInput } from "react-native";
import { BottomSheetTextInput } from "@gorhom/bottom-sheet";
import PasteInput, {
  type PastedFile,
  type PasteTextInputInstance,
} from "@mattermost/react-native-paste-input";
import type { EditingTextInputHandle, EditingTextInputProps } from "./types";
import { replaceNativeInputText, type NativeTextReplacementTarget } from "./native-replacement";

type NativeInput = (TextInput | PasteTextInputInstance) &
  NativeTextReplacementTarget & {
    blur(): void;
    focus(): void;
    isFocused(): boolean;
    getNativeRef?(): unknown;
  };

export const EditingTextInput = forwardRef<EditingTextInputHandle, EditingTextInputProps>(
  function EditingTextInputNative(allProps, ref) {
    const {
      initialValue = "",
      onChangeText,
      onPasteImages,
      onPasteError,
      variant = "default",
      value: _,
      defaultValue: __,
      ...props
    } = allProps as EditingTextInputProps & { value?: unknown; defaultValue?: unknown };
    const inputRef = useRef<NativeInput | null>(null);
    const textRef = useRef(initialValue);
    // Daseo delta 159 (upstream #4946): `reset()` swaps the native input so an emptied composer
    // does not depend on a clear command that Android may drop as stale, and so the new input is
    // measured from empty text. Until React commits that swap, `inputRef` still points at the
    // doomed instance: focusing it asks Android for the keyboard and then tears the focused view
    // down, which cancels the show. Fabric also runs view commands before mount items, so a focus
    // command sent alongside the swap reaches a view that is not attached yet and the IME ignores
    // it. Focus is therefore carried by the replacement's `autoFocus`, which native applies once
    // the view is attached.
    const isAwaitingReplacementRef = useRef(false);
    const [replacement, setReplacement] = useState({ revision: 0, autoFocus: false });
    // A second reset before the first swap commits keeps the focus the pending swap carries.
    const replacementAutoFocusRef = useRef(false);
    // Fabric re-measures the Android input when its `text` prop changes. A native edit only
    // refreshes a cached spannable, and batched IME deletes (Gboard hold-to-delete) leave the
    // measured height at the previous content, so an emptied draft keeps several lines. Render
    // again after every edit so `defaultValue` carries the current text and the input is
    // re-measured. Only this leaf renders; the composer stays isolated from typing.
    // The write does not end an IME composition: ReactEditText drops a JS text update whose
    // event count is stale, and when the text is equal it carries the composing span over. Keep
    // the written value exactly the current text; anything derived from it would end Korean
    // composition.
    const [, bumpTextRevision] = useReducer((revision: number) => revision + 1, 0);

    const assignInputRef = useCallback((input: NativeInput | null) => {
      inputRef.current = input;
      if (input) isAwaitingReplacementRef.current = false;
    }, []);

    const setReplacementFocus = useCallback((autoFocus: boolean) => {
      replacementAutoFocusRef.current = autoFocus;
      setReplacement((current) => ({ ...current, autoFocus }));
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          if (isAwaitingReplacementRef.current) {
            setReplacementFocus(true);
            return;
          }
          inputRef.current?.focus();
        },
        blur: () => {
          if (isAwaitingReplacementRef.current) {
            setReplacementFocus(false);
            return;
          }
          inputRef.current?.blur();
        },
        isFocused: () => inputRef.current?.isFocused() ?? false,
        getText: () => textRef.current,
        replaceText: (nextText, selection) => {
          textRef.current = nextText;
          const input = inputRef.current;
          if (input) {
            replaceNativeInputText(input, nextText, selection);
          }
          // A replacement sent from an effect (a draft synced from another device) follows a render
          // that still carried the old text as `defaultValue`. Fabric runs the command before that
          // render's mount items, so the old text would land last and stay on screen.
          bumpTextRevision();
        },
        reset: () => {
          textRef.current = "";
          const input = inputRef.current;
          const autoFocus = isAwaitingReplacementRef.current
            ? replacementAutoFocusRef.current
            : (input?.isFocused() ?? false);
          if (input) {
            replaceNativeInputText(input, "");
          }
          isAwaitingReplacementRef.current = true;
          replacementAutoFocusRef.current = autoFocus;
          setReplacement((current) => ({ revision: current.revision + 1, autoFocus }));
        },
        getNativeRef: () => inputRef.current?.getNativeRef?.() ?? inputRef.current,
      }),
      [setReplacementFocus],
    );
    const handleChangeText = useCallback(
      (nextText: string) => {
        // A change from the input a reset is replacing is a late IME event for the text the reset
        // emptied. Taking it would mount the new input with that text and put it in the draft.
        if (isAwaitingReplacementRef.current) return;
        textRef.current = nextText;
        onChangeText?.(nextText);
        bumpTextRevision();
      },
      [onChangeText],
    );
    const handlePaste = useCallback(
      (error: string | null | undefined, files: PastedFile[]) => {
        if (error) {
          onPasteError?.(error);
        } else if (files.length > 0) {
          onPasteImages?.(files);
        }
      },
      [onPasteError, onPasteImages],
    );

    const autoFocus = replacement.revision === 0 ? props.autoFocus : replacement.autoFocus;

    if (onPasteImages || onPasteError) {
      return (
        <PasteInput
          {...props}
          autoFocus={autoFocus}
          key={replacement.revision}
          ref={assignInputRef as React.Ref<PasteTextInputInstance>}
          defaultValue={textRef.current}
          onChangeText={handleChangeText}
          onPaste={handlePaste}
        />
      );
    }
    if (variant === "bottom-sheet") {
      return (
        <BottomSheetTextInput
          {...props}
          autoFocus={autoFocus}
          key={replacement.revision}
          ref={assignInputRef as unknown as React.Ref<never>}
          defaultValue={textRef.current}
          onChangeText={handleChangeText}
        />
      );
    }
    return (
      <TextInput
        {...props}
        autoFocus={autoFocus}
        key={replacement.revision}
        ref={assignInputRef as React.Ref<TextInput>}
        defaultValue={textRef.current}
        onChangeText={handleChangeText}
      />
    );
  },
);
