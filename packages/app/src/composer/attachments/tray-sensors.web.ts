import { MouseSensor, TouchSensor, type MouseSensorOptions } from "@dnd-kit/core";
import { ATTACHMENT_REMOVE_TEST_ID } from "@/components/attachment-pill";

type MouseSensorProps = ConstructorParameters<typeof MouseSensor>[0];
type TouchSensorProps = ConstructorParameters<typeof TouchSensor>[0];

function isOnRemoveButton(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest(`[data-testid='${ATTACHMENT_REMOVE_TEST_ID}']`) !== null
  );
}

/** Calls `cancel` when the window loses focus while the sensor is at work. */
function watchBlur<TProps extends MouseSensorProps | TouchSensorProps>(
  props: TProps,
  cancel: { current: () => void },
): TProps {
  const handleBlur = () => cancel.current();
  const stop = () => window.removeEventListener("blur", handleBlur);
  window.addEventListener("blur", handleBlur);
  return {
    ...props,
    onEnd: () => {
      stop();
      props.onEnd();
    },
    onCancel: () => {
      stop();
      props.onCancel();
    },
  };
}

/**
 * dnd-kit's sensors, except that a press on an image's remove button starts nothing and that the
 * drag ends when the window loses focus: the release may then happen in another window.
 */
export class TrayMouseSensor extends MouseSensor {
  static activators = MouseSensor.activators.map(({ eventName, handler }) => ({
    eventName,
    handler: (event: React.MouseEvent, options: MouseSensorOptions) =>
      !isOnRemoveButton(event.target) && handler(event, options),
  }));

  constructor(props: MouseSensorProps) {
    const cancel = { current: () => {} };
    super(watchBlur(props, cancel));
    // Declared private; dnd-kit has no public way to cancel a drag.
    cancel.current = () => this["handleCancel"]();
  }
}

export class TrayTouchSensor extends TouchSensor {
  static activators = TouchSensor.activators.map(({ eventName, handler }) => ({
    eventName,
    handler: (event: React.TouchEvent, options: Parameters<typeof handler>[1]) =>
      !isOnRemoveButton(event.target) && handler(event, options),
  }));

  constructor(props: TouchSensorProps) {
    const cancel = { current: () => {} };
    super(watchBlur(props, cancel));
    cancel.current = () => this["handleCancel"]();
  }
}
