import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderSettingsPanel } from "@/components/settings/ProviderSettingsPanel";
import { CliHealthPanel } from "@/components/settings/CliHealthPanel";
import { LabPage } from "@/pages/lab/LabPage";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const gatewayModel = { id: "external-magpie/work/reasoning", source: "OpenRouter", label: "Reasoning" };

describe("Magpie catalog", () => {
  it("matches namespaced models even with a vendor source and distinguishes partial and total failures", async () => {
    const user = userEvent.setup();
    const catalog = vi.fn().mockResolvedValueOnce(Response.json({ models: [
      gatewayModel, { id: "legacy1", source: "magpie" }, { id: "legacy2", provider: "magpie" },
      { id: "not-external-magpie/work/reasoning", source: "OpenRouter" },
    ] })).mockResolvedValueOnce(Response.json({ models: [{ id: "direct" }], magpie_error: "Gateway unavailable" }))
      .mockResolvedValueOnce(Response.json({ error: "Could not connect" }, { status: 502 }));
    vi.spyOn(globalThis, "fetch").mockImplementation(async input =>
      String(input) === "/api/studio/models" ? catalog() : Response.json({}));
    render(<ProviderSettingsPanel locale="en" />);
    expect(await screen.findByText("Reasoning")).toBeVisible();
    expect(screen.getByText("0 direct · 3 via Magpie")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Gateway unavailable");
    expect(screen.queryByText("Reasoning")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not connect");
  });

  it("refreshes both endpoints after apply and install and ignores the previous port's delayed reply", async () => {
    vi.stubGlobal("sciStationCredentialSession", "fixture");
    const user = userEvent.setup();
    let resolveOld!: (response: Response) => void;
    const oldCatalog = new Promise<Response>(resolve => { resolveOld = resolve; });
    let port = 3425, installed = false;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      switch (String(input)) {
        case "/api/settings/provider-profiles?version=2":
          if (init?.method === "POST") port = JSON.parse(String(init.body)).config.external_magpie.port;
          return Response.json({ revision: "fixture", external_magpie: { enabled: true, port } });
        case "/api/studio/models":
          if (port === 3425) return oldCatalog;
          return Response.json({ models: installed ? [gatewayModel] : [] });
        case "/api/studio/magpie-agent":
          if (init?.method === "POST") installed = JSON.parse(String(init.body)).action === "install";
          return Response.json({ registered: installed, installed, enabled: installed, connected: installed,
            can_install: !installed && port === 3456, detail: "Check Agents" });
        default:
          throw new Error("Unexpected request");
      }
    });
    render(<ProviderSettingsPanel locale="en" />);
    const input = await screen.findByRole("spinbutton", { name: "Magpie port" });
    expect(screen.queryByRole("button", { name: "Register Agent" })).toBeNull();
    await user.clear(input);
    await user.type(input, "3456");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(await screen.findByText(/Magpie returned no chat models/)).toBeVisible();
    await user.click(await screen.findByRole("button", { name: "Register Agent" }));
    expect(await screen.findByText("Agent model configured")).toBeVisible();
    expect(await screen.findByText("Reasoning")).toBeVisible();
    await act(async () => resolveOld(Response.json({ models: [] })));
    expect(screen.getByText("Reasoning")).toBeVisible();
    for (const path of ["models", "magpie-agent"]) {
      expect(fetchSpy.mock.calls.filter(([url, init]) => url === "/api/studio/" + path && init?.method === "GET")).toHaveLength(3);
    }
  });

  it("checks again on return from Magpie without overwriting an unsaved bridge port", async () => {
    vi.stubGlobal("sciStationCredentialSession", "fixture");
    const user = userEvent.setup();
    let reads = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      if (String(input) === "/api/studio/models") return Response.json({ models: reads++ ? [gatewayModel] : [] });
      if (String(input) === "/api/studio/magpie-agent") return Response.json({ registered: true });
      return Response.json({ revision: "fixture", external_magpie: { enabled: true, port: 3425 } });
    });
    render(<ProviderSettingsPanel locale="en" />);
    const input = await screen.findByRole("spinbutton", { name: "Magpie port" });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(await screen.findByText("Reasoning")).toBeVisible();
    await user.clear(input);
    await user.type(input, "3456");
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(input).toHaveValue(3456);
  });

  it("retries a failed Lab catalog and selects the gateway default while retaining direct models", async () => {
    const user = userEvent.setup();
    let count = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      if (String(input) !== "/api/studio/models") return Response.json([]);
      if (!count++) return Response.json({ error: "Gateway failed" }, { status: 502 });
      return Response.json({ models: [{ id: "direct" }, gatewayModel], default_model: gatewayModel.id });
    });
    render(<LabPage />);
    expect(await screen.findByText("Gateway failed")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "刷新" }));
    const picker = screen.getByRole("combobox", { name: "选择模型" });
    await waitFor(() => expect(picker).toHaveTextContent(gatewayModel.label));
    await user.click(picker);
    expect(await screen.findByRole("button", { name: "direct" })).toBeInTheDocument();
  });
});

describe("CLI inventory", () => {
  it("merges both inventories by id, refreshes versions, and keeps unverified candidates distinct", async () => {
    const user = userEvent.setup();
    let scans = 0;
    const claude = { id: "claude", name: "Claude Code", state: "installed", path: "/fixture/claude" };
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      if (String(input) === "/api/studio/clients") return Response.json({ clients: [
        claude, { id: "amp", name: "Amp", state: "unverified", path: "/fixture/amp" },
        { id: "cursor", name: "Cursor Agent", state: "not_found" },
      ] });
      if (String(input) !== "/api/studio/cli-health") throw new Error("Unexpected request");
      return Response.json({ clients: [
        { ...claude, state: "ready", version: "1.0." + (++scans) },
        { id: "antigravity", name: "Antigravity CLI", path: "/fixture/agy", state: "check_failed" },
      ] });
    });
    render(<CliHealthPanel isEn />);
    expect(await screen.findByText("1.0.1 · /fixture/claude")).toBeVisible();
    expect(screen.getAllByText("Claude Code")).toHaveLength(1);
    expect(screen.getByText("Unverified")).toBeVisible();
    expect(screen.getByText("Check failed")).toBeVisible();
    expect(screen.getByText("Antigravity CLI").parentElement?.parentElement?.querySelector("img"))
      .toHaveAttribute("src", "/static/cli-antigravity.svg");
    await user.click(screen.getByText("Not found (1)"));
    expect(screen.getByText("Cursor Agent")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.getByText("1.0.2 · /fixture/claude")).toBeVisible());
  });
});
