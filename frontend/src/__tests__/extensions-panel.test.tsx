import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExtensionsPanel } from "@/components/settings/ExtensionsPanel";

const plugin = {
  id: "org.example.test", source_id: "builtin", name: "Test extension", description: "Test description",
  author: "Fixture author", version: "1.2.0", sha256: "a".repeat(64), capabilities: ["round.guidance", "report.guidance"],
};
const projects = [{ id: "p one", name: "First" }, { id: "p2", name: "Second" }];
const context = "/api/research/lab/context";
const endpoint = "https://example.org/mcp";

afterEach(() => vi.restoreAllMocks());

describe("ExtensionsPanel", () => {
  it("requires individual grants, reflects the returned registry, and sends exact identities for all changes", async () => {
    const user = userEvent.setup();
    let installed = false;
    const calls: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      expect(url).toBe("/api/studio/plugins");
      const body = init?.body && JSON.parse(String(init.body));
      if (body) {
        expect(init?.method).toBe("POST");
        expect(new Headers(init.headers).get("X-Sci-Station")).toBe("1");
        calls.push(body);
        installed = body.action !== "uninstall";
      }
      return Response.json({
        installed: installed ? [{ ...plugin, enabled: body.action !== "disable" }] : [],
        available: [plugin], sources: [{ id: "builtin", name: "Fixture catalog", builtin: true }],
      });
    });
    render(<ExtensionsPanel projects={[]} projectId={null} isEn />);
    await user.click(await screen.findByRole("button", { name: "Install Test extension" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/Fixture catalog/)).toBeVisible();
    const submit = dialog.getByRole("button", { name: "Install and enable" });
    const checks = dialog.getAllByRole("checkbox");
    expect(submit).toBeDisabled();
    await user.click(checks[0]);
    expect(submit).toBeDisabled();
    expect(calls).toHaveLength(0);
    await user.click(checks[1]);
    await user.click(submit);
    const toggle = await screen.findByRole("switch", { name: plugin.name });
    expect(toggle).toBeChecked();
    expect(screen.queryByRole("button", { name: "Install Test extension" })).toBeNull();
    await user.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    await user.click(screen.getByRole("button", { name: "Uninstall Test extension" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Uninstall" }));
    expect(await screen.findByText("No extensions installed.")).toBeVisible();
    const { source_id, id, sha256, version, capabilities } = plugin;
    const identity = { source_id, id, sha256, version };
    expect(calls).toEqual([
      { action: "install", ...identity, grants: capabilities },
      { action: "disable", ...identity }, { action: "enable", ...identity }, { action: "uninstall", ...identity },
    ]);
  });

  it("confirms the selected project's MCP change and never reuses its revision after switching projects", async () => {
    const user = userEvent.setup();
    const writes: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === "/api/studio/plugins") return Response.json({ installed: [], available: [] });
      if (url === context + "?project=p%20one") return Response.json({ revision: 4, endpoint, mcpEnabled: false });
      if (url === context + "?project=p2") return Response.json({ revision: 9, endpoint: "", mcpEnabled: false });
      if (url === context && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        return Response.json({ revision: body.revision + 1, endpoint: body.endpoint, mcpEnabled: body.value });
      }
      throw Error(String(url));
    });
    render(<ExtensionsPanel projects={projects} projectId="p one" isEn={false} />);
    const toggle = await screen.findByRole("switch", { name: "First MCP" });
    await user.click(toggle);
    expect(within(screen.getByRole("dialog")).getByText(endpoint)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(writes).toHaveLength(0);
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "确认" }));
    await waitFor(() => expect(toggle).toBeChecked());
    await user.selectOptions(screen.getByRole("combobox"), "p2");
    await user.click(await screen.findByRole("button", { name: "配置" }));
    const input = screen.getByRole("textbox", { name: "公开 HTTPS 服务地址" });
    await user.type(input, "https://test.example/mcp?unexpected=1");
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    await user.clear(input);
    await user.type(input, endpoint);
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByRole("switch", { name: "Second MCP" })).not.toBeChecked();
    expect(writes).toEqual([
      { operation: "mcp", projectId: "p one", endpoint, revision: 4, value: true, confirmed: true },
      { operation: "mcp", projectId: "p2", endpoint, revision: 9, value: false, confirmed: true },
    ]);
  });

  it("only offers a newer version from the installed source and asks for its grants", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
      installed: [{ ...plugin, enabled: false }],
      available: [
        { ...plugin, source_id: "another", version: "5.0.0" },
        { ...plugin, version: "1.10.0" },
      ],
    }));
    render(<ExtensionsPanel isEn projectId={null} projects={[]} />);
    await user.click(await screen.findByRole("button", { name: "Update Test extension" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/1.10.0/)).toBeVisible();
    expect(dialog.getByRole("button", { name: "Update" })).toBeDisabled();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reloads an authoritative registry after a failed mutation, preserving the visible state", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => init?.body
      ? Response.json({ error: "Version changed" }, { status: 409 })
      : Response.json({ installed: [{ ...plugin, enabled: true }], available: [plugin] }));
    render(<ExtensionsPanel isEn projects={[]} projectId={null} />);
    const toggle = await screen.findByRole("switch", { name: plugin.name });
    await user.click(toggle);
    expect(await screen.findByRole("alert")).toHaveTextContent("Version changed");
    expect(toggle).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Reload" }));
    expect(await screen.findByRole("switch", { name: plugin.name })).toBeChecked();
  });
});
