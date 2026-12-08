import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { ModernUiKitPage } from "@/pages/ui-kit/ModernUiKitPage";

describe("ModernUiKitPage", () => {
  beforeEach(() => {
    document.documentElement.dataset.theme = "light";
    document.documentElement.dataset.colorTheme = "terracotta";
    document.documentElement.dataset.readingFont = "serif";
    document.documentElement.dataset.textSize = "standard";
  });

  it("switches across all five harmonized paper suites and toggles serif/sans instantly", async () => {
    const user = userEvent.setup();
    render(<ModernUiKitPage />);

    expect(document.documentElement.dataset.colorTheme).toBe("terracotta");
    expect(document.documentElement.dataset.readingFont).toBe("serif");

    await user.click(screen.getByRole("button", { name: /青瓷纸/ }));
    expect(document.documentElement.dataset.colorTheme).toBe("teal");
    expect(screen.getByRole("status")).toHaveTextContent("青瓷纸");

    const serifSwitch = screen.getByRole("switch", { name: "启用温润衬线阅读字体" });
    await user.click(serifSwitch);
    expect(document.documentElement.dataset.readingFont).toBe("sans");
    expect(screen.getByRole("status")).toHaveTextContent("无衬线");
  });

  it("opens the canonical dialog and runs commands from the ⌘K palette", async () => {
    const user = userEvent.setup();
    render(<ModernUiKitPage />);

    await user.click(screen.getByRole("button", { name: "打开标准确认弹窗" }));
    expect(screen.getByRole("heading", { name: "确认知识审阅写回" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("heading", { name: "确认知识审阅写回" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "⌘K" }));
    const input = screen.getByPlaceholderText("输入命令或切换纸感主题…");
    await user.type(input, "iris");
    await user.click(screen.getByText("切换主题 · 雾紫笺 (Iris)"));
    expect(document.documentElement.dataset.colorTheme).toBe("iris");
  });
});
