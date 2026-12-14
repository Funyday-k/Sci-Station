import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "@/App";
import { ApiDocsPage } from "@/pages/api-docs/ApiDocsPage";

const specification = JSON.parse(readFileSync(resolve("../web/static/openapi.json"), "utf8"));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState({}, "", "/");
});

it("keeps the API guide in Settings, preserving project context, downloads and searchable operation details", async () => {
  window.history.replaceState({}, "", "/api-docs?project=alpha&ui=modern#research-api");
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async path => {
    if (path === "/openapi.json") return Response.json(specification);
    return Response.json({ language: "zh-Hans" });
  });
  render(<App />);
  const search = await screen.findByRole("searchbox", { name: "搜索 API 操作" });
  expect(screen.getByRole("link", { name: "返回关于" })).toHaveAttribute("href", "/settings?section=about&project=alpha&ui=modern");
  expect(screen.getByRole("link", { name: "下载 OpenAPI 3.1" })).toHaveAttribute("download", "sci-station-openapi.json");
  expect(screen.getByRole("searchbox", { name: "搜索设置" })).toBeVisible();
  expect(document.getElementById("research-api")).toHaveAttribute("open");
  const operations = Object.values(specification.paths as Record<string, object>)
    .flatMap(path => Object.keys(path).filter(key => /^(get|put|post|delete|options|head|patch|trace)$/.test(key)));
  expect(document.querySelectorAll("tbody tr")).toHaveLength(operations.length);
  fireEvent.change(search, { target: { value: "PATCH /api/research/projects/{project} 409" } });
  const row = screen.getByText("/api/research/projects/{project}").closest("tr");
  expect(row).toHaveTextContent("X-Sci-Station (header，必填)");
  expect(row).toHaveTextContent("application/json（必填）");
  fireEvent.change(search, { target: { value: "does-not-exist" } });
  expect(screen.getByText("没有符合条件的操作。")).toBeVisible();
  expect(fetch.mock.calls.filter(([url]) => url === "/openapi.json")).toHaveLength(1);
});

it("retains an accessible download and can retry an invalid document", async () => {
  let tries = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async path => {
    if (path !== "/openapi.json") return Response.json({ language: "en" });
    return Response.json(++tries === 1 ? {} : {
      openapi: "3.1.0", paths: { "/sample": { get: {summary: "<b>Sample</b>", responses: {200: {}}} } },
    });
  });
  render(<ApiDocsPage />);
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(screen.getByRole("link", { name: "Download OpenAPI 3.1" })).toHaveAttribute("href", "/openapi.json");
  fireEvent.click(retry);
  expect(await screen.findByText("<b>Sample</b>")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});
