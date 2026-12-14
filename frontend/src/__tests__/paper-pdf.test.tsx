import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PaperPdf } from "@/pages/reader/PaperPdf";

const paper = { id: "sample", title: "Solar capture", has_pdf: true, file_sha256: "one" };
const path = "/api/research/papers/sample";
const click = (name: string) => userEvent.setup().click(screen.getByRole("button", { name }));

function Reader({ initialPage = 0 }: { initialPage?: number }) {
  const [{ page, continuous }, setPosition] = useState({ page: initialPage, continuous: !initialPage });
  const setPage = (page: number, continuous = false) => setPosition({ page, continuous });
  return <>
    <button onClick={() => setPage(2)}>批注</button>
    <PaperPdf paper={paper} en={false} page={page} continuous={continuous} onPage={setPage} />
  </>;
}

describe("PaperPdf", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("uses the original PDF with no requests until a jump, then navigates native pages and resumes continuous reading", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ pages: 3 }));
    render(<Reader />);
    expect(screen.getByTitle(paper.title)).toHaveAttribute("src", path + "/pdf");
    expect(fetch).not.toHaveBeenCalled();
    await click("批注");
    expect(await screen.findByRole("img")).toHaveAttribute("src", path + "/pages/2/image");
    expect(fetch).toHaveBeenCalledWith(path + "/pages", expect.objectContaining({ method: "GET" }));
    expect(screen.getByText("2 / 3")).toBeInTheDocument();
    const previousImage = screen.getByRole("img");
    fireEvent.load(previousImage);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    await click("下一页");
    expect(screen.getByRole("img")).toHaveAttribute("src", path + "/pages/3/image");
    expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled();
    fireEvent.error(previousImage);
    expect(screen.queryByTitle(paper.title)).not.toBeInTheDocument();
    await click("上一页");
    await click("上一页");
    expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled();
    await click("返回连续阅读");
    expect(screen.getByTitle(paper.title)).toHaveAttribute("src", path + "/pdf#page=1&zoom=page-width");
    expect(screen.queryByRole("button", { name: "下一页" })).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(["browser", "offline"])("falls back to the original with a page hint when page rendering is %s", async mode => {
    const fetch = vi.spyOn(globalThis, "fetch");
    if (mode === "browser") fetch.mockResolvedValue(Response.json({ renderer: "browser", pages: 0 }));
    else fetch.mockRejectedValue(new Error("unavailable"));
    render(<Reader initialPage={5} />);
    const original = await screen.findByTitle(paper.title);
    expect(original).toHaveAttribute("src", path + "/pdf#page=5&zoom=page-width");
    expect(screen.getByRole("status")).toHaveTextContent("请核对页码");
    await click("返回连续阅读");
    expect(screen.getByTitle(paper.title)).toBe(original);
  });

  it("clamps the page and falls back if the native image cannot be loaded", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ pages: 2 }));
    const onPage = vi.fn();
    render(<PaperPdf paper={{ ...paper, title: "" }} en page={99} onPage={onPage} />);
    const image = await screen.findByRole("img");
    expect(onPage).toHaveBeenCalledWith(2, false);
    expect(await screen.findByRole("alert")).toHaveTextContent("Page 99 is unavailable. Showing page 2.");
    expect(image).toHaveAttribute("src", path + "/pages/2/image");
    fireEvent.error(image);
    expect(screen.getByTitle("PDF Preview")).toHaveAttribute("src", path + "/pdf#page=2&zoom=page-width");
    await click("Continuous view");
    expect(onPage).toHaveBeenLastCalledWith(2, true);
  });

  it("finishes checking the page range even when resuming before the page count arrives", async () => {
    let finish!: (value: Response) => void;
    const fetch = vi.spyOn(globalThis, "fetch").mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
    render(<Reader initialPage={99} />);
    await click("返回连续阅读");
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(false);
    await act(async () => finish(Response.json({ pages: 3 })));
    expect(screen.getByTitle(paper.title)).toHaveAttribute("src", path + "/pdf#page=3&zoom=page-width");
    expect(screen.queryByRole("button", { name: "返回连续阅读" })).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("aborts the previous probe and ignores late results after an attachment replacement", async () => {
    let finish!: (value: Response) => void;
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(Response.json({ pages: 8 }));
    const onPage = vi.fn();
    const view = render(<PaperPdf paper={paper} en page={2} onPage={onPage} />);
    view.rerender(<PaperPdf paper={{ ...paper, file_sha256: "two" }} en page={7} onPage={onPage} />);
    await waitFor(() => expect(screen.getByText("7 / 8")).toBeInTheDocument());
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await act(async () => finish(Response.json({ pages: 1 })));
    expect(screen.getByRole("img")).toHaveAttribute("src", path + "/pages/7/image");
    expect(onPage).not.toHaveBeenCalled();
  });
});
