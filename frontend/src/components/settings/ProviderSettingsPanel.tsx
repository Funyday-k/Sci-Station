import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Cpu,
  KeyRound,
  Plus,
  RefreshCw,
  Trash2,
  Zap,
} from "lucide-react";
import {
  clearProviderKeySlot,
  createDefaultModel,
  createProfileFromPreset,
  fetchMagpieAgentStatus,
  fetchProviderSnapshot,
  getCredentialSession,
  PRESET_CATEGORIES,
  PROVIDER_PRESETS,
  registerMagpieAgent,
  saveProviderConfig,
  setProviderKeySlot,
  testProviderConnection,
  type MagpieAgentStatus,
  type ProviderConfigSnapshot,
  type ProviderProfileConfig,
} from "@/bridge/provider-api";
import { useModelCatalog } from "@/bridge/model-catalog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/cn";
import { DiscardChangesDialog, useUnsavedChanges } from "@/components/ui/unsaved-changes";

type SourceFilter = "all" | "direct" | "magpie";

export function ProviderSettingsPanel({ locale }: { locale: "zh-CN" | "en" }) {
  const { catalog, error: catalogError, loading: catalogLoading, refresh: refreshCatalog } = useModelCatalog();
  const isEn = locale === "en";
  const [credSession, setCredSession] = useState<string>(getCredentialSession);
  const [snapshot, setSnapshot] = useState<ProviderConfigSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");

  // External Magpie Bridge state
  const bridgeHeader = useRef<HTMLDivElement>(null);
  const [bridgeOpen, setBridgeOpen] = useState(false);
  const [draftEnabled, setDraftEnabled] = useState<boolean>();
  const [draftPort, setDraftPort] = useState<string>();
  const [bridgeStatus, setBridgeStatus] = useState("");
  const [bridgeBusy, setBridgeBusy] = useState(false);
  const [magpieAgent, setMagpieAgent] = useState<MagpieAgentStatus | null>(null);

  // Provider Editor Dialog state
  const [confirmation, setConfirmation] = useState<{ kind: "remove" } | { kind: "clear"; slot: string } | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingExisting, setEditingExisting] = useState(false);
  const [selectedVendor, setSelectedVendor] = useState("openai");
  const [draft, setDraft] = useState<ProviderProfileConfig>(() => createProfileFromPreset("openai"));
  const [originalProfile, setOriginalProfile] = useState(draft);
  const [editorAction, setEditorAction] = useState<"close" | { vendor: string } | null>(null);
  const [initialApiKey, setInitialApiKey] = useState("");
  const [slotInputs, setSlotInputs] = useState<Record<string, string>>({});
  const [editorStatus, setEditorStatus] = useState("");
  const [editorError, setEditorError] = useState("");
  const [editorBusy, setEditorBusy] = useState(false);

  const [agentError, setAgentError] = useState("");
  const [agentRevision, setAgentRevision] = useState(0);
  const [snapshotRevision, setSnapshotRevision] = useState(0);
  const refreshBridge = useCallback(() => {
    refreshCatalog();
    setAgentRevision(revision => revision + 1);
  }, [refreshCatalog]);

  useEffect(() => {
    const syncSession = () => {
      setConfirmation(null);
      setCredSession(getCredentialSession());
      setSnapshotRevision(revision => revision + 1);
      refreshBridge();
    };
    window.addEventListener("scistation:credential-session", syncSession);
    return () => window.removeEventListener("scistation:credential-session", syncSession);
  }, [refreshBridge]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setAgentError("");
    setMagpieAgent(null);
    void fetchMagpieAgentStatus(signal).then(agent => {
      if (!signal.aborted) setMagpieAgent(agent);
    }).catch(err => {
      if (!signal.aborted) setAgentError(err instanceof Error ? err.message : String(err));
    });
    return () => controller.abort();
  }, [agentRevision]);

  useEffect(() => {
    if (!credSession) {
      setSnapshot(null);
      setLoading(false);
      return;
    }
    let active = true;
    setErrorMessage("");
    setLoading(true);
    void fetchProviderSnapshot(credSession).then(snap => {
      if (!active) return;
      setSnapshot(snap);
      if (snap.config.external_magpie.enabled) setBridgeOpen(true);
    }).catch(err => {
      if (active) setErrorMessage(err instanceof Error ? err.message : String(err));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [credSession, snapshotRevision]);

  const directProfiles = snapshot?.config.profiles ?? [];
  const magpieModels = useMemo(
    () => (catalog?.models ?? []).filter((m) =>
      m.id.startsWith("external-magpie/") || m.source === "magpie" || m.provider === "magpie"
    ),
    [catalog]
  );

  const savedBridge = snapshot?.config.external_magpie;
  const bridgeEnabled = draftEnabled ?? savedBridge?.enabled ?? false;
  const bridgePort = draftPort ?? String(savedBridge?.port || 3425);
  const bridgeDirty = bridgeEnabled !== (savedBridge?.enabled ?? false)
    || Number(bridgePort) !== (savedBridge?.port ?? 3425);
  const savedProfile = editingExisting ? directProfiles.find(p => p.id === draft.id) : undefined;
  const editorDirty = editorOpen && (JSON.stringify(draft) !== JSON.stringify(originalProfile)
    || Boolean(initialApiKey) || Object.values(slotInputs).some(Boolean));
  const { confirmLeave, cancelLeave } = useUnsavedChanges(editorDirty || bridgeDirty, editorBusy || bridgeBusy);
  const slotLabel = (slot: string) => slot === "default" ? (isEn ? "Primary key" : "主密钥") : slot;

  // The Agents page lives in a separate app. Returning after selecting a
  // model should update both status and catalog without losing unsaved edits.
  useEffect(() => {
    if (!savedBridge?.enabled || bridgeDirty || bridgeBusy) return;
    window.addEventListener("focus", refreshBridge);
    return () => window.removeEventListener("focus", refreshBridge);
  }, [savedBridge?.enabled, bridgeDirty, bridgeBusy, refreshBridge]);

  const hasAnyProvider = directProfiles.length > 0 || magpieModels.length > 0 || savedBridge?.enabled;
  const removingProvider = confirmation?.kind === "remove";
  const confirmLabel = removingProvider
    ? (isEn ? "Remove provider" : "移除服务商")
    : (isEn ? "Clear key" : "清除密钥");

  function openNewProvider(vendor = "openai") {
    setEditingExisting(false);
    setSelectedVendor(vendor);
    const profile = createProfileFromPreset(vendor);
    setDraft(profile);
    setOriginalProfile(profile);
    setInitialApiKey("");
    setSlotInputs({});
    setEditorStatus("");
    setEditorError("");
    setEditorOpen(true);
  }

  function openEditProvider(profile: ProviderProfileConfig) {
    setEditingExisting(true);
    setSelectedVendor(profile.kind);
    setDraft(profile);
    setOriginalProfile(profile);
    setInitialApiKey("");
    setSlotInputs({});
    setEditorStatus("");
    setEditorError("");
    setEditorOpen(true);
  }

  function closeEditor() {
    setEditorOpen(false);
    setInitialApiKey("");
    setSlotInputs({});
    setEditorAction(null);
    setConfirmation(null);
  }

  function selectPreset(vendor: string) {
    if (vendor === selectedVendor) return;
    if (editorDirty) setEditorAction({ vendor });
    else openNewProvider(vendor);
  }

  function isSlotConfigured(profileId: string, slotId: string): boolean {
    return Boolean(
      snapshot?.slots.find((s) => s.profile_id === profileId && s.slot_id === slotId)?.configured
    );
  }

  async function handleSaveProvider(event?: React.FormEvent) {
    event?.preventDefault();
    if (editorBusy) return;
    if (!credSession || !snapshot || (editingExisting && !savedProfile)) {
      setEditorError(
        isEn
          ? "Open this page inside the Sci-Station desktop app to save provider credentials."
          : "请在 Sci-Station 桌面应用中管理直连服务商和 API 密钥。"
      );
      return;
    }
    const cleanName = draft.name.trim();
    const cleanUrl = draft.base_url.trim();
    const cleanModels = draft.models
      .map((m) => ({ ...m, model: m.model.trim() }))
      .filter((m) => m.model.length > 0);
    if (!cleanName || !cleanUrl || cleanModels.length === 0) {
      setEditorError(
        isEn
          ? "Please enter display name, API base URL, and at least one model ID."
          : "请填写显示名称、API 地址以及至少一个模型 ID。"
      );
      return;
    }

    const nextProfile: ProviderProfileConfig = {
      ...draft,
      name: cleanName,
      base_url: cleanUrl,
      models: cleanModels,
    };

    const nextConfig = {
      ...snapshot.config,
      profiles: editingExisting
        ? snapshot.config.profiles.map((p) => (p.id === nextProfile.id ? nextProfile : p))
        : [...snapshot.config.profiles, nextProfile],
    };

    setEditorBusy(true);
    setEditorError("");
    setEditorStatus(isEn ? "Saving provider…" : "正在保存服务商…");
    try {
      const updated = await saveProviderConfig(credSession, nextConfig, snapshot.revision);
      const saved = updated.config.profiles.find(p => p.id === nextProfile.id);
      setSnapshot(updated);
      if (!saved) {
        setEditorError(isEn ? "The saved provider could not be verified." : "无法确认服务商已保存。");
        setEditorStatus("");
        return;
      }
      setDraft(saved);
      setOriginalProfile(saved);
      setEditingExisting(true);
      // Saving the profile and storing a credential are separate writes. Keep a
      // failed key as a slot draft so a retry cannot create a duplicate profile.
      const pendingKey = initialApiKey.trim();
      setInitialApiKey("");
      if (!editingExisting && pendingKey && saved.key_slots.length > 0) {
        const slot = saved.key_slots[0];
        setSlotInputs({ [slot]: pendingKey });
        await setProviderKeySlot(credSession, saved.id, slot, nextProfile.base_url, pendingKey);
        setSlotInputs({});
        setSnapshot(await fetchProviderSnapshot(credSession));
      }
      setEditorStatus(isEn ? "Provider saved." : "服务商配置已保存。");
      setStatusMessage(
        isEn ? `Saved provider: ${nextProfile.name}` : `已保存服务商：${nextProfile.name}`
      );
      refreshCatalog();
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : isEn ? "Save failed." : "保存失败。");
      setEditorStatus("");
    } finally {
      setEditorBusy(false);
    }
  }

  async function handleCredentialRemoval(action: NonNullable<typeof confirmation>) {
    if (editorBusy || !credSession || !snapshot || !savedProfile) return;
    setEditorBusy(true);
    setEditorError("");
    setEditorStatus("");
    let attemptedWrite = false;
    try {
      // Removing the configuration requires empty key slots. Validate the entire
      // resulting route graph and every slot before the first irreversible write.
      const fresh = await fetchProviderSnapshot(credSession);
      if (credSession !== getCredentialSession()) return;
      setSnapshot(fresh);
      const current = fresh.config.profiles.find(p => p.id === savedProfile.id);
      const profiles = fresh.config.profiles.filter(p => p.id !== savedProfile.id);
      if (action.kind === "remove") {
        const models = new Set(profiles.flatMap(p => p.models.map(model => model.id)));
        const route = fresh.config.routes.find(route => route.members.some(id => !models.has(id)));
        if (route) {
          setEditorError(isEn
            ? `Route “${route.id}” uses this provider. Update the route before removing the provider.`
            : `路由「${route.id}」正在使用此服务商的模型，请先调整路由再移除服务商。`);
          return;
        }
      }
      if (!fresh.revision || fresh.revision !== snapshot.revision || !current ||
          JSON.stringify(current) !== JSON.stringify(originalProfile)) {
        setEditorError(isEn ? "The provider configuration changed. Reopen the editor to review it." : "服务商配置已变更，请重新打开编辑器核对。");
        return;
      }
      const slots = action.kind === "clear" ? [action.slot] : current.key_slots;
      const configured: string[] = [];
      for (const slot of slots) {
        const state = fresh.slots.find(s => s.profile_id === current.id && s.slot_id === slot);
        if (!current.key_slots.includes(slot) || !state || state.key_unavailable ||
            state.configured !== isSlotConfigured(current.id, slot)) {
          setEditorError(isEn ? "Key status changed or is unavailable. Check the saved keys again." : "密钥状态已变化或不可用，请重新核对已保存的密钥。");
          return;
        }
        if (state.configured) configured.push(slot);
      }
      for (const slot of configured) {
        attemptedWrite = true;
        await clearProviderKeySlot(credSession, current.id, slot, current.base_url, fresh.revision);
      }
      if (action.kind === "remove") {
        const updated = await saveProviderConfig(credSession, { ...fresh.config, profiles }, fresh.revision);
        setSnapshot(updated);
        closeEditor();
        setStatusMessage(isEn ? `Removed provider: ${current.name}` : `已移除服务商：${current.name}`);
      } else {
        setSnapshot(await fetchProviderSnapshot(credSession));
        setEditorStatus(isEn ? "API key cleared." : "密钥已清除。");
      }
      refreshCatalog();
    } catch (err) {
      const reason = err instanceof Error ? err.message : (isEn ? "Operation failed." : "操作失败。");
      if (!attemptedWrite) {
        setEditorError(reason);
        return;
      }
      // Slot deletion and profile persistence are independent. A failed request
      // may still have changed the system credential store.
      try {
        setSnapshot(await fetchProviderSnapshot(credSession));
        setEditorError(isEn
          ? `${reason} Key status refreshed. Check which keys are still saved.`
          : `${reason} 已刷新密钥状态，请核对仍保存的密钥。`);
      } catch {
        setSnapshot(null);
        setEditorError(isEn
          ? "Could not verify the remaining keys. Close the editor and refresh before retrying."
          : "无法确认剩余密钥状态，请关闭编辑器并刷新后再试。");
      }
      refreshCatalog();
    } finally {
      setEditorBusy(false);
    }
  }

  async function handleSaveSlotKey(slotId: string) {
    if (!credSession || !savedProfile?.key_slots.includes(slotId) || savedProfile.base_url !== draft.base_url.trim()) return;
    const key = (slotInputs[slotId] ?? "").trim();
    if (!key) return;
    setEditorBusy(true);
    setEditorError("");
    try {
      await setProviderKeySlot(credSession, savedProfile.id, slotId, savedProfile.base_url, key);
      setSlotInputs((prev) => ({ ...prev, [slotId]: "" }));
      const updated = await fetchProviderSnapshot(credSession);
      setSnapshot(updated);
      setEditorStatus(isEn ? "API key saved to OS Keychain." : "API 密钥已安全保存至系统凭据库。");
      refreshCatalog();
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : isEn ? "Key update failed." : "密钥保存失败。");
    } finally {
      setEditorBusy(false);
    }
  }

  async function handleTestConnection() {
    if (!credSession || !snapshot) return;
    const firstModel = draft.models.find((m) => m.model.trim());
    if (!firstModel) {
      setEditorError(isEn ? "Add a model ID first." : "请先填写至少一个模型 ID。");
      return;
    }
    setEditorBusy(true);
    setEditorError("");
    setEditorStatus(isEn ? "Testing connection…" : "正在测试连接…");
    try {
      const saved = snapshot.config.profiles.find((p) => p.id === draft.id);
      const testKey = initialApiKey.trim() || (slotInputs["default"] ?? "").trim();
      if (saved && saved.base_url === draft.base_url.trim() && !testKey) {
        const activeSlot = saved.key_slots.find((s) => isSlotConfigured(saved.id, s));
        await testProviderConnection(credSession, {
          model_id: firstModel.id,
          id: saved.id,
          expected_revision: snapshot.revision,
          expected_base_url: saved.base_url,
          ...(activeSlot ? { slot_id: activeSlot } : {}),
        });
      } else {
        await testProviderConnection(credSession, {
          model_id: firstModel.id,
          provider: {
            ...draft,
            name: draft.name.trim() || "Test",
            base_url: draft.base_url.trim(),
          },
          ...(testKey ? { key: testKey } : {}),
        });
      }
      setEditorStatus(isEn ? "Connection successful." : "连接测试成功。");
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : isEn ? "Connection failed." : "连接测试失败。");
      setEditorStatus("");
    } finally {
      setEditorBusy(false);
    }
  }

  async function handleApplyBridge() {
    if (!credSession || !snapshot) {
      setBridgeStatus(
        isEn
          ? "Open inside the Sci-Station desktop app to save bridge settings."
          : "请在 Sci-Station 桌面应用中保存 Magpie 桥接配置。"
      );
      return;
    }
    const parsedPort = Number(bridgePort);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      setBridgeStatus(isEn ? "Enter a valid port (1–65535)." : "请输入有效端口（1–65535）。");
      return;
    }
    setBridgeBusy(true);
    setBridgeStatus(isEn ? "Applying bridge settings…" : "正在应用桥接设置…");
    try {
      const nextConfig = {
        ...snapshot.config,
        external_magpie: { enabled: bridgeEnabled, port: parsedPort },
      };
      const updated = await saveProviderConfig(credSession, nextConfig, snapshot.revision);
      setSnapshot(updated);
      setDraftEnabled(undefined);
      setDraftPort(undefined);
      setBridgeStatus(isEn ? "Bridge settings saved." : "桥接设置已保存。");
      refreshBridge();
    } catch (err) {
      setBridgeStatus(err instanceof Error ? err.message : isEn ? "Save failed." : "保存失败。");
    } finally {
      setBridgeBusy(false);
    }
  }

  async function handleRegisterMagpieAgent() {
    setBridgeBusy(true);
    try {
      const result = await registerMagpieAgent();
      setBridgeStatus(result.registered
        ? (isEn ? "Agent registered." : "圆桌 Agent 已注册。")
        : (isEn ? "Registration has not been confirmed yet." : "尚未确认圆桌 Agent 注册成功。"));
      refreshBridge();
    } catch (err) {
      setBridgeStatus(err instanceof Error ? err.message : isEn ? "Registration failed." : "注册失败。");
    } finally {
      setBridgeBusy(false);
    }
  }

  const changes = [
    editorDirty && (isEn ? "provider settings" : "服务商设置"),
    confirmLeave && bridgeDirty && (isEn ? "Magpie bridge" : "Magpie 桥接"),
  ].filter(Boolean).join(isEn ? " and " : "和");
  const discardDialog = (
    <DiscardChangesDialog
      isEn={isEn}
      open={confirmLeave || editorAction !== null}
      saving={editorBusy || bridgeBusy}
      action={confirmLeave ? "leave" : editorAction === "close" ? "close" : "switch"}
      description={isEn ? `Discard changes to ${changes}?` : `将放弃对${changes}的修改。`}
      onCancel={() => {
        cancelLeave();
        setEditorAction(null);
      }}
      onDiscard={() => {
        if (confirmLeave) {
          setDraftEnabled(undefined);
          setDraftPort(undefined);
          setBridgeStatus("");
          closeEditor();
        } else if (editorAction && editorAction !== "close") {
          openNewProvider(editorAction.vendor);
          setEditorAction(null);
        } else closeEditor();
      }}
    />
  );

  return (
    <div className="space-y-5">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>{isEn ? "Enabled Providers & Models" : "已启用的服务商与模型"}</CardTitle>
            <CardDescription>
              {isEn
                ? "Add direct API providers (stored in OS Keychain) or connect your local Magpie bridge."
                : "支持直连添加模型服务商（密钥托管于系统 Keychain），或通过本机桥接链接 Magpie 模型目录。"}
            </CardDescription>
          </div>
          <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            <Button
              variant="secondary"
              size="sm"
              disabled={loading || catalogLoading || bridgeBusy}
              onClick={() => {
                setBridgeStatus("");
                if (!bridgeDirty) setSnapshotRevision(revision => revision + 1);
                refreshBridge();
              }}
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
              <span>{isEn ? "Refresh" : "刷新"}</span>
            </Button>
            {hasAnyProvider && (
              <Button variant="primary" size="sm" onClick={() => openNewProvider("openai")}>
                <Plus className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                <span>{isEn ? "Add provider" : "添加服务商"}</span>
              </Button>
            )}
          </div>
        </div>

        {!credSession && (
          <div
            role="status"
            className="mt-4 rounded-[9px] border border-line bg-canvas px-4 py-2.5 text-[12.5px] text-ink-muted"
          >
            {isEn
              ? "Desktop credential session not active in browser preview. Open Sci-Station desktop app to save or rotate API keys."
              : "当前为浏览器预览会话；保存或轮换 API 密钥请在 Sci-Station 桌面应用中操作。"}
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            className="mt-4 rounded-[9px] border border-danger/30 bg-danger-soft px-4 py-2.5 text-[12.5px] text-danger"
          >
            {errorMessage}
          </div>
        )}

        {!loading && !hasAnyProvider && (
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => openNewProvider("openai")}
              className="flex cursor-pointer flex-col items-start gap-2.5 rounded-[12px] border border-line bg-surface p-4 text-left transition-[transform,border-color,background-color] hover:-translate-y-[1px] hover:border-accent/50 hover:bg-elevated"
            >
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-[10px] bg-accent-soft text-accent">
                <Cpu className="h-5 w-5" strokeWidth={1.65} aria-hidden="true" />
              </span>
              <div>
                <div className="text-[14.5px] font-semibold text-ink-strong">
                  {isEn ? "Add model provider" : "单独添加模型"}
                </div>
                <p className="mt-0.5 mb-0 text-[12px] leading-relaxed text-ink-muted">
                  {isEn
                    ? "Connect OpenAI, Anthropic, Gemini, DeepSeek, Ollama, or any compatible API."
                    : "直连 OpenAI、Anthropic、Gemini、DeepSeek、Ollama 或自定义兼容接口。"}
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setBridgeOpen(true);
                setDraftEnabled(true);
                setBridgeStatus("");
                requestAnimationFrame(() => {
                  bridgeHeader.current?.focus({ preventScroll: true });
                  bridgeHeader.current?.scrollIntoView({
                    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
                    block: "start",
                  });
                });
              }}
              className="flex cursor-pointer flex-col items-start gap-2.5 rounded-[12px] border border-line bg-surface p-4 text-left transition-[transform,border-color,background-color] hover:-translate-y-[1px] hover:border-accent/50 hover:bg-elevated"
            >
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-[10px] border border-line bg-elevated">
                <img src="/static/magpie-avatar.svg" alt="" width={24} height={24} />
              </span>
              <div>
                <div className="text-[14.5px] font-semibold text-ink-strong">
                  {isEn ? "Connect Magpie" : "链接 Magpie"}
                </div>
                <p className="mt-0.5 mb-0 text-[12px] leading-relaxed text-ink-muted">
                  {isEn
                    ? "Use local loopback bridge to reuse Magpie's configured models and Agent."
                    : "通过本机回环地址桥接 Magpie，直接复用已配置模型目录与圆桌 Agent。"}
                </p>
              </div>
            </button>
          </div>
        )}

        {catalogLoading ? (
          <p className="mt-3 text-[13px] text-ink-muted" role="status">
            {isEn ? "Loading model catalog…" : "正在读取模型目录…"}
          </p>
        ) : catalogError ? (
          <p className="mt-3 text-[13px] text-danger [overflow-wrap:anywhere]" role="alert">
            {catalogError}
          </p>
        ) : savedBridge?.enabled && !magpieModels.length ? (
          <p className="mt-3 text-[13px] text-ink-muted" role="status">
            {isEn
              ? "Magpie returned no chat models. Check the model selection for Sci-Station in Agents, then refresh."
              : "Magpie 没有返回可用的对话模型。请在 Magpie 的 Agents 页面检查 Sci-Station 的模型选择，然后刷新。"}
          </p>
        ) : null}

        {/* Source filter & configured provider lists */}
        {hasAnyProvider && (
          <div className="mt-5 space-y-3 border-t border-line pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="inline-flex shrink-0 rounded-[8px] border border-line bg-subtle p-0.5 whitespace-nowrap"
                role="group"
                aria-label={isEn ? "Model source" : "模型来源"}
              >
                {(
                  [
                    ["all", isEn ? "All" : "全部"],
                    ["direct", isEn ? "Direct" : "本软件添加"],
                    ["magpie", isEn ? "Via Magpie" : "Magpie 提供"],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    aria-pressed={sourceFilter === val}
                    onClick={() => setSourceFilter(val)}
                    className={cn(
                      "shrink-0 cursor-pointer rounded-[6px] px-2.5 py-1 text-[12px] font-medium whitespace-nowrap transition-colors",
                      sourceFilter === val
                        ? "bg-elevated text-ink-strong shadow-xs"
                        : "text-ink-muted hover:text-ink-strong"
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="text-[12px] text-ink-muted">
                {isEn
                  ? `${directProfiles.length} direct · ${magpieModels.length} via Magpie`
                  : `${directProfiles.length} 个直连服务商 · ${magpieModels.length} 个 Magpie 模型`}
              </span>
            </div>

            {(sourceFilter === "all" || sourceFilter === "direct") && directProfiles.length > 0 && (
              <div className="space-y-2">
                {directProfiles.map((profile) => {
                  const configuredCount = profile.key_slots.filter((s) =>
                    isSlotConfigured(profile.id, s)
                  ).length;
                  return (
                    <div
                      key={profile.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-[9px] border border-line bg-surface px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <strong className="text-[13.5px] font-semibold text-ink-strong">
                            {profile.name}
                          </strong>
                          <Badge variant={profile.enabled ? "success" : "neutral"}>
                            {profile.enabled
                              ? isEn
                                ? "Enabled"
                                : "已启用"
                              : isEn
                                ? "Disabled"
                                : "已停用"}
                          </Badge>
                          {profile.key_slots.length > 0 && (
                            <Badge variant={configuredCount > 0 ? "accent" : "warning"}>
                              {configuredCount > 0
                                ? isEn
                                  ? `Key saved (${configuredCount})`
                                  : `已配置密钥 (${configuredCount})`
                                : isEn
                                  ? "Key needed"
                                  : "待填密钥"}
                            </Badge>
                          )}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11.5px] text-ink-muted">
                          {profile.base_url} · {profile.models.map((m) => m.model).join(", ")}
                        </div>
                      </div>
                      <Button variant="secondary" size="sm" onClick={() => openEditProvider(profile)}>
                        {isEn ? "Edit" : "编辑"}
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}

            {(sourceFilter === "all" || sourceFilter === "magpie") && magpieModels.length > 0 && (
              <div className="space-y-1.5">
                {magpieModels.map((model) => (
                  <div
                    key={model.id}
                    className="flex min-w-0 items-center justify-between gap-3 rounded-[9px] border border-line bg-surface px-3.5 py-2"
                  >
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <div className="text-[13px] font-medium text-ink-strong">
                        {model.label || model.id}
                      </div>
                      <div className="font-mono text-[11.5px] text-ink-muted">{model.id}</div>
                    </div>
                    <Badge variant="neutral">Magpie</Badge>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {statusMessage && (
          <p className="mt-3 mb-0 text-[12px] text-success" role="status" aria-live="polite">
            {statusMessage}
          </p>
        )}
      </Card>

      {/* External Magpie Bridge Card */}
      <Card>
        <div ref={bridgeHeader} tabIndex={-1} className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <img src="/static/magpie-avatar.svg" alt="" width={22} height={22} />
            <div>
              <CardTitle>{isEn ? "External Magpie Bridge" : "外部 Magpie 桥接"}</CardTitle>
              <CardDescription>
                {isEn
                  ? "Connect to a local Magpie gateway over loopback without entering API keys here."
                  : "通过本机回环地址连接 Magpie 网关，无需在此重复填写 API 密钥。"}
              </CardDescription>
            </div>
          </div>
          {bridgeDirty && <Badge role="status" className="ml-auto shrink-0" variant="warning">{isEn ? "Unsaved" : "未保存"}</Badge>}
          <Button variant="ghost" size="sm" aria-expanded={bridgeOpen} onClick={() => setBridgeOpen((open) => !open)}>
            {bridgeOpen ? (isEn ? "Collapse" : "收起") : isEn ? "Configure" : "展开配置"}
          </Button>
        </div>

        {bridgeOpen && (
          <div className="mt-4 space-y-4 border-t border-line pt-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-[13.5px] font-medium text-ink-strong">
                  {isEn ? "Enable local bridge" : "启用本机桥接"}
                </div>
                <div className="text-[12px] text-ink-muted">
                  {isEn
                    ? "Allow Sci-Station to query models from your local Magpie instance."
                    : "启用后将自动从本机 Magpie 端口读取可用模型。"}
                </div>
              </div>
              <Switch
                checked={bridgeEnabled}
                disabled={bridgeBusy || loading}
                onCheckedChange={(enabled) => {
                  setBridgeStatus("");
                  setDraftEnabled(enabled === (savedBridge?.enabled ?? false) ? undefined : enabled);
                }}
                aria-label={isEn ? "Enable local bridge" : "启用本机桥接"}
              />
            </div>

            <label className="flex items-center gap-2 text-[13px] text-ink-muted">
              <span>{isEn ? "Loopback address" : "本机回环地址"}</span>
              <span className="inline-flex items-center rounded-[6px] border border-control-line bg-surface px-2.5 py-1 font-mono text-[12.5px] text-ink-strong">
                http://127.0.0.1:
                <input
                  type="number"
                  min={1}
                  max={65535}
                  value={bridgePort}
                  disabled={bridgeBusy || loading}
                  onChange={(e) => {
                    setBridgeStatus("");
                    setDraftPort(e.target.value === String(savedBridge?.port ?? 3425) ? undefined : e.target.value);
                  }}
                  aria-label={isEn ? "Magpie port" : "Magpie 端口"}
                  className="w-16 border-0 bg-transparent pl-0.5 font-mono text-[12.5px] text-ink-strong tabular-nums"
                />
              </span>
            </label>

            {savedBridge?.enabled && bridgeEnabled && !bridgeDirty && (
              <div className="space-y-1 text-[12px] text-ink-muted [overflow-wrap:anywhere]">
                {agentError && <p role="alert" className="text-danger">{agentError}</p>}
                {magpieAgent && <p role="status">
                  {magpieAgent.connected
                    ? (isEn ? "Agent model configured" : "Agent 已配置模型")
                    : magpieAgent.registered
                      ? (isEn ? "Agent registered, waiting for connection" : "Agent 已注册，等待连接")
                      : magpieAgent.installed && !magpieAgent.enabled
                        ? (isEn ? "Agent disabled" : "Agent 未启用")
                        : magpieAgent.installed
                          ? (isEn ? "Waiting for Magpie to load the agent" : "等待 Magpie 加载 Agent")
                          : (isEn ? "Agent not registered" : "Agent 未注册")}
                  {magpieAgent.connected && magpieAgent.model && " · " + magpieAgent.model}
                </p>}
                {!magpieAgent?.connected && magpieAgent?.detail && <p>{magpieAgent.detail}</p>}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {savedBridge?.enabled && bridgeEnabled && !bridgeDirty && magpieAgent?.can_install && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={bridgeBusy}
                  onClick={() => void handleRegisterMagpieAgent()}
                >
                  {isEn ? "Register Agent" : "注册圆桌 Agent"}
                </Button>
              )}
              <Button
                variant="primary"
                size="sm"
                disabled={bridgeBusy || loading || !bridgeDirty}
                onClick={() => void handleApplyBridge()}
              >
                {isEn ? "Apply" : "应用"}
              </Button>
            </div>

            {bridgeStatus && (
              <p className="m-0 text-[12px] text-ink-muted" role="status" aria-live="polite">
                {bridgeStatus}
              </p>
            )}
          </div>
        )}
      </Card>

      {/* Provider Editor Dialog */}
      <Dialog open={editorOpen} onOpenChange={open => {
        if (open || editorBusy) return;
        if (editorDirty) setEditorAction("close");
        else closeEditor();
      }}>
        <DialogContent
          className="w-[min(560px,calc(100vw-32px))]"
          title={
            editingExisting
              ? isEn
                ? "Edit Model Provider"
                : "编辑模型服务商"
              : isEn
                ? "Add Model Provider"
                : "单独添加模型服务商"
          }
          closeLabel={isEn ? "Close" : "关闭"}
          footer={
            <>
              <div>
                {editingExisting && (
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={editorBusy || !credSession || !savedProfile}
                    onClick={() => setConfirmation({ kind: "remove" })}
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                    <span>{isEn ? "Remove" : "移除服务商"}</span>
                  </Button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={editorBusy || !credSession}
                  onClick={() => void handleTestConnection()}
                >
                  <Zap className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                  <span>{isEn ? "Test" : "测试连接"}</span>
                </Button>
                <DialogClose
                  render={<Button variant="secondary" size="sm" disabled={editorBusy}>{isEn ? "Close" : "关闭"}</Button>}
                />
                <Button
                  variant="primary"
                  size="sm"
                  disabled={editorBusy || !credSession || !snapshot || (editingExisting && !savedProfile)}
                  onClick={() => void handleSaveProvider()}
                >
                  {isEn ? "Save Provider" : "保存服务商"}
                </Button>
              </div>
            </>
          }
        >
          <form onSubmit={(e) => void handleSaveProvider(e)} className="space-y-4">
            {!editingExisting && (
              <div className="space-y-3">
                {PRESET_CATEGORIES.map((cat) => (
                  <div key={cat.en} className="space-y-1.5">
                    <div className="text-[11.5px] font-semibold text-ink-muted">
                      {isEn ? cat.en : cat.zh}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {cat.vendors.map((vendor) => {
                        const preset = PROVIDER_PRESETS[vendor];
                        const active = selectedVendor === vendor;
                        return (
                          <button
                            key={vendor}
                            type="button"
                            disabled={editorBusy}
                            aria-pressed={active}
                            onClick={() => selectPreset(vendor)}
                            className={cn(
                              "cursor-pointer rounded-[7px] border px-2.5 py-1 text-[12px] font-medium transition-colors",
                              active
                                ? "border-accent bg-accent-soft text-accent"
                                : "border-line bg-surface text-ink hover:bg-hover"
                            )}
                          >
                            {vendor === "custom"
                              ? isEn
                                ? "Custom API"
                                : "自定义兼容接口"
                              : preset.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1 text-[12px] font-medium text-ink-muted">
                <span>{isEn ? "Display name" : "显示名称"}</span>
                <input
                  type="text"
                  required
                  maxLength={80}
                  disabled={editorBusy}
                  value={draft.name}
                  onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder="OpenAI"
                  className="h-9 w-full rounded-[6px] border border-control-line bg-surface px-2.5 text-[13px] text-ink-strong"
                />
              </label>

              <div className="flex items-end justify-between rounded-[6px] border border-line bg-canvas px-3 py-2">
                <span className="text-[12.5px] font-medium text-ink-strong">
                  {isEn ? "Enabled" : "启用此服务商"}
                </span>
                <Switch
                  disabled={editorBusy}
                  checked={draft.enabled}
                  onCheckedChange={(checked) => setDraft((prev) => ({ ...prev, enabled: checked }))}
                  aria-label={isEn ? "Enabled" : "启用此服务商"}
                />
              </div>
            </div>

            <label className="block space-y-1 text-[12px] font-medium text-ink-muted">
              <span>{isEn ? "API Base URL" : "API 地址"}</span>
              <input
                type="url"
                required
                spellCheck={false}
                disabled={editorBusy}
                value={draft.base_url}
                onChange={(e) => setDraft((prev) => ({ ...prev, base_url: e.target.value }))}
                placeholder="https://api.openai.com/v1"
                className="h-9 w-full rounded-[6px] border border-control-line bg-surface px-2.5 font-mono text-[12.5px] text-ink-strong"
              />
            </label>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold text-ink-muted">
                  {isEn ? "Models" : "模型列表"}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={editorBusy}
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      models: [...prev.models, createDefaultModel(prev.kind, "")],
                    }))
                  }
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={1.65} aria-hidden="true" />
                  <span>{isEn ? "Add model" : "添加模型"}</span>
                </Button>
              </div>
              <div className="space-y-1.5">
                {draft.models.map((m, idx) => (
                  <div key={m.id} className="flex items-center gap-2">
                    <input
                      type="text"
                      disabled={editorBusy}
                      value={m.model}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          models: prev.models.map((item, i) =>
                            i === idx ? { ...item, model: e.target.value } : item
                          ),
                        }))
                      }
                      placeholder={isEn ? "Model ID (e.g. gpt-5)" : "模型 ID（例如 gpt-5）"}
                      className="h-8 flex-1 rounded-[6px] border border-control-line bg-surface px-2.5 font-mono text-[12.5px] text-ink-strong"
                    />
                    {draft.models.length > 1 && (
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={editorBusy}
                        aria-label={isEn ? "Remove model" : "移除模型"}
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            models: prev.models.filter((_, i) => i !== idx),
                          }))
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5 text-ink-muted" strokeWidth={1.65} aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {draft.key_slots.length > 0 && (
              <div className="space-y-2 border-t border-line pt-3">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-ink-muted">
                  <KeyRound className="h-3.5 w-3.5 text-accent" strokeWidth={1.65} aria-hidden="true" />
                  <span>{isEn ? "API Key (OS Keychain)" : "API 密钥（存入系统凭据库）"}</span>
                </div>

                {!editingExisting ? (
                  <input
                    type="password"
                    autoComplete="off"
                    disabled={editorBusy}
                    value={initialApiKey}
                    onChange={(e) => setInitialApiKey(e.target.value)}
                    placeholder={
                      isEn ? "Paste API key (saved securely on Save)" : "粘贴 API Key（保存服务商时自动写入系统凭据库）"
                    }
                    className="h-9 w-full rounded-[6px] border border-control-line bg-surface px-2.5 font-mono text-[12.5px] text-ink-strong"
                  />
                ) : (
                  <div className="space-y-2">
                    {draft.key_slots.map((slot) => {
                      const configured = isSlotConfigured(draft.id, slot);
                      return (
                        <div
                          key={slot}
                          className="flex flex-wrap items-center gap-2 rounded-[8px] border border-line bg-canvas p-2.5"
                        >
                          <span className="text-[12px] font-medium text-ink-strong">
                            {slotLabel(slot)}
                          </span>
                          {configured ? (
                            <>
                              <Badge variant="success">
                                <CheckCircle2 className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                                <span>{isEn ? "Configured" : "已保存"}</span>
                              </Badge>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="ml-auto"
                                disabled={editorBusy || !credSession || !savedProfile}
                                onClick={() => setConfirmation({ kind: "clear", slot })}
                              >
                                {isEn ? "Clear" : "清除"}
                              </Button>
                            </>
                          ) : (
                            <div className="flex flex-1 items-center gap-2">
                              <input
                                type="password"
                                autoComplete="off"
                                disabled={editorBusy}
                                value={slotInputs[slot] ?? ""}
                                onChange={(e) =>
                                  setSlotInputs((prev) => ({ ...prev, [slot]: e.target.value }))
                                }
                                placeholder={isEn ? "Enter API key…" : "输入 API 密钥…"}
                                className="h-8 flex-1 rounded-[6px] border border-control-line bg-surface px-2.5 font-mono text-[12px] text-ink-strong"
                              />
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={editorBusy || !credSession || savedProfile?.base_url !== draft.base_url.trim() || !(slotInputs[slot] ?? "").trim()}
                                onClick={() => void handleSaveSlotKey(slot)}
                              >
                                {isEn ? "Save key" : "保存密钥"}
                              </Button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {editorError && (
              <p className="m-0 text-[12px] text-danger" role="alert">
                {editorError}
              </p>
            )}
            {editorStatus && (
              <p className="m-0 text-[12px] text-success" role="status" aria-live="polite">
                {editorStatus}
              </p>
            )}
          </form>
        </DialogContent>
        <Dialog open={confirmation !== null} onOpenChange={(open) => { if (!open) setConfirmation(null); }}>
          <DialogContent
            title={confirmLabel}
            closeLabel={isEn ? "Close" : "关闭"}
            footer={
              <>
                <Button variant="secondary" onClick={() => setConfirmation(null)}>
                  {isEn ? "Cancel" : "取消"}
                </Button>
                <Button variant="danger" disabled={editorBusy || !credSession || !savedProfile} onClick={() => {
                  if (confirmation) void handleCredentialRemoval(confirmation);
                  setConfirmation(null);
                }}>
                  {confirmLabel}
                </Button>
              </>
            }
          >
            {removingProvider
              ? (isEn
                  ? `Remove ${savedProfile?.name} and delete all its saved API keys from the system credential store?`
                  : `移除 ${savedProfile?.name}，并从系统凭据库删除其所有已保存的 API 密钥？`)
              : (isEn
                  ? `Delete the saved API key for ${savedProfile?.name} (${confirmation?.kind === "clear" ? slotLabel(confirmation.slot) : ""})?`
                  : `删除 ${savedProfile?.name} 的已保存 API 密钥（${confirmation?.kind === "clear" ? slotLabel(confirmation.slot) : ""}）？`)}
          </DialogContent>
        </Dialog>
        {editorOpen && discardDialog}
      </Dialog>
      {!editorOpen && discardDialog}
    </div>
  );
}
