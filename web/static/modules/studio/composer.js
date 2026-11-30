// Composer command menu builder for Roundtable studio (#45).

export function mountComposerCommands({
  prefix,
  root,
  materials,
  mention,
  mentionsAvailable,
  otherCommands,
  openMeetingSettings,
  $,
}) {
  const t = (zh, en) => globalThis.window?.SciStationI18n?.text(zh, en) ?? zh;
  const continuousToggle = $(prefix + "-continuous-enabled");
  const runComposer = prefix === "run";
  return window.RoundtableCommands.mount({
    root,
    button: $(prefix + "-commands"),
    commands: () => {
      const extra = typeof otherCommands === "function" ? otherCommands() : (otherCommands || []);
      const base = [
        { label: t("添加图片", "Add image"), group: t("材料", "Materials"), icon: "image", run: () => materials.pick("image") },
        { label: t("添加文件", "Attach file"), group: t("材料", "Materials"), icon: "file", run: () => materials.pick("file") },
        {
          label: runComposer ? t("@ 点名席位", "@ Mention seat") : t("@ 指定首席", "@ Choose chair"),
          group: t("讨论", "Discussion"),
          icon: "mention",
          disabled: !mentionsAvailable(),
          run: () => mention.open(),
        },
        ...extra,
      ];
      if (!runComposer) return base;
      return [
        ...base,
        {
          label: continuousToggle.checked ? t("关闭持续推进", "Disable continuous rounds") : t("开启持续推进", "Enable continuous rounds"),
          group: t("推进", "Progress"),
          icon: "continue",
          disabled: continuousToggle.disabled,
          run: () => continuousToggle.click(),
        },
        {
          label: t("持续推进设置", "Continuous settings"),
          group: t("推进", "Progress"),
          icon: "sliders",
          disabled: !continuousToggle.checked || continuousToggle.disabled,
          run() {
            $(prefix + "-continuous-options").querySelector("details").open = true;
            openMeetingSettings($(prefix + "-continuous-goal"));
          },
        },
      ];
    },
  });
}
