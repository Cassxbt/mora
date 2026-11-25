// The slice of @evenrealities/even_hub_sdk that main.ts uses, backed by the fake device in device.mjs.
export enum OsEventTypeList {
  CLICK_EVENT = 0,
  SCROLL_TOP_EVENT = 1,
  SCROLL_BOTTOM_EVENT = 2,
  DOUBLE_CLICK_EVENT = 3,
  FOREGROUND_ENTER_EVENT = 4,
  FOREGROUND_EXIT_EVENT = 5,
  ABNORMAL_EXIT_EVENT = 6,
  SYSTEM_EXIT_EVENT = 7,
  IMU_DATA_REPORT = 8,
  LONG_PRESS_EVENT = 9,
  LONG_PRESS_RELEASE_EVENT = 10,
}
export enum AudioInputSource {
  Glasses = 0,
  Phone = 1,
}
class Model {
  constructor(fields: object) {
    Object.assign(this, fields)
  }
}
export class CreateStartUpPageContainer extends Model {}
export class MenuContainerProperty extends Model {}
export class MenuItemProperty extends Model {}
export class TextContainerProperty extends Model {}
export class TextContainerUpgrade extends Model {}
export type EvenHubEvent = Record<string, any>
export const waitForEvenAppBridge = async () => (globalThis as { __bridge?: unknown }).__bridge
