import { requestJSON } from "../shared/http.js";
import { SciStationI18n } from "../shared/interface-language.js";

export function initializeCalendarPreferences() {
  const control = document.getElementById("sync-new-apple-reminders");
  if (!control) return;
  const status = document.getElementById("calendar-preference-status");
  const { text } = SciStationI18n;
  let busy = false;
  async function sync(save) {
    if (busy) return;
    busy = true;
    control.disabled = true;
    const value = control.checked;
    try {
      const data = await requestJSON("/api/research/tools/reminder-settings", save ? {
        method: "PATCH",
        body: {syncNewAppleReminders: value},
      } : undefined);
      control.checked = data.syncNewAppleReminders;
      control.disabled = false;
      status.textContent = save ? text("已保存", "Saved") : "";
    } catch (error) {
      if (save) {
        control.checked = !value;
        control.disabled = false;
      }
      status.textContent = text("提醒事项设置请求失败。", "Reminder settings request failed. ") + error.message;
    } finally {
      busy = false;
    }
  }
  window.addEventListener("roundtable:settings-page", event => {
    if (event.detail === "storage") void sync(false);
  });
  control.addEventListener("change", () => { void sync(true); });
}
